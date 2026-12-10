import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { Choice } from './calls/types.ts';
import { log } from './log.ts';

// The Brain turns what you say on a call into something Hamagara can act on, and
// turns Claude's long reports into a few spoken sentences. It uses the Claude API
// (the only outside service). Simple answers ("yes", "option two", "1") are matched
// locally first, so most replies don't wait on the network.

export type Interpretation =
  | { kind: 'option'; index: number }
  | { kind: 'text'; text: string }
  | { kind: 'unclear' };

export interface ParsedTask {
  project: string | null;
  task: string;
}

export interface Brain {
  /** Which option did the spoken answer pick? With no options, the answer itself is the text. */
  interpret(input: { question: string; options: string[]; speech: string }): Promise<Interpretation>;
  /** A 20-30 second spoken summary of what a Claude session reported. */
  summarize(input: { project: string; report: string }): Promise<string>;
  /** "Tell BookIt to add tests for checkout" → { project: "BookIt", task: "Add tests for checkout" }. */
  parseTask(input: { speech: string; projects: string[] }): Promise<ParsedTask | null>;
}

// ---------- Local matching ----------

const NUMBER_WORDS: Record<string, number> = {
  one: 1, first: 1, two: 2, second: 2, to: 2, too: 2, three: 3, third: 3, four: 4, fourth: 4, for: 4,
  five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, eight: 8, nine: 9, zero: 0,
};
const YES = /^(yes|yeah|yep|yup|sure|ok|okay|correct|right|go ahead|do it|approve|allow|confirm|affirmative|sounds good)\b/;
const NO = /^(no|nope|nah|don'?t|do not|deny|stop|cancel|negative|wrong|not now)\b/;

function words(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Match a spoken answer to one of the buttons without the network:
 * "two", "option 2", "the second one", "yes" (when a button means yes), or the button's words.
 * Returns the choice key, or null when it isn't clear.
 */
export function matchChoice(speech: string, choices: Choice[]): string | null {
  const said = words(speech);
  if (!said || choices.length === 0) return null;

  const numbered = /^(?:option |number |press |the )?(\d|[a-z]+)(?: one| option)?$/.exec(said);
  if (numbered) {
    const raw = numbered[1]!;
    const n = /^\d$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw];
    if (n !== undefined) {
      const byKey = choices.find((c) => c.key === String(n));
      if (byKey) return byKey.key;
    }
  }

  const labelled = choices.map((c) => ({ key: c.key, label: words(c.label) }));
  const exact = labelled.find((c) => c.label === said);
  if (exact) return exact.key;

  // Yes/no before word matching, so "don't allow" isn't taken as "allow".
  const yesChoice = labelled.find((c) => YES.test(c.label));
  const noChoice = labelled.find((c) => NO.test(c.label));
  if (yesChoice && YES.test(said)) return yesChoice.key;
  if (noChoice && NO.test(said)) return noChoice.key;

  const named = labelled.find((c) => c.label.length >= 3 && said.includes(c.label));
  return named?.key ?? null;
}

/** Remove things that must never be read aloud: keys, tokens, passwords, long hex strings. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(sk|pk|rk|ghp|gho|xox[abp]|AKIA)[-_A-Za-z0-9]{12,}\b/g, 'a secret')
    .replace(/\b(api[_ -]?key|token|password|passwd|secret)\b(\s*[:=]\s*)\S+/gi, '$1$2a secret')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, 'a long code')
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, 'a long code');
}

/** Turn markdown into something that sounds right when spoken. */
export function speakable(text: string): string {
  return redactSecrets(text)
    .replace(/```[\s\S]*?```/g, ' (code omitted) ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_>|]/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstSentences(text: string, maxChars: number): string {
  const clean = speakable(text);
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > maxChars / 3 ? cut.slice(0, end + 1) : `${cut.trimEnd()}...`;
}

/** Works with no API at all: local matching only. Used in tests and as a fallback. */
export class LocalBrain implements Brain {
  async interpret(input: { options: string[]; speech: string }): Promise<Interpretation> {
    if (input.options.length === 0) return input.speech.trim() ? { kind: 'text', text: input.speech.trim() } : { kind: 'unclear' };
    const key = matchChoice(
      input.speech,
      input.options.map((label, i) => ({ key: String(i + 1), label })),
    );
    return key ? { kind: 'option', index: Number(key) - 1 } : { kind: 'unclear' };
  }

  async summarize(input: { report: string }): Promise<string> {
    return firstSentences(input.report, 320) || 'There was no report.';
  }

  async parseTask(input: { speech: string; projects: string[] }): Promise<ParsedTask | null> {
    const task = input.speech.trim();
    if (!task) return null;
    const said = words(task);
    const project = input.projects.find((p) => said.includes(words(p))) ?? null;
    return { project, task };
  }
}

// ---------- Claude API ----------

const MODEL = 'claude-opus-5-5';
// If a safety classifier declines a request, the API retries it on a fallback model
// inside the same call (opt-in, beta).
const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };

const InterpretSchema = z.object({
  kind: z.enum(['option', 'text', 'unclear']),
  option_number: z.number().int().nullable().describe('1-based option number when kind is "option", else null'),
  text: z.string().nullable().describe('The answer in clean words when kind is "text", else null'),
});

const TaskSchema = z.object({
  understood: z.boolean().describe('False if no clear task was given'),
  project: z.string().nullable().describe('Exactly one of the known project names, or null if none was named'),
  task: z.string().describe('The task as a clear instruction to a coding assistant, in the owner\'s words'),
});

const INTERPRET_SYSTEM = `You interpret a spoken answer on a phone call. Hamagara, a personal assistant, asked its owner a question \
on behalf of a coding agent. The answer was transcribed by phone speech recognition, so expect small recognition errors.
- If options are listed and the answer clearly picks one (by number, by name, or by meaning), return kind "option" with its 1-based number.
- If there are no options, or the answer gives a specific instruction instead of an option, return kind "text" with the answer as a clean sentence.
- If the answer is unclear, unrelated, or hesitant ("hmm", "wait"), return kind "unclear".
Never guess between two options.`;

const SUMMARY_SYSTEM = `You write what a phone assistant will say aloud when a coding session finishes. \
Write 2 to 4 short spoken sentences, at most 70 words: what was done, whether it worked (tests, build), and anything the owner must decide. \
No markdown, no code, no URLs, no file paths (say just a file's name if it matters). Never read out secrets such as API keys, tokens or passwords. \
Plain words for listening, not reading.`;

const TASK_SYSTEM = `You extract a task for a coding agent from what the owner said on a phone call (transcribed by speech recognition). \
Pick the project only from the known project names, matching loosely (recognition may mangle names). \
Rewrite the task as one clear instruction, keeping the owner's intent and details; do not add work they did not ask for.`;

export class ClaudeBrain implements Brain {
  #client: Anthropic;
  #local = new LocalBrain();

  constructor(client = new Anthropic()) {
    this.#client = client;
  }

  async interpret(input: { question: string; options: string[]; speech: string }): Promise<Interpretation> {
    // Most answers are simple: skip the network when the match is clear.
    const local = await this.#local.interpret(input);
    if (local.kind === 'option') return local;
    try {
      const optionList = input.options.length
        ? input.options.map((o, i) => `${i + 1}. ${o}`).join('\n')
        : '(no options: free answer)';
      const response = await this.#client.beta.messages.parse({
        model: MODEL,
        max_tokens: 16000,
        ...FALLBACK,
        output_config: { effort: 'low', format: betaZodOutputFormat(InterpretSchema) },
        system: INTERPRET_SYSTEM,
        messages: [
          { role: 'user', content: `Question: ${input.question}\nOptions:\n${optionList}\nSpoken answer: "${input.speech}"` },
        ],
      });
      const out = response.stop_reason === 'refusal' ? null : response.parsed_output;
      if (!out) return local;
      if (out.kind === 'option' && out.option_number && out.option_number >= 1 && out.option_number <= input.options.length) {
        return { kind: 'option', index: out.option_number - 1 };
      }
      if (out.kind === 'text' && out.text?.trim()) return { kind: 'text', text: out.text.trim() };
      return { kind: 'unclear' };
    } catch (err) {
      this.#warn('interpret an answer', err);
      return local;
    }
  }

  async summarize(input: { project: string; report: string }): Promise<string> {
    if (!input.report.trim()) return 'There was no report.';
    try {
      const response = await this.#client.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        ...FALLBACK,
        system: SUMMARY_SYSTEM,
        messages: [{ role: 'user', content: `Project: ${input.project}\n\nThe session's final report:\n\n${input.report.slice(0, 40_000)}` }],
      });
      if (response.stop_reason === 'refusal') return this.#local.summarize(input);
      const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ');
      return speakable(text) || this.#local.summarize(input);
    } catch (err) {
      this.#warn('summarise a session', err);
      return this.#local.summarize(input);
    }
  }

  async parseTask(input: { speech: string; projects: string[] }): Promise<ParsedTask | null> {
    try {
      const response = await this.#client.beta.messages.parse({
        model: MODEL,
        max_tokens: 16000,
        ...FALLBACK,
        output_config: { effort: 'low', format: betaZodOutputFormat(TaskSchema) },
        system: TASK_SYSTEM,
        messages: [
          {
            role: 'user',
            content: `Known projects: ${input.projects.length ? input.projects.join(', ') : '(none yet)'}\nThe owner said: "${input.speech}"`,
          },
        ],
      });
      const out = response.stop_reason === 'refusal' ? null : response.parsed_output;
      if (!out) return this.#local.parseTask(input);
      if (!out.understood || !out.task.trim()) return null;
      const project = out.project && input.projects.includes(out.project) ? out.project : null;
      return { project, task: out.task.trim() };
    } catch (err) {
      this.#warn('understand a task', err);
      return this.#local.parseTask(input);
    }
  }

  #warn(what: string, err: unknown): void {
    if (err instanceof Anthropic.AuthenticationError) {
      log.warn('brain', `Could not ${what}: no Claude API credentials (run "ant auth login" or set ANTHROPIC_API_KEY). Using simple matching.`);
    } else if (err instanceof Anthropic.RateLimitError) {
      log.warn('brain', `Could not ${what}: rate limited. Using simple matching.`);
    } else if (err instanceof Anthropic.APIError) {
      log.warn('brain', `Could not ${what}: API error ${err.status}. Using simple matching.`);
    } else {
      log.warn('brain', `Could not ${what}: ${err instanceof Error ? err.message : String(err)}. Using simple matching.`);
    }
  }
}
