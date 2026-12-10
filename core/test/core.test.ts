import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { LocalBrain, matchChoice, speakable } from '../src/brain.ts';
import { Bridge, classify, PICKUP_MS } from '../src/bridge.ts';
import { Line } from '../src/calls/line.ts';
import { parseSimScript, SimTransport } from '../src/calls/sim.ts';
import type { AppContext } from '../src/context.ts';
import { openDb } from '../src/db.ts';
import { buildServer, networkFilter } from '../src/http.ts';
import { defineJobs } from '../src/jobs/index.ts';
import { ownerCall } from '../src/jobs/owner.ts';
import { addItem } from '../src/schedule.ts';
import { Scheduler } from '../src/scheduler.ts';
import { SettingsStore } from '../src/settings.ts';
import { inQuietHours, nextAt } from '../src/time.ts';
import { Timeline } from '../src/timeline.ts';

process.env.LOG_LEVEL = 'silent';
process.env.TZ = 'Africa/Kigali';

const MIN = 60_000;
const SESSION = '0b6a3c1e-5f7d-4e2a-9c1b-2d3e4f5a6b7c';
const PROJECT = String.raw`C:\code\BookIt`;

interface Harness {
  ctx: AppContext;
  sim: SimTransport;
  started: { cwd: string; task: string; resumeSessionId?: string }[];
  advance: (ms: number) => void;
  calls: () => ReturnType<SimTransport['snapshot']>['calls'];
  transcript: () => string;
  /** Resolves when the last call you made to Hamagara is over. */
  callIn: (script: string) => Promise<void>;
}

function harness(script: string[] = [], opts: { start?: string; apiToken?: string } = {}): Harness {
  const db = openDb(':memory:');
  let now = new Date(opts.start ?? '2026-12-08T10:00:00').getTime();
  const sim = new SimTransport(parseSimScript(script));
  const scheduler = new Scheduler(db);
  const bridge = new Bridge(db);
  const ctx: AppContext = {
    config: { apiToken: opts.apiToken ?? '', allowedNets: [], claudeBin: 'claude-not-run-in-tests' } as unknown as AppContext['config'],
    db,
    settings: new SettingsStore(db, { quietHours: '22:00-06:00' }),
    timeline: new Timeline(db, () => now),
    scheduler,
    transport: sim,
    line: new Line(),
    brain: new LocalBrain(),
    bridge,
    now: () => now,
  };
  scheduler.attach(ctx);
  bridge.attach(ctx);
  defineJobs(scheduler);
  // Never start a real Claude in tests: record the task instead.
  const started: Harness['started'] = [];
  bridge.startTask = (input) => void started.push(input);

  let lastCallIn: Promise<void> = Promise.resolve();
  void sim.start((call) => {
    lastCallIn = ownerCall(ctx, call);
  });
  return {
    ctx,
    sim,
    started,
    advance: (ms) => {
      now += ms;
    },
    calls: () => sim.snapshot().calls,
    transcript: () => sim.snapshot().calls.flatMap((c) => c.transcript).join('\n'),
    callIn: async (raw) => {
      const [step] = parseSimScript([`answer:${raw}`]);
      sim.callIn(step!.kind === 'answer' ? step!.replies : []);
      await lastCallIn;
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function hook(event: string, extra: Record<string, unknown> = {}) {
  return { hook_event_name: event, session_id: SESSION, cwd: PROJECT, ...extra };
}

describe('alarm', () => {
  test('keeps calling until you answer, then reads the morning brief', async () => {
    const h = harness(['noanswer', 'offline', 'answer:1'], { start: '2026-12-08T06:30:00' });
    addItem(h.ctx.db, { title: 'BookIt standup', startAt: new Date('2026-12-08T09:00:00').getTime() }, h.ctx.now());
    const job = h.ctx.scheduler.add('alarm', h.ctx.now(), { maxAttempts: 6, payload: { time: '06:30', repeat: 'once' } });

    await h.ctx.scheduler.runDue();
    assert.equal(h.ctx.scheduler.get(job.id)?.state, 'pending');
    h.advance(3 * MIN);
    await h.ctx.scheduler.runDue();
    h.advance(3 * MIN);
    await h.ctx.scheduler.runDue();

    assert.equal(h.ctx.scheduler.get(job.id)?.state, 'done');
    assert.match(h.transcript(), /At 9 in the morning, BookIt standup/);
  });

  test('snooze by voice, then a spoken "I\'m awake"', async () => {
    const h = harness(['answer:s=snooze please', "answer:s=yes I'm awake"], { start: '2026-12-08T06:30:00' });
    const job = h.ctx.scheduler.add('alarm', h.ctx.now(), { maxAttempts: 6, payload: { time: '06:30', repeat: 'daily' } });
    await h.ctx.scheduler.runDue();
    const snoozed = h.ctx.scheduler.get(job.id)!;
    assert.equal(snoozed.state, 'pending');
    assert.equal(snoozed.payload.snoozes, 1);
    assert.equal(snoozed.runAt, h.ctx.now() + 10 * MIN);

    h.advance(10 * MIN);
    await h.ctx.scheduler.runDue();
    assert.equal(h.ctx.scheduler.get(job.id)?.state, 'done');
    // A daily alarm books tomorrow's.
    const next = h.ctx.scheduler.list({ kind: 'alarm', state: 'pending' });
    assert.equal(next.length, 1);
    assert.equal(new Date(next[0]!.runAt).getDate(), 9);
  });

  test('picking up without saying you are awake does not count', async () => {
    const h = harness(['answer:t|t|t'], { start: '2026-12-08T06:30:00' });
    const job = h.ctx.scheduler.add('alarm', h.ctx.now(), { maxAttempts: 6, payload: { time: '06:30', repeat: 'once' } });
    await h.ctx.scheduler.runDue();
    assert.equal(h.ctx.scheduler.get(job.id)?.state, 'pending');
    assert.match(h.ctx.scheduler.get(job.id)?.lastError ?? '', /did not say you were awake/);
  });
});

describe('reminders', () => {
  test('a normal reminder is only a notification', async () => {
    const h = harness();
    h.ctx.scheduler.add('reminder', h.ctx.now(), { payload: { text: 'Call the bank' } });
    await h.ctx.scheduler.runDue();
    assert.deepEqual(h.calls(), []);
    assert.equal(h.sim.notices.at(-1)?.body, 'Call the bank');
  });

  test('an important reminder calls and waits for "got it"', async () => {
    const h = harness(['answer:s=got it']);
    const job = h.ctx.scheduler.add('reminder', h.ctx.now(), { maxAttempts: 3, payload: { text: 'Take the pills', call: true } });
    await h.ctx.scheduler.runDue();
    assert.equal(h.ctx.scheduler.get(job.id)?.state, 'done');
  });

  test('waits for the end of quiet hours', async () => {
    const h = harness([], { start: '2026-12-08T23:00:00' });
    const job = h.ctx.scheduler.add('reminder', h.ctx.now(), { payload: { text: 'Late thing' } });
    await h.ctx.scheduler.runDue();
    assert.equal(h.ctx.scheduler.get(job.id)?.state, 'pending');
    assert.equal(new Date(h.ctx.scheduler.get(job.id)!.runAt).getHours(), 6);
  });
});

describe('permissions', () => {
  test('at the desk the hook steps aside at once', async () => {
    const h = harness();
    const app = await buildServer(h.ctx);
    const res = await app.inject({
      method: 'POST',
      url: '/bridge/hook',
      payload: hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } }),
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), {});
    assert.deepEqual(h.calls(), []);
  });

  test('away: a spoken "yes" allows a medium-risk action', async () => {
    const h = harness(['answer:s=yes']);
    h.ctx.settings.update({ presence: 'away' });
    const app = await buildServer(h.ctx);
    const res = await app.inject({
      method: 'POST',
      url: '/bridge/hook',
      payload: hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } }),
    });
    assert.deepEqual(res.json(), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
    assert.match(h.transcript(), /BookIt: Claude wants to run the command: npm test/);
  });

  test('away: a high-risk action needs the PIN; speech alone never allows it', async () => {
    const h = harness(['answer:s=yes go ahead|1111|4321', 'noanswer']);
    h.ctx.settings.update({ presence: 'away' });
    h.ctx.settings.setPin('4321');
    const app = await buildServer(h.ctx);
    const res = await app.inject({
      method: 'POST',
      url: '/bridge/hook',
      payload: hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'git push origin main' } }),
    });
    assert.equal((res.json() as { hookSpecificOutput: { decision: { behavior: string } } }).hookSpecificOutput.decision.behavior, 'allow');
    assert.match(h.transcript(), /high-risk/);
    assert.match(h.transcript(), /That PIN was wrong/);

    const q = h.ctx.bridge.openPermission({ sessionId: null, cwd: PROJECT, toolName: 'Bash', toolInput: { command: 'rm -rf build' } });
    assert.deepEqual(h.ctx.bridge.answer(q.id, 'allow', 'voice'), { ok: false, error: 'High-risk actions need your PIN' });
    assert.deepEqual(h.ctx.bridge.answer(q.id, 'allow', 'app', '0000'), { ok: false, error: 'Wrong PIN' });
    assert.deepEqual(h.ctx.bridge.answer(q.id, 'allow', 'app', '4321'), { ok: true });
  });

  test('"don\'t allow" denies, and Claude is told why', async () => {
    const h = harness(["answer:s=don't allow that"]);
    h.ctx.settings.update({ presence: 'away' });
    const app = await buildServer(h.ctx);
    const res = await app.inject({
      method: 'POST',
      url: '/bridge/hook',
      payload: hook('PermissionRequest', { tool_name: 'Write', tool_input: { file_path: 'C:/code/BookIt/src/app.ts', content: 'x' } }),
    });
    const out = res.json() as { hookSpecificOutput: { decision: { behavior: string; message: string } } };
    assert.equal(out.hookSpecificOutput.decision.behavior, 'deny');
    assert.match(out.hookSpecificOutput.decision.message, /denied this by phone/);
  });

  test('headless sessions ask through the MCP permission endpoints; the app can answer', async () => {
    const h = harness(['noanswer']);
    const app = await buildServer(h.ctx);
    const opened = await app.inject({ method: 'POST', url: '/bridge/permissions', payload: { project: PROJECT, toolName: 'Edit', toolInput: { file_path: 'a.ts' } } });
    assert.equal(opened.statusCode, 201);
    const { id } = opened.json() as { id: number };
    await h.ctx.scheduler.runDue();
    assert.deepEqual((await app.inject({ method: 'GET', url: `/bridge/permissions/${id}` })).json(), { state: 'pending' });

    const waiter = app.inject({ method: 'GET', url: `/bridge/permissions/${id}?wait=30` });
    await tick();
    const answered = await app.inject({ method: 'POST', url: `/questions/${id}/answer`, payload: { answer: 'allow' } });
    assert.equal(answered.statusCode, 200);
    assert.deepEqual((await waiter).json(), { state: 'allow' });
  });

  test('a restart sends held permissions back to the terminal', () => {
    const h = harness(['noanswer']);
    h.ctx.bridge.openPermission({ sessionId: null, cwd: PROJECT, toolName: 'Edit', toolInput: {} });
    assert.equal(h.ctx.bridge.recover(), 1);
    assert.equal(h.ctx.bridge.pending('permission').length, 0);
  });
});

describe('questions from Claude (ask_owner)', () => {
  test('at the desk Claude is told to ask in the chat', async () => {
    const h = harness();
    const app = await buildServer(h.ctx);
    const res = await app.inject({ method: 'POST', url: '/bridge/questions', payload: { project: PROJECT, text: 'Which database?' } });
    assert.deepEqual(res.json(), { status: 'at_desk' });
  });

  test('away: questions are grouped into one call and answers go back to Claude', async () => {
    const h = harness(['answer:2|s=use the blue one please|1']);
    h.ctx.settings.update({ presence: 'away' });
    const app = await buildServer(h.ctx);
    await app.inject({ method: 'POST', url: '/bridge/questions', payload: { project: PROJECT, text: 'Which database?', options: ['Postgres', 'SQLite'] } });
    await app.inject({ method: 'POST', url: '/bridge/questions', payload: { project: PROJECT, text: 'What colour for the button?' } });
    assert.equal(h.ctx.scheduler.list({ kind: 'ask_call', state: 'pending' }).length, 1);

    await h.ctx.scheduler.runDue();
    assert.deepEqual(h.calls(), []); // waits for the grouping window
    h.advance(MIN);
    await h.ctx.scheduler.runDue();
    assert.equal(h.calls().length, 1);

    const answers = (await app.inject({ method: 'GET', url: `/bridge/answers?project=${encodeURIComponent(PROJECT)}` })).json() as {
      question: string;
      answer: string;
    }[];
    assert.deepEqual(
      answers.map((a) => [a.question, a.answer]),
      [
        ['Which database?', 'SQLite'],
        ['What colour for the button?', 'use the blue one please'],
      ],
    );
    assert.match(h.transcript(), /I'll tell BookIt: use the blue one please/);
    // Delivered once only.
    assert.deepEqual((await app.inject({ method: 'GET', url: `/bridge/answers?project=${encodeURIComponent(PROJECT)}` })).json(), []);
  });

  test('a long-poll for answers wakes when you answer in the app', async () => {
    const h = harness(['noanswer']);
    h.ctx.settings.update({ presence: 'away' });
    const app = await buildServer(h.ctx);
    const asked = (await app.inject({ method: 'POST', url: '/bridge/questions', payload: { project: PROJECT, text: 'Ship it?' } })).json() as { id: number };
    const waiter = app.inject({ method: 'GET', url: `/bridge/answers?project=${encodeURIComponent(PROJECT)}&wait=30` });
    await tick();
    await app.inject({ method: 'POST', url: `/questions/${asked.id}/answer`, payload: { answer: 'Yes, ship it' } });
    assert.equal(((await waiter).json() as { answer: string }[])[0]?.answer, 'Yes, ship it');
  });
});

describe('Claude finished', () => {
  test('away: you hear a summary and give the next task by voice', async () => {
    const h = harness(['answer:s=now add a dark mode toggle to settings|1']);
    h.ctx.settings.update({ presence: 'away' });
    const app = await buildServer(h.ctx);
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('SessionStart', { source: 'startup' }) });
    await app.inject({
      method: 'POST',
      url: '/bridge/hook',
      payload: hook('Stop', { stop_hook_active: false, last_assistant_message: 'I added **checkout tests**. All 12 pass. Key: sk-ant-abcdefghijklmnop1234' }),
    });
    await h.ctx.scheduler.runDue();
    assert.deepEqual(h.calls(), []);
    h.advance(30_000);
    await h.ctx.scheduler.runDue();

    assert.match(h.transcript(), /BookIt: Claude finished\. I added checkout tests\. All 12 pass/);
    assert.doesNotMatch(h.transcript(), /sk-ant/);
    assert.deepEqual(h.started, [{ cwd: PROJECT, task: 'now add a dark mode toggle to settings', resumeSessionId: SESSION }]);
  });

  test('at the desk: replying to Claude cancels the call', async () => {
    const h = harness();
    const app = await buildServer(h.ctx);
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('Stop', { last_assistant_message: 'Done.' }) });
    const job = h.ctx.scheduler.list({ kind: 'done_call', state: 'pending' })[0]!;
    assert.equal(job.runAt, h.ctx.now() + 3 * MIN);
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('UserPromptSubmit', { prompt: 'thanks, now...' }) });
    assert.equal(h.ctx.scheduler.get(job.id)?.state, 'cancelled');
  });

  test('at the desk: no reply within the grace time means a call', async () => {
    const h = harness(['answer:2']);
    const app = await buildServer(h.ctx);
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('Stop', { last_assistant_message: 'Refactor finished.' }) });
    h.advance(3 * MIN);
    await h.ctx.scheduler.runDue();
    assert.match(h.transcript(), /Refactor finished/);
    assert.deepEqual(h.started, []);
  });

  test('one call covers questions and other finished sessions too', async () => {
    const h = harness(['answer:1|2|2']);
    h.ctx.settings.update({ presence: 'away' });
    const app = await buildServer(h.ctx);
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('Stop', { last_assistant_message: 'BookIt is done.' }) });
    await app.inject({
      method: 'POST',
      url: '/bridge/hook',
      payload: { hook_event_name: 'Stop', session_id: 'b2', cwd: 'c:/code/Shop/', last_assistant_message: 'Shop is done.' },
    });
    await app.inject({ method: 'POST', url: '/bridge/questions', payload: { project: String.raw`C:\code\Shop`, text: 'Deploy now?', options: ['Yes', 'No'] } });
    h.advance(30_000);
    await h.ctx.scheduler.runDue();
    assert.equal(h.calls().length, 1);
    const said = h.transcript();
    assert.match(said, /BookIt is done/);
    assert.match(said, /Shop asks: Deploy now\?/);
    assert.match(said, /Shop is done/);
  });
});

describe('calling Hamagara', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.ctx.settings.update({ projects: { BookIt: PROJECT, Shop: 'C:/code/Shop' } });
  });

  test('give Claude a task by voice', async () => {
    await h.callIn('s=tell BookIt to add tests for the checkout|1|9');
    assert.deepEqual(h.started, [{ cwd: PROJECT, task: 'tell BookIt to add tests for the checkout' }]);
  });

  test('switch to away from the menu', async () => {
    await h.callIn("s=I'm going away|9");
    assert.equal(h.ctx.settings.get().presence, 'away');
  });

  test('pending approvals come first', async () => {
    h = harness(['noanswer']); // the approval call rings first and isn't answered
    h.ctx.bridge.openPermission({ sessionId: null, cwd: PROJECT, toolName: 'Edit', toolInput: { file_path: 'x.ts' } });
    await h.ctx.scheduler.runDue();
    await h.callIn('1|9');
    assert.equal(h.ctx.bridge.pending('permission').length, 0);
    assert.match(h.transcript(), /Waiting for you: 1 approval/);
  });
});

describe('tasks by phone go to the terminal', () => {
  const tasksUrl = (wait = 0) => `/bridge/tasks?project=${encodeURIComponent(PROJECT)}&wait=${wait}`;

  test('with a terminal listening, a task you call in goes there, not to a background Claude', async () => {
    const h = harness();
    h.ctx.settings.update({ projects: { BookIt: PROJECT, Shop: 'C:/code/Shop' } });
    const app = await buildServer(h.ctx);
    const poll = app.inject({ method: 'GET', url: tasksUrl(30) });
    await tick();
    assert.deepEqual(h.ctx.bridge.listeningProjects(), ['BookIt']);

    // Two projects, but only BookIt has a terminal open: the task goes there without asking.
    await h.callIn('s=add tests for the checkout|1|9');
    assert.deepEqual(((await poll).json() as { task: string }[]).map((t) => t.task), ['add tests for the checkout']);
    assert.deepEqual(h.started, []);
    assert.match(h.transcript(), /Sent to Claude in your terminal/);
    // Collected once only.
    assert.deepEqual((await app.inject({ method: 'GET', url: tasksUrl() })).json(), []);
  });

  test('after a done call, the next task goes back to the same terminal', async () => {
    const h = harness(['answer:s=now add a dark mode toggle|1']);
    h.ctx.settings.update({ presence: 'away' });
    const app = await buildServer(h.ctx);
    const poll = app.inject({ method: 'GET', url: tasksUrl(30) });
    await tick();
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('Stop', { last_assistant_message: 'Checkout tests added.' }) });
    h.advance(30_000);
    await h.ctx.scheduler.runDue();
    assert.deepEqual(((await poll).json() as { task: string }[]).map((t) => t.task), ['now add a dark mode toggle']);
    assert.deepEqual(h.started, []);
  });

  test('while Claude works on a phone task, it reaches you by phone even when set to at the desk', async () => {
    const h = harness();
    const app = await buildServer(h.ctx);
    const poll = app.inject({ method: 'GET', url: tasksUrl(30) });
    await tick();
    assert.equal(h.ctx.bridge.sendTask({ cwd: PROJECT, task: 'fix the login bug' }), 'terminal');
    await poll;
    // The task reaches the session as a channel message: that is not you typing.
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('UserPromptSubmit', { prompt: '<channel source="hamagara">fix the login bug</channel>' }) });

    const asked = await app.inject({ method: 'POST', url: '/bridge/questions', payload: { project: PROJECT, text: 'Which provider?' } });
    assert.equal((asked.json() as { status: string }).status, 'queued');
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('Stop', { last_assistant_message: 'Fixed.' }) });
    assert.equal(h.ctx.scheduler.list({ kind: 'done_call', state: 'pending' })[0]?.runAt, h.ctx.now() + 20_000);

    // You type in the terminal yourself: you're back at the desk.
    await app.inject({ method: 'POST', url: '/bridge/hook', payload: hook('UserPromptSubmit', { prompt: 'thanks, I am back' }) });
    const again = await app.inject({ method: 'POST', url: '/bridge/questions', payload: { project: PROJECT, text: 'Which provider?' } });
    assert.deepEqual(again.json(), { status: 'at_desk' });
  });

  test('if the terminal closed before collecting a task, Claude runs it in the background', async (t) => {
    const h = harness();
    const app = await buildServer(h.ctx);
    await app.inject({ method: 'GET', url: tasksUrl() }); // the channel checked in a moment ago
    t.mock.timers.enable({ apis: ['setTimeout'] });
    assert.equal(h.ctx.bridge.sendTask({ cwd: PROJECT, task: 'update the README', sessionId: SESSION }), 'terminal');
    assert.deepEqual(h.started, []);
    t.mock.timers.tick(PICKUP_MS);
    assert.deepEqual(h.started, [{ cwd: PROJECT, task: 'update the README', resumeSessionId: SESSION }]);
    t.mock.timers.reset();
    assert.deepEqual((await app.inject({ method: 'GET', url: tasksUrl() })).json(), []);

    // Long after the last check-in, the terminal counts as closed: straight to the background.
    h.advance(MIN);
    assert.equal(h.ctx.bridge.sendTask({ cwd: PROJECT, task: 'and the changelog' }), 'background');
  });
});

describe('understanding answers', () => {
  const allowDeny = [
    { key: '1', label: 'Allow' },
    { key: '2', label: 'Deny' },
    { key: '0', label: 'Cancel' },
  ];
  test('numbers, yes/no, negation and labels', () => {
    assert.equal(matchChoice('two', allowDeny), '2');
    assert.equal(matchChoice('option 1', allowDeny), '1');
    assert.equal(matchChoice('yeah', allowDeny), '1');
    assert.equal(matchChoice("don't allow it", allowDeny), '2');
    assert.equal(matchChoice('cancel', allowDeny), '0');
    assert.equal(matchChoice('hmm let me think', allowDeny), null);
  });

  test('risk levels', () => {
    assert.equal(classify('Bash', { command: 'git push origin main' }).risk, 'high');
    assert.equal(classify('Bash', { command: 'rm -rf node_modules' }).risk, 'high');
    assert.equal(classify('Bash', { command: 'npx prisma migrate deploy' }).risk, 'high');
    assert.equal(classify('Bash', { command: 'npm test' }).risk, 'medium');
    assert.equal(classify('Edit', { file_path: 'C:/x/src/app.ts' }).action, 'edit the file app.ts');
  });

  test('secrets and markdown are never read aloud', () => {
    const said = speakable('Set `API_KEY=abc123` and see [docs](https://x.y). Token: ghp_abcdefghijklmnopqrstuvwxyz123456');
    assert.doesNotMatch(said, /abc123|ghp_|https/);
  });
});

describe('server', () => {
  test('needs the token, except /health', async () => {
    const h = harness([], { apiToken: 'secret-token' });
    const app = await buildServer(h.ctx);
    assert.equal((await app.inject({ method: 'GET', url: '/health' })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/status' })).statusCode, 401);
    const ok = await app.inject({ method: 'GET', url: '/status', headers: { authorization: 'Bearer secret-token' } });
    assert.equal(ok.statusCode, 200);
    assert.equal((ok.json() as { presence: string }).presence, 'desk');
  });

  test('a PIN can only be changed with the old one', async () => {
    const h = harness();
    const app = await buildServer(h.ctx);
    assert.equal((await app.inject({ method: 'PUT', url: '/settings/pin', payload: { pin: '1234' } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'PUT', url: '/settings/pin', payload: { pin: '9999' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'PUT', url: '/settings/pin', payload: { pin: '9999', currentPin: '1234' } })).statusCode, 200);
    assert.ok(h.ctx.settings.checkPin('9999'));
  });

  test('only this computer, Tailscale and ALLOWED_NETS get in', () => {
    const allowed = networkFilter(['192.168.1.0/24']);
    assert.ok(allowed('127.0.0.1'));
    assert.ok(allowed('::1'));
    assert.ok(allowed('::ffff:100.101.102.103'));
    assert.ok(allowed('fd7a:115c:a1e0::1234'));
    assert.ok(allowed('192.168.1.40'));
    assert.ok(!allowed('192.168.2.40'));
    assert.ok(!allowed('8.8.8.8'));
  });

  test('a job missed while Core was off is reported, not run late', async () => {
    const h = harness();
    h.ctx.scheduler.add('alarm', h.ctx.now() - 3 * 60 * MIN, { payload: { time: '07:00', repeat: 'once' } });
    await h.ctx.scheduler.runDue();
    assert.deepEqual(h.calls(), []);
    assert.match(h.sim.notices.at(-1)?.title ?? '', /Missed alarm/);
  });
});

describe('time', () => {
  test('next alarm and quiet hours', () => {
    const fri = new Date('2026-12-11T08:00:00');
    assert.equal(nextAt('07:00', fri, 'weekdays').getDay(), 1);
    assert.equal(nextAt('09:00', fri, 'once').getDate(), 11);
    assert.ok(inQuietHours('22:00-06:00', new Date('2026-12-08T23:30:00')));
    assert.ok(!inQuietHours('22:00-06:00', new Date('2026-12-08T12:00:00')));
  });
});
