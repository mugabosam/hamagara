import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { DB } from './db.ts';

export type Presence = 'desk' | 'away';

export interface Settings {
  /**
   * desk: you're at the computer. Permission prompts stay in the terminal and
   *       questions go to the chat; Hamagara only calls if Claude finishes and you
   *       don't reply within deskGraceMinutes.
   * away: Hamagara handles everything by phone.
   */
  presence: Presence;
  /** At the desk, call this long after Claude finishes if you haven't replied. 0 = a notification instead. */
  deskGraceMinutes: number;
  /** Questions arriving within this window share one call. */
  askGroupSeconds: number;
  /** "22:00-06:00", or null for none. Alarms and urgent items ignore it. */
  quietHours: string | null;
  /** Project name → folder, for tasks started by phone. Projects Claude has worked in are added automatically. */
  projects: Record<string, string>;
  alarm: { ringSeconds: number; retryMinutes: number; maxAttempts: number; snoozeMinutes: number };
  reminder: { ringSeconds: number; retryMinutes: number; maxAttempts: number };
  claude: { ringSeconds: number; retryMinutes: number; maxAttempts: number };
  languages: string[];
}

export type SettingsSeed = Pick<Settings, 'quietHours'>;

const BASE: Omit<Settings, keyof SettingsSeed> = {
  presence: 'desk',
  deskGraceMinutes: 3,
  askGroupSeconds: 60,
  projects: {},
  alarm: { ringSeconds: 45, retryMinutes: 3, maxAttempts: 6, snoozeMinutes: 10 },
  reminder: { ringSeconds: 40, retryMinutes: 10, maxAttempts: 3 },
  claude: { ringSeconds: 45, retryMinutes: 5, maxAttempts: 4 },
  languages: ['en'],
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Settings live in the database; the .env values are only the starting point. */
export class SettingsStore {
  #db: DB;
  #defaults: Settings;

  constructor(db: DB, seed: SettingsSeed) {
    this.#db = db;
    this.#defaults = { ...structuredClone(BASE), ...seed };
  }

  get(): Settings {
    const out = structuredClone(this.#defaults) as unknown as Record<string, unknown>;
    const rows = this.#db.prepare("SELECT key, value FROM settings WHERE key != 'pinHash'").all() as { key: string; value: string }[];
    for (const { key, value } of rows) {
      if (!(key in out)) continue;
      const stored: unknown = JSON.parse(value);
      const base = out[key];
      // `projects` is replaced whole so a project can be removed.
      out[key] = key !== 'projects' && isPlainObject(base) && isPlainObject(stored) ? { ...base, ...stored } : stored;
    }
    return out as unknown as Settings;
  }

  update(patch: Partial<Settings>): Settings {
    const current = this.get() as unknown as Record<string, unknown>;
    const upsert = this.#db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    );
    this.#db.transaction(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (!(key in current) || value === undefined) continue;
        const base = current[key];
        const merged = key !== 'projects' && isPlainObject(base) && isPlainObject(value) ? { ...base, ...value } : value;
        upsert.run(key, JSON.stringify(merged));
      }
    })();
    return this.get();
  }

  // ----- PIN for high-risk approvals (stored as a salted scrypt hash) -----

  hasPin(): boolean {
    return this.#db.prepare("SELECT 1 FROM settings WHERE key = 'pinHash'").get() !== undefined;
  }

  setPin(pin: string): void {
    const salt = randomBytes(16);
    const hash = scryptSync(pin, salt, 32);
    const value = JSON.stringify(`${salt.toString('hex')}:${hash.toString('hex')}`);
    this.#db
      .prepare("INSERT INTO settings (key, value) VALUES ('pinHash', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run(value);
  }

  checkPin(pin: string): boolean {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = 'pinHash'").get() as { value: string } | undefined;
    if (!row) return false;
    const [saltHex, hashHex] = (JSON.parse(row.value) as string).split(':');
    const expected = Buffer.from(hashHex ?? '', 'hex');
    const actual = scryptSync(pin, Buffer.from(saltHex ?? '', 'hex'), 32);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
}
