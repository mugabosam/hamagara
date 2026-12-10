import { projectName, type Question } from '../bridge.ts';
import type { ActiveCall, Choice } from '../calls/types.ts';
import type { AppContext } from '../context.ts';
import type { Job, JobDefinition, JobResult } from '../scheduler.ts';
import { type CallOutcome, callOwner, choose, dictate, plural, why } from './talk.ts';

// Calls about Claude Code. Whatever started the call, once you pick up Hamagara
// goes through everything that's waiting: permissions first (Claude is blocked on
// them), then questions, then sessions that finished.

const MAX_OPTIONS = 8;

// ----- One permission -----

async function askPermission(ctx: AppContext, call: ActiveCall, q: Question): Promise<void> {
  const name = projectName(q.project);
  const high = q.risk === 'high';
  const intro = `${name}: ${q.text}.${high ? ' This is a high-risk action, so allowing it needs your PIN.' : ''} Allow it?`;
  const answer = await choose(ctx, call, intro, [
    { key: '1', label: high ? 'Allow with PIN' : 'Allow' },
    { key: '2', label: 'Deny' },
    { key: '0', label: 'Decide later in the app' },
  ]);
  if (answer.kind !== 'choice' || answer.key === '0') {
    await call.say('Okay, it is waiting in the app.');
    return;
  }
  if (answer.key === '2') {
    ctx.bridge.answer(q.id, 'deny', answer.via);
    await call.say('Denied. I told Claude.');
    return;
  }
  if (!high) {
    const result = ctx.bridge.answer(q.id, 'allow', answer.via);
    await call.say(result.ok ? 'Allowed.' : result.error);
    return;
  }
  if (!ctx.settings.hasPin()) {
    await call.say('You have not set a PIN yet, so I cannot allow it by phone. Set one in the app. It is waiting there.');
    return;
  }
  // Speech never allows a high-risk action: only the PIN typed on the call screen.
  for (let attempt = 0; attempt < 2; attempt++) {
    const pin = await call.prompt(attempt === 0 ? 'Type your PIN.' : 'That PIN was wrong. Type it again.', { pin: true, timeoutMs: 30_000 });
    if (pin.kind !== 'key') break;
    const result = ctx.bridge.answer(q.id, 'allow', 'keypad', pin.key);
    if (result.ok) {
      await call.say('Allowed.');
      return;
    }
    if (result.error !== 'Wrong PIN') {
      await call.say(result.error);
      return;
    }
  }
  await call.say('Not allowed. It is waiting in the app.');
}

// ----- One question -----

async function askQuestion(ctx: AppContext, call: ActiveCall, q: Question): Promise<void> {
  const name = projectName(q.project);
  const options = q.options.slice(0, MAX_OPTIONS);
  if (options.length === 0) {
    const answer = await dictate(ctx, call, `${name} asks: ${q.text}`, { readback: (t) => `I'll tell ${name}: ${t}. Right?` });
    if (answer === null) {
      await call.say('Okay, I will leave it in the app.');
      return;
    }
    ctx.bridge.answer(q.id, answer, 'voice');
    await call.say('Sent.');
    return;
  }

  const spoken = options.map((o, i) => `${i + 1}: ${o}.`).join(' ');
  const choices: Choice[] = [...options.map((label, i) => ({ key: String(i + 1), label })), { key: '0', label: 'Skip' }];
  const answer = await choose(ctx, call, `${name} asks: ${q.text} ${spoken} Or say your own answer.`, choices, {
    allowText: true,
    timeoutMs: 15_000,
  });
  if (answer.kind === 'none' || (answer.kind === 'choice' && answer.key === '0')) {
    await call.say('Okay, I will leave it in the app.');
    return;
  }
  if (answer.kind === 'choice') {
    const picked = options[Number(answer.key) - 1]!;
    ctx.bridge.answer(q.id, picked, answer.via);
    await call.say(`Okay: ${picked}.`);
    return;
  }
  const confirmed = await dictate(ctx, call, 'Say your answer.', { first: answer.text, readback: (t) => `I'll tell ${name}: ${t}. Right?` });
  if (confirmed === null) {
    await call.say('Okay, I will leave it in the app.');
    return;
  }
  ctx.bridge.answer(q.id, confirmed, 'voice');
  await call.say('Sent.');
}

// ----- A finished session -----

/** Read out what Claude did, then offer to give it the next task. */
export async function reportDone(ctx: AppContext, call: ActiveCall, sessionId: string): Promise<boolean> {
  const session = ctx.bridge.session(sessionId);
  if (!session) return false;
  const name = projectName(session.projectPath);
  const summary = await ctx.brain.summarize({ project: name, report: session.lastMessage ?? '' });
  let text = `${name}: Claude finished. ${summary}`;
  for (let round = 0; round < 3; round++) {
    const answer = await choose(ctx, call, `${text} Do you want to give it another task?`, [
      { key: '1', label: 'Yes, new task' },
      { key: '2', label: "No, that's all" },
      { key: '3', label: 'Say that again' },
    ], { allowText: true, timeoutMs: 15_000 });
    if (answer.kind === 'choice' && answer.key === '3') {
      text = `${name}: ${summary}`;
      continue;
    }
    if (answer.kind === 'none' || (answer.kind === 'choice' && answer.key === '2')) {
      ctx.timeline.add('call', `${name}: report heard on the phone, no new task`, { project: name });
      return true;
    }
    // "Yes", or the task said straight away ("now add tests for the checkout").
    const task = await dictate(ctx, call, 'What should Claude do next?', {
      ...(answer.kind === 'text' ? { first: answer.text } : {}),
      readback: (t) => `I'll tell Claude in ${name}: ${t}. Shall I send it?`,
      timeoutMs: 30_000,
    });
    if (task === null) {
      await call.say('Okay, no new task.');
      return true;
    }
    const where = ctx.bridge.sendTask({ cwd: session.projectPath, task, sessionId: session.id });
    await call.say(
      where === 'terminal'
        ? "Sent to Claude in your terminal. I'll call you when it's done, or if it needs you."
        : "Sent. Claude is working on it. I'll call you when it's done, or if it needs you.",
    );
    return true;
  }
  return true;
}

// ----- Everything that's waiting -----

export interface Waiting {
  permissions: number;
  questions: number;
  finished: number;
}

export function waiting(ctx: AppContext): Waiting {
  return {
    permissions: ctx.bridge.pending('permission').length,
    questions: ctx.bridge.pending('question').length,
    finished: ctx.scheduler.list({ kind: 'done_call', state: 'pending' }).length,
  };
}

/** Go through everything waiting for you, most urgent first. Each item is asked once per call. */
export async function catchUp(ctx: AppContext, call: ActiveCall): Promise<void> {
  const seen = new Set<number>();
  for (;;) {
    const next = ctx.bridge.pending('permission').find((q) => !seen.has(q.id)) ?? ctx.bridge.pending('question').find((q) => !seen.has(q.id));
    if (!next) break;
    seen.add(next.id);
    if (next.kind === 'permission') await askPermission(ctx, call, next);
    else await askQuestion(ctx, call, next);
  }
  // Sessions that finished but haven't been reported yet: report them now instead of calling again.
  for (const job of ctx.scheduler.list({ kind: 'done_call', state: 'pending' })) {
    if (job.payload.mode !== 'call') continue;
    if (!ctx.scheduler.cancel(job.id)) continue;
    await reportDone(ctx, call, String(job.payload.sessionId));
  }
}

function introFor(w: Waiting): string {
  const parts: string[] = [];
  if (w.permissions) parts.push(`${plural(w.permissions, 'approval')}`);
  if (w.questions) parts.push(`${plural(w.questions, 'question')}`);
  return parts.length ? `Hamagara here. Claude needs you: ${parts.join(' and ')}.` : 'Hamagara here.';
}

async function catchUpCall(ctx: AppContext, title: string, purpose: string, lead?: (call: ActiveCall) => Promise<void>): Promise<CallOutcome<void>> {
  const s = ctx.settings.get();
  return callOwner(ctx, { title, purpose, ringSeconds: s.claude.ringSeconds }, async (call) => {
    if (lead) await lead(call);
    else await call.say(introFor(waiting(ctx)));
    await catchUp(ctx, call);
    await call.say('That is everything. Goodbye.');
  });
}

/** What to do after a call about Claude: done, or try again later. */
function retryOrGiveUp(ctx: AppContext, job: Job, outcome: CallOutcome<void>, stillWaiting: () => boolean, missed: { title: string; body: string }): Promise<JobResult> | JobResult {
  if (!stillWaiting()) return { state: 'done' };
  if (outcome.answered) return { state: 'done' }; // you heard it and chose to leave it in the app
  const s = ctx.settings.get();
  if (job.attempts < job.maxAttempts) return { state: 'retry', runAt: ctx.now() + s.claude.retryMinutes * 60_000, error: why(outcome) };
  return ctx.transport.notify({ ...missed, priority: 'high' }).then((): JobResult => ({ state: 'failed', error: `not answered: ${why(outcome)}` }));
}

// ----- Jobs -----

/** Claude is blocked on a permission. */
export const permissionCall: JobDefinition = {
  async run(job, ctx) {
    const id = Number(job.payload.questionId);
    const isPending = () => ctx.bridge.get(id)?.state === 'pending';
    if (!isPending()) return { state: 'done' }; // answered in the app, or it timed out
    const q = ctx.bridge.get(id)!;
    const name = projectName(q.project);
    const outcome = await catchUpCall(ctx, `${name} needs approval`, 'permission');
    ctx.timeline.add('call', `Approval call for ${name}: ${outcome.answered ? 'answered' : why(outcome)}`, { project: name, payload: { jobId: job.id } });
    return retryOrGiveUp(ctx, job, outcome, isPending, { title: `${name} is waiting for approval`, body: q.text });
  },
};

/** Claude asked something with ask_owner. One call covers every question waiting. */
export const askCall: JobDefinition = {
  async run(job, ctx) {
    const anyPending = () => ctx.bridge.pending('question').length > 0;
    if (!anyPending()) return { state: 'done' };
    const questions = ctx.bridge.pending('question');
    const projects = [...new Set(questions.map((q) => projectName(q.project)))];
    const title = projects.length === 1 ? `${projects[0]} has ${questions.length === 1 ? 'a question' : `${questions.length} questions`}` : `Claude has ${questions.length} questions`;
    const outcome = await catchUpCall(ctx, title, 'questions');
    ctx.timeline.add('call', `Question call (${title}): ${outcome.answered ? 'answered' : why(outcome)}`, { payload: { jobId: job.id } });
    return retryOrGiveUp(ctx, job, outcome, anyPending, { title: 'Claude is waiting for answers', body: `${title}. Answer in the app.` });
  },
};

/** A session finished: tell you what it did and offer the next task. */
export const doneCall: JobDefinition = {
  async run(job, ctx) {
    const sessionId = String(job.payload.sessionId);
    const session = ctx.bridge.session(sessionId);
    if (!session || session.status !== 'idle') return { state: 'done' }; // you replied at the desk meanwhile
    const name = projectName(session.projectPath);

    if (job.payload.mode === 'notify') {
      const summary = await ctx.brain.summarize({ project: name, report: session.lastMessage ?? '' });
      await ctx.transport.notify({ title: `${name}: Claude finished`, body: summary });
      return { state: 'done' };
    }

    let reported = false;
    const outcome = await catchUpCall(ctx, `${name}: Claude finished`, 'claude finished', async (call) => {
      const w = waiting(ctx);
      const urgent = w.permissions + w.questions;
      await call.say(urgent ? `Hamagara here. ${introFor(w).replace('Hamagara here. ', '')} First, ${name}.` : 'Hamagara here.');
      reported = await reportDone(ctx, call, sessionId);
    });
    ctx.timeline.add('call', `Finished-work call for ${name}: ${outcome.answered ? 'answered' : why(outcome)}`, { project: name, payload: { jobId: job.id } });
    if (outcome.answered || reported) return { state: 'done' };
    const s = ctx.settings.get();
    if (job.attempts < job.maxAttempts) return { state: 'retry', runAt: ctx.now() + s.claude.retryMinutes * 60_000, error: why(outcome) };
    const summary = await ctx.brain.summarize({ project: name, report: session.lastMessage ?? '' });
    await ctx.transport.notify({ title: `${name}: Claude finished`, body: summary, priority: 'high' });
    return { state: 'failed', error: `not answered: ${why(outcome)}` };
  },
};
