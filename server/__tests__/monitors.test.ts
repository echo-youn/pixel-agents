import { beforeEach, describe, expect, it } from 'vitest';

import { resendAgentActivity } from '../src/agentActivityResend.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { MONITOR_END_SLACK_MS } from '../src/constants.js';
import { endExpiredMonitors } from '../src/monitors.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { readMonitorChanges } from '../src/providers/hook/claude/monitors.js';
import { processTranscriptLine, setHookProvider } from '../src/transcriptParser.js';
import type { AgentState } from '../src/types.js';

/**
 * Monitor records as Claude Code 2.1.332 writes them to a session's
 * transcript, cut down from real sessions (2026-11-26, 2026-12-10) to the
 * fields the provider reads plus the ones that tell the records apart.
 */
const TASK = 'bmi7q6wmc';
const STARTED_AT = '2026-11-26T05:58:40.343Z';
const TIMEOUT_MS = 1_800_000;

/** The Monitor tool's result. `toolUseId` is `toolu_…` for a direct call and
 *  `repl_…` (with empty content) for a call made from a script. */
function startRecord(taskId = TASK, toolUseId = 'toolu_01BvWvt6fY4LiZf5KzuoSvbN'): string {
  return JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          tool_use_id: toolUseId,
          type: 'tool_result',
          content: toolUseId.startsWith('repl_')
            ? ''
            : `Monitor started (task ${taskId}, expires in 30m unless the source ends first; you get one notice at expiry — re-arm if you still need the watch). You will be notified on each event.`,
        },
      ],
    },
    timestamp: STARTED_AT,
    toolUseResult: { taskId, timeoutMs: TIMEOUT_MS, persistent: false },
  });
}

function notice(body: string[]): string {
  return JSON.stringify({
    type: 'queue-operation',
    operation: 'enqueue',
    content: ['<task-notification>', ...body, '</task-notification>'].join('\n'),
  });
}

/** One event of a live monitor: its task id, no status. */
const eventNotice = (taskId = TASK): string =>
  notice([
    `<task-id>${taskId}</task-id>`,
    '<summary>Monitor event: "publish progress"</summary>',
    '<event>14:58:40 | lag 75,514</event>',
  ]);

/** The monitor's time limit ended it: no status either. */
const expiredNotice = (taskId = TASK): string =>
  notice([
    `<task-id>${taskId}</task-id>`,
    '<summary>Monitor event: "publish progress"</summary>',
    '<event>[Monitor expired after 30m with 6 events delivered. Re-arm it if you still need the watch.]</event>',
  ]);

/** The monitor's command exited by itself. */
const streamEndedNotice = (taskId = TASK): string =>
  notice([
    `<task-id>${taskId}</task-id>`,
    '<tool-use-id>toolu_01BvWvt6fY4LiZf5KzuoSvbN</tool-use-id>',
    `<output-file>/tmp/claude-1000/tasks/${taskId}.output</output-file>`,
    '<status>completed</status>',
    '<summary>Monitor "publish progress" stream ended</summary>',
    '<event>two</event>',
  ]);

/** The TaskStop tool's result; no notice follows it. */
function stoppedRecord(taskId = TASK): string {
  return JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_01E1SfmcUgsKQLgYhwb1wqEC', content: '' },
      ],
    },
    toolUseResult: {
      message: `Successfully stopped task: ${taskId} (while true; do sleep 30; done)`,
      task_id: taskId,
      task_type: 'local_bash',
      command: 'while true; do sleep 30; done',
    },
  });
}

/**
 * Scheduled-job records as Claude Code writes them (2.1.341 for the calls made
 * from a script, sessions of 2026-11-13 and 2026-12-10), cut down the same way.
 */
const JOB = '58487ddb';
const JOB_CREATED_AT = '2026-12-10T04:43:07.240Z';
const JOB_MAX_AGE_MS = 2_592_000_000;

/** The CronCreate tool's result. A direct call's content is a sentence and an
 *  older CLI's result has no `maxAgeMs`; a call made from a script has empty content. */
function jobRecord(result: Record<string, unknown>, content = ''): string {
  return JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'repl_84147465', content }],
    },
    timestamp: JOB_CREATED_AT,
    toolUseResult: result,
  });
}

const recurringJob = (id = JOB): string =>
  jobRecord({
    id,
    humanSchedule: 'Every 5 minutes',
    recurring: true,
    durable: false,
    nextFireAt: 1796878072177,
    maxAgeMs: JOB_MAX_AGE_MS,
  });

/** An older CLI's direct call: no `maxAgeMs`. */
const recurringJobWithoutLimit = (): string =>
  jobRecord(
    {
      id: 'cd58039e',
      humanSchedule: 'Every 3 minutes',
      recurring: true,
      durable: false,
      nextFireAt: 1794553092191.1814,
    },
    'Scheduled recurring job cd58039e (Every 3 minutes). Next run: Nov 13 3:58pm.',
  );

const oneShotJob = (): string =>
  jobRecord({
    id: '5e43a778',
    humanSchedule: '17 3 1 1 *',
    recurring: false,
    durable: false,
    nextFireAt: 1798741020000,
  });

/** The CronDelete tool's result. */
const jobDeleted = (id = JOB): string => jobRecord({ id });

/** One run of a job. */
const jobFired = (id = JOB, cron = '*/5 * * * *'): string =>
  JSON.stringify({
    type: 'system',
    subtype: 'scheduled_task_fire',
    content: 'Running scheduled task (Dec 10 1:47pm)',
    timestamp: '2026-12-10T04:47:52.272Z',
    taskId: id,
    cron,
    prompt: 'check the thread',
  });

function createAgent(): AgentState {
  return {
    id: 1,
    sessionId: 'session-1',
    terminalRef: undefined,
    isExternal: false,
    projectDir: '/tmp/project',
    jsonlFile: '/tmp/project/session-1.jsonl',
    fileOffset: 0,
    lineBuffer: '',
    activeToolIds: new Set(),
    activeToolStatuses: new Map(),
    activeToolNames: new Map(),
    activeSubagentToolIds: new Map(),
    activeSubagentToolNames: new Map(),
    backgroundSpawns: new Map(),
    isWaiting: false,
    permissionSent: false,
    hadToolsInTurn: false,
    lastDataAt: 0,
    linesProcessed: 0,
    seenUnknownRecordTypes: new Set(),
    hookDelivered: false,
    contextTokens: 0,
    maxContextTokens: 200_000,
  } as AgentState;
}

describe('readMonitorChanges (Claude)', () => {
  it('reads a start with the time the CLI ends the monitor at the latest', () => {
    expect(readMonitorChanges(JSON.parse(startRecord()))).toEqual({
      started: [{ taskId: TASK, endsAt: Date.parse(STARTED_AT) + TIMEOUT_MS }],
      ended: [],
    });
  });

  it('reads a start made from a script, whose tool result is empty', () => {
    const changes = readMonitorChanges(JSON.parse(startRecord('bpb612agc', 'repl_da13e0bc')));
    expect(changes?.started.map((m) => m.taskId)).toEqual(['bpb612agc']);
  });

  it('reads no change from an event of a live monitor', () => {
    expect(readMonitorChanges(JSON.parse(eventNotice()))).toBeNull();
  });

  it('reads an end from the expiry notice, the stream-ended notice and a TaskStop result', () => {
    for (const record of [expiredNotice(), streamEndedNotice(), stoppedRecord()]) {
      expect(readMonitorChanges(JSON.parse(record))).toEqual({ started: [], ended: [TASK] });
    }
  });

  it('reads a recurring scheduled job as a start, ending when the CLI deletes it', () => {
    expect(readMonitorChanges(JSON.parse(recurringJob()))).toEqual({
      started: [
        { taskId: JOB, endsAt: Date.parse(JOB_CREATED_AT) + JOB_MAX_AGE_MS, scheduled: true },
      ],
      ended: [],
    });
  });

  it('reads a recurring scheduled job with no stated limit as a start without an end time', () => {
    expect(readMonitorChanges(JSON.parse(recurringJobWithoutLimit()))).toEqual({
      started: [{ taskId: 'cd58039e', endsAt: undefined, scheduled: true }],
      ended: [],
    });
  });

  it('reads an end from a CronDelete result', () => {
    expect(readMonitorChanges(JSON.parse(jobDeleted()))).toEqual({ started: [], ended: [JOB] });
  });

  it('reads a run of a job and the recurring jobs of a job list as starts with no end time', () => {
    // A CronList result: a one-shot job has no `recurring`.
    const jobList = jobRecord({
      jobs: [
        {
          id: JOB,
          cron: '*/5 * * * *',
          recurring: true,
          durable: false,
          nextFireAt: 1796878072177,
        },
        { id: '5e43a778', cron: '17 3 1 1 *', durable: false, nextFireAt: 1798741020000 },
      ],
    });
    for (const record of [jobFired(), jobList]) {
      expect(readMonitorChanges(JSON.parse(record))).toEqual({
        started: [{ taskId: JOB, scheduled: true }],
        ended: [],
      });
    }
  });

  it('reads the creation of a one-shot job as an end', () => {
    expect(readMonitorChanges(JSON.parse(oneShotJob()))).toEqual({
      started: [],
      ended: ['5e43a778'],
    });
  });

  it('reads no change from a run under a one-shot cron, an empty job list or a failed delete', () => {
    const oneShotRun = jobFired('5e43a778', '17 3 1 1 *');
    const emptyList = jobRecord({ jobs: [] });
    const failedDelete = jobRecord({ error: "No scheduled job with id 'deadbeef'" });
    const otherId = jobRecord({ id: 'not-a-job-id' });
    for (const record of [oneShotRun, emptyList, failedDelete, otherId]) {
      expect(readMonitorChanges(JSON.parse(record))).toBeNull();
    }
  });

  it('reads no change from an ordinary tool result', () => {
    const record = {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_x', content: 'ok' }] },
      toolUseResult: { stdout: 'ok', stderr: '', interrupted: false },
    };
    expect(readMonitorChanges(record)).toBeNull();
  });
});

describe('an agent with a live monitor', () => {
  let store: AgentStateStore;
  let agent: AgentState;
  let monitoring: boolean[];

  /** Feed transcript lines to agent 1. */
  function feed(...lines: string[]): void {
    for (const line of lines) processTranscriptLine(1, line, store, new Map(), new Map());
  }

  beforeEach(() => {
    setHookProvider(claudeProvider);
    store = new AgentStateStore();
    agent = createAgent();
    store.set(1, agent);
    monitoring = [];
    store.on('broadcast', (message: Record<string, unknown>) => {
      if (message.type === 'agentMonitoring') monitoring.push(message.monitoring as boolean);
    });
  });

  it('is announced when its first monitor starts and stays so through events', () => {
    feed(startRecord(), eventNotice(), eventNotice());
    expect(monitoring).toEqual([true]);
  });

  it('stops monitoring on expiry, on the stream ending and on TaskStop', () => {
    const ends = { expired: expiredNotice, streamEnded: streamEndedNotice, stopped: stoppedRecord };
    for (const [taskId, end] of Object.entries(ends)) {
      monitoring.length = 0;
      feed(startRecord(taskId), end(taskId));
      expect(monitoring).toEqual([true, false]);
    }
  });

  it('keeps monitoring until its last monitor ends', () => {
    feed(startRecord('first'), startRecord('second'), stoppedRecord('first'));
    expect(monitoring).toEqual([true]);
    feed(expiredNotice('second'));
    expect(monitoring).toEqual([true, false]);
  });

  it('starts nothing from a start record written after its end (a monitor started from a script)', () => {
    feed(streamEndedNotice('bpb612agc'), startRecord('bpb612agc', 'repl_da13e0bc'));
    expect(monitoring).toEqual([]);
    expect(agent.monitors?.size).toBe(0);
  });

  it('keeps monitoring through the runs of a recurring scheduled job until it is deleted', () => {
    feed(recurringJob(), jobFired(), jobFired());
    expect(monitoring).toEqual([true]);
    feed(jobDeleted());
    expect(monitoring).toEqual([true, false]);
  });

  it('does not monitor for a one-shot scheduled job, nor when it runs', () => {
    feed(oneShotJob(), jobFired('5e43a778'));
    expect(monitoring).toEqual([]);
  });

  it('starts monitoring at the next run of a job created before it was watched', () => {
    feed(jobFired());
    expect(monitoring).toEqual([true]);
    feed(jobDeleted());
    expect(monitoring).toEqual([true, false]);
  });

  it('keeps the time the CLI deletes a job at through its runs', () => {
    feed(recurringJob(), jobFired());
    expect(agent.monitors?.get(JOB)?.endsAt).toBe(Date.parse(JOB_CREATED_AT) + JOB_MAX_AGE_MS);
  });

  it('says whether every live monitor is a scheduled job, and again when that changes', () => {
    const scheduled: unknown[] = [];
    store.on('broadcast', (message: Record<string, unknown>) => {
      if (message.type === 'agentMonitoring') scheduled.push(message.scheduled);
    });
    feed(recurringJob());
    expect(scheduled).toEqual([true]);
    feed(startRecord());
    expect(scheduled).toEqual([true, false]);
    feed(stoppedRecord());
    expect(scheduled).toEqual([true, false, true]);
    feed(jobDeleted());
    expect(scheduled).toEqual([true, false, true, false]);
    expect(monitoring).toEqual([true, true, true, false]);
  });

  it('ignores the end of a task that is no monitor', () => {
    feed(streamEndedNotice('bbackgroundbash'));
    expect(monitoring).toEqual([]);
  });

  it('stops monitoring once the time limit passed with no notice', () => {
    feed(startRecord());
    const endsAt = Date.parse(STARTED_AT) + TIMEOUT_MS;
    endExpiredMonitors(1, agent, store, endsAt + MONITOR_END_SLACK_MS);
    expect(monitoring).toEqual([true]);
    endExpiredMonitors(1, agent, store, endsAt + MONITOR_END_SLACK_MS + 1);
    expect(monitoring).toEqual([true, false]);
  });

  it('is told to a connecting office only while a monitor lives', () => {
    const sent = (): boolean[] => {
      const messages: Record<string, unknown>[] = [];
      resendAgentActivity((m) => messages.push(m), store);
      return messages
        .filter((m) => m.type === 'agentMonitoring')
        .map((m) => m.monitoring as boolean);
    };
    expect(sent()).toEqual([]);
    feed(startRecord());
    expect(sent()).toEqual([true]);
    feed(stoppedRecord());
    expect(sent()).toEqual([]);
  });
});
