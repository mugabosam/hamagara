import type { Scheduler } from '../scheduler.ts';
import { alarm } from './alarm.ts';
import { askCall, doneCall, permissionCall } from './claude.ts';
import { reminder } from './reminder.ts';
import { testCall } from './testCall.ts';

export function defineJobs(scheduler: Scheduler): void {
  scheduler.define('alarm', alarm);
  scheduler.define('reminder', reminder);
  scheduler.define('test_call', testCall);
  scheduler.define('ask_call', askCall);
  scheduler.define('permission_call', permissionCall);
  scheduler.define('done_call', doneCall);
}
