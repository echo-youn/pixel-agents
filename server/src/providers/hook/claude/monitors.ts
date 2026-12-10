import { isRecord } from '../../../../../core/src/isRecord.js';
import type { MonitorChanges } from '../../../../../core/src/provider.js';

/** A monitor's last notice when its time limit ends it; this notice has no `<status>`. */
const EXPIRED_EVENT = /<event>\[Monitor expired/;
/** Every notice that ends a background task by itself (a monitor whose command
 *  exited) carries a `<status>`; a monitor's per-event notices carry none. */
const STATUS = /<status>/;
/** A TaskStop result's message for a task it stopped. */
const STOPPED_MESSAGE = /^Successfully stopped task/;
/** A scheduled job's id, as CronCreate mints it. */
const JOB_ID = /^[0-9a-f]{8}$/;
/** A cron expression that pins minute, hour, day of month and month to one
 *  value each: the form of a one-shot job's. */
const ONE_SHOT_CRON = /^\d+\s+\d+\s+\d+\s+\d+\s/;

/**
 * Read the monitors a Claude Code transcript record starts or ends.
 *
 * - Start: the Monitor tool's result record, whose `toolUseResult` is
 *   `{ taskId, timeoutMs, persistent }`. The tool's name is not read: a call
 *   made from a script has another tool's id and name on its tool_use.
 * - End by itself (its command exited): an `enqueue` queue-operation notice
 *   with the task id and a `<status>`.
 * - End by its time limit: a notice with the task id and "[Monitor expired".
 * - End by TaskStop: the TaskStop result record, whose `toolUseResult` is
 *   `{ task_id, message: "Successfully stopped task…" }`. No notice follows it.
 *
 * A recurring scheduled job (CronCreate) is a monitor too: the session runs its
 * prompt between turns until the job is deleted.
 *
 * - Start: the CronCreate result record, whose `toolUseResult` is
 *   `{ id, humanSchedule, recurring: true, nextFireAt, maxAgeMs? }`. The CLI
 *   deletes the job `maxAgeMs` after creating it; older versions state no limit.
 * - Start, for a session watched from after its job was created: a run of the
 *   job (a `system` record, subtype `scheduled_task_fire`, with `taskId` and
 *   `cron`), and each recurring job of a CronList result (`{ jobs: [...] }`).
 *   Neither states a limit.
 * - A one-shot job (`recurring: false`) is no monitor, its only run is a turn.
 *   Its CronCreate result is read as an end, so that its run starts nothing. A
 *   run record does not say whether its job recurs: a run whose `cron` pins
 *   minute, hour, day and month, the form a one-shot job is given, starts nothing.
 * - End: the CronDelete result record, whose `toolUseResult` is `{ id }` alone.
 *
 * @returns null when the record starts and ends none. `ended` may name tasks
 *   that are not monitors (a background command's notice has the same form).
 */
export function readMonitorChanges(record: Record<string, unknown>): MonitorChanges | null {
  if (record.type === 'queue-operation') {
    if (record.operation !== 'enqueue' || typeof record.content !== 'string') return null;
    const ended = record.content
      .split('<task-notification>')
      .filter((notice) => STATUS.test(notice) || EXPIRED_EVENT.test(notice))
      .flatMap((notice) => [...notice.matchAll(/<task-id>(.*?)<\/task-id>/g)].map((m) => m[1]));
    return ended.length > 0 ? { started: [], ended } : null;
  }
  if (record.type === 'system') {
    const runsRecurringJob =
      record.subtype === 'scheduled_task_fire' &&
      typeof record.taskId === 'string' &&
      typeof record.cron === 'string' &&
      !ONE_SHOT_CRON.test(record.cron);
    return runsRecurringJob
      ? { started: [{ taskId: record.taskId as string, scheduled: true }], ended: [] }
      : null;
  }
  if (record.type !== 'user' || !isRecord(record.toolUseResult)) return null;
  const result = record.toolUseResult;
  if (
    typeof result.taskId === 'string' &&
    typeof result.timeoutMs === 'number' &&
    'persistent' in result
  ) {
    const startedAt = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    const endsAt = (Number.isNaN(startedAt) ? Date.now() : startedAt) + result.timeoutMs;
    return { started: [{ taskId: result.taskId, endsAt }], ended: [] };
  }
  if (
    typeof result.id === 'string' &&
    typeof result.humanSchedule === 'string' &&
    typeof result.nextFireAt === 'number'
  ) {
    if (result.recurring !== true) return { started: [], ended: [result.id] };
    const createdAt = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    const endsAt =
      typeof result.maxAgeMs === 'number'
        ? (Number.isNaN(createdAt) ? Date.now() : createdAt) + result.maxAgeMs
        : undefined;
    return { started: [{ taskId: result.id, endsAt, scheduled: true }], ended: [] };
  }
  if (Array.isArray(result.jobs)) {
    const started = result.jobs
      .filter((job) => isRecord(job) && typeof job.id === 'string' && job.recurring === true)
      .map((job) => ({ taskId: (job as { id: string }).id, scheduled: true }));
    return started.length > 0 ? { started, ended: [] } : null;
  }
  // The id's form is checked because `{ id }` is a shape other tools' results
  // can have, and every ended id blocks a later start under that id.
  if (typeof result.id === 'string' && JOB_ID.test(result.id) && Object.keys(result).length === 1) {
    return { started: [], ended: [result.id] };
  }
  if (
    typeof result.task_id === 'string' &&
    typeof result.message === 'string' &&
    STOPPED_MESSAGE.test(result.message)
  ) {
    return { started: [], ended: [result.task_id] };
  }
  return null;
}
