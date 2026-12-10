import type { DB } from './db.ts';

export type Importance = 'normal' | 'important';
export type ItemStatus = 'planned' | 'done' | 'dropped' | 'moved';

export interface ScheduleItem {
  id: number;
  title: string;
  startAt: number;
  endAt: number | null;
  importance: Importance;
  recurrenceRule: string | null;
  status: ItemStatus;
  createdAt: number;
}

interface Row {
  id: number;
  title: string;
  start_at: number;
  end_at: number | null;
  importance: Importance;
  recurrence_rule: string | null;
  status: ItemStatus;
  created_at: number;
}

function fromRow(row: Row): ScheduleItem {
  return {
    id: row.id,
    title: row.title,
    startAt: row.start_at,
    endAt: row.end_at,
    importance: row.importance,
    recurrenceRule: row.recurrence_rule,
    status: row.status,
    createdAt: row.created_at,
  };
}

export function addItem(
  db: DB,
  item: { title: string; startAt: number; endAt?: number | null; importance?: Importance; recurrenceRule?: string | null },
  now: number,
): ScheduleItem {
  const info = db
    .prepare(
      'INSERT INTO schedule_items (title, start_at, end_at, importance, recurrence_rule, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(item.title, item.startAt, item.endAt ?? null, item.importance ?? 'normal', item.recurrenceRule ?? null, now);
  return getItem(db, Number(info.lastInsertRowid))!;
}

export function getItem(db: DB, id: number): ScheduleItem | null {
  const row = db.prepare('SELECT * FROM schedule_items WHERE id = ?').get(id) as Row | undefined;
  return row ? fromRow(row) : null;
}

export function itemsBetween(db: DB, from: number, to: number, status?: ItemStatus): ScheduleItem[] {
  const rows = status
    ? db.prepare('SELECT * FROM schedule_items WHERE start_at >= ? AND start_at < ? AND status = ? ORDER BY start_at').all(from, to, status)
    : db.prepare('SELECT * FROM schedule_items WHERE start_at >= ? AND start_at < ? ORDER BY start_at').all(from, to);
  return (rows as Row[]).map(fromRow);
}

export function setStatus(db: DB, id: number, status: ItemStatus): boolean {
  return db.prepare('UPDATE schedule_items SET status = ? WHERE id = ?').run(status, id).changes > 0;
}
