import { morningBrief } from '../brief.ts';
import type { AppContext } from '../context.ts';
import type { Job, JobDefinition, JobResult } from '../scheduler.ts';
import { nextAt, type Repeat, shortDateTime, spokenTime } from '../time.ts';
import { callOwner, choose, why } from './talk.ts';

export interface AlarmPayload {
  time: string;
  repeat: Repeat;
  label?: string;
  snoozes?: number;
}

export const MAX_SNOOZES = 6;

type Outcome = 'awake' | 'snooze' | 'no_answer' | 'silent';

/**
 * Wake-up call. It only counts once you tap "I'm awake" or say so: a call picked
 * up by accident, or answered half asleep, would otherwise silence the alarm.
 */
async function run(job: Job, ctx: AppContext): Promise<JobResult> {
  const p = job.payload as unknown as AlarmPayload;
  const s = ctx.settings.get();
  const now = new Date(ctx.now());
  const snoozes = p.snoozes ?? 0;
  const canSnooze = snoozes < MAX_SNOOZES;
  const name = p.label ? `Alarm "${p.label}"` : 'Alarm';

  let outcome = 'silent' as Outcome; // `as`: set inside the call, so don't let TypeScript narrow it
  const call = await callOwner(ctx, { title: p.label ? `Alarm: ${p.label}` : 'Wake up', purpose: 'alarm', ringSeconds: s.alarm.ringSeconds }, async (c) => {
    const question =
      `Good morning. It is ${spokenTime(now)}.${p.label ? ` ${p.label}.` : ''} Are you awake?` +
      (canSnooze ? ` Say "I'm awake", or "snooze" for ${s.alarm.snoozeMinutes} more minutes.` : ` Say "I'm awake".`);
    const choices = [{ key: '1', label: "I'm awake" }, ...(canSnooze ? [{ key: '9', label: 'Snooze' }] : [])];
    const answer = await choose(ctx, c, question, choices, { timeoutMs: 10_000 });
    if (answer.kind !== 'choice') {
      await c.say('I did not hear you, so I will call again soon.');
      return;
    }
    if (answer.key === '9') {
      outcome = 'snooze';
      await c.say(`Okay. I will call again in ${s.alarm.snoozeMinutes} minutes.`);
      return;
    }
    outcome = 'awake';
    await c.say(morningBrief(ctx, now));
    await c.say('Have a good day. Goodbye.');
  });
  if (!call.answered) outcome = 'no_answer';

  const attempt = `call ${job.attempts} of ${job.maxAttempts}`;
  const payload = { jobId: job.id, outcome };

  if (outcome === 'awake') {
    ctx.timeline.add('call', `${name}: you answered (${attempt})`, { payload });
    scheduleNext(ctx, job);
    return { state: 'done' };
  }

  if (outcome === 'snooze') {
    ctx.timeline.add('call', `${name}: snoozed ${s.alarm.snoozeMinutes} minutes (${snoozes + 1} of ${MAX_SNOOZES})`, { payload });
    return {
      state: 'retry',
      runAt: ctx.now() + s.alarm.snoozeMinutes * 60_000,
      resetAttempts: true,
      payload: { ...p, snoozes: snoozes + 1 },
    };
  }

  const reason = call.answered ? 'picked up but did not say you were awake' : `no answer: ${why(call)}`;
  ctx.timeline.add('call', `${name}: ${reason}, ${attempt}`, { payload });
  if (job.attempts < job.maxAttempts) {
    return { state: 'retry', runAt: ctx.now() + s.alarm.retryMinutes * 60_000, error: reason };
  }
  await ctx.transport.notify({ title: 'Missed alarm', body: `${name} called ${job.attempts} times with no answer.`, priority: 'high' });
  scheduleNext(ctx, job);
  return { state: 'failed', error: `not answered after ${job.attempts} calls` };
}

/** For a repeating alarm, book the next one. */
export function scheduleNext(ctx: AppContext, job: Job): void {
  const p = job.payload as unknown as AlarmPayload;
  if (p.repeat === 'once' || ctx.scheduler.isCancelled(job.id)) return;
  const next = nextAt(p.time, new Date(ctx.now()), p.repeat);
  ctx.scheduler.add('alarm', next.getTime(), {
    maxAttempts: job.maxAttempts,
    payload: { time: p.time, repeat: p.repeat, ...(p.label ? { label: p.label } : {}) },
  });
  ctx.timeline.add('system', `Next alarm: ${shortDateTime(next)}`, { payload: { previousJobId: job.id } });
}

export const alarm: JobDefinition = { run, onMissed: (job, ctx) => scheduleNext(ctx, job) };
