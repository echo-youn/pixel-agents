import type { MonitorChanges } from '../../core/src/provider.js';
import type { AgentStateStore } from './agentStateStore.js';
import { MONITOR_END_SLACK_MS } from './constants.js';
import type { AgentState, LiveMonitor } from './types.js';

/**
 * A session's live monitors: watches it left running in the background, which
 * report to it between turns (CONTEXT.md: Monitoring). While an agent has one,
 * the office keeps it in its seat between turns (`agentMonitoring`).
 * The provider reads the transcript records (HookProvider.readMonitorChanges);
 * this module keeps the set and tells the office when it becomes empty or not.
 */

/**
 * The `agentMonitoring` message for an agent.
 * `scheduled` is true when every live monitor is a job that runs on a schedule:
 * the office then labels the agent "Scheduled" instead of "Monitoring".
 */
export function agentMonitoringMessage(id: number, agent: AgentState): Record<string, unknown> {
  const monitors = [...(agent.monitors?.values() ?? [])];
  return {
    type: 'agentMonitoring',
    id,
    monitoring: monitors.length > 0,
    scheduled: monitors.length > 0 && monitors.every((monitor) => monitor.scheduled),
  };
}

/** Run `change` on the agent's monitors and broadcast `agentMonitoring` when
 *  its message changed: the agent went from none to some or from some to none,
 *  or its live monitors became all scheduled jobs or stopped being so. */
function changeMonitors(
  agentId: number,
  agent: AgentState,
  agents: AgentStateStore,
  change: (monitors: Map<string, LiveMonitor>) => void,
): void {
  const monitors = (agent.monitors ??= new Map());
  const before = agentMonitoringMessage(agentId, agent);
  change(monitors);
  const after = agentMonitoringMessage(agentId, agent);
  if (before.monitoring !== after.monitoring || before.scheduled !== after.scheduled) {
    agents.broadcast(after);
  }
}

/** Apply the monitors one transcript record starts and ends. */
export function applyMonitorChanges(
  agentId: number,
  agent: AgentState,
  agents: AgentStateStore,
  changes: MonitorChanges,
): void {
  changeMonitors(agentId, agent, agents, (monitors) => {
    const ended = (agent.endedTaskIds ??= new Set());
    for (const taskId of changes.ended) {
      ended.add(taskId);
      monitors.delete(taskId);
    }
    // A start whose task already ended starts nothing: a monitor started from a
    // script has its start record written after its end notice.
    // A start that states no limit leaves a live monitor's known limit alone:
    // a scheduled job's runs are starts too, and only its creation states one.
    for (const { taskId, endsAt, scheduled } of changes.started) {
      if (ended.has(taskId)) continue;
      const known = monitors.get(taskId);
      monitors.set(taskId, { endsAt: endsAt ?? known?.endsAt, scheduled: scheduled === true });
    }
  });
}

/** End the agent's monitors whose latest end time passed MONITOR_END_SLACK_MS
 *  ago: no notice ended them (the session was interrupted, or the CLI wrote a
 *  notice this version does not know). */
export function endExpiredMonitors(
  agentId: number,
  agent: AgentState,
  agents: AgentStateStore,
  now: number,
): void {
  if (!agent.monitors?.size) return;
  changeMonitors(agentId, agent, agents, (monitors) => {
    for (const [taskId, { endsAt }] of monitors) {
      if (endsAt !== undefined && now > endsAt + MONITOR_END_SLACK_MS) monitors.delete(taskId);
    }
  });
}
