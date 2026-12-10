import { log } from '../log.ts';
import {
  type ActiveCall,
  BaseCall,
  type CallRequest,
  type CallTransport,
  type DialResult,
  type Notice,
  type Reply,
  type Step,
  type TransportStatus,
} from './types.ts';

// A pretend phone for building on the PC without the app. Calls are printed to
// the terminal. Answer them with SIM_SCRIPT (automatic) or the /dev/sim endpoints.

export type SimReply = { key: string } | { speech: string } | { timeout: true };
export type SimStep = { kind: 'noanswer' } | { kind: 'decline' } | { kind: 'offline' } | { kind: 'answer'; replies: SimReply[] };

/**
 * SIM_SCRIPT, one step per call, comma separated:
 *   noanswer | decline | offline | answer | answer:REPLIES
 * REPLIES are separated by "|": a key ("1", "1234"), "s=spoken words", or "t" (no answer).
 * Example: noanswer,answer:s=ten more minutes|1
 */
export function parseSimScript(items: string[]): SimStep[] {
  return items.map((raw) => {
    const sep = raw.indexOf(':');
    const kind = sep === -1 ? raw : raw.slice(0, sep);
    const rest = sep === -1 ? '' : raw.slice(sep + 1);
    if (kind === 'noanswer' || kind === 'decline' || kind === 'offline') return { kind };
    if (kind === 'answer') {
      const replies = rest
        ? rest.split('|').map((r): SimReply => (r === 't' ? { timeout: true } : r.startsWith('s=') ? { speech: r.slice(2) } : { key: r }))
        : [];
      return { kind, replies };
    }
    throw new Error(`Unknown SIM_SCRIPT step "${raw}"`);
  });
}

function toReply(r: SimReply): Reply {
  if ('key' in r) return { kind: 'key', key: r.key };
  if ('speech' in r) return { kind: 'speech', text: r.speech };
  return { kind: 'timeout' };
}

export class SimCall extends BaseCall {
  readonly title: string;
  readonly transcript: string[] = [];
  /** Scripted answers, used one per question. Null = answer by hand through /dev/sim. */
  #script: SimReply[] | null;
  #waiting: Step | null = null;

  constructor(id: string, title: string, script: SimReply[] | null) {
    super(id);
    this.title = title;
    this.#script = script;
  }

  protected send(step: Step): void {
    if (step.type === 'say') {
      this.transcript.push(`Hamagara: ${step.text}`);
      log.info('sim', `🔊 ${this.id}: ${step.text}`);
      queueMicrotask(() => this.complete(step.id, { kind: 'timeout' }));
      return;
    }
    const buttons = step.choices.map((c) => `[${c.key}] ${c.label}`).join('  ');
    this.transcript.push(`Hamagara asks: ${step.text}${buttons ? `  ${buttons}` : ''}${step.pin ? '  (PIN pad)' : ''}`);
    log.info('sim', `❓ ${this.id}: ${step.text}${buttons ? `\n      ${buttons}` : ''}${step.pin ? '  (PIN pad)' : ''}`);
    if (this.#script) {
      const next = this.#script.shift();
      queueMicrotask(() => this.#answer(step.id, next ? toReply(next) : { kind: 'timeout' }));
    } else {
      this.#waiting = step;
      log.info('sim', `   answer with POST /dev/sim/${this.id}/reply {"key":"1"} or {"speech":"..."}`);
    }
  }

  protected async close(): Promise<void> {
    this.transcript.push('Hamagara hung up');
    log.info('sim', `${this.id}: Hamagara hung up`);
  }

  /** Manual answer from /dev/sim. */
  reply(reply: Reply): boolean {
    if (!this.#waiting) return false;
    const step = this.#waiting;
    this.#waiting = null;
    this.#answer(step.id, reply);
    return true;
  }

  callerHangsUp(): void {
    this.transcript.push('You hung up');
    this.markEnded();
  }

  #answer(stepId: string, reply: Reply): void {
    const said = reply.kind === 'key' ? `tapped ${reply.key}` : reply.kind === 'speech' ? `said "${reply.text}"` : 'did not answer';
    this.transcript.push(`You ${said}`);
    log.info('sim', `☎️  ${this.id}: you ${said}`);
    this.complete(stepId, reply);
  }
}

interface Ringing {
  id: string;
  title: string;
  timer: NodeJS.Timeout;
  resolve: (result: DialResult) => void;
}

export class SimTransport implements CallTransport {
  readonly name = 'sim';
  readonly notices: Notice[] = [];
  #script: SimStep[];
  #seq = 0;
  #ringing = new Map<string, Ringing>();
  #calls = new Map<string, SimCall>();
  #onCallIn: ((call: ActiveCall) => void) | null = null;

  constructor(script: SimStep[] = []) {
    this.#script = [...script];
  }

  async start(onCallIn: (call: ActiveCall) => void): Promise<void> {
    this.#onCallIn = onCallIn;
    log.info('sim', 'Simulated phone: calls are printed here');
  }

  async stop(): Promise<void> {
    for (const r of this.#ringing.values()) clearTimeout(r.timer);
    this.#ringing.clear();
  }

  status(): TransportStatus {
    return { ok: true, detail: 'simulated phone' };
  }

  async notify(notice: Notice): Promise<boolean> {
    this.notices.push(notice);
    log.info('sim', `🔔 ${notice.title}: ${notice.body}`);
    return true;
  }

  async dial(req: CallRequest): Promise<DialResult> {
    const id = `sim-${++this.#seq}`;
    log.info('sim', `📱 ${id}: ringing your phone: "${req.title}" (${req.purpose})`);
    const step = this.#script.shift();
    if (step) {
      if (step.kind === 'answer') return { status: 'answered', call: this.#track(new SimCall(id, req.title, [...step.replies])) };
      log.info('sim', `${id}: ${step.kind}`);
      return { status: step.kind === 'noanswer' ? 'no_answer' : step.kind === 'decline' ? 'declined' : 'offline' };
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#ringing.delete(id);
        log.info('sim', `${id}: no answer after ${req.ringSeconds}s`);
        resolve({ status: 'no_answer' });
      }, req.ringSeconds * 1000);
      timer.unref(); // a ringing pretend phone shouldn't keep Node running on its own
      this.#ringing.set(id, { id, title: req.title, timer, resolve });
      log.info('sim', `${id}: POST /dev/sim/${id}/answer to pick up`);
    });
  }

  // ----- Controls behind /dev/sim -----

  answer(id: string): boolean {
    const r = this.#ringing.get(id);
    if (!r) return false;
    clearTimeout(r.timer);
    this.#ringing.delete(id);
    r.resolve({ status: 'answered', call: this.#track(new SimCall(id, r.title, null)) });
    return true;
  }

  decline(id: string): boolean {
    const r = this.#ringing.get(id);
    if (!r) return false;
    clearTimeout(r.timer);
    this.#ringing.delete(id);
    r.resolve({ status: 'declined' });
    return true;
  }

  reply(id: string, reply: Reply): boolean {
    const call = this.#calls.get(id);
    return Boolean(call && !call.ended && call.reply(reply));
  }

  hangup(id: string): boolean {
    const call = this.#calls.get(id);
    if (!call || call.ended) return this.decline(id);
    call.callerHangsUp();
    return true;
  }

  /** You tap "Call Hamagara" in the app. */
  callIn(script: SimReply[] | null = null): string {
    const id = `sim-in-${++this.#seq}`;
    const call = this.#track(new SimCall(id, 'You called Hamagara', script));
    this.#onCallIn?.(call);
    return id;
  }

  snapshot() {
    return {
      ringing: [...this.#ringing.values()].map(({ id, title }) => ({ id, title })),
      calls: [...this.#calls.values()].map((c) => ({ id: c.id, title: c.title, ended: c.ended, transcript: c.transcript })),
    };
  }

  #track(call: SimCall): SimCall {
    this.#calls.set(call.id, call);
    if (this.#calls.size > 20) this.#calls.delete(this.#calls.keys().next().value!);
    return call;
  }
}
