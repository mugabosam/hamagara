// Plain-text logs, easy to read in `journalctl -u hamagara-core`.

function stamp(): string {
  // sv-SE gives "2026-12-07 17:43:00" in the local time zone.
  return new Date().toLocaleString('sv-SE');
}

function quiet(): boolean {
  return process.env.LOG_LEVEL === 'silent';
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.stack ?? err.message;
  return String(err);
}

export const log = {
  info(scope: string, message: string): void {
    if (!quiet()) console.log(`${stamp()} [${scope}] ${message}`);
  },
  warn(scope: string, message: string): void {
    if (!quiet()) console.warn(`${stamp()} [${scope}] WARN ${message}`);
  },
  error(scope: string, message: string, err?: unknown): void {
    if (!quiet()) console.error(`${stamp()} [${scope}] ERROR ${message}${err === undefined ? '' : `: ${describe(err)}`}`);
  },
};
