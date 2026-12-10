import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { log } from '../log.ts';
import type { Tts } from './tts.ts';
import {
  BaseCall,
  type CallTransport,
  type DialOptions,
  type DialResult,
  type InboundRing,
  type TransportStatus,
} from './types.ts';

// Real calls on the gateway SIM. The SIM sits in a spare phone paired to this
// machine over Bluetooth (Hands-Free Profile). Asterisk's chan_mobile driver
// treats that phone as a line; we drive Asterisk through ARI (REST + WebSocket).
//
//   Core ──ARI──▶ Asterisk ──chan_mobile/Bluetooth──▶ spare phone ──GSM──▶ your phone

export interface AriConfig {
  url: string;
  user: string;
  password: string;
  app: string;
  /** The phone's section name in mobile.conf, used in the dial string Mobile/<device>/<number>. */
  device: string;
  maxCallSeconds: number;
  answerSettleMs: number;
}

interface AriChannel {
  id: string;
  state?: string;
  caller?: { number?: string; name?: string };
}

interface AriEvent {
  type: string;
  channel?: AriChannel;
  args?: string[];
  digit?: string;
  playback?: { id: string; target_uri?: string };
  cause?: number;
  cause_txt?: string;
}

// Q.850 cause codes Asterisk reports when a call ends before it is answered.
const CAUSE_BUSY = 17;

class AriCall extends BaseCall {
  #ari: AsteriskTransport;
  #playbacks = new Map<string, () => void>();

  constructor(ari: AsteriskTransport, channelId: string) {
    super(channelId);
    this.#ari = ari;
  }

  protected async play(text: string, signal: AbortSignal): Promise<void> {
    const media = await this.#ari.tts.render(text);
    if (signal.aborted) return;
    const playbackId = randomUUID();
    const finished = new Promise<void>((resolve) => this.#playbacks.set(playbackId, resolve));
    const stop = () => {
      this.#ari.request('DELETE', `/playbacks/${playbackId}`).catch(() => {});
      this.playbackDone(playbackId);
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      await this.#ari.request('POST', `/channels/${this.id}/play/${playbackId}`, { media });
      await finished;
    } finally {
      signal.removeEventListener('abort', stop);
      this.#playbacks.delete(playbackId);
    }
  }

  protected async hangupImpl(): Promise<void> {
    await this.#ari.request('DELETE', `/channels/${this.id}`).catch(() => {});
  }

  playbackDone(playbackId: string): void {
    const resolve = this.#playbacks.get(playbackId);
    if (!resolve) return;
    this.#playbacks.delete(playbackId);
    resolve();
  }

  dtmf(digit: string): void {
    this.digitReceived(digit);
  }

  gone(): void {
    for (const resolve of this.#playbacks.values()) resolve();
    this.#playbacks.clear();
    this.markEnded();
  }
}

interface PendingDial {
  resolve: (result: DialResult) => void;
  timer: NodeJS.Timeout;
}

export class AsteriskTransport implements CallTransport {
  readonly name = 'asterisk';
  readonly tts: Tts;
  #cfg: AriConfig;
  #auth: string;
  #ws: WebSocket | null = null;
  #connected = false;
  #stopped = false;
  #lastError = '';
  #dials = new Map<string, PendingDial>();
  #calls = new Map<string, AriCall>();
  #onInbound: ((ring: InboundRing) => void) | null = null;

  constructor(cfg: AriConfig, tts: Tts) {
    if (!cfg.password) throw new Error('ARI_PASSWORD is not set (setup-host.sh prints it)');
    this.#cfg = cfg;
    this.tts = tts;
    this.#auth = `Basic ${Buffer.from(`${cfg.user}:${cfg.password}`).toString('base64')}`;
  }

  async start(onInbound: (ring: InboundRing) => void): Promise<void> {
    this.#onInbound = onInbound;
    this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#ws?.close();
  }

  async prepare(texts: string[]): Promise<void> {
    await Promise.all(texts.map((t) => this.tts.render(t)));
  }

  status(): TransportStatus {
    if (this.#connected) {
      return {
        ok: true,
        detail: `connected to Asterisk; gateway phone "${this.#cfg.device}"${this.#lastError ? `; last error: ${this.#lastError}` : ''}`,
      };
    }
    return { ok: false, detail: `not connected to Asterisk${this.#lastError ? `: ${this.#lastError}` : ''}` };
  }

  async request(method: string, path: string, query: Record<string, string> = {}): Promise<unknown> {
    const url = new URL(`/ari${path}`, this.#cfg.url);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const res = await fetch(url, {
      method,
      headers: { Authorization: this.#auth },
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`ARI ${method} ${path}: ${res.status} ${body.slice(0, 200)}`);
    return body ? JSON.parse(body) : null;
  }

  async dial(to: string, opts: DialOptions): Promise<DialResult> {
    if (!this.#connected) return { status: 'failed', detail: 'not connected to Asterisk' };
    const channelId = `hmg-${randomUUID()}`;
    const result = new Promise<DialResult>((resolve) => {
      // Backstop in case Asterisk never reports back on this channel.
      const timer = setTimeout(() => {
        if (!this.#dials.delete(channelId)) return;
        this.request('DELETE', `/channels/${channelId}`).catch(() => {});
        resolve({ status: 'no_answer', detail: 'no response from Asterisk' });
      }, (opts.ringSeconds + 30) * 1000);
      this.#dials.set(channelId, { resolve, timer });
    });
    log.info('ari', `Dialling ${to} for ${opts.purpose}`);
    try {
      // With `app` set, the channel enters our app (StasisStart) only once answered.
      await this.request('POST', '/channels', {
        endpoint: `Mobile/${this.#cfg.device}/${to}`,
        app: this.#cfg.app,
        appArgs: 'outbound',
        channelId,
        timeout: String(opts.ringSeconds),
      });
    } catch (err) {
      const pending = this.#dials.get(channelId);
      if (pending) {
        clearTimeout(pending.timer);
        this.#dials.delete(channelId);
      }
      this.#lastError = err instanceof Error ? err.message : String(err);
      log.error('ari', `Could not place the call to ${to} (is the phone connected? check: asterisk -rx "mobile show devices")`, err);
      return { status: 'failed', detail: this.#lastError };
    }
    return result;
  }

  #connect(): void {
    if (this.#stopped) return;
    const url = new URL('/ari/events', this.#cfg.url);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('app', this.#cfg.app);
    url.searchParams.set('api_key', `${this.#cfg.user}:${this.#cfg.password}`);
    url.searchParams.set('subscribeAll', 'false');

    const ws = new WebSocket(url);
    this.#ws = ws;
    ws.addEventListener('open', () => {
      this.#connected = true;
      this.#lastError = '';
      log.info('ari', `Connected to Asterisk at ${this.#cfg.url}`);
    });
    ws.addEventListener('message', (msg) => {
      try {
        this.#onEvent(JSON.parse(String(msg.data)) as AriEvent);
      } catch (err) {
        log.error('ari', 'Could not handle an Asterisk event', err);
      }
    });
    ws.addEventListener('error', () => {
      this.#lastError = 'cannot reach ARI (is Asterisk running with http.conf and ari.conf from host/asterisk?)';
    });
    ws.addEventListener('close', () => {
      if (this.#connected) log.warn('ari', 'Lost the connection to Asterisk; retrying');
      this.#connected = false;
      for (const call of this.#calls.values()) call.gone();
      this.#calls.clear();
      for (const pending of this.#dials.values()) {
        clearTimeout(pending.timer);
        pending.resolve({ status: 'failed', detail: 'lost the connection to Asterisk' });
      }
      this.#dials.clear();
      if (!this.#stopped) setTimeout(() => this.#connect(), 3000);
    });
  }

  #onEvent(ev: AriEvent): void {
    const channel = ev.channel;
    switch (ev.type) {
      case 'StasisStart': {
        if (!channel) return;
        const pending = this.#dials.get(channel.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.#dials.delete(channel.id);
          void this.#takeCall(channel.id).then((call) => pending.resolve({ status: 'answered', call }));
          return;
        }
        if (ev.args?.[0] === 'inbound') this.#inbound(channel);
        return;
      }
      case 'ChannelDtmfReceived':
        if (channel && ev.digit) this.#calls.get(channel.id)?.dtmf(ev.digit);
        return;
      case 'PlaybackFinished': {
        const target = ev.playback?.target_uri ?? '';
        if (ev.playback && target.startsWith('channel:')) {
          this.#calls.get(target.slice('channel:'.length))?.playbackDone(ev.playback.id);
        }
        return;
      }
      case 'StasisEnd':
      case 'ChannelDestroyed': {
        if (!channel) return;
        const pending = this.#dials.get(channel.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.#dials.delete(channel.id);
          const busy = ev.cause === CAUSE_BUSY;
          log.info('ari', `Call not answered (${ev.cause_txt ?? ev.cause ?? 'no cause given'})`);
          pending.resolve({ status: busy ? 'busy' : 'no_answer', detail: ev.cause_txt });
        }
        const call = this.#calls.get(channel.id);
        if (call) {
          this.#calls.delete(channel.id);
          call.gone();
        }
        return;
      }
    }
  }

  /** Called once a channel is talking, in either direction. */
  async #takeCall(channelId: string): Promise<AriCall> {
    const call = new AriCall(this, channelId);
    this.#calls.set(channelId, call);
    // Asterisk hangs up by itself after this, even if Core has crashed: protects the airtime.
    await this.request('POST', `/channels/${channelId}/variable`, {
      variable: 'TIMEOUT(absolute)',
      value: String(this.#cfg.maxCallSeconds),
    }).catch((err) => log.warn('ari', `Could not set the call time limit: ${err instanceof Error ? err.message : String(err)}`));
    // The Bluetooth audio link needs a moment after the call connects.
    await sleep(this.#cfg.answerSettleMs);
    return call;
  }

  #inbound(channel: AriChannel): void {
    const from = channel.caller?.number ?? '';
    log.info('ari', `Incoming call from ${from || 'a hidden number'}`);
    const ring: InboundRing = {
      id: channel.id,
      from,
      answer: async () => {
        await this.request('POST', `/channels/${channel.id}/answer`);
        return this.#takeCall(channel.id);
      },
      reject: async () => {
        await this.request('DELETE', `/channels/${channel.id}`, { reason: 'busy' }).catch(() => {});
      },
    };
    this.#onInbound?.(ring);
  }
}
