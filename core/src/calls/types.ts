// The phone line, independent of what carries the call.
//
// Plan B: a call is a conversation with the Hamagara app on your phone, over the
// internet. Core sends steps ("say this", "ask this"); the phone speaks them with
// its own text-to-speech, shows answer buttons, and listens with its own speech
// recognition. Only short text travels between the phone and Core.

export interface Choice {
  /** What comes back when this button is tapped, e.g. "1". */
  key: string;
  /** Button text, e.g. "Yes, allow". */
  label: string;
}

export type Reply =
  | { kind: 'key'; key: string }
  | { kind: 'speech'; text: string }
  | { kind: 'timeout' };

export interface PromptOptions {
  /** Buttons on the call screen. */
  choices?: Choice[];
  /** After speaking, listen for a spoken answer. */
  listen?: boolean;
  /** Show a PIN pad instead of buttons; the PIN comes back as a key reply. Speech is ignored. */
  pin?: boolean;
  /** How long to wait for an answer once the question has been spoken. */
  timeoutMs?: number;
}

export interface ActiveCall {
  readonly id: string;
  readonly ended: boolean;
  /** Speak text; resolves when the phone has finished saying it. Throws CallEnded. */
  say(text: string): Promise<void>;
  /** Speak a question and wait for a button, a spoken answer or a timeout. Throws CallEnded. */
  prompt(text: string, opts?: PromptOptions): Promise<Reply>;
  hangup(): Promise<void>;
}

export interface CallRequest {
  /** Short line on the ringing screen, e.g. "BookIt needs a decision". */
  title: string;
  /** For logs, e.g. "alarm". */
  purpose: string;
  ringSeconds: number;
}

export type DialResult =
  | { status: 'answered'; call: ActiveCall }
  | { status: 'no_answer' | 'declined' | 'offline' | 'failed'; detail?: string };

export interface Notice {
  title: string;
  body: string;
  priority?: 'low' | 'normal' | 'high';
}

export interface TransportStatus {
  ok: boolean;
  detail: string;
}

export interface CallTransport {
  readonly name: string;
  /** `onCallIn` runs when you start a call to Hamagara from the app. */
  start(onCallIn: (call: ActiveCall) => void): Promise<void>;
  stop(): Promise<void>;
  dial(req: CallRequest): Promise<DialResult>;
  /** A plain notification on the phone. False if the phone is not connected. */
  notify(notice: Notice): Promise<boolean>;
  status(): TransportStatus;
}

export class CallEnded extends Error {
  constructor() {
    super('The call ended');
    this.name = 'CallEnded';
  }
}

/** One instruction to the phone during a call. */
export type Step =
  | { id: string; type: 'say'; text: string }
  | { id: string; type: 'prompt'; text: string; choices: Choice[]; listen: boolean; pin: boolean; timeoutMs: number };

interface Pending {
  type: Step['type'];
  resolve: (reply: Reply) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** Rough time the phone needs to speak `text`, plus slack for the network. */
function speakingTimeMs(text: string): number {
  return text.length * 90 + 15_000;
}

/**
 * Step bookkeeping shared by every transport. A subclass delivers each step with
 * send(), reports the phone's answer with complete(), and calls markEnded() when
 * the call drops.
 */
export abstract class BaseCall implements ActiveCall {
  readonly id: string;
  #ended = false;
  #seq = 0;
  #pending = new Map<string, Pending>();

  constructor(id: string) {
    this.id = id;
  }

  get ended(): boolean {
    return this.#ended;
  }

  protected abstract send(step: Step): void;
  protected abstract close(): Promise<void>;

  say(text: string): Promise<void> {
    return this.#run({ id: this.#nextId(), type: 'say', text }, speakingTimeMs(text)).then(() => undefined);
  }

  prompt(text: string, opts: PromptOptions = {}): Promise<Reply> {
    const timeoutMs = opts.timeoutMs ?? 12_000;
    return this.#run(
      {
        id: this.#nextId(),
        type: 'prompt',
        text,
        choices: opts.choices ?? [],
        listen: Boolean(opts.listen) && !opts.pin,
        pin: Boolean(opts.pin),
        timeoutMs,
      },
      speakingTimeMs(text) + timeoutMs,
    );
  }

  /** The phone finished a step. Unknown or late step ids are ignored. */
  protected complete(stepId: string, reply: Reply): void {
    const pending = this.#pending.get(stepId);
    if (!pending) return;
    this.#pending.delete(stepId);
    clearTimeout(pending.timer);
    pending.resolve(reply);
  }

  protected markEnded(): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new CallEnded());
    }
    this.#pending.clear();
  }

  async hangup(): Promise<void> {
    if (this.#ended) return;
    try {
      await this.close();
    } finally {
      this.markEnded();
    }
  }

  #nextId(): string {
    return `${this.id}.${++this.#seq}`;
  }

  #run(step: Step, backstopMs: number): Promise<Reply> {
    if (this.#ended) return Promise.reject(new CallEnded());
    return new Promise<Reply>((resolve, reject) => {
      // Backstop if the phone never answers this step (a lost message, a frozen app).
      const timer = setTimeout(() => this.complete(step.id, { kind: 'timeout' }), backstopMs);
      this.#pending.set(step.id, { type: step.type, resolve, reject, timer });
      try {
        this.send(step);
      } catch (err) {
        this.#pending.delete(step.id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}
