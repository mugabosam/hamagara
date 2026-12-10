import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { speakable } from './brain.ts';
import type { AppContext } from './context.ts';
import type { DB } from './db.ts';
import { log } from './log.ts';

// The bridge between Claude Code sessions on this computer and your phone.
//
// Claude Code -> Core:  HTTP hooks (POST /bridge/hook) and the hamagara MCP server
//                       (ask_owner, get_answers, report_progress, notify_done).
// Core -> Claude Code:  answers through get_answers, permission decisions returned
//                       to the waiting PermissionRequest hook, and new tasks started
//                       with the claude CLI in headless mode.

export type Risk = 'low' | 'medium' | 'high';
export type QuestionKind = 'question' | 'permission';
export type QuestionState = 'pending' | 'answered' | 'expired';
export type AnsweredVia = 'voice' | 'keypad' | 'app';

export interface Question {
  id: number;
  kind: QuestionKind;
  sessionId: string | null;
  /** The project folder. */
  project: string;
  text: string;
  options: string[];
  risk: Risk;
  state: QuestionState;
  answer: string | null;
  answeredVia: AnsweredVia | null;
  detail: Record<string, unknown> | null;
  createdAt: number;
  answeredAt: number | null;
}

export interface Session {
  id: string;
  projectPath: string;
  startedBy: 'phone' | 'desk';
  status: string;
  lastMessage: string | null;
  lastActivity: number | null;
}

interface QuestionRow {
  id: number;
  kind: QuestionKind;
  session_id: string | null;
  project: string | null;
  text: string;
  options: string | null;
  risk: Risk;
  state: QuestionState;
  answer: string | null;
  answered_via: AnsweredVia | null;
  detail: string | null;
  created_at: number;
  answered_at: number | null;
}

function toQuestion(row: QuestionRow): Question {
  return {
    id: row.id,
    kind: row.kind,
    sessionId: row.session_id,
    project: row.project ?? '',
    text: row.text,
    options: row.options ? (JSON.parse(row.options) as string[]) : [],
    risk: row.risk,
    state: row.state,
    answer: row.answer,
    answeredVia: row.answered_via,
    detail: row.detail ? (JSON.parse(row.detail) as Record<string, unknown>) : null,
    createdAt: row.created_at,
    answeredAt: row.answered_at,
  };
}

/** A folder's last part: "C:\code\BookIt" → "BookIt". */
export function projectName(folder: string): string {
  return folder.split(/[\\/]+/).filter(Boolean).pop() ?? folder;
}

/**
 * One spelling per folder, so the hooks' cwd and the MCP server's folder match:
 * no trailing slash, and on Windows a capital drive letter and backslashes.
 */
export function normalizeDir(dir: string): string {
  let d = dir.trim().replace(/[\\/]+$/, '');
  if (/^[a-zA-Z]:/.test(d)) d = d[0]!.toUpperCase() + d.slice(1).replace(/\//g, '\\');
  return d || dir;
}

// ----- Risk levels (spec 3.1) -----

const HIGH_RISK_COMMANDS: RegExp[] = [
  /\bgit\s+push\b/,
  /\bgit\s+(reset\s+--hard|clean\s+-\w*f|branch\s+-D|filter-branch|filter-repo)\b/,
  /\b(rm|rmdir)\s+(-\w*\s+)*-\w*[rR]/,
  /\bRemove-Item\b.*-Recurse/i,
  /\b(rd|rmdir|del)\s+\/s\b/i,
  /\b(deploy|publish)\b/i,
  /\b(migrate|migration|db:push|db\s+push|alembic\s+upgrade|flyway)\b/i,
  /\b(drop|truncate)\s+(table|database|schema)\b/i,
  /\bterraform\s+(apply|destroy)\b|\bkubectl\s+(apply|delete)\b|\bhelm\s+(install|upgrade|uninstall|delete)\b/,
  /\b(curl|wget|iwr|Invoke-WebRequest)\b.*\|\s*(sh|bash|iex|pwsh|powershell)\b/i,
  /\bsudo\b|\bchmod\s+-R\b|\bchown\s+-R\b/,
  /\bgh\s+(pr\s+merge|release\s+create|repo\s+delete)\b/,
  /--force\b|\s-f\s+origin\b/,
  /\b(shutdown|reboot|format|mkfs)\b/i,
];

function shorten(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 3)}...` : oneLine;
}

/** How risky a tool call is, and how to say what it does. */
export function classify(toolName: string, toolInput: Record<string, unknown>): { risk: Risk; action: string } {
  if (toolName === 'Bash' || toolName === 'PowerShell') {
    const command = String(toolInput.command ?? '');
    const risk: Risk = HIGH_RISK_COMMANDS.some((re) => re.test(command)) ? 'high' : 'medium';
    return { risk, action: `run the command: ${speakable(shorten(command, 160))}` };
  }
  const file = typeof toolInput.file_path === 'string' ? path.basename(toolInput.file_path) : null;
  if (toolName === 'Write') return { risk: 'medium', action: `write the file ${file ?? 'a file'}` };
  if (toolName === 'Edit' || toolName === 'MultiEdit' || toolName === 'NotebookEdit') return { risk: 'medium', action: `edit the file ${file ?? 'a file'}` };
  if (toolName === 'WebFetch' && typeof toolInput.url === 'string') {
    let host = 'a web page';
    try {
      host = new URL(toolInput.url).hostname;
    } catch {}
    return { risk: 'medium', action: `open a page on ${host}` };
  }
  if (toolName.startsWith('mcp__')) return { risk: 'medium', action: `use the tool ${toolName.split('__').slice(1).join(' ')}` };
  return { risk: 'medium', action: `use the tool ${toolName}` };
}

/** Longest a PermissionRequest hook is held open. The installer sets the hook timeout above this. */
export const PERMISSION_HOLD_MS = 55 * 60_000;

/** The MCP tool (in mcp.ts) that headless sessions use for permission prompts. */
export const PERMISSION_TOOL = 'mcp__hamagara__permission_prompt';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DENIED_MESSAGE = 'The owner denied this by phone. Choose another approach, or ask with the ask_owner tool.';

/** A terminal counts as listening for this long after its last poll (it polls again at once). */
const TERMINAL_GRACE_MS = 20_000;
/** A task the terminal hasn't collected by then runs in the background instead. */
export const PICKUP_MS = 30_000;
/** After a task by phone, Claude's calls in that folder go to the phone for this long (or until you type there). */
const PHONE_DRIVEN_MS = 6 * 60 * 60_000;

export interface PermissionInput {
  sessionId: string | null;
  /** The project folder. */
  cwd: string;
  toolName: string;
  toolInput: Record<string, unknown>;
}

type HookPayload = Record<string, unknown> & {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
};

export class Bridge {
  #db: DB;
  #ctx: AppContext | null = null;
  /** Called whenever a question is answered: wakes permission hooks and get_answers long-polls. */
  #listeners = new Set<(q: Question) => void>();
  /** Folders where a phone task just started, to tag the next session there as phone-started. */
  #expectPhone = new Map<string, number>();
  /** Folders with a terminal session listening for phone tasks: polls open now, and when it last polled. */
  #terminals = new Map<string, { open: number; seen: number }>();
  /** Folders where Claude is working on a task you gave by phone, until when. */
  #phoneDriven = new Map<string, number>();
  /** Wakes the terminals' task polls when a task arrives. */
  #taskListeners = new Set<(project: string) => void>();

  constructor(db: DB) {
    this.#db = db;
  }

  attach(ctx: AppContext): void {
    this.#ctx = ctx;
  }

  get #c(): AppContext {
    if (!this.#ctx) throw new Error('Bridge.attach(ctx) must be called first');
    return this.#ctx;
  }

  // ----- Sessions -----

  session(id: string): Session | null {
    const row = this.#db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as
      | { id: string; project_path: string; started_by: 'phone' | 'desk'; status: string; last_message: string | null; last_activity: number | null }
      | undefined;
    return row
      ? { id: row.id, projectPath: row.project_path, startedBy: row.started_by, status: row.status, lastMessage: row.last_message, lastActivity: row.last_activity }
      : null;
  }

  touchSession(id: string, cwd: string, patch: { status?: string; lastMessage?: string; startedBy?: 'phone' | 'desk' } = {}): Session {
    const now = this.#c.now();
    let startedBy = patch.startedBy;
    const expected = this.#expectPhone.get(cwd);
    if (!startedBy && expected !== undefined && expected > now && !this.session(id)) {
      startedBy = 'phone';
      this.#expectPhone.delete(cwd);
    }
    this.#db
      .prepare(
        `INSERT INTO sessions (id, project_path, started_by, status, last_message, last_activity, created_at, updated_at)
         VALUES (@id, @cwd, @startedBy, @status, @lastMessage, @now, @now, @now)
         ON CONFLICT (id) DO UPDATE SET
           status = COALESCE(@statusPatch, status),
           last_message = COALESCE(@lastMessage, last_message),
           started_by = COALESCE(@startedByPatch, started_by),
           last_activity = @now, updated_at = @now`,
      )
      .run({
        id,
        cwd,
        startedBy: startedBy ?? 'desk',
        startedByPatch: startedBy ?? null,
        status: patch.status ?? 'active',
        statusPatch: patch.status ?? null,
        lastMessage: patch.lastMessage ?? null,
        now,
      });
    return this.session(id)!;
  }

  sessions(limit = 20): Session[] {
    const rows = this.#db.prepare('SELECT id FROM sessions ORDER BY updated_at DESC LIMIT ?').all(Math.min(Math.max(limit, 1), 200)) as { id: string }[];
    return rows.map((r) => this.session(r.id)!);
  }

  /** The most recent session in a folder that hasn't ended. */
  latestSession(cwd: string): Session | null {
    const row = this.#db
      .prepare("SELECT id FROM sessions WHERE project_path = ? AND status != 'ended' ORDER BY updated_at DESC LIMIT 1")
      .get(cwd) as { id: string } | undefined;
    return row ? this.session(row.id) : null;
  }

  /** Project name → folder: your configured projects plus every folder Claude has worked in. */
  projects(): Record<string, string> {
    const out: Record<string, string> = {};
    const rows = this.#db
      .prepare('SELECT project_path, MAX(updated_at) AS t FROM sessions GROUP BY project_path ORDER BY t DESC LIMIT 30')
      .all() as { project_path: string }[];
    for (const { project_path } of rows) out[projectName(project_path)] ??= project_path;
    return { ...out, ...this.#c.settings.get().projects };
  }

  // ----- Questions -----

  get(id: number): Question | null {
    const row = this.#db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as QuestionRow | undefined;
    return row ? toQuestion(row) : null;
  }

  pending(kind?: QuestionKind): Question[] {
    const rows = kind
      ? this.#db.prepare("SELECT * FROM questions WHERE state = 'pending' AND kind = ? ORDER BY created_at").all(kind)
      : this.#db.prepare("SELECT * FROM questions WHERE state = 'pending' ORDER BY created_at").all();
    return (rows as QuestionRow[]).map(toQuestion);
  }

  /** ask_owner. At the desk, Claude is told to ask in the chat instead. */
  ask(input: { project: string; text: string; options?: string[]; risk?: Risk; sessionId?: string }):
    | { status: 'at_desk' }
    | { status: 'queued'; id: number } {
    const c = this.#c;
    if (c.settings.get().presence === 'desk' && !this.#phoneDrivenIn(input.project)) return { status: 'at_desk' };

    const q = this.#insert({
      kind: 'question',
      sessionId: input.sessionId ?? null,
      project: input.project,
      text: input.text,
      options: input.options ?? [],
      risk: input.risk ?? 'low',
      detail: null,
    });
    const name = projectName(input.project);
    c.timeline.add('approval', `${name} asked: ${shorten(input.text, 140)}`, { project: name, payload: { questionId: q.id } });
    void c.transport.notify({ title: `${name} has a question`, body: input.text, priority: 'high' });
    // One call covers every question that arrives within the grouping window.
    if (c.scheduler.list({ kind: 'ask_call', state: 'pending' }).length === 0) {
      c.scheduler.add('ask_call', c.now() + c.settings.get().askGroupSeconds * 1000, { maxAttempts: c.settings.get().claude.maxAttempts });
    }
    return { status: 'queued', id: q.id };
  }

  /**
   * Record an answer. For a permission, `answer` is "allow" or "deny"; allowing a
   * high-risk action needs the PIN, and speech alone never allows one.
   */
  answer(id: number, answer: string, via: AnsweredVia, pin?: string): { ok: true } | { ok: false; error: string } {
    const c = this.#c;
    const q = this.get(id);
    if (!q || q.state !== 'pending') return { ok: false, error: 'This question is no longer waiting for an answer' };
    if (q.kind === 'permission') {
      if (answer !== 'allow' && answer !== 'deny') return { ok: false, error: 'Answer "allow" or "deny"' };
      if (answer === 'allow' && q.risk === 'high') {
        if (via === 'voice') return { ok: false, error: 'High-risk actions need your PIN' };
        if (!c.settings.hasPin()) return { ok: false, error: 'Set a PIN first: high-risk actions need it' };
        if (!pin || !c.settings.checkPin(pin)) return { ok: false, error: 'Wrong PIN' };
      }
    }
    const info = this.#db
      .prepare("UPDATE questions SET state = 'answered', answer = ?, answered_via = ?, answered_at = ? WHERE id = ? AND state = 'pending'")
      .run(answer, via, c.now(), id);
    if (info.changes === 0) return { ok: false, error: 'This question is no longer waiting for an answer' };
    const done = this.get(id)!;
    const name = projectName(done.project);
    const what = done.kind === 'permission' ? `${answer === 'allow' ? 'Allowed' : 'Denied'}: ${done.text}` : `Answered "${shorten(answer, 80)}": ${shorten(done.text, 100)}`;
    c.timeline.add('approval', `${name}: ${what} (by ${via === 'app' ? 'app' : `phone, ${via}`})`, {
      project: name,
      payload: { questionId: id, answer, via },
    });
    for (const listener of this.#listeners) listener(done);
    return { ok: true };
  }

  /** get_answers: answers not yet handed to Claude, optionally waiting up to `waitMs` for one. */
  async takeAnswers(project: string, waitMs = 0, signal?: AbortSignal): Promise<Question[]> {
    const select = this.#db.prepare(
      "SELECT * FROM questions WHERE kind = 'question' AND state = 'answered' AND delivered_at IS NULL AND project = ? ORDER BY answered_at",
    );
    let rows = select.all(project) as QuestionRow[];
    if (rows.length === 0 && waitMs > 0) {
      await this.#waitFor((q) => q.kind === 'question' && q.project === project, waitMs, signal);
      rows = select.all(project) as QuestionRow[];
    }
    const mark = this.#db.prepare('UPDATE questions SET delivered_at = ? WHERE id = ?');
    for (const row of rows) mark.run(this.#c.now(), row.id);
    return rows.map(toQuestion);
  }

  // ----- Reports from the MCP tools -----

  /** report_progress: goes on the timeline and, when away, to the phone as a quiet notification. */
  progress(cwd: string, text: string): void {
    const c = this.#c;
    const name = projectName(cwd);
    c.timeline.add('system', `${name}: ${shorten(text, 300)}`, { project: name });
    if (c.settings.get().presence === 'away') void c.transport.notify({ title: name, body: text, priority: 'low' });
  }

  /**
   * notify_done: Claude says it has finished. With hooks installed the Stop hook
   * follows and replaces this (one call, not two); without hooks this is the only signal.
   */
  done(cwd: string, summary: string): void {
    const c = this.#c;
    const existing = this.latestSession(cwd);
    // Without hooks there's no session id to resume, so a follow-up task starts fresh.
    const session = this.touchSession(existing?.id ?? `report-${randomUUID()}`, cwd, { status: 'idle', lastMessage: summary });
    const name = projectName(cwd);
    c.timeline.add('claude_result', `${name}: Claude finished: ${shorten(speakable(summary), 160)}`, { project: name, payload: { sessionId: session.id } });
    this.#scheduleDone(session);
  }

  // ----- Hooks -----

  /** Every Claude Code HTTP hook lands here. Returns the hook's JSON reply. */
  async hook(payload: HookPayload, signal?: AbortSignal): Promise<object> {
    const c = this.#c;
    const event = payload.hook_event_name ?? '';
    const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
    const cwd = typeof payload.cwd === 'string' ? normalizeDir(payload.cwd) : '';
    if (!sessionId || !cwd) return {};

    switch (event) {
      case 'SessionStart':
        this.touchSession(sessionId, cwd, { status: 'active' });
        return {};

      case 'UserPromptSubmit':
        // You're typing to Claude, so you're at the desk: drop any call about this session.
        // (A task arriving from the phone through the channel is not you typing.)
        this.touchSession(sessionId, cwd, { status: 'working' });
        this.#cancelDone(sessionId);
        if (!String(payload.prompt ?? '').includes('<channel')) this.#phoneDriven.delete(cwd);
        return {};

      case 'Stop': {
        if (payload.stop_hook_active === true) return {};
        const message = typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '';
        const session = this.touchSession(sessionId, cwd, { status: 'idle', lastMessage: message });
        const name = projectName(cwd);
        c.timeline.add('claude_result', `${name}: Claude finished: ${shorten(speakable(message), 160) || 'no message'}`, {
          project: name,
          payload: { sessionId },
        });
        this.#scheduleDone(session);
        return {};
      }

      case 'SessionEnd':
        this.touchSession(sessionId, cwd, { status: 'ended' });
        this.#cancelDone(sessionId);
        return {};

      case 'PermissionRequest':
        return this.#permission(sessionId, cwd, payload, signal);

      default:
        this.touchSession(sessionId, cwd);
        return {};
    }
  }

  async #permission(sessionId: string, cwd: string, payload: HookPayload, signal?: AbortSignal): Promise<object> {
    const session = this.touchSession(sessionId, cwd, { status: 'waiting' });
    // Phone-started sessions run headless, where the hamagara permission_prompt tool
    // asks you; this hook runs alongside it, so stepping aside avoids a second call.
    if (session.startedBy === 'phone') return {};
    // At the desk the normal permission prompt is shown in the terminal, unless Claude
    // is working on a task you gave by phone: then nobody is at that terminal.
    if (this.#c.settings.get().presence === 'desk' && !this.#phoneDrivenIn(cwd)) return {};
    const decision = await this.requestPermission(
      { sessionId, cwd, toolName: String(payload.tool_name ?? 'a tool'), toolInput: (payload.tool_input ?? {}) as Record<string, unknown> },
      signal,
    );
    if (decision === null) return {}; // not decided by phone: Claude Code shows its normal prompt
    return {
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: decision === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: DENIED_MESSAGE },
      },
    };
  }

  /**
   * Ask you by phone whether Claude may use a tool, and wait for the answer.
   * Null: not decided in time, or withdrawn (you answered at the terminal).
   */
  async requestPermission(input: PermissionInput, signal?: AbortSignal): Promise<'allow' | 'deny' | null> {
    const q = this.openPermission(input);
    const decision = await this.decision(q.id, PERMISSION_HOLD_MS, signal);
    if (decision === 'allow' || decision === 'deny') return decision;
    this.#expire(q.id, signal?.aborted ? 'answered at the computer instead' : 'not answered in time; left for the terminal');
    return null;
  }

  /** Record a permission request, tell the phone, and start a call. Expires on its own after the hold time. */
  openPermission(input: PermissionInput): Question {
    const c = this.#c;
    const { risk, action } = classify(input.toolName, input.toolInput);
    const name = projectName(input.cwd);
    const q = this.#insert({
      kind: 'permission',
      sessionId: input.sessionId,
      project: input.cwd,
      text: `Claude wants to ${action}`,
      options: ['Allow', 'Deny'],
      risk,
      detail: { toolName: input.toolName, toolInput: JSON.stringify(input.toolInput).slice(0, 2000) },
    });
    log.info('bridge', `${name} asks permission (${risk} risk): ${action}`);
    c.timeline.add('approval', `${name} asks permission (${risk} risk) to ${action}`, { project: name, payload: { questionId: q.id } });
    void c.transport.notify({ title: `${name} needs approval`, body: `Claude wants to ${action}`, priority: 'high' });
    c.scheduler.add('permission_call', c.now(), { maxAttempts: 10, payload: { questionId: q.id } });
    void c.scheduler.runDue();
    setTimeout(() => this.#expire(q.id, 'not answered in time'), PERMISSION_HOLD_MS).unref();
    return q;
  }

  /** Wait up to `waitMs` for a permission's answer. */
  async decision(id: number, waitMs: number, signal?: AbortSignal): Promise<'allow' | 'deny' | 'pending' | 'expired'> {
    const state = () => {
      const q = this.get(id);
      if (!q || q.state === 'expired') return 'expired' as const;
      if (q.state === 'pending') return 'pending' as const;
      return q.answer === 'allow' ? ('allow' as const) : ('deny' as const);
    };
    if (state() === 'pending' && waitMs > 0) await this.#waitFor((q) => q.id === id, waitMs, signal);
    return state();
  }

  /** Withdraw a permission request that is still waiting. */
  withdraw(id: number, why: string): boolean {
    return this.#expire(id, why);
  }

  #expire(id: number, why: string): boolean {
    const changed = this.#db.prepare("UPDATE questions SET state = 'expired' WHERE id = ? AND state = 'pending'").run(id).changes > 0;
    if (changed) {
      const q = this.get(id)!;
      const name = projectName(q.project);
      this.#c.timeline.add('approval', `${name}: permission ${why}`, { project: name, payload: { questionId: id } });
      for (const listener of this.#listeners) listener(q); // wake anyone waiting on it
    }
    return changed;
  }

  // ----- Tasks by phone -----

  /** True while a Claude Code session in `cwd` is listening for phone tasks (the hamagara channel). */
  terminalListening(cwd: string): boolean {
    const t = this.#terminals.get(normalizeDir(cwd));
    return !!t && (t.open > 0 || this.#c.now() - t.seen < TERMINAL_GRACE_MS);
  }

  /** Names of the projects with a terminal listening for phone tasks. */
  listeningProjects(): string[] {
    return Object.entries(this.projects())
      .filter(([, dir]) => this.terminalListening(dir))
      .map(([name]) => name);
  }

  /**
   * A task you gave by phone. It goes to the Claude Code session open in that folder when
   * one is listening, so Claude carries on there, in your terminal. Otherwise Claude runs
   * it in the background (continuing `sessionId` when given).
   */
  sendTask(input: { cwd: string; task: string; sessionId?: string }): 'terminal' | 'background' {
    const c = this.#c;
    const cwd = normalizeDir(input.cwd);
    const name = projectName(cwd);
    const inBackground = () => this.startTask({ cwd: input.cwd, task: input.task, ...(input.sessionId ? { resumeSessionId: input.sessionId } : {}) });
    if (!this.terminalListening(cwd)) {
      inBackground();
      return 'background';
    }
    const info = this.#db
      .prepare('INSERT INTO terminal_tasks (project, session_id, task, created_at) VALUES (?, ?, ?, ?)')
      .run(cwd, input.sessionId ?? null, input.task, c.now());
    const id = Number(info.lastInsertRowid);
    this.#phoneDriven.set(cwd, c.now() + PHONE_DRIVEN_MS);
    c.timeline.add('system', `${name}: task sent to your terminal: ${shorten(input.task, 160)}`, { project: name });
    for (const wake of this.#taskListeners) wake(cwd);
    // The terminal closed before it collected the task: run it in the background instead.
    setTimeout(() => {
      const moved = this.#db.prepare("UPDATE terminal_tasks SET state = 'moved' WHERE id = ? AND state = 'queued'").run(id).changes;
      if (moved === 0) return;
      c.timeline.add('system', `${name}: the terminal did not pick up the task, so Claude runs it in the background`, { project: name });
      inBackground();
    }, PICKUP_MS).unref();
    return 'terminal';
  }

  /** The hamagara channel collects its folder's tasks here, waiting up to `waitMs` for one. */
  async takeTasks(project: string, waitMs = 0, signal?: AbortSignal): Promise<{ id: number; task: string }[]> {
    const c = this.#c;
    const terminal = this.#terminals.get(project) ?? { open: 0, seen: 0 };
    this.#terminals.set(project, terminal);
    terminal.open++;
    terminal.seen = c.now();
    try {
      const select = this.#db.prepare("SELECT id, task FROM terminal_tasks WHERE project = ? AND state = 'queued' ORDER BY id");
      let rows = select.all(project) as { id: number; task: string }[];
      if (rows.length === 0 && waitMs > 0) {
        await this.#waitForTask(project, waitMs, signal);
        rows = select.all(project) as { id: number; task: string }[];
      }
      if (signal?.aborted) return [];
      const mark = this.#db.prepare("UPDATE terminal_tasks SET state = 'delivered', delivered_at = ? WHERE id = ? AND state = 'queued'");
      return rows.filter((r) => mark.run(c.now(), r.id).changes === 1);
    } finally {
      terminal.open--;
      terminal.seen = c.now();
    }
  }

  /** Start Claude headless in `cwd`. With `resumeSessionId`, continue that conversation in a fork. */
  startTask(input: { cwd: string; task: string; resumeSessionId?: string }): void {
    const c = this.#c;
    const name = projectName(input.cwd);
    // Headless Claude can't show a permission prompt: it asks the hamagara MCP server's
    // permission tool instead, which rings your phone.
    const args = ['-p', input.task, '--output-format', 'json', '--permission-prompt-tool', PERMISSION_TOOL];
    if (input.resumeSessionId && UUID.test(input.resumeSessionId)) {
      // Fork so a terminal still open on the original session isn't disturbed.
      args.push('--resume', input.resumeSessionId, '--fork-session');
      this.#expectPhone.set(normalizeDir(input.cwd), c.now() + 120_000);
    } else {
      const id = randomUUID();
      args.push('--session-id', id);
      this.touchSession(id, normalizeDir(input.cwd), { status: 'working', startedBy: 'phone' });
    }
    c.timeline.add('system', `${name}: Claude started by phone: ${shorten(input.task, 160)}`, { project: name });
    log.info('bridge', `Starting Claude in ${input.cwd}`);

    let stdout = '';
    let stderr = '';
    const child = spawn(c.config.claudeBin, args, {
      cwd: input.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: c.config.claudeEnv,
    });
    child.stdout.on('data', (d: Buffer) => {
      stdout = (stdout + d.toString()).slice(-1_000_000);
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    child.on('error', (err) => {
      c.timeline.add('system', `Could not start Claude in ${name}: ${err.message}`, { project: name });
      void c.transport.notify({ title: 'Could not start Claude', body: err.message, priority: 'high' });
    });
    child.on('close', (code) => {
      let result: { session_id?: string; result?: string; is_error?: boolean; total_cost_usd?: number } = {};
      try {
        result = JSON.parse(stdout) as typeof result;
      } catch {}
      if (code !== 0 || result.is_error) {
        const why = shorten(result.result ?? stderr ?? `exit code ${code}`, 300);
        c.timeline.add('system', `${name}: Claude stopped with an error: ${why}`, { project: name });
        void c.transport.notify({ title: `${name}: Claude stopped`, body: why, priority: 'high' });
      }
      // If hooks aren't installed, no Stop event arrives: report from the CLI's own output.
      if (result.session_id && result.result) {
        const session = this.session(result.session_id);
        if (!session) {
          const created = this.touchSession(result.session_id, normalizeDir(input.cwd), { status: 'idle', lastMessage: result.result, startedBy: 'phone' });
          this.#scheduleDone(created);
        }
      }
    });
  }

  /** After a restart no hook is waiting any more: those permission requests went back to the terminal. */
  recover(): number {
    // A task still waiting for a terminal was sent before the restart; don't deliver it late.
    this.#db.prepare("UPDATE terminal_tasks SET state = 'expired' WHERE state = 'queued'").run();
    return this.#db.prepare("UPDATE questions SET state = 'expired' WHERE kind = 'permission' AND state = 'pending'").run().changes;
  }

  // ----- Internals -----

  /** Claude in `cwd` is working for you by phone: a phone-started session, or a task you sent its terminal. */
  #phoneDrivenIn(cwd: string): boolean {
    const until = this.#phoneDriven.get(cwd);
    return (until !== undefined && until > this.#c.now()) || this.#phoneSessionIn(cwd);
  }

  #phoneSessionIn(cwd: string): boolean {
    const row = this.#db
      .prepare("SELECT started_by FROM sessions WHERE project_path = ? AND status != 'ended' ORDER BY last_activity DESC LIMIT 1")
      .get(cwd) as { started_by: string } | undefined;
    return row?.started_by === 'phone';
  }

  #scheduleDone(session: Session): void {
    const c = this.#c;
    this.#cancelDone(session.id);
    const s = c.settings.get();
    const away = s.presence === 'away' || session.startedBy === 'phone' || this.#phoneDrivenIn(session.projectPath);
    // Away: call soon (the pause lets a burst of events settle).
    // At the desk: call only if you haven't replied to Claude within the grace time,
    // which usually means you walked off without switching to away.
    // deskGraceMinutes = 0 turns that call into a notification.
    const delay = away ? 20_000 : s.deskGraceMinutes * 60_000;
    const mode = away || s.deskGraceMinutes > 0 ? 'call' : 'notify';
    c.scheduler.add('done_call', c.now() + (mode === 'notify' ? 60_000 : delay), {
      maxAttempts: mode === 'call' ? 2 : 1,
      payload: { sessionId: session.id, mode },
    });
  }

  #cancelDone(sessionId: string): void {
    for (const job of this.#c.scheduler.list({ kind: 'done_call', state: 'pending' })) {
      if (job.payload.sessionId === sessionId) this.#c.scheduler.cancel(job.id);
    }
  }

  #insert(q: { kind: QuestionKind; sessionId: string | null; project: string; text: string; options: string[]; risk: Risk; detail: object | null }): Question {
    const info = this.#db
      .prepare('INSERT INTO questions (kind, session_id, project, text, options, risk, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(q.kind, q.sessionId, q.project, q.text, JSON.stringify(q.options), q.risk, q.detail ? JSON.stringify(q.detail) : null, this.#c.now());
    return this.get(Number(info.lastInsertRowid))!;
  }

  /** Wait until a task arrives for `project`. False on timeout or abort. */
  #waitForTask(project: string, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const finish = (value: boolean) => {
        clearTimeout(timer);
        this.#taskListeners.delete(listener);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const listener = (p: string) => {
        if (p === project) finish(true);
      };
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.#taskListeners.add(listener);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Wait until a question matching `match` is answered. False on timeout or abort. */
  #waitFor(match: (q: Question) => boolean, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const finish = (value: boolean) => {
        clearTimeout(timer);
        this.#listeners.delete(listener);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const listener = (q: Question) => {
        if (match(q)) finish(true);
      };
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.#listeners.add(listener);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
