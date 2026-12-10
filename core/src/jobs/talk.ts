import { matchChoice } from '../brain.ts';
import { type ActiveCall, CallEnded, type CallRequest, type Choice } from '../calls/types.ts';
import type { AppContext } from '../context.ts';

// Building blocks for every conversation: ring the phone, ask with buttons and
// voice together, and read free answers back before acting on them.

export type CallOutcome<T> =
  | { answered: true; value: T | null } // null: you hung up part-way
  | { answered: false; status: 'no_answer' | 'declined' | 'offline' | 'failed'; detail?: string };

/** Ring the phone and run `talk` if you pick up. The call is always hung up afterwards. */
export function callOwner<T>(ctx: AppContext, req: CallRequest, talk: (call: ActiveCall) => Promise<T>): Promise<CallOutcome<T>> {
  return ctx.line.run(async (): Promise<CallOutcome<T>> => {
    const dialled = await ctx.transport.dial(req);
    if (dialled.status !== 'answered') return { answered: false, status: dialled.status, ...(dialled.detail ? { detail: dialled.detail } : {}) };
    return { answered: true, value: await converse(dialled.call, talk) };
  });
}

/** Run a conversation on a call that is already up (e.g. you called Hamagara). */
export async function converse<T>(call: ActiveCall, talk: (call: ActiveCall) => Promise<T>): Promise<T | null> {
  try {
    return await talk(call);
  } catch (err) {
    if (err instanceof CallEnded) return null;
    throw err;
  } finally {
    await call.hangup().catch(() => {});
  }
}

export function why(outcome: { status: string; detail?: string }): string {
  return `${outcome.status.replace('_', ' ')}${outcome.detail ? ` (${outcome.detail})` : ''}`;
}

export type Answer =
  | { kind: 'choice'; key: string; via: 'keypad' | 'voice' }
  | { kind: 'text'; text: string }
  | { kind: 'none' };

/**
 * Ask a question with buttons and listen at the same time. A tap wins; speech is
 * matched to a button locally, then by the Brain. With `allowText`, an answer that
 * isn't one of the buttons comes back as text. Asks again on silence or an unclear answer.
 */
export async function choose(
  ctx: AppContext,
  call: ActiveCall,
  question: string,
  choices: Choice[],
  opts: { tries?: number; timeoutMs?: number; allowText?: boolean; again?: string } = {},
): Promise<Answer> {
  const tries = opts.tries ?? 3;
  for (let attempt = 0; attempt < tries; attempt++) {
    const text = attempt === 0 ? question : `${opts.again ?? "Sorry, I didn't catch that."} ${question}`;
    const reply = await call.prompt(text, { choices, listen: true, timeoutMs: opts.timeoutMs ?? 12_000 });
    if (reply.kind === 'key') {
      if (choices.some((c) => c.key === reply.key)) return { kind: 'choice', key: reply.key, via: 'keypad' };
      continue;
    }
    if (reply.kind === 'timeout') continue;
    const local = matchChoice(reply.text, choices);
    if (local) return { kind: 'choice', key: local, via: 'voice' };
    const meaning = await ctx.brain.interpret({ question, options: choices.map((c) => c.label), speech: reply.text });
    if (meaning.kind === 'option') {
      const picked = choices[meaning.index];
      if (picked) return { kind: 'choice', key: picked.key, via: 'voice' };
    }
    if (opts.allowText) {
      if (meaning.kind === 'text') return { kind: 'text', text: meaning.text };
      // Without the Claude API nothing can tell "hmm" from an answer: take anything
      // longer than a couple of words. The read-back catches mistakes.
      if (reply.text.trim().split(/\s+/).length >= 3) return { kind: 'text', text: reply.text.trim() };
    }
  }
  return { kind: 'none' };
}

/**
 * Get something in your own words ("say the task"), read it back, and confirm.
 * Returns null if you cancel or nothing was heard.
 */
export async function dictate(
  ctx: AppContext,
  call: ActiveCall,
  question: string,
  opts: { first?: string; readback?: (text: string) => string; timeoutMs?: number } = {},
): Promise<string | null> {
  let heard = opts.first?.trim() || null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!heard) {
      const reply = await call.prompt(attempt === 0 ? question : `Sorry, I didn't catch that. ${question}`, {
        choices: [{ key: '0', label: 'Cancel' }],
        listen: true,
        timeoutMs: opts.timeoutMs ?? 20_000,
      });
      if (reply.kind === 'key' && reply.key === '0') return null;
      if (reply.kind !== 'speech') continue;
      heard = reply.text;
    }
    const confirm = await choose(
      ctx,
      call,
      opts.readback ? opts.readback(heard) : `I heard: ${heard}. Is that right?`,
      [
        { key: '1', label: 'Yes, send it' },
        { key: '2', label: 'No, say it again' },
        { key: '0', label: 'Cancel' },
      ],
      { tries: 2 },
    );
    if (confirm.kind === 'choice' && confirm.key === '1') return heard;
    if (confirm.kind === 'choice' && confirm.key === '0') return null;
    if (confirm.kind === 'none') return null;
    heard = null;
  }
  return null;
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
