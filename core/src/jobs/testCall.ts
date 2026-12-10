import type { AppContext } from '../context.ts';
import type { Job, JobDefinition, JobResult } from '../scheduler.ts';
import { callOwner, why } from './talk.ts';

/**
 * Check the whole path: the phone rings, you hear Hamagara, and both a tap and
 * your voice get back. A failure tells you which part is broken.
 */
async function run(job: Job, ctx: AppContext): Promise<JobResult> {
  const heard: string[] = [];
  const call = await callOwner(ctx, { title: 'Hamagara test call', purpose: 'test call', ringSeconds: 40 }, async (c) => {
    const tap = await c.prompt('Hello, this is Hamagara. If you can hear me, tap the button.', {
      choices: [{ key: '1', label: 'I can hear you' }],
      timeoutMs: 15_000,
    });
    heard.push(tap.kind === 'key' ? `tap ${tap.key}` : 'no tap');
    const voice = await c.prompt('Now say something, for example: testing one two three.', { listen: true, timeoutMs: 10_000 });
    heard.push(voice.kind === 'speech' ? `heard "${voice.text}"` : 'no speech');
    await c.say(voice.kind === 'speech' ? `I heard: ${voice.text}. Everything works. Goodbye.` : 'I did not hear you. Check the microphone permission in the app. Goodbye.');
  });

  if (!call.answered) {
    ctx.timeline.add('call', `Test call: ${why(call)}`, { payload: { jobId: job.id } });
    return { state: 'failed', error: why(call) };
  }
  const summary = heard.length ? heard.join(', ') : 'hung up early';
  ctx.timeline.add('call', `Test call answered: ${summary}`, { payload: { jobId: job.id, heard } });
  const ok = heard.includes('tap 1') && heard.some((h) => h.startsWith('heard'));
  return ok ? { state: 'done' } : { state: 'failed', error: `answered, but ${summary}` };
}

export const testCall: JobDefinition = { run };
