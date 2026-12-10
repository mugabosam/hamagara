// Connect Claude Code to Hamagara: HTTP hooks in a settings file, and the hamagara MCP server.
//
//   node scripts/install-claude.ts --dry-run      show what would change, change nothing
//   node scripts/install-claude.ts                install into ~/.claude/settings.json (backed up first)
//   node scripts/install-claude.ts --settings <file>   install into another settings file
//   node scripts/install-claude.ts --uninstall    take it all out again
//   --no-mcp                                      only the hooks; leave the MCP registration alone
//
// Reads PORT and API_TOKEN from core/.env, so run it after setting those.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const core = path.resolve(import.meta.dirname, '..');
const envFile = path.join(core, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const uninstall = args.includes('--uninstall');
const skipMcp = args.includes('--no-mcp');
const settingsArg = args.indexOf('--settings');
const settingsFile = settingsArg >= 0 && args[settingsArg + 1] ? path.resolve(args[settingsArg + 1]!) : path.join(os.homedir(), '.claude', 'settings.json');

const port = process.env.PORT?.trim() || '8640';
const token = process.env.API_TOKEN?.trim() || '';
const url = `http://127.0.0.1:${port}/bridge/hook`;
const mcpScript = path.join(core, 'src', 'mcp.ts');
const localClaude = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
const claudeBin = process.env.CLAUDE_BIN?.trim() || (existsSync(localClaude) ? localClaude : 'claude');

// Seconds. PermissionRequest stays open while your phone rings (Core holds it up to 55 minutes).
const EVENTS: Record<string, number> = {
  SessionStart: 10,
  UserPromptSubmit: 10,
  Stop: 10,
  SessionEnd: 5,
  PermissionRequest: 3600,
};

type HookGroup = { matcher?: string; hooks: { type: string; url?: string; [k: string]: unknown }[] };
type Settings = { hooks?: Record<string, HookGroup[]>; [k: string]: unknown };

const isOurs = (h: { type: string; url?: string }) => h.type === 'http' && typeof h.url === 'string' && h.url.includes('/bridge/hook');

function withoutOurs(settings: Settings): Settings {
  const hooks = { ...(settings.hooks ?? {}) };
  for (const [event, groups] of Object.entries(hooks)) {
    const kept = groups
      .map((g) => ({ ...g, hooks: g.hooks.filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  const out: Settings = { ...settings, hooks };
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return out;
}

function withOurs(settings: Settings): Settings {
  const base = withoutOurs(settings);
  const hooks = { ...(base.hooks ?? {}) };
  for (const [event, timeout] of Object.entries(EVENTS)) {
    const hook = { type: 'http', url, timeout, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) };
    hooks[event] = [...(hooks[event] ?? []), { hooks: [hook] }];
  }
  return { ...base, hooks };
}

const current: Settings = existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, 'utf8')) as Settings) : {};
const next = uninstall ? withoutOurs(current) : withOurs(current);
const mcpAdd = [claudeBin, 'mcp', 'add', '--scope', 'user', 'hamagara', '--', process.execPath, mcpScript];
const mcpRemove = [claudeBin, 'mcp', 'remove', '--scope', 'user', 'hamagara'];

if (dryRun) {
  console.log(`Settings file: ${settingsFile}\n`);
  console.log(JSON.stringify({ hooks: next.hooks ?? {} }, null, 2).replace(token || '\u0000', '<API_TOKEN>'));
  console.log(`\nMCP server: ${(uninstall ? mcpRemove : mcpAdd).map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`);
  console.log('\nDry run: nothing was changed.');
  process.exit(0);
}

if (existsSync(settingsFile)) {
  const backup = `${settingsFile}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(settingsFile, backup);
  console.log(`Backed up ${settingsFile} to ${backup}`);
} else {
  mkdirSync(path.dirname(settingsFile), { recursive: true });
}
writeFileSync(settingsFile, `${JSON.stringify(next, null, 2)}\n`);
console.log(`${uninstall ? 'Removed Hamagara hooks from' : 'Added Hamagara hooks to'} ${settingsFile}`);

const run = (cmd: string[]) => execFileSync(cmd[0]!, cmd.slice(1), { stdio: 'pipe' }).toString().trim();
if (!skipMcp) {
  try {
    run(mcpRemove);
  } catch {
    // not registered yet
  }
}
if (!uninstall && !skipMcp) {
  try {
    console.log(run(mcpAdd) || 'Registered the hamagara MCP server.');
  } catch (err) {
    console.error(`Could not register the MCP server automatically. Run this yourself:\n  ${mcpAdd.join(' ')}`);
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}

console.log(
  uninstall
    ? '\nDone. Restart Claude Code sessions to drop the hooks.'
    : '\nDone. Start Core (npm start), then restart Claude Code sessions so they pick up the hooks and the MCP server.' +
        `\nTo give a terminal session tasks by phone, start it with ${path.join(import.meta.dirname, process.platform === 'win32' ? 'claude-hamagara.cmd' : 'claude-hamagara.sh')} instead of claude.` +
        (token ? '' : '\nNote: API_TOKEN is empty in core/.env, so the hooks send no token.'),
);
