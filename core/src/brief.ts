import type { AppContext } from './context.ts';
import { itemsBetween } from './schedule.ts';
import { endOfDay, spokenTime, startOfDay } from './time.ts';

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * The spoken morning brief: today's plan, reminders, and Claude work finished overnight.
 * A plain template for now; phase 2 hands this to the Brain to write it more naturally.
 */
export function morningBrief(ctx: AppContext, now: Date): string {
  const from = startOfDay(now).getTime();
  const to = endOfDay(now).getTime();
  const parts: string[] = [];

  const items = itemsBetween(ctx.db, from, to, 'planned');
  if (items.length === 0) {
    parts.push('Nothing is planned for today yet.');
  } else {
    parts.push(`You have ${plural(items.length, 'thing')} planned today.`);
    for (const item of items.slice(0, 6)) {
      const flag = item.importance === 'important' ? ', marked important' : '';
      parts.push(`At ${spokenTime(new Date(item.startAt))}, ${item.title}${flag}.`);
    }
    if (items.length > 6) parts.push(`And ${items.length - 6} more in the app.`);
  }

  const reminders = ctx.scheduler
    .list({ kind: 'reminder', state: 'pending', limit: 500 })
    .filter((job) => job.runAt >= from && job.runAt < to).length;
  if (reminders > 0) parts.push(`You have ${plural(reminders, 'reminder')} set for today.`);

  const lastEvening = new Date(from);
  lastEvening.setHours(-4); // 20:00 yesterday
  const claudeDone = ctx.timeline.count('claude_result', lastEvening.getTime());
  if (claudeDone > 0) parts.push(`Overnight, Claude finished ${plural(claudeDone, 'task')}. The reports are in the app.`);

  return parts.join(' ');
}

/** The last few things on the timeline, read out on an owner call. */
export function latestUpdates(ctx: AppContext, count = 3): string {
  const events = ctx.timeline.list({ limit: count });
  if (events.length === 0) return 'There are no updates yet.';
  return `Here are the latest updates. ${events.map((e) => `${e.summary}.`).join(' ')}`;
}
