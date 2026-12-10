import type { AppContext } from './context.ts';
import type { DB } from './db.ts';
import { log } from './log.ts';
import { inQuietHours, quietHoursEnd, shortDateTime } from './time.ts';

export type JobKind = 'alarm' | 'reminder' | 'test_call' | 'ask_call' | 'permission_call' | 'done_call';
export type JobState = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
  id: number;
  kind: JobKind;
  runAt: number;
  attempts: number;
  maxAttempts: number;
  state: JobState;
  refId: number | null;
  payload: Record<string, unknown>;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export type JobResult =
  | { state: 'done' }
  | { state: 'failed'; error: string }
  | { state: 'retry'; runAt: number; error?: string; resetAttempts?: boolean; payload?: Record<string, unknown> };

export interface JobDefinition {
  run: (job: Job, ctx: AppContext) => Promise<JobResult>;
  /** Called instead of run() when the job is too old to be useful (the host was off). */
  onMissed?: (job: Job, ctx: AppContext) => void;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Past this lateness a job is reported as missed instead of run. */
const STALE_AFTER: Partial<Record<JobKind, number>> = {
  alarm: 90 * MINUTE,
  reminder: 6 * HOUR,
  test_call: 10 * MINUTE,
  // A permission request is only held open for an hour; after that Claude has moved on.
  permission_call: HOUR,
  done_call: 12 * HOUR,
};

/**
 * Kinds that wait for the end of quiet hours unless marked urgent. Claude's
 * questions wait too: a notification still reaches the app straight away.
 */
const QUIET_KINDS = new Set<JobKind>(['reminder', 'ask_call', 'permission_call', 'done_call']);

interface Row {
  id: number;
  kind: JobKind;
  run_at: number;
  attempts: number;
  max_attempts: number;
  state: JobState;
  ref_id: number | null;
  payload: string;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

function fromRow(row: Row): Job {
  return {
    id: row.id,
    kind: row.kind,
    runAt: row.run_at,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    state: row.state,
    refId: row.ref_id,
    payload: JSON.parse(row.payload) as Record<string, unknown>,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * A persistent job table. Jobs survive restarts; due jobs run one at a time,
 * because you can only be on one call. Alarms go first, then Claude's blocked
 * permission requests.
 */
export class Scheduler {
  #db: DB;
  #defs = new Map<JobKind, JobDefinition>();
  #ctx: AppContext | null = null;
  #timer: NodeJS.Timeout | null = null;
  #draining: Promise<number> | null = null;

  constructor(db: DB) {
    this.#db = db;
  }

  attach(ctx: AppContext): void {
    this.#ctx = ctx;
  }

  define(kind: JobKind, def: JobDefinition): void {
    this.#defs.set(kind, def);
  }

  #now(): number {
    return this.#ctx?.now() ?? Date.now();
  }

  add(kind: JobKind, runAt: number, opts: { maxAttempts?: number; payload?: Record<string, unknown>; refId?: number } = {}): Job {
    const now = this.#now();
    const info = this.#db
      .prepare(
        'INSERT INTO jobs (kind, run_at, max_attempts, ref_id, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(kind, Math.round(runAt), opts.maxAttempts ?? 1, opts.refId ?? null, JSON.stringify(opts.payload ?? {}), now, now);
    return this.get(Number(info.lastInsertRowid))!;
  }

  get(id: number): Job | null {
    const row = this.#db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  list(opts: { kind?: JobKind; state?: JobState; limit?: number } = {}): Job[] {
    const where: string[] = [];
    const args: string[] = [];
    if (opts.kind) {
      where.push('kind = ?');
      args.push(opts.kind);
    }
    if (opts.state) {
      where.push('state = ?');
      args.push(opts.state);
    }
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    const sql = `SELECT * FROM jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY run_at LIMIT ${limit}`;
    return (this.#db.prepare(sql).all(...args) as Row[]).map(fromRow);
  }

  cancel(id: number): boolean {
    const info = this.#db
      .prepare("UPDATE jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state IN ('pending', 'running')")
      .run(this.#now(), id);
    return info.changes > 0;
  }

  isCancelled(id: number): boolean {
    return this.get(id)?.state === 'cancelled';
  }

  start(tickMs = 2000): void {
    // A job still marked running means Core stopped in the middle of it: run it again.
    this.#db.prepare("UPDATE jobs SET state = 'pending' WHERE state = 'running'").run();
    this.#timer = setInterval(() => void this.runDue(), tickMs);
    void this.runDue();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Run everything that is due now. Safe to call at any time; overlapping calls share one run. */
  runDue(): Promise<number> {
    if (!this.#draining) {
      this.#draining = this.#drain().finally(() => {
        this.#draining = null;
      });
    }
    return this.#draining;
  }

  async #drain(): Promise<number> {
    const ctx = this.#ctx;
    if (!ctx) throw new Error('Scheduler.attach(ctx) must be called first');
    const next = this.#db.prepare(
      `SELECT * FROM jobs WHERE state = 'pending' AND run_at <= ?
       ORDER BY CASE kind WHEN 'alarm' THEN 0 WHEN 'test_call' THEN 1 WHEN 'permission_call' THEN 2 WHEN 'ask_call' THEN 3 ELSE 4 END, run_at
       LIMIT 1`,
    );
    let ran = 0;
    for (;;) {
      const row = next.get(ctx.now()) as Row | undefined;
      if (!row) return ran;
      ran++;
      try {
        await this.#run(fromRow(row), ctx);
      } catch (err) {
        // Only reached if the database itself fails; stop this round rather than spin.
        log.error('scheduler', `Job ${row.id} could not be processed`, err);
        return ran;
      }
    }
  }

  async #run(job: Job, ctx: AppContext): Promise<void> {
    const now = ctx.now();
    const def = this.#defs.get(job.kind);

    const staleAfter = STALE_AFTER[job.kind];
    if (staleAfter !== undefined && now - job.runAt > staleAfter) {
      const due = shortDateTime(new Date(job.runAt));
      this.#finish(job.id, 'pending', 'failed', `missed: was due ${due} while Hamagara was offline`, now);
      log.warn('scheduler', `Missed ${job.kind} #${job.id} due ${due}`);
      ctx.timeline.add('system', `Missed ${job.kind.replace('_', ' ')} due ${due}: Hamagara was offline`, {
        payload: { jobId: job.id },
      });
      void ctx.transport.notify({
        title: `Missed ${job.kind.replace('_', ' ')}`,
        body: `It was due ${due} while Hamagara was offline.`,
        priority: 'high',
      });
      def?.onMissed?.(job, ctx);
      return;
    }

    if (QUIET_KINDS.has(job.kind) && job.payload.urgent !== true) {
      const quiet = ctx.settings.get().quietHours;
      if (quiet && inQuietHours(quiet, new Date(now))) {
        const until = quietHoursEnd(quiet, new Date(now)).getTime();
        this.#db.prepare("UPDATE jobs SET run_at = ?, updated_at = ? WHERE id = ? AND state = 'pending'").run(until, now, job.id);
        log.info('scheduler', `${job.kind} #${job.id} waits for the end of quiet hours (${shortDateTime(new Date(until))})`);
        return;
      }
    }

    const claimed = this.#db
      .prepare("UPDATE jobs SET state = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND state = 'pending'")
      .run(now, job.id);
    if (claimed.changes === 0) return;
    const running: Job = { ...job, attempts: job.attempts + 1, state: 'running' };

    let result: JobResult;
    if (!def) {
      result = { state: 'failed', error: `no handler for job kind "${job.kind}"` };
    } else {
      try {
        result = await def.run(running, ctx);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        log.error('scheduler', `${job.kind} #${job.id} hit an error`, err);
        ctx.timeline.add('system', `${job.kind.replace('_', ' ')} hit an error: ${error}`, { payload: { jobId: job.id } });
        result =
          running.attempts < running.maxAttempts
            ? { state: 'retry', runAt: ctx.now() + MINUTE, error }
            : { state: 'failed', error };
      }
    }
    this.#apply(running, result, ctx.now());
  }

  #apply(job: Job, result: JobResult, now: number): void {
    if (result.state === 'retry') {
      // Never reschedule into the past: that would spin the drain loop.
      const runAt = Math.max(result.runAt, now + 1000);
      this.#db
        .prepare(
          `UPDATE jobs SET state = 'pending', run_at = ?, attempts = CASE WHEN ? = 1 THEN 0 ELSE attempts END,
             payload = COALESCE(?, payload), last_error = ?, updated_at = ?
           WHERE id = ? AND state = 'running'`,
        )
        .run(
          runAt,
          result.resetAttempts ? 1 : 0,
          result.payload === undefined ? null : JSON.stringify(result.payload),
          result.error ?? null,
          now,
          job.id,
        );
      return;
    }
    this.#finish(job.id, 'running', result.state, result.state === 'failed' ? result.error : null, now);
  }

  /** Only moves the job if it is still in `from`: a job cancelled mid-call stays cancelled. */
  #finish(id: number, from: JobState, to: JobState, error: string | null, now: number): void {
    this.#db
      .prepare('UPDATE jobs SET state = ?, last_error = ?, updated_at = ? WHERE id = ? AND state = ?')
      .run(to, error, now, id, from);
  }
}
