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
