// Time helpers. All of them use the process time zone (TZ, set in config.ts).

export type Repeat = 'once' | 'daily' | 'weekdays';

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function parseHHMM(value: string): { h: number; m: number } | null {
  const match = HHMM.exec(value.trim());
  return match ? { h: Number(match[1]), m: Number(match[2]) } : null;
}

/** The next moment strictly after `after` when the clock shows `hhmm`. */
export function nextAt(hhmm: string, after: Date, repeat: Repeat = 'once'): Date {
  const t = parseHHMM(hhmm);
  if (!t) throw new Error(`Bad time "${hhmm}", expected HH:MM`);
  const d = new Date(after);
  d.setHours(t.h, t.m, 0, 0);
  if (d.getTime() <= after.getTime()) d.setDate(d.getDate() + 1);
  if (repeat === 'weekdays') {
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  }
  return d;
}

/** Accepts "HH:MM" (next time the clock shows it) or any date-time string Date understands. */
export function parseWhen(input: string, now: Date): Date | null {
  if (parseHHMM(input)) return nextAt(input, now);
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

function minuteOfDay(hhmm: string): number | null {
  const t = parseHHMM(hhmm);
  return t ? t.h * 60 + t.m : null;
}

/** Quiet hours look like "22:00-06:00" and may wrap past midnight. */
export function inQuietHours(range: string | null, at: Date): boolean {
  if (!range) return false;
  const [a = '', b = ''] = range.split('-');
  const start = minuteOfDay(a);
  const end = minuteOfDay(b);
  if (start === null || end === null || start === end) return false;
  const now = at.getHours() * 60 + at.getMinutes();
  return start < end ? now >= start && now < end : now >= start || now < end;
}

export function quietHoursEnd(range: string, at: Date): Date {
  return nextAt(range.split('-')[1] ?? '', at);
}

export function startOfDay(d: Date): Date {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
}

export function endOfDay(d: Date): Date {
  const out = startOfDay(d);
  out.setDate(out.getDate() + 1);
  return out;
}

/** "6:30 in the morning": reads naturally through text-to-speech. */
export function spokenTime(d: Date): string {
  const h24 = d.getHours();
  const m = d.getMinutes();
  if (m === 0 && h24 === 0) return 'midnight';
  if (m === 0 && h24 === 12) return 'noon';
  const h = h24 % 12 || 12;
  const part = h24 < 12 ? 'in the morning' : h24 < 17 ? 'in the afternoon' : 'in the evening';
  return `${h}${m ? `:${String(m).padStart(2, '0')}` : ''} ${part}`;
}

/** Short local date-time for logs and the timeline, e.g. "Tue 8 Dec, 06:30". */
export function shortDateTime(d: Date): string {
  return d.toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
