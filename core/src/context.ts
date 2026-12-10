import type { Brain } from './brain.ts';
import type { Bridge } from './bridge.ts';
import type { Line } from './calls/line.ts';
import type { CallTransport } from './calls/types.ts';
import type { Config } from './config.ts';
import type { DB } from './db.ts';
import type { Scheduler } from './scheduler.ts';
import type { SettingsStore } from './settings.ts';
import type { Timeline } from './timeline.ts';

/** Everything a job, call script or route needs. Built once in index.ts (or in a test). */
export interface AppContext {
  config: Config;
  db: DB;
  settings: SettingsStore;
  timeline: Timeline;
  scheduler: Scheduler;
  transport: CallTransport;
  line: Line;
  brain: Brain;
  bridge: Bridge;
  now: () => number;
}
