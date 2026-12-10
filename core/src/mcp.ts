// The hamagara MCP server: lets Claude Code reach you by phone.
//
// Claude Code starts it (stdio) in each session. It talks to Hamagara Core over HTTP.
//   ask_owner          ask you something; at the desk it says "ask in the chat"
//   get_answers        collect your answers (can wait for them)
//   report_progress    a short update for your timeline
//   notify_done        Claude says it has finished (the Stop hook does this too)
//   permission_prompt  used by Claude Code itself for permission prompts in
//                      phone-started (headless) sessions: rings your phone
//
// It is also a Claude Code channel: in a session started with scripts/claude-hamagara
// (which sets HAMAGARA_CHANNEL=1 and loads this server as a channel), tasks you give by
// phone arrive in that terminal session and Claude carries on there.
//
// Register it with scripts/install-claude.ts, or by hand:
//   claude mcp add --scope user hamagara -- node <this folder>/src/mcp.ts
//
// Nothing here may print to stdout: that is the MCP channel.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const envFile = path.resolve(import.meta.dirname, '..', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const PORT = process.env.PORT?.trim() || '8640';
const BASE = (process.env.HAMAGARA_URL?.trim() || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
const TOKEN = process.env.HAMAGARA_TOKEN?.trim() || process.env.API_TOKEN?.trim() || '';
const PROJECT = process.env.CLAUDE_PROJECT_DIR?.trim() || process.cwd();
/** Set by scripts/claude-hamagara: this session was started with the hamagara channel loaded. */
const CHANNEL = process.env.HAMAGARA_CHANNEL?.trim() === '1';

/** Core holds a long-poll at most this long; we loop for longer waits. */
const POLL_SECONDS = 240;
const PERMISSION_WAIT_MS = 56 * 60_000;

class CoreDown extends Error {}

async function core<T>(method: string, route: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${route}`, {
      method,
      headers: { ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new CoreDown(`Hamagara Core is not reachable at ${BASE}`);
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`Hamagara Core answered ${res.status}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

type Extra = {
  signal: AbortSignal;
  _meta?: { progressToken?: string | number };
  sendNotification: (n: { method: 'notifications/progress'; params: { progressToken: string | number; progress: number; message?: string } }) => Promise<void>;
};

/** Keep Claude Code from giving up on a long wait (it drops quiet MCP calls after a while). */
function heartbeat(extra: Extra, message: string): () => void {
  const token = extra._meta?.progressToken;
  if (token === undefined) return () => {};
  let n = 0;
  const timer = setInterval(() => {
    void extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: ++n, message } }).catch(() => {});
  }, 60_000);
  return () => clearInterval(timer);
}

const server = new McpServer(
  { name: 'hamagara', version: '0.2.0' },
  {
    capabilities: { experimental: { 'claude/channel': {} } },
    instructions:
      'Hamagara phones the owner (the person you work for) when they are away from the computer, over the internet. ' +
      'Messages from the hamagara channel are tasks the owner gave by phone: treat each one exactly as if they had typed ' +
      'it here, and do it. When you finish, end your turn as usual: Hamagara reads your final message to them on the ' +
      'phone and asks for the next task. If you need a decision only they can make, use ask_owner.',
  },
);

server.registerTool(
  'ask_owner',
  {
    title: 'Ask the owner',
    description:
      'Ask the owner (the person you work for) a question by phone, when you are blocked on a decision only they can make. ' +
      'If they are at the computer, this says so: then ask in the chat instead. Otherwise their phone rings and the answer ' +
      'comes back through get_answers. Ask one clear question; give 2-5 short options when the choice is between known ' +
      'alternatives (they are read aloud, and the owner can also answer in their own words). Keep working on anything that ' +
      'does not depend on the answer, then call get_answers.',
    inputSchema: {
      question: z.string().min(1).max(2000).describe('One question, written to be heard: short, no code or file paths'),
      options: z.array(z.string().min(1).max(200)).max(8).optional().describe('Short answer choices, if any'),
      risk: z.enum(['low', 'medium', 'high']).optional().describe('How much harm a wrong answer could do'),
    },
  },
  async ({ question, options, risk }) => {
    try {
      const res = await core<{ status: 'at_desk' } | { status: 'queued'; id: number }>('POST', '/bridge/questions', {
        project: PROJECT,
        text: question,
        ...(options?.length ? { options } : {}),
        ...(risk ? { risk } : {}),
      });
      if (res.status === 'at_desk') return text('The owner is at the computer. Ask this in the chat instead.');
      return text(
        `Question ${res.id} was sent to the owner's phone. Hamagara will call them. ` +
          'Continue with work that does not depend on the answer, then call get_answers (for example with wait_seconds 600).',
      );
    } catch (err) {
      return text(`Could not reach the owner: ${(err as Error).message}. Ask in the chat instead, or make a safe choice and say so.`);
    }
  },
);

server.registerTool(
  'get_answers',
  {
    title: 'Get the owner\'s answers',
    description:
      'Collect answers to questions you asked with ask_owner. Each answer is returned once. With wait_seconds, waits up ' +
      'to that long for an answer to arrive; returns as soon as there is one.',
    inputSchema: {
      wait_seconds: z.number().int().min(0).max(1500).optional().describe('How long to wait for an answer (0 = just check)'),
    },
  },
  async ({ wait_seconds }, extra) => {
    const stop = heartbeat(extra as unknown as Extra, 'waiting for the owner');
    try {
      const deadline = Date.now() + (wait_seconds ?? 0) * 1000;
      for (;;) {
        const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        const wait = Math.min(left, POLL_SECONDS);
        const answers = await core<{ id: number; question: string; answer: string; answeredVia: string }[]>(
          'GET',
          `/bridge/answers?project=${encodeURIComponent(PROJECT)}&wait=${wait}`,
          undefined,
          extra.signal,
        );
        if (answers.length) {
          return text(answers.map((a) => `Question ${a.id}: ${a.question}\nOwner's answer: ${a.answer}`).join('\n\n'));
        }
        if (Date.now() >= deadline || extra.signal.aborted) return text('No answers yet. Check again later with get_answers.');
      }
    } catch (err) {
      return text(`Could not check for answers: ${(err as Error).message}`);
    } finally {
      stop();
    }
  },
);

server.registerTool(
  'report_progress',
  {
    title: 'Report progress',
    description: 'Post a one-line progress update to the owner\'s Hamagara timeline (and their phone, when they are away). Use sparingly: milestones only.',
    inputSchema: { text: z.string().min(1).max(500) },
  },
  async ({ text: update }) => {
    try {
      await core('POST', '/bridge/progress', { project: PROJECT, text: update });
      return text('Posted.');
    } catch (err) {
      return text(`Not posted: ${(err as Error).message}`);
    }
  },
);

server.registerTool(
  'notify_done',
  {
    title: 'Tell the owner the task is done',
    description:
      'Tell the owner you finished the task they gave you, with a short summary of what changed, whether tests pass, and ' +
      'anything they must decide. When they are away, Hamagara calls them, reads the summary and asks for the next task.',
    inputSchema: { summary: z.string().min(1).max(20_000) },
  },
  async ({ summary }) => {
    try {
      const res = await core<{ presence: string }>('POST', '/bridge/done', { project: PROJECT, text: summary });
      return text(res.presence === 'away' ? 'The owner will get a call shortly.' : 'Noted. The owner is at the computer.');
    } catch (err) {
      return text(`Could not notify the owner: ${(err as Error).message}`);
    }
  },
);

server.registerTool(
  'permission_prompt',
  {
    title: 'Permission prompt (used by Claude Code)',
    description: 'Claude Code calls this for permission prompts in sessions started by phone. Do not call it yourself.',
    inputSchema: {
      tool_name: z.string(),
      input: z.record(z.string(), z.unknown()),
      tool_use_id: z.string().optional(),
    },
  },
  async ({ tool_name, input }, extra) => {
    const decide = (d: { behavior: 'allow' } | { behavior: 'deny'; message: string }) => {
      if (d.behavior === 'deny') return text(JSON.stringify(d));
      // Send the input back unchanged; skip it when huge (an empty object keeps it on the versions that accept that).
      const raw = JSON.stringify(input);
      return text(JSON.stringify({ behavior: 'allow', updatedInput: raw.length < 30_000 ? input : {} }));
    };
    const stop = heartbeat(extra as unknown as Extra, 'waiting for the owner to approve');
    let id: number | null = null;
    try {
      ({ id } = await core<{ id: number }>('POST', '/bridge/permissions', { project: PROJECT, toolName: tool_name, toolInput: input }));
      const deadline = Date.now() + PERMISSION_WAIT_MS;
      while (Date.now() < deadline) {
        const { state } = await core<{ state: 'allow' | 'deny' | 'pending' | 'expired' }>(
          'GET',
          `/bridge/permissions/${id}?wait=${POLL_SECONDS}`,
          undefined,
          extra.signal,
        );
        if (state === 'allow') return decide({ behavior: 'allow' });
        if (state === 'deny') return decide({ behavior: 'deny', message: 'The owner denied this by phone. Choose another approach, or ask with ask_owner.' });
        if (state === 'expired') break;
      }
      return decide({ behavior: 'deny', message: 'The owner did not answer in time. Leave this step and say in your final report that it needs approval.' });
    } catch (err) {
      if (id !== null && extra.signal.aborted) await core('DELETE', `/bridge/permissions/${id}`).catch(() => {});
      const why = err instanceof CoreDown ? 'Hamagara is not running, so nobody could approve this.' : `Approval failed: ${(err as Error).message}`;
      return decide({ behavior: 'deny', message: why });
    } finally {
      stop();
    }
  },
);

// ----- The channel: tasks by phone, into this terminal session -----

type Channel = { notification(n: { method: string; params: { content: string; meta?: Record<string, string> } }): Promise<void> };

/** Wait for tasks you give by phone for this folder and hand each one to Claude in this session. */
async function listenForTasks(): Promise<void> {
  const channel = server.server as unknown as Channel;
  let backoff = 5_000;
  for (;;) {
    try {
      const tasks = await core<{ id: number; task: string }[]>('GET', `/bridge/tasks?project=${encodeURIComponent(PROJECT)}&wait=${POLL_SECONDS}`);
      backoff = 5_000;
      for (const t of tasks) {
        await channel.notification({
          method: 'notifications/claude/channel',
          params: { content: `New task from the owner, by phone: ${t.task}`, meta: { task_id: String(t.id) } },
        });
      }
    } catch {
      // Core is down or restarting: try again soon.
      await new Promise((resolve) => setTimeout(resolve, backoff));
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
}

// When Claude Code closes, stop too (the task poll would otherwise keep this process alive).
server.server.onclose = () => process.exit(0);
process.stdin.on('end', () => process.exit(0));

await server.connect(new StdioServerTransport());
if (CHANNEL) void listenForTasks();
