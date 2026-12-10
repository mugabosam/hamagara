import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { AppTransport } from './calls/app.ts';
import { SimTransport } from './calls/sim.ts';
import type { Reply } from './calls/types.ts';
import { normalizeDir, type Question, type Risk } from './bridge.ts';
import type { AppContext } from './context.ts';
import { waiting } from './jobs/claude.ts';
import { log } from './log.ts';
import { addItem, getItem, type Importance, type ItemStatus, itemsBetween, setStatus } from './schedule.ts';
import type { Job, JobKind, JobState } from './scheduler.ts';
import type { Settings } from './settings.ts';
import { endOfDay, nextAt, parseWhen, type Repeat, startOfDay } from './time.ts';

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

function jobView(job: Job) {
  return { ...job, runAt: iso(job.runAt), createdAt: iso(job.createdAt), updatedAt: iso(job.updatedAt) };
}

function questionView(q: Question) {
  return { ...q, createdAt: iso(q.createdAt), answeredAt: iso(q.answeredAt) };
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Who may connect: this computer, your Tailscale network, and any extra
 * networks in ALLOWED_NETS (e.g. "192.168.1.0/24"). The API token is checked as well.
 */
export function networkFilter(extra: string[]): (ip: string | undefined) => boolean {
  const list = new BlockList();
  list.addSubnet('127.0.0.0', 8, 'ipv4');
  list.addAddress('::1', 'ipv6');
  list.addSubnet('100.64.0.0', 10, 'ipv4'); // Tailscale
  list.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6'); // Tailscale
  for (const net of extra) {
    const [addr = '', bits] = net.split('/');
    const type = isIPv4(addr) ? 'ipv4' : isIPv6(addr) ? 'ipv6' : null;
    const prefix = bits === undefined ? (type === 'ipv4' ? 32 : 128) : Number(bits);
    if (!type || !Number.isInteger(prefix)) throw new Error(`ALLOWED_NETS: "${net}" is not an address or CIDR range`);
    list.addSubnet(addr, prefix, type);
  }
  return (ip) => {
    if (!ip) return false;
    const plain = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
    return list.check(plain, isIPv4(plain) ? 'ipv4' : 'ipv6');
  };
}

const HHMM_PATTERN = '^([01]?\\d|2[0-3]):[0-5]\\d$';
const QUIET_PATTERN = '^([01]?\\d|2[0-3]):[0-5]\\d-([01]?\\d|2[0-3]):[0-5]\\d$';
const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } as const;
const callBlock = (max: number) =>
  ({
    type: 'object',
    additionalProperties: false,
    properties: {
      ringSeconds: { type: 'integer', minimum: 15, maximum: 90 },
      retryMinutes: { type: 'integer', minimum: 1, maximum: max },
      maxAttempts: { type: 'integer', minimum: 1, maximum: 20 },
    },
  }) as const;

/** An AbortSignal that fires if the client goes away before the reply is sent. */
function clientGone(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.on('close', () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller.signal;
}

/** Long-poll wait from ?wait=seconds, capped below common HTTP client timeouts. */
function waitMs(raw: string | undefined, maxSeconds = 240): number {
  const seconds = Number(raw ?? 0);
  return Number.isFinite(seconds) ? Math.min(Math.max(seconds, 0), maxSeconds) * 1000 : 0;
}

export async function buildServer(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const allowed = networkFilter(ctx.config.allowedNets);

  app.addHook('onRequest', async (req, reply) => {
    if (!allowed(req.socket.remoteAddress)) {
      log.warn('http', `Refused ${req.socket.remoteAddress ?? 'unknown address'}: not this computer, Tailscale or ALLOWED_NETS`);
      return reply.code(403).send({ error: 'Not allowed from this network' });
    }
    const token = ctx.config.apiToken;
    if (!token || req.url === '/health') return;
    const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (!sameSecret(given, token)) return reply.code(401).send({ error: 'Missing or wrong API token' });
  });

  app.addHook('onResponse', async (req, reply) => {
    // Long-polls and hooks are frequent: log only what's interesting.
    if (reply.statusCode >= 400 || req.method !== 'GET') log.info('http', `${req.method} ${req.url.split('?')[0]} → ${reply.statusCode}`);
  });

  await app.register(websocket);

  app.get('/health', async () => ({ ok: true }));

  // ----- Status for the app's home screen -----

  app.get('/status', async () => ({
    presence: ctx.settings.get().presence,
    phone: { kind: ctx.transport.name, ...ctx.transport.status() },
    waiting: waiting(ctx),
    hasPin: ctx.settings.hasPin(),
    time: new Date(ctx.now()).toString(),
  }));

  // ----- Settings -----

  app.get('/settings', async () => ({ ...ctx.settings.get(), hasPin: ctx.settings.hasPin() }));

  app.patch(
    '/settings',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            presence: { enum: ['desk', 'away'] },
            deskGraceMinutes: { type: 'integer', minimum: 0, maximum: 120 },
            askGroupSeconds: { type: 'integer', minimum: 0, maximum: 600 },
            quietHours: { anyOf: [{ type: 'string', pattern: QUIET_PATTERN }, { type: 'null' }] },
            projects: { type: 'object', maxProperties: 50, additionalProperties: { type: 'string', minLength: 1, maxLength: 500 } },
            alarm: {
              type: 'object',
              additionalProperties: false,
              properties: { ...callBlock(60).properties, snoozeMinutes: { type: 'integer', minimum: 1, maximum: 60 } },
            },
            reminder: callBlock(120),
            claude: callBlock(60),
            languages: { type: 'array', items: { type: 'string', maxLength: 10 }, maxItems: 5 },
          },
        },
      },
    },
    async (req) => {
      const patch = req.body as Partial<Settings>;
      const before = ctx.settings.get().presence;
      const after = ctx.settings.update(patch);
      if (patch.presence && patch.presence !== before) {
        ctx.timeline.add('system', after.presence === 'away' ? 'You are away: Hamagara calls for Claude' : 'You are back at the desk');
      }
      return { ...after, hasPin: ctx.settings.hasPin() };
    },
  );

  app.put(
    '/settings/pin',
    {
      schema: {
        body: {
          type: 'object',
          required: ['pin'],
          additionalProperties: false,
          properties: { pin: { type: 'string', pattern: '^\\d{4,8}$' }, currentPin: { type: 'string', maxLength: 8 } },
        },
      },
    },
    async (req, reply) => {
      const { pin, currentPin } = req.body as { pin: string; currentPin?: string };
      if (ctx.settings.hasPin() && !(currentPin && ctx.settings.checkPin(currentPin))) {
        return reply.code(403).send({ error: 'Give your current PIN to change it' });
      }
      ctx.settings.setPin(pin);
      ctx.timeline.add('system', 'PIN for high-risk approvals set');
      return { ok: true };
    },
  );

  // ----- Claude: questions, approvals, sessions, tasks (for the app) -----

  app.get('/questions', async (req) => {
    const { state } = req.query as { state?: string };
    if (state === 'all') {
      const rows = ctx.db.prepare('SELECT id FROM questions ORDER BY created_at DESC LIMIT 50').all() as { id: number }[];
      return rows.map((r) => questionView(ctx.bridge.get(r.id)!));
    }
    return ctx.bridge.pending().map(questionView);
  });

  app.post(
    '/questions/:id/answer',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['answer'],
          additionalProperties: false,
          properties: { answer: { type: 'string', minLength: 1, maxLength: 2000 }, pin: { type: 'string', maxLength: 8 } },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: number };
      const { answer, pin } = req.body as { answer: string; pin?: string };
      const result = ctx.bridge.answer(id, answer, 'app', pin);
      if (!result.ok) return reply.code(result.error === 'Wrong PIN' ? 403 : 409).send({ error: result.error });
      return questionView(ctx.bridge.get(id)!);
    },
  );

  app.get('/sessions', async () =>
    ctx.bridge.sessions(20).map((s) => ({ ...s, lastActivity: iso(s.lastActivity) })),
  );

  app.get('/projects', async () => ctx.bridge.projects());

  app.post(
    '/tasks',
    {
      schema: {
        body: {
          type: 'object',
          required: ['project', 'task'],
          additionalProperties: false,
          properties: {
            project: { type: 'string', minLength: 1, maxLength: 200, description: 'A project name from GET /projects' },
            task: { type: 'string', minLength: 1, maxLength: 4000 },
            resumeSessionId: { type: 'string', maxLength: 80 },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as { project: string; task: string; resumeSessionId?: string };
      const cwd = ctx.bridge.projects()[body.project];
      if (!cwd) return reply.code(404).send({ error: `Unknown project "${body.project}": see GET /projects` });
      const where = ctx.bridge.sendTask({ cwd, task: body.task, ...(body.resumeSessionId ? { sessionId: body.resumeSessionId } : {}) });
      return reply.code(202).send({ ok: true, where });
    },
  );

  // ----- Claude Code side: hooks and the hamagara MCP server -----

  // Hook payloads carry tool input, which can be a whole file.
  app.post('/bridge/hook', { bodyLimit: 32 * 1024 * 1024 }, async (req, reply) => {
    const body = req.body;
    if (typeof body !== 'object' || body === null) return reply.code(400).send({ error: 'Expected a JSON hook payload' });
    return ctx.bridge.hook(body as Record<string, unknown>, clientGone(reply));
  });

  app.post(
    '/bridge/questions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['project', 'text'],
          additionalProperties: false,
          properties: {
            project: { type: 'string', minLength: 1, maxLength: 500 },
            text: { type: 'string', minLength: 1, maxLength: 2000 },
            options: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 8 },
            risk: { enum: ['low', 'medium', 'high'] },
          },
        },
      },
    },
    async (req) => {
      const body = req.body as { project: string; text: string; options?: string[]; risk?: Risk };
      const project = normalizeDir(body.project);
      const session = ctx.bridge.latestSession(project);
      return ctx.bridge.ask({ ...body, project, ...(session ? { sessionId: session.id } : {}) });
    },
  );

  // The hamagara channel in a terminal session waits here for tasks you give by phone.
  app.get('/bridge/tasks', async (req, reply) => {
    const q = req.query as { project?: string; wait?: string };
    if (!q.project) return reply.code(400).send({ error: 'project is required' });
    return ctx.bridge.takeTasks(normalizeDir(q.project), waitMs(q.wait), clientGone(reply));
  });

  app.get('/bridge/answers', async (req, reply) => {
    const q = req.query as { project?: string; wait?: string };
    if (!q.project) return reply.code(400).send({ error: 'project is required' });
    const answers = await ctx.bridge.takeAnswers(normalizeDir(q.project), waitMs(q.wait), clientGone(reply));
    return answers.map((a) => ({ id: a.id, question: a.text, answer: a.answer, answeredVia: a.answeredVia }));
  });

  app.post(
    '/bridge/permissions',
    {
      bodyLimit: 32 * 1024 * 1024,
      schema: {
        body: {
          type: 'object',
          required: ['project', 'toolName'],
          properties: { project: { type: 'string', minLength: 1, maxLength: 500 }, toolName: { type: 'string', maxLength: 200 }, toolInput: { type: 'object' } },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as { project: string; toolName: string; toolInput?: Record<string, unknown> };
      const project = normalizeDir(body.project);
      const session = ctx.bridge.latestSession(project);
      const q = ctx.bridge.openPermission({ sessionId: session?.id ?? null, cwd: project, toolName: body.toolName, toolInput: body.toolInput ?? {} });
      return reply.code(201).send({ id: q.id });
    },
  );

  app.get('/bridge/permissions/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { id } = req.params as { id: number };
    const { wait } = req.query as { wait?: string };
    if (!ctx.bridge.get(id)) return reply.code(404).send({ error: 'No such permission request' });
    return { state: await ctx.bridge.decision(id, waitMs(wait), clientGone(reply)) };
  });

  app.delete('/bridge/permissions/:id', { schema: { params: idParams } }, async (req) => {
    const { id } = req.params as { id: number };
    return { withdrawn: ctx.bridge.withdraw(id, 'withdrawn by Claude') };
  });

  const projectText = {
    type: 'object',
    required: ['project', 'text'],
    additionalProperties: false,
    properties: { project: { type: 'string', minLength: 1, maxLength: 500 }, text: { type: 'string', minLength: 1, maxLength: 20_000 } },
  } as const;

  app.post('/bridge/progress', { schema: { body: projectText } }, async (req) => {
    const { project, text } = req.body as { project: string; text: string };
    ctx.bridge.progress(normalizeDir(project), text);
    return { ok: true };
  });

  app.post('/bridge/done', { schema: { body: projectText } }, async (req) => {
    const { project, text } = req.body as { project: string; text: string };
    ctx.bridge.done(normalizeDir(project), text);
    return { ok: true, presence: ctx.settings.get().presence };
  });

  // ----- Timeline -----

  app.get('/timeline', async (req) => {
    const q = req.query as { q?: string; type?: string; limit?: string };
    return ctx.timeline.list({ q: q.q, type: q.type, limit: q.limit ? Number(q.limit) : 50 }).map((e) => ({
      ...e,
      createdAt: iso(e.createdAt),
    }));
  });

  // ----- Alarms and reminders -----

  app.post(
    '/alarms',
    {
      schema: {
        body: {
          type: 'object',
          required: ['time'],
          additionalProperties: false,
          properties: {
            time: { type: 'string', pattern: HHMM_PATTERN },
            repeat: { enum: ['once', 'daily', 'weekdays'] },
            label: { type: 'string', maxLength: 80 },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as { time: string; repeat?: Repeat; label?: string };
      const repeat = body.repeat ?? 'once';
      const runAt = nextAt(body.time, new Date(ctx.now()), repeat);
      const job = ctx.scheduler.add('alarm', runAt.getTime(), {
        maxAttempts: ctx.settings.get().alarm.maxAttempts,
        payload: { time: body.time, repeat, ...(body.label ? { label: body.label } : {}) },
      });
      return reply.code(201).send(jobView(job));
    },
  );

  app.get('/alarms', async () => ctx.scheduler.list({ kind: 'alarm', state: 'pending' }).map(jobView));

  app.post(
    '/reminders',
    {
      schema: {
        body: {
          type: 'object',
          required: ['text', 'at'],
          additionalProperties: false,
          properties: {
            text: { type: 'string', minLength: 1, maxLength: 300 },
            at: { type: 'string', description: 'HH:MM (next time) or a date-time like 2026-12-08T16:00' },
            call: { type: 'boolean' },
            urgent: { type: 'boolean' },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as { text: string; at: string; call?: boolean; urgent?: boolean };
      const now = ctx.now();
      const at = parseWhen(body.at, new Date(now));
      if (!at) return reply.code(400).send({ error: '"at" must be HH:MM or a date-time such as 2026-12-08T16:00' });
      if (at.getTime() < now - 60_000) return reply.code(400).send({ error: '"at" is in the past' });
      const job = ctx.scheduler.add('reminder', at.getTime(), {
        maxAttempts: body.call ? ctx.settings.get().reminder.maxAttempts : 1,
        payload: { text: body.text, call: body.call ?? false, urgent: body.urgent ?? false },
      });
      return reply.code(201).send(jobView(job));
    },
  );

  // ----- Jobs -----

  app.get('/jobs', async (req) => {
    const q = req.query as { kind?: JobKind; state?: JobState; limit?: string };
    return ctx.scheduler.list({ kind: q.kind, state: q.state, limit: q.limit ? Number(q.limit) : 100 }).map(jobView);
  });

  app.delete('/jobs/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { id } = req.params as { id: number };
    if (!ctx.scheduler.cancel(id)) return reply.code(404).send({ error: 'No pending job with that id' });
    return reply.code(204).send();
  });

  // ----- Day plan -----

  app.get('/schedule', async (req, reply) => {
    const { date } = req.query as { date?: string };
    const day = date ? new Date(`${date}T00:00`) : new Date(ctx.now());
    if (Number.isNaN(day.getTime())) return reply.code(400).send({ error: 'date must be YYYY-MM-DD' });
    return itemsBetween(ctx.db, startOfDay(day).getTime(), endOfDay(day).getTime()).map((item) => ({
      ...item,
      startAt: iso(item.startAt),
      endAt: iso(item.endAt),
      createdAt: iso(item.createdAt),
    }));
  });

  app.post(
    '/schedule',
    {
      schema: {
        body: {
          type: 'object',
          required: ['title', 'start'],
          additionalProperties: false,
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 200 },
            start: { type: 'string' },
            end: { type: 'string' },
            importance: { enum: ['normal', 'important'] },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as { title: string; start: string; end?: string; importance?: Importance };
      const start = new Date(body.start);
      const end = body.end ? new Date(body.end) : null;
      if (Number.isNaN(start.getTime()) || (end && Number.isNaN(end.getTime()))) {
        return reply.code(400).send({ error: 'start and end must be date-times such as 2026-12-08T09:00' });
      }
      const item = addItem(ctx.db, { title: body.title, startAt: start.getTime(), endAt: end?.getTime() ?? null, importance: body.importance }, ctx.now());
      return reply.code(201).send(item);
    },
  );

  app.patch(
    '/schedule/:id',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['status'],
          additionalProperties: false,
          properties: { status: { enum: ['planned', 'done', 'dropped', 'moved'] } },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: number };
      const { status } = req.body as { status: ItemStatus };
      if (!setStatus(ctx.db, id, status)) return reply.code(404).send({ error: 'No schedule item with that id' });
      return getItem(ctx.db, id);
    },
  );

  // ----- Test call -----

  app.post('/calls/test', async (_req, reply) => {
    const job = ctx.scheduler.add('test_call', ctx.now());
    void ctx.scheduler.runDue();
    return reply.code(202).send(jobView(job));
  });

  // ----- The phone app's call connections -----

  if (ctx.transport instanceof AppTransport) ctx.transport.routes(app);

  // ----- Simulator controls (only with CALL_TRANSPORT=sim) -----

  if (ctx.transport instanceof SimTransport) {
    const sim = ctx.transport;
    const callParams = { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } as const;
    const notFound = { error: 'No such ringing or active simulated call' };
    const replySchema = {
      type: 'object',
      additionalProperties: false,
      properties: { key: { type: 'string', pattern: '^[0-9*#]{1,12}$' }, speech: { type: 'string', minLength: 1, maxLength: 1000 }, timeout: { type: 'boolean' } },
    } as const;
    const toReply = (b: { key?: string; speech?: string }): Reply =>
      b.key ? { kind: 'key', key: b.key } : b.speech ? { kind: 'speech', text: b.speech } : { kind: 'timeout' };

    app.get('/dev/sim', async () => ({ ...sim.snapshot(), notices: sim.notices.slice(-20) }));
    app.post('/dev/sim/:id/answer', { schema: { params: callParams } }, async (req, reply) =>
      sim.answer((req.params as { id: string }).id) ? { ok: true } : reply.code(404).send(notFound),
    );
    app.post('/dev/sim/:id/decline', { schema: { params: callParams } }, async (req, reply) =>
      sim.decline((req.params as { id: string }).id) ? { ok: true } : reply.code(404).send(notFound),
    );
    app.post('/dev/sim/:id/reply', { schema: { params: callParams, body: replySchema } }, async (req, reply) =>
      sim.reply((req.params as { id: string }).id, toReply(req.body as { key?: string; speech?: string }))
        ? { ok: true }
        : reply.code(404).send({ error: 'That call is not waiting for an answer' }),
    );
    app.post('/dev/sim/:id/hangup', { schema: { params: callParams } }, async (req, reply) =>
      sim.hangup((req.params as { id: string }).id) ? { ok: true } : reply.code(404).send(notFound),
    );
    app.post('/dev/sim/call-in', async () => ({ id: sim.callIn() }));
  }

  return app;
}
