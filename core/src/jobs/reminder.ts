import type { AppContext } from '../context.ts';
import type { Job, JobDefinition, JobResult } from '../scheduler.ts';
import { callOwner, choose, why } from './talk.ts';

export interface ReminderPayload {
  text: string;
  /** Important: call as well as notify, and keep calling until you confirm. */
  call?: boolean;
  /** Ignore quiet hours. */
  urgent?: boolean;
}

const AGAIN_MINUTES = 10;

/** A notification first; a call when the reminder is marked important or the notification can't be delivered. */
async function run(job: Job, ctx: AppContext): Promise<JobResult> {
  const p = job.payload as unknown as ReminderPayload;
  const s = ctx.settings.get();

  const notified = job.attempts === 1 && (await ctx.transport.notify({ title: 'Reminder', body: p.text, priority: p.call ? 'high' : 'normal' }));
  if (!p.call && notified) {
    ctx.timeline.add('reminder', `Reminder sent to the app: ${p.text}`, { payload: { jobId: job.id } });
    return { state: 'done' };
  }

  let key = null as string | null; // set inside the call
  const call = await callOwner(ctx, { title: `Reminder: ${p.text}`, purpose: 'reminder', ringSeconds: s.reminder.ringSeconds }, async (c) => {
    const answer = await choose(ctx, c, `Reminder: ${p.text}. Got it?`, [
      { key: '1', label: 'Got it' },
      { key: '2', label: `Remind me in ${AGAIN_MINUTES} minutes` },
    ], { tries: 2 });
    if (answer.kind !== 'choice') return;
    key = answer.key;
    await c.say(key === '1' ? 'Okay. Goodbye.' : `Okay. I will remind you in ${AGAIN_MINUTES} minutes.`);
  });

  if (key === '1') {
    ctx.timeline.add('reminder', `Reminder confirmed by phone: ${p.text}`, { payload: { jobId: job.id } });
    return { state: 'done' };
  }
  if (key === '2') {
    ctx.timeline.add('reminder', `Reminder put off ${AGAIN_MINUTES} minutes: ${p.text}`, { payload: { jobId: job.id } });
    return { state: 'retry', runAt: ctx.now() + AGAIN_MINUTES * 60_000, resetAttempts: true };
  }
  const attempt = `call ${job.attempts} of ${job.maxAttempts}`;
  const reason = call.answered ? 'answered but not confirmed' : why(call);
  ctx.timeline.add('reminder', `Reminder not confirmed (${reason}, ${attempt}): ${p.text}`, { payload: { jobId: job.id } });
  if (job.attempts < job.maxAttempts) return { state: 'retry', runAt: ctx.now() + s.reminder.retryMinutes * 60_000 };
  await ctx.transport.notify({ title: 'Missed reminder', body: p.text, priority: 'high' });
  return { state: 'failed', error: `not confirmed after ${job.attempts} calls` };
}

export const reminder: JobDefinition = { run };
