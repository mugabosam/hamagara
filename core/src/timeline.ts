import type { DB } from './db.ts';

export type EventType = 'call' | 'note' | 'reminder' | 'approval' | 'claude_result' | 'system';

export interface TimelineEvent {
  id: number;
  type: EventType;
  project: string | null;
  createdAt: number;
  summary: string;
  payload: unknown;
  audioPath: string | null;
}

interface Row {
  id: number;
  type: EventType;
  project: string | null;
  created_at: number;
  summary: string;
  payload: string | null;
  audio_path: string | null;
}

function fromRow(row: Row): TimelineEvent {
  return {
    id: row.id,
    type: row.type,
    project: row.project,
    createdAt: row.created_at,
    summary: row.summary,
    payload: row.payload ? JSON.parse(row.payload) : null,
    audioPath: row.audio_path,
  };
}

/** One timeline for every call, note, approval, reminder and Claude result. */
export class Timeline {
  #db: DB;
  #now: () => number;

  constructor(db: DB, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  add(type: EventType, summary: string, opts: { project?: string; payload?: unknown; audioPath?: string } = {}): number {
    const info = this.#db
      .prepare('INSERT INTO events (type, project, created_at, summary, payload, audio_path) VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        type,
        opts.project ?? null,
        this.#now(),
        summary,
        opts.payload === undefined ? null : JSON.stringify(opts.payload),
        opts.audioPath ?? null,
      );
    return Number(info.lastInsertRowid);
  }

  list(opts: { q?: string; type?: string; since?: number; limit?: number } = {}): TimelineEvent[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.q) {
      where.push('(summary LIKE ? OR payload LIKE ?)');
      args.push(`%${opts.q}%`, `%${opts.q}%`);
    }
    if (opts.type) {
      where.push('type = ?');
      args.push(opts.type);
    }
    if (opts.since !== undefined) {
      where.push('created_at >= ?');
      args.push(opts.since);
    }
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
    const sql = `SELECT * FROM events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
    return (this.#db.prepare(sql).all(...args) as Row[]).map(fromRow);
  }

  count(type: EventType, since: number): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS n FROM events WHERE type = ? AND created_at >= ?').get(type, since) as { n: number };
    return row.n;
  }
}
