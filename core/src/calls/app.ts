import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { log } from '../log.ts';
import {
  type ActiveCall,
  BaseCall,
  CallEnded,
  type CallRequest,
  type CallTransport,
  type DialResult,
  type Notice,
  type Reply,
  type Step,
  type TransportStatus,
} from './types.ts';

// Plan B: calls go to the Hamagara app over the internet (through Tailscale).
//
//   /app/ws              The phone's background service keeps this open. Core sends
//                        "ring", "cancel" and "notify" here; the phone sends "decline".
//   /app/calls/:id/ws    Opened by the call screen once you accept (or when you call
//                        Hamagara). Core sends "step" and "end"; the phone sends "done"
//                        (with your answer) and "hangup".
//   POST /app/calls      You tap "Call Hamagara": returns a call id to connect to.
//   POST /app/calls/:id/decline   Decline from the ringing screen.

const OPEN = 1; // WebSocket.OPEN

function parseReply(raw: unknown): Reply {
  const r = raw as { kind?: unknown; key?: unknown; text?: unknown } | null;
  if (r?.kind === 'key' && typeof r.key === 'string' && /^[0-9*#]{1,12}$/.test(r.key)) return { kind: 'key', key: r.key };
  if (r?.kind === 'speech' && typeof r.text === 'string' && r.text.trim()) return { kind: 'speech', text: r.text.trim().slice(0, 1000) };
  return { kind: 'timeout' };
}

function parse(data: unknown): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(String(data));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

class AppCall extends BaseCall {
  readonly title: string;
  #socket: WebSocket | null = null;

  constructor(id: string, title: string) {
    super(id);
    this.title = title;
  }

  attach(socket: WebSocket, onEnd: () => void): void {
    this.#socket = socket;
    socket.on('message', (data) => {
      const msg = parse(data);
      if (msg?.type === 'done' && typeof msg.stepId === 'string') this.complete(msg.stepId, parseReply(msg.reply));
      if (msg?.type === 'hangup') socket.close(1000);
    });
    socket.on('close', () => {
      this.markEnded();
      onEnd();
    });
  }

  protected send(step: Step): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== OPEN) throw new CallEnded();
    socket.send(JSON.stringify({ type: 'step', step }));
  }

  protected async close(): Promise<void> {
    const socket = this.#socket;
    if (socket?.readyState === OPEN) {
      socket.send(JSON.stringify({ type: 'end' }));
      socket.close(1000);
    }
  }
}

interface Device {
  name: string;
  since: number;
  lastSeen: number;
}

interface Ringing {
  call: AppCall;
  timer: NodeJS.Timeout;
  resolve: (result: DialResult) => void;
}

export class AppTransport implements CallTransport {
  readonly name = 'app';
  #devices = new Map<WebSocket, Device>();
  #ringing = new Map<string, Ringing>();
  #waitingIn = new Map<string, { call: AppCall; timer: NodeJS.Timeout }>();
  #onCallIn: ((call: ActiveCall) => void) | null = null;
  #heartbeat: NodeJS.Timeout | null = null;

  async start(onCallIn: (call: ActiveCall) => void): Promise<void> {
    this.#onCallIn = onCallIn;
    // Ping every phone; drop ones that stopped answering so status() stays honest.
    this.#heartbeat = setInterval(() => {
      const now = Date.now();
      for (const [socket, device] of this.#devices) {
        if (now - device.lastSeen > 75_000) socket.terminate();
        else if (socket.readyState === OPEN) socket.ping();
      }
    }, 30_000);
  }

  async stop(): Promise<void> {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    for (const socket of this.#devices.keys()) socket.close(1001);
  }

  status(): TransportStatus {
    if (this.#devices.size === 0) return { ok: false, detail: 'the Hamagara app is not connected' };
    const now = Date.now();
    const list = [...this.#devices.values()].map((d) => `${d.name} (seen ${Math.round((now - d.lastSeen) / 1000)}s ago)`);
    return { ok: true, detail: `phone connected: ${list.join(', ')}` };
  }

  async notify(notice: Notice): Promise<boolean> {
    return this.#broadcast({ type: 'notify', ...notice }) > 0;
  }

  async dial(req: CallRequest): Promise<DialResult> {
    if (this.#devices.size === 0) return { status: 'offline', detail: 'the Hamagara app is not connected' };
    const callId = randomBytes(8).toString('hex');
    const call = new AppCall(callId, req.title);
    log.info('app', `Ringing the phone: "${req.title}" (${req.purpose})`);
    return new Promise<DialResult>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.#ringing.delete(callId)) return;
        this.#broadcast({ type: 'cancel', callId });
        log.info('app', `No answer after ${req.ringSeconds}s`);
        resolve({ status: 'no_answer' });
      }, req.ringSeconds * 1000);
      this.#ringing.set(callId, { call, timer, resolve });
      this.#broadcast({ type: 'ring', callId, title: req.title, ringSeconds: req.ringSeconds });
    });
  }

  /** Routes for the app. Register inside a plugin scope after @fastify/websocket. */
  routes(app: FastifyInstance): void {
    app.get('/app/ws', { websocket: true }, (socket) => this.#device(socket));

    app.get('/app/calls/:id/ws', { websocket: true }, (socket, req) => {
      this.#attach(socket, (req.params as { id: string }).id);
    });

    app.post('/app/calls', async (_req, reply) => {
      const callId = randomBytes(8).toString('hex');
      const call = new AppCall(callId, 'You called Hamagara');
      // The call screen has 30 seconds to connect.
      const timer = setTimeout(() => this.#waitingIn.delete(callId), 30_000);
      this.#waitingIn.set(callId, { call, timer });
      return reply.code(201).send({ callId });
    });

    app.post('/app/calls/:id/decline', async (req, reply) => {
      const ok = this.#decline((req.params as { id: string }).id);
      return ok ? { ok: true } : reply.code(404).send({ error: 'No ringing call with that id' });
    });
  }

  #device(socket: WebSocket): void {
    const device: Device = { name: 'phone', since: Date.now(), lastSeen: Date.now() };
    this.#devices.set(socket, device);
    log.info('app', `Phone connected (${this.#devices.size} connected)`);
    socket.on('pong', () => {
      device.lastSeen = Date.now();
    });
    socket.on('message', (data) => {
      device.lastSeen = Date.now();
      const msg = parse(data);
      if (!msg) return;
      if (msg.type === 'hello' && typeof msg.device === 'string') device.name = msg.device.slice(0, 40);
      if (msg.type === 'decline' && typeof msg.callId === 'string') this.#decline(msg.callId);
      if (msg.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
    });
    socket.on('close', () => {
      this.#devices.delete(socket);
      log.info('app', `Phone disconnected (${this.#devices.size} connected)`);
    });
    // Ring again on reconnect, in case the phone dropped off while a call was ringing.
    for (const [callId, ringing] of this.#ringing) {
      socket.send(JSON.stringify({ type: 'ring', callId, title: ringing.call.title, ringSeconds: 30 }));
    }
  }

  #attach(socket: WebSocket, callId: string): void {
    const ringing = this.#ringing.get(callId);
    if (ringing) {
      clearTimeout(ringing.timer);
      this.#ringing.delete(callId);
      this.#broadcast({ type: 'cancel', callId }); // stop it ringing on any other phone
      ringing.call.attach(socket, () => {});
      log.info('app', 'Call answered');
      ringing.resolve({ status: 'answered', call: ringing.call });
      return;
    }
    const waiting = this.#waitingIn.get(callId);
    if (waiting) {
      clearTimeout(waiting.timer);
      this.#waitingIn.delete(callId);
      waiting.call.attach(socket, () => {});
      log.info('app', 'You called Hamagara');
      this.#onCallIn?.(waiting.call);
      return;
    }
    socket.close(4404, 'unknown or expired call');
  }

  #decline(callId: string): boolean {
    const ringing = this.#ringing.get(callId);
    if (!ringing) return false;
    clearTimeout(ringing.timer);
    this.#ringing.delete(callId);
    this.#broadcast({ type: 'cancel', callId });
    log.info('app', 'Call declined');
    ringing.resolve({ status: 'declined' });
    return true;
  }

  #broadcast(msg: object): number {
    const text = JSON.stringify(msg);
    let sent = 0;
    for (const socket of this.#devices.keys()) {
      if (socket.readyState === OPEN) {
        socket.send(text);
        sent++;
      }
    }
    return sent;
  }
}
