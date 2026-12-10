import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

export interface Tts {
  /** Returns an Asterisk media URI ("sound:hamagara/abc123") for the spoken text. */
  render(text: string): Promise<string>;
}

export interface PiperConfig {
  piperBin: string;
  piperModel: string;
  soxBin: string;
  /** A folder inside Asterisk's sounds directory, e.g. /var/lib/asterisk/sounds/hamagara */
  soundsDir: string;
  /** That folder's name as Asterisk sees it, e.g. "hamagara" */
  soundPrefix: string;
}

/**
 * Local text-to-speech with Piper, resampled with sox to 8 kHz mono WAV
 * (what Asterisk plays natively; a phone call carries no more than that).
 * Results are cached by content, so repeated phrases are instant.
 */
export class PiperTts implements Tts {
  #cfg: PiperConfig;
  #inflight = new Map<string, Promise<string>>();

  constructor(cfg: PiperConfig) {
    if (!cfg.piperModel) throw new Error('PIPER_MODEL is not set. Point it at a Piper voice (.onnx); see host/README.md');
    this.#cfg = cfg;
    mkdirSync(cfg.soundsDir, { recursive: true });
  }

  render(text: string): Promise<string> {
    const clean = text.replace(/\s+/g, ' ').trim();
    const name = createHash('sha1').update(`${this.#cfg.piperModel}\n${clean}`).digest('hex').slice(0, 20);
    const uri = `sound:${this.#cfg.soundPrefix}/${name}`;
    const target = path.join(this.#cfg.soundsDir, `${name}.wav`);
    if (existsSync(target)) return Promise.resolve(uri);
    let pending = this.#inflight.get(name);
    if (!pending) {
      pending = this.#synthesize(clean, target)
        .then(() => uri)
        .finally(() => this.#inflight.delete(name));
      this.#inflight.set(name, pending);
    }
    return pending;
  }

  async #synthesize(text: string, target: string): Promise<void> {
    const raw = `${target}.${process.pid}.piper.wav`;
    const tmp = `${target}.${process.pid}.tmp.wav`;
    try {
      await run(this.#cfg.piperBin, ['-m', this.#cfg.piperModel, '-f', raw], text);
      await run(this.#cfg.soxBin, [raw, '-r', '8000', '-c', '1', '-b', '16', tmp, 'norm', '-3']);
      renameSync(tmp, target); // atomic: Asterisk never sees half a file
    } finally {
      rmSync(raw, { force: true });
      rmSync(tmp, { force: true });
    }
  }
}

function run(cmd: string, args: string[], stdin?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on('error', (err) => reject(new Error(`Could not run ${cmd}: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited with code ${code}: ${stderr.trim().slice(-500)}`));
    });
    child.stdin.end(stdin ?? '');
  });
}
