import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HookProvider } from '../../core/src/provider.js';
import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { JSONL_POLL_INTERVAL_MS } from '../src/constants.js';
import { FileStateAdapter } from '../src/fileStateAdapter.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import type { IPty, PtyModule, PtySpawnOptions } from '../src/terminal/ptyModule.js';
import { PtySessionManager } from '../src/terminal/ptySessionManager.js';
import {
  endedTerminalAgents,
  launchStandaloneAgent,
  resumeTerminalAgents,
} from '../src/terminal/standaloneAgentLauncher.js';
import { sessionMarkersUnset } from '../src/terminal/terminalEnv.js';

/**
 * launchStandaloneAgent is the standalone counterpart of the VS Code adapter's
 * launchNewTerminal: it must register a store agent, spawn the provider's
 * launch command in a PTY, and clean everything up when that process exits.
 * These tests drive it with a REAL AgentRuntime + AgentStateStore (the launcher
 * mutates runtime maps directly, so faking them would just restate the
 * implementation) and a fake PTY module (spawning real processes would be slow
 * and platform-dependent -- see ptySessionManager.test.ts).
 */

class FakePty implements IPty {
  readonly pid = 4242;
  killSignals: Array<string | undefined> = [];
  private exitListener: ((e: { exitCode: number; signal?: number }) => void) | null = null;

  onData(): void {}
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): void {
    this.exitListener = listener;
  }
  write(): void {}
  resize(): void {}
  kill(signal?: string): void {
    this.killSignals.push(signal);
  }

  /** Test driver: simulate the process exiting on its own. */
  exit(exitCode = 0): void {
    this.exitListener?.({ exitCode });
  }
}

interface PtyHarness {
  manager: PtySessionManager;
  spawned: FakePty[];
  spawnArgs: Array<{ file: string; args: string[]; options: PtySpawnOptions }>;
}

function workingPtyManager(): PtyHarness {
  const spawned: FakePty[] = [];
  const spawnArgs: PtyHarness['spawnArgs'] = [];
  const module: PtyModule = {
    spawn: (file, args, options) => {
      spawnArgs.push({ file, args, options });
      const pty = new FakePty();
      spawned.push(pty);
      return pty;
    },
  };
  const manager = new PtySessionManager(() => ({ module, moduleId: 'fake-pty', reason: null }));
  return { manager, spawned, spawnArgs };
}

describe('launchStandaloneAgent', () => {
  let tempDir: string;
  let projectDir: string;
  let store: AgentStateStore;
  let runtime: AgentRuntime;
  let broadcasts: Array<Record<string, unknown>>;

  /** Real Claude provider with only the session-dir lookup redirected into the
   *  test's temp dir, so buildLaunchCommand stays the production one and the
   *  test asserts the actual launched command shape. */
  function provider(overrides: Partial<HookProvider> = {}): HookProvider {
    return { ...claudeProvider, getSessionDirs: () => [projectDir], ...overrides };
  }

  function launch(harness: PtyHarness, options = {}): number | null {
    return launchStandaloneAgent(
      { store, runtime, ptyManager: harness.manager, provider: provider() },
      options,
    );
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-launcher-test-'));
    projectDir = path.join(tempDir, 'project-sessions');
    fs.mkdirSync(projectDir, { recursive: true });
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider);
    broadcasts = [];
    store.on('broadcast', (message) => broadcasts.push(message));
  });

  afterEach(() => {
    vi.useRealTimers();
    runtime.dispose();
    store.dispose();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // ── Successful launch ────────────────────────────────────────

  it('resumes a past session: same id, --resume, its transcript read from the end, its old seat asked for', () => {
    const harness = workingPtyManager();
    const sessionId = '0b8a701c-400d-41ea-801f-40de5e070a8d';
    const transcript = path.join(projectDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcript, '{"type":"user"}\n{"type":"assistant"}\n');

    const id = launch(harness, {
      directoryPath: tempDir,
      palette: 3,
      resume: { sessionId, transcript, seatId: 'chair-7' },
    });

    const agent = store.get(id!);
    expect(agent?.sessionId).toBe(sessionId);
    expect(agent?.jsonlFile).toBe(transcript);
    expect(agent?.fileOffset).toBe(fs.statSync(transcript).size);
    expect(agent?.seatId).toBe('chair-7');
    expect(agent?.palette).toBe(3);
    expect(harness.spawnArgs[0].args).toEqual(['--resume', sessionId]);
  });

  it('a fresh launch reports an empty context (a full gauge) at once; a resume does not', () => {
    const harness = workingPtyManager();
    const id = launch(harness, { directoryPath: tempDir });
    expect(broadcasts).toContainEqual(
      expect.objectContaining({ type: 'agentContextUsage', id, contextTokens: 0 }),
    );
    expect(store.get(id!)?.contextReported).toBe(true);

    broadcasts.length = 0;
    const sessionId = '0b8a701c-400d-41ea-801f-40de5e070a8d';
    const transcript = path.join(projectDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcript, '{"type":"user"}\n');
    launch(harness, { directoryPath: tempDir, resume: { sessionId, transcript } });
    expect(broadcasts.some((m) => m.type === 'agentContextUsage')).toBe(false);
  });

  it('spawns the provider launch command in a PTY and registers the agent', () => {
    const harness = workingPtyManager();
    const cwd = path.join(tempDir, 'workspace');
    fs.mkdirSync(cwd);

    const id = launch(harness, { directoryPath: cwd });

    expect(id).toBe(1);
    const agent = store.get(1);
    expect(agent).toBeDefined();
    expect(agent?.isExternal).toBe(false);
    expect(agent?.projectDir).toBe(projectDir);
    expect(agent?.providerId).toBe(claudeProvider.id);
    expect(agent?.jsonlFile).toBe(path.join(projectDir, `${agent?.sessionId}.jsonl`));
    // Palette is assigned server-side like every other creation path, so the
    // agentCreated broadcast carries it and a reload restores the same look
    // without the webview having to persist a client-side pick.
    expect(agent?.palette).toBeTypeOf('number');
    expect(agent?.repeat).toBeTypeOf('number');

    // The real claude launch command, spawned in the requested cwd.

    expect(harness.spawnArgs).toHaveLength(1);
    expect(harness.spawnArgs[0].file).toBe('claude');
    expect(harness.spawnArgs[0].args).toEqual(['--session-id', agent?.sessionId]);
    expect(harness.spawnArgs[0].options.cwd).toBe(cwd);
    expect(harness.manager.has(1)).toBe(true);

    // Pre-registered so the project scanner won't mistake the new JSONL for /clear.
    expect(runtime.knownJsonlFiles.has(agent!.jsonlFile)).toBe(true);
    expect(runtime.activeAgentId.current).toBe(1);

    // The UI learns a terminal exists so the drawer opens a tab.
    expect(broadcasts).toContainEqual({ type: 'terminalSessionOpened', agentId: 1 });
  });

  it("never hands a launched agent the office's own CLI session markers", () => {
    // A server started from inside a Claude Code session inherits that
    // session's markers; passed on, the agent's CLI believes it is a child
    // session and saves no transcript (which the office reads).
    const markers = {
      CLAUDECODE: '1',
      CLAUDE_PID: '123',
      CLAUDE_EFFORT: 'high',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_EXECPATH: '/x/claude',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_SESSION_ID: 'abc',
      CLAUDE_CODE_SESSION_ATTENDED: '1',
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/s',
      CLAUDE_CODE_MESSAGING_TOKEN: 't',
    };
    const kept = {
      ANTHROPIC_MODEL: 'opus',
      CLAUDE_CODE_USE_BEDROCK: '1',
      PIXEL_TEST_KEPT: 'yes',
    };
    for (const [key, value] of Object.entries({ ...markers, ...kept })) vi.stubEnv(key, value);
    try {
      const harness = workingPtyManager();
      launch(harness);
      const env = harness.spawnArgs[0].options.env as Record<string, string>;
      for (const key of Object.keys(markers)) expect(env[key], key).toBeUndefined();
      for (const [key, value] of Object.entries(kept)) expect(env[key], key).toBe(value);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('VS Code unsets the same markers in the terminals it creates', () => {
    expect(
      sessionMarkersUnset(claudeProvider, {
        CLAUDECODE: '1',
        CLAUDE_CODE_SESSION_ID: 'abc',
        ANTHROPIC_API_KEY: 'k',
        PATH: '/bin',
      }),
    ).toEqual({ CLAUDECODE: null, CLAUDE_CODE_SESSION_ID: null });
  });

  it('wears the character picked from the roster even when it is taken, the copy in red clothes', () => {
    const harness = workingPtyManager();

    launch(harness, { palette: 2 });
    launch(harness, { palette: 2 });

    expect(store.get(1)).toMatchObject({ palette: 2, repeat: 0 });
    expect(store.get(2)).toMatchObject({ palette: 2, repeat: 1 });
  });

  it('ignores a picked character that is not in the roster', () => {
    const harness = workingPtyManager();

    launch(harness, { palette: 999 });

    const palette = store.get(1)?.palette;
    expect(palette).toBeTypeOf('number');
    expect(palette).not.toBe(999);
  });

  it('passes bypassPermissions through to the launch command', () => {
    const harness = workingPtyManager();

    launch(harness, { bypassPermissions: true });

    expect(harness.spawnArgs[0].args).toContain('--dangerously-skip-permissions');
  });

  // ── Refusal paths (each must leave the store and id counter untouched) ──

  it('returns null without burning an agent id when the terminal is unavailable', () => {
    const manager = PtySessionManager.disabled('no terminal in this test');

    const id = launchStandaloneAgent({ store, runtime, ptyManager: manager, provider: provider() });

    expect(id).toBeNull();
    expect(store.size).toBe(0);
    expect(store.nextAgentId.current).toBe(1);
    expect(broadcasts).toHaveLength(0);
  });

  it('returns null when the provider cannot build a launch command', () => {
    const harness = workingPtyManager();

    const id = launchStandaloneAgent(
      {
        store,
        runtime,
        ptyManager: harness.manager,
        provider: provider({ buildLaunchCommand: undefined }),
      },
      {},
    );

    expect(id).toBeNull();
    expect(store.size).toBe(0);
    expect(harness.spawnArgs).toHaveLength(0);
  });

  it('returns null when the provider returns no session dirs', () => {
    const harness = workingPtyManager();

    const id = launchStandaloneAgent(
      {
        store,
        runtime,
        ptyManager: harness.manager,
        provider: provider({ getSessionDirs: () => [] }),
      },
      {},
    );

    expect(id).toBeNull();
    expect(store.size).toBe(0);
    expect(harness.spawnArgs).toHaveLength(0);
  });

  it('rolls back the agent id when the PTY spawn throws', () => {
    const module: PtyModule = {
      spawn: () => {
        throw new Error('posix_spawnp failed');
      },
    };
    const manager = new PtySessionManager(() => ({ module, moduleId: 'fake-pty', reason: null }));

    const id = launchStandaloneAgent({ store, runtime, ptyManager: manager, provider: provider() });

    expect(id).toBeNull();
    expect(store.size).toBe(0);
    expect(store.nextAgentId.current).toBe(1);
  });

  // ── Process exit cleanup ─────────────────────────────────────

  it('removes the agent and announces the close when the process exits', () => {
    const harness = workingPtyManager();
    const id = launch(harness)!;

    harness.spawned[0].exit(3);

    expect(broadcasts).toContainEqual({ type: 'terminalSessionClosed', agentId: id, exitCode: 3 });
    expect(store.has(id)).toBe(false);
    expect(harness.manager.has(id)).toBe(false);
  });

  it("removes the Lead's teammates when its process exits", () => {
    const harness = workingPtyManager();
    const id = launch(harness)!;
    const lead = store.get(id)!;
    store.set(id + 1, { ...lead, id: id + 1, leadAgentId: id, agentName: 'review-helper' });

    harness.spawned[0].exit(0);

    expect(store.has(id)).toBe(false);
    expect(store.has(id + 1)).toBe(false);
  });

  // ── JSONL adoption poll ──────────────────────────────────────

  it('starts watching the session JSONL once it appears', () => {
    vi.useFakeTimers();
    const harness = workingPtyManager();
    const id = launch(harness)!;
    const agent = store.get(id)!;

    // File not there yet: the poll stays armed.
    vi.advanceTimersByTime(JSONL_POLL_INTERVAL_MS);
    expect(runtime.jsonlPollTimers.has(id)).toBe(true);

    fs.writeFileSync(agent.jsonlFile, '');
    vi.advanceTimersByTime(JSONL_POLL_INTERVAL_MS);

    expect(runtime.jsonlPollTimers.has(id)).toBe(false);
    expect(runtime.pollingTimers.has(id)).toBe(true);
  });

  it('does not adopt the JSONL of an agent that was closed while polling', () => {
    vi.useFakeTimers();
    const harness = workingPtyManager();
    const id = launch(harness)!;
    const agent = store.get(id)!;

    runtime.removeAgent(id);
    fs.writeFileSync(agent.jsonlFile, '');
    vi.advanceTimersByTime(JSONL_POLL_INTERVAL_MS);

    expect(runtime.jsonlPollTimers.has(id)).toBe(false);
    expect(runtime.pollingTimers.has(id)).toBe(false);
  });
});

/**
 * A server restart, in process: the terminals end with the server, and the
 * next server resumes their sessions from the saved agent list. Each "server"
 * here is a store + runtime over the same saved state (the isolated HOME).
 */
describe('resumeTerminalAgents', () => {
  let tempDir: string;
  let projectDir: string;
  const runtimes: AgentRuntime[] = [];
  const stores: AgentStateStore[] = [];

  function provider(): HookProvider {
    return { ...claudeProvider, getSessionDirs: () => [projectDir] };
  }

  /** One server's store and runtime over the saved state. */
  function office(): { store: AgentStateStore; runtime: AgentRuntime } {
    const store = new AgentStateStore();
    store.setAdapter(new FileStateAdapter({ namespace: 'standalone' }));
    const runtime = new AgentRuntime(store, claudeProvider);
    stores.push(store);
    runtimes.push(runtime);
    return { store, runtime };
  }

  /** Launch an agent in `tempDir` and give its session a transcript. */
  function launchWithTranscript(
    server: { store: AgentStateStore; runtime: AgentRuntime },
    harness: PtyHarness,
    palette?: number,
  ): { id: number; sessionId: string; transcript: string } {
    const id = launchStandaloneAgent(
      { ...server, ptyManager: harness.manager, provider: provider() },
      { directoryPath: tempDir, palette },
    )!;
    const agent = server.store.get(id)!;
    fs.writeFileSync(agent.jsonlFile, '{"type":"user"}\n');
    return { id, sessionId: agent.sessionId, transcript: agent.jsonlFile };
  }

  /** The next server: what it reads at startup, and its resume. */
  function restart(harness: PtyHarness): {
    store: AgentStateStore;
    runtime: AgentRuntime;
    resumed: number[];
  } {
    const next = office();
    const ended = endedTerminalAgents(next.store);
    const resumed = resumeTerminalAgents(
      { ...next, ptyManager: harness.manager, provider: provider() },
      ended,
    );
    return { ...next, resumed };
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-resume-test-'));
    projectDir = path.join(tempDir, 'project-sessions');
    fs.mkdirSync(projectDir, { recursive: true });
    new FileStateAdapter({ namespace: 'standalone' }).saveAgents([]);
  });

  afterEach(() => {
    for (const runtime of runtimes.splice(0)) runtime.dispose();
    for (const store of stores.splice(0)) store.dispose();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('a session the shutdown ended is resumed by the next server under its id and character, in its directory', () => {
    const first = office();
    const firstPty = workingPtyManager();
    launchWithTranscript(first, firstPty, 2);
    const second = launchWithTranscript(first, firstPty, 3);

    // The server stops, then its terminals exit.
    first.runtime.stop();
    for (const pty of firstPty.spawned) pty.exit(0);

    const nextPty = workingPtyManager();
    const next = restart(nextPty);

    expect(next.resumed).toEqual([second.id - 1, second.id]);
    const agent = next.store.get(second.id)!;
    expect(agent.sessionId).toBe(second.sessionId);
    expect(agent.jsonlFile).toBe(second.transcript);
    expect(agent.palette).toBe(3);
    expect(agent.isExternal).toBe(false);
    expect(nextPty.spawnArgs[1].args).toEqual(['--resume', second.sessionId]);
    expect(nextPty.spawnArgs[1].options.cwd).toBe(tempDir);
    expect(nextPty.manager.has(second.id)).toBe(true);
    // A fresh launch gets an id past the resumed ones.
    expect(next.store.nextAgentId.current).toBe(second.id + 1);
  });

  it("a session's own SessionEnd hook, arriving while the server stops, leaves it in the saved list", () => {
    const first = office();
    const firstPty = workingPtyManager();
    const launched = launchWithTranscript(first, firstPty);

    first.runtime.stop();
    first.runtime.handleHookEvent('claude', {
      hook_event_name: 'SessionEnd',
      session_id: launched.sessionId,
      reason: 'other',
    });
    firstPty.spawned[0].exit(0);

    expect(restart(workingPtyManager()).resumed).toEqual([launched.id]);
  });

  it('a session whose terminal exited before the shutdown is not resumed', () => {
    const first = office();
    const firstPty = workingPtyManager();
    launchWithTranscript(first, firstPty);

    firstPty.spawned[0].exit(0);
    first.runtime.stop();

    expect(restart(workingPtyManager()).resumed).toEqual([]);
  });

  it('a resumed session is in the office once: its transcript is known to the scans and a second resume does nothing', () => {
    const first = office();
    const firstPty = workingPtyManager();
    const launched = launchWithTranscript(first, firstPty);
    first.runtime.stop();
    firstPty.spawned[0].exit(0);

    const nextPty = workingPtyManager();
    const next = office();
    const ended = endedTerminalAgents(next.store);
    const deps = { ...next, ptyManager: nextPty.manager, provider: provider() };
    expect(resumeTerminalAgents(deps, ended)).toEqual([launched.id]);
    expect(resumeTerminalAgents(deps, ended)).toEqual([]);

    const withSession = [...next.store].filter(
      ([, agent]) => agent.sessionId === launched.sessionId,
    );
    expect(withSession).toHaveLength(1);
    expect(next.runtime.knownJsonlFiles.has(launched.transcript)).toBe(true);
    expect(nextPty.spawned).toHaveLength(1);
  });

  it('a session without a transcript, or whose directory is gone, is left out', () => {
    const first = office();
    const firstPty = workingPtyManager();
    const untitled = launchStandaloneAgent(
      { ...first, ptyManager: firstPty.manager, provider: provider() },
      { directoryPath: tempDir },
    )!;
    const goneDir = path.join(tempDir, 'gone');
    fs.mkdirSync(goneDir);
    const moved = launchStandaloneAgent(
      { ...first, ptyManager: firstPty.manager, provider: provider() },
      { directoryPath: goneDir },
    )!;
    fs.writeFileSync(first.store.get(moved)!.jsonlFile, '{"type":"user"}\n');
    first.runtime.stop();
    for (const pty of firstPty.spawned) pty.exit(0);
    fs.rmSync(goneDir, { recursive: true });

    const next = restart(workingPtyManager());
    expect(next.resumed).toEqual([]);
    expect(next.store.has(untitled)).toBe(false);
    expect(next.store.has(moved)).toBe(false);
  });

  it('a saved external agent is restored beside the resumed session, and neither takes the other id', () => {
    const first = office();
    const firstPty = workingPtyManager();
    const launched = launchWithTranscript(first, firstPty);
    first.runtime.stop();
    firstPty.spawned[0].exit(0);

    const externalTranscript = path.join(projectDir, 'e1f2a3b4-0000-4000-8000-000000000001.jsonl');
    fs.writeFileSync(externalTranscript, '{"type":"user"}\n');
    const adapter = new FileStateAdapter({ namespace: 'standalone' });
    adapter.saveAgents([
      ...adapter.loadAgents(),
      {
        id: launched.id + 5,
        sessionId: 'e1f2a3b4-0000-4000-8000-000000000001',
        terminalName: '',
        isExternal: true,
        jsonlFile: externalTranscript,
        projectDir,
      },
    ]);

    const next = restart(workingPtyManager());
    expect(next.resumed).toEqual([launched.id]);
    expect(next.store.get(launched.id + 5)?.isExternal).toBe(true);
    expect(next.store.nextAgentId.current).toBe(launched.id + 6);
    // Both are in the list the new server saved.
    expect(
      adapter
        .loadAgents()
        .map((p) => p.id)
        .sort((a, b) => a - b),
    ).toEqual([launched.id, launched.id + 5]);
  });

  it('nothing is resumed when the terminal is unavailable', () => {
    const first = office();
    const firstPty = workingPtyManager();
    launchWithTranscript(first, firstPty);
    first.runtime.stop();
    firstPty.spawned[0].exit(0);

    const next = office();
    const ended = endedTerminalAgents(next.store);
    expect(ended).toHaveLength(1);
    const disabled = PtySessionManager.disabled('off for this test');
    expect(
      resumeTerminalAgents({ ...next, ptyManager: disabled, provider: provider() }, ended),
    ).toEqual([]);
  });
});
