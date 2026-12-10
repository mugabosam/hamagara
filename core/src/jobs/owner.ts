import { latestUpdates, morningBrief } from '../brief.ts';
import type { ActiveCall } from '../calls/types.ts';
import type { AppContext } from '../context.ts';
import { log } from '../log.ts';
import { catchUp, waiting } from './claude.ts';
import { choose, converse, dictate, plural } from './talk.ts';

// You called Hamagara from the app.

/** Give Claude a new task by voice: what to do and in which project, read back before it starts. */
async function newTask(ctx: AppContext, call: ActiveCall, said?: string): Promise<void> {
  const projects = ctx.bridge.projects();
  const names = Object.keys(projects);
  if (names.length === 0) {
    await call.say('I do not know any projects yet. Open Claude Code in a project once, or add one in the app.');
    return;
  }

  // A terminal listening for phone tasks is the natural place for one.
  const listening = ctx.bridge.listeningProjects();
  const usual = listening.length === 1 ? listening[0]! : names.length === 1 ? names[0]! : null;

  let speech = said?.trim() ?? '';
  if (!speech) {
    const reply = await call.prompt(
      usual ? `What should Claude do in ${usual}?` : 'What should Claude do, and in which project?',
      { choices: [{ key: '0', label: 'Cancel' }], listen: true, timeoutMs: 30_000 },
    );
    if (reply.kind !== 'speech') {
      await call.say('Okay, no task.');
      return;
    }
    speech = reply.text;
  }

  const parsed = await ctx.brain.parseTask({ speech, projects: names });
  if (!parsed) {
    await call.say('Sorry, I did not understand a task in that.');
    return;
  }

  let project = parsed.project ?? usual;
  if (!project) {
    const shown = names.slice(0, 8);
    const answer = await choose(
      ctx,
      call,
      `Which project? ${shown.map((n, i) => `${i + 1}: ${n}.`).join(' ')}`,
      shown.map((label, i) => ({ key: String(i + 1), label })),
    );
    if (answer.kind !== 'choice') {
      await call.say('Okay, no task.');
      return;
    }
    project = shown[Number(answer.key) - 1]!;
  }

  const task = await dictate(ctx, call, 'What should Claude do?', {
    first: parsed.task,
    readback: (t) => `I'll tell Claude in ${project}: ${t}. Shall I send it?`,
    timeoutMs: 30_000,
  });
  if (task === null) {
    await call.say('Okay, no task.');
    return;
  }
  const where = ctx.bridge.sendTask({ cwd: projects[project]!, task });
  await call.say(
    where === 'terminal'
      ? "Sent to Claude in your terminal. I'll call you when it's done, or if it needs you."
      : "Sent. Claude is working on it. I'll call you when it's done, or if it needs you.",
  );
}

/** The menu when you call Hamagara. Anything Claude is waiting on comes first. */
export async function ownerCall(ctx: AppContext, call: ActiveCall): Promise<void> {
  ctx.timeline.add('call', 'You called Hamagara');
  await ctx.line.run(() =>
    converse(call, async (c) => {
      const w = waiting(ctx);
      const items = [
        w.permissions ? plural(w.permissions, 'approval') : '',
        w.questions ? plural(w.questions, 'question') : '',
        w.finished ? `${plural(w.finished, 'finished task')} to report` : '',
      ].filter(Boolean);
      if (items.length) {
        await c.say(`Hamagara here. Waiting for you: ${items.join(', ')}.`);
        await catchUp(ctx, c);
      } else {
        await c.say('Hamagara here.');
      }

      for (let turn = 0; turn < 8; turn++) {
        const away = ctx.settings.get().presence === 'away';
        const answer = await choose(
          ctx,
          c,
          turn === 0 ? 'What would you like? You can also just say a task for Claude.' : 'Anything else?',
          [
            { key: '1', label: 'Task for Claude' },
            { key: '2', label: 'Latest updates' },
            { key: '3', label: "Today's plan" },
            { key: '4', label: away ? "I'm back at my desk" : "I'm going away" },
            { key: '9', label: 'Goodbye' },
          ],
          { allowText: true, tries: 2, timeoutMs: 15_000 },
        );
        if (answer.kind === 'none' || (answer.kind === 'choice' && answer.key === '9')) break;
        if (answer.kind === 'text') await newTask(ctx, c, answer.text);
        else if (answer.key === '1') await newTask(ctx, c);
        else if (answer.key === '2') await c.say(latestUpdates(ctx, 3));
        else if (answer.key === '3') await c.say(morningBrief(ctx, new Date(ctx.now())));
        else if (answer.key === '4') {
          ctx.settings.update({ presence: away ? 'desk' : 'away' });
          ctx.timeline.add('system', away ? 'You are back at the desk (set by phone)' : 'You are away (set by phone)');
          await c.say(
            away
              ? 'Okay, you are at your desk. Claude will ask you in the terminal.'
              : 'Okay, you are away. I will call you for Claude\'s questions and approvals.',
          );
        }
      }
      await c.say('Goodbye.');
    }),
  ).catch((err: unknown) => log.error('call', 'Your call to Hamagara hit an error', err));
}
