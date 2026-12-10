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
 *   A one-shot job (`recurring: false`) starts nothing: its only run is a turn.
 * - End: the CronDelete result record, whose `toolUseResult` is `{ id }` alone.
 *   A job's runs (`scheduled_task_fire` records) end nothing.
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
    typeof result.nextFireAt === 'number' &&
    result.recurring === true
  ) {
    const createdAt = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    const endsAt =
      typeof result.maxAgeMs === 'number'
        ? (Number.isNaN(createdAt) ? Date.now() : createdAt) + result.maxAgeMs
        : undefined;
    return { started: [{ taskId: result.id, endsAt }], ended: [] };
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
