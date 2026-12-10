import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const envFile = path.join(root, '.env');
// Claude Code tasks started by phone get the environment you started Core with,
// not .env: an ANTHROPIC_API_KEY meant for the Brain must not switch Claude Code
// from your Claude login to API billing.
const shellEnv = { ...process.env };
if (existsSync(envFile)) process.loadEnvFile(envFile);
// An empty key would stop the Claude SDK from using your "ant auth login" sign-in.
if (process.env.ANTHROPIC_API_KEY?.trim() === '') delete process.env.ANTHROPIC_API_KEY;

// Node only notices a time-zone change made by assigning process.env.TZ,
// so assign it here (before any date is used) even when it came from .env.
process.env.TZ = process.env.TZ?.trim() || 'Africa/Kigali';

function str(name: string, fallback = ''): string {
  return process.env[name]?.trim() || fallback;
}

function num(name: string, fallback: number): number {
  const raw = str(name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

function list(name: string): string[] {
  return str(name).split(',').map((x) => x.trim()).filter(Boolean);
}

function oneOf<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const value = str(name, fallback);
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`${name} must be one of ${allowed.join(', ')}; got "${value}"`);
  return value as T;
}

const defaultClaude = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');

export const config = {
  root,
  /** 0.0.0.0 lets the phone reach Core over Tailscale; ALLOWED_NETS still limits who gets in. */
  host: str('HOST', '127.0.0.1'),
  port: num('PORT', 8640),
  apiToken: str('API_TOKEN'),
  /** Besides this machine and Tailscale (100.64.0.0/10), e.g. "192.168.1.0/24" for testing on home Wi-Fi. */
  allowedNets: list('ALLOWED_NETS'),
  dbPath: path.resolve(root, str('DB_PATH', 'data/hamagara.db')),
  tz: process.env.TZ,

  /** app = the Hamagara phone app; sim = calls printed in the terminal. */
  transport: oneOf('CALL_TRANSPORT', ['app', 'sim'] as const, 'app'),
  simScript: list('SIM_SCRIPT'),
  /** claude = Claude API understands what you say; local = simple word matching only. */
  brain: oneOf('BRAIN', ['claude', 'local'] as const, 'claude'),
  claudeBin: str('CLAUDE_BIN', existsSync(defaultClaude) ? defaultClaude : 'claude'),
  /** Environment for the claude processes Core starts. */
  claudeEnv: shellEnv,

  /** Starting values for settings the app can change later (see settings.ts). */
  seed: {
    /** "22:00-06:00", or "off". */
    quietHours: /^(off|none)$/i.test(str('QUIET_HOURS')) ? null : str('QUIET_HOURS', '22:00-06:00'),
  },
};

export type Config = typeof config;
