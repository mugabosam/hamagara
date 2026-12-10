// Must be first: loads .env and sets the time zone before any date is used.
import { config } from './config.ts';

import { type Brain, ClaudeBrain, LocalBrain } from './brain.ts';
import { Bridge } from './bridge.ts';
import { AppTransport } from './calls/app.ts';
import { Line } from './calls/line.ts';
import { parseSimScript, SimTransport } from './calls/sim.ts';
import type { CallTransport } from './calls/types.ts';
import type { AppContext } from './context.ts';
import { openDb } from './db.ts';
import { buildServer } from './http.ts';
import { defineJobs } from './jobs/index.ts';
import { ownerCall } from './jobs/owner.ts';
import { log } from './log.ts';
import { Scheduler } from './scheduler.ts';
import { SettingsStore } from './settings.ts';
import { Timeline } from './timeline.ts';

const db = openDb(config.dbPath);

const transport: CallTransport = config.transport === 'sim' ? new SimTransport(parseSimScript(config.simScript)) : new AppTransport();
const brain: Brain = config.brain === 'claude' ? new ClaudeBrain() : new LocalBrain();

const scheduler = new Scheduler(db);
const bridge = new Bridge(db);
const ctx: AppContext = {
  config,
  db,
  settings: new SettingsStore(db, config.seed),
  timeline: new Timeline(db),
  scheduler,
  transport,
  line: new Line(),
  brain,
  bridge,
  now: Date.now,
};
scheduler.attach(ctx);
bridge.attach(ctx);
defineJobs(scheduler);

const orphans = bridge.recover();
if (orphans > 0) log.info('core', `${orphans} permission request(s) from before the restart went back to the terminal`);

await transport.start((call) => void ownerCall(ctx, call));
scheduler.start();

const app = await buildServer(ctx);
await app.listen({ host: config.host, port: config.port });

log.info('core', `Hamagara Core on http://${config.host}:${config.port} (phone: ${transport.name}, brain: ${config.brain}, time zone: ${config.tz})`);
log.info('core', `You are ${ctx.settings.get().presence === 'away' ? 'away: Claude goes to your phone' : 'at the desk: Claude asks in the terminal'}`);
if (!config.apiToken) log.warn('core', 'API_TOKEN is empty: anything on this computer or your Tailscale network can use the API. Set it in .env.');

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info('core', `${signal}: shutting down`);
  scheduler.stop();
  await transport.stop();
  await app.close();
  db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
