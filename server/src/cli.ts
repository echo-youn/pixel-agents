#!/usr/bin/env node

/**
 * Standalone CLI entry point: `npx pixel-agents`
 *
 * Starts the Fastify server in standalone mode with SPA serving and WebSocket.
 * Loads all assets (PNGs -> SpriteData) on startup and caches in memory.
 * Each connecting WebSocket client receives the full state on webviewReady.
 */

import * as path from 'path';

import { AgentRuntime } from './agentRuntime.js';
import { AgentStateStore } from './agentStateStore.js';
import {
  buildAssetCache,
  loadAllFurniture,
  loadAllPets,
  loadExternalCharacters,
} from './assetReload.js';
import {
  backgroundServerArgs,
  logTail,
  serverLogFile,
  startBackgroundServer,
  stopServers,
} from './backgroundStart.js';
import { getCharacterProfiles, watchCharacterProfiles } from './characterProfilesPersistence.js';
import type { AssetCache, ReloadAssetsSideEffect } from './clientMessageHandler.js';
import {
  getHooksConsent,
  getHooksEnabled,
  grantHooksConsent,
  readConfig,
} from './configPersistence.js';
import {
  BACKGROUND_START_LOG_TAIL_LINES,
  MAX_PORT,
  MIN_PORT,
  PTY_HOST_SCRIPT,
  TERMINAL_DISABLED_BY_FLAG_REASON,
  WILDCARD_HOSTNAMES,
} from './constants.js';
import { FileStateAdapter } from './fileStateAdapter.js';
import { seedDefaultMaps, watchMaps } from './mapsPersistence.js';
import {
  claudeProvider,
  copyHookScript,
  hookProviderById,
  hookProviders,
} from './providers/index.js';
import { PixelAgentsServer } from './server.js';
import {
  defaultPtyHostSocket,
  ptyHostLogFile,
  socketPathProblem,
} from './terminal/ptyHostProtocol.js';
import { PtySessionManager } from './terminal/ptySessionManager.js';
import { RemotePtySessions, startPtyHostProcess } from './terminal/remotePtySessions.js';
import {
  endedTerminalAgents,
  reattachTerminalAgents,
  resumeTerminalAgents,
} from './terminal/standaloneAgentLauncher.js';
import type { TerminalSessions } from './terminal/terminalSessions.js';
import { isLoopbackHost, normalizeHostname } from './wsAuth.js';

// ── Argument parsing ──────────────────────────────────────────

export interface CliArgs {
  /** Unset -> ephemeral (OS-assigned) port, so multiple standalone instances
   *  can run at once without a collision. --port picks a fixed one. */
  port?: number;
  host: string;
  /** False when --no-terminal was passed: the office only watches agents; the
   *  browser can neither launch them nor attach to their terminals. */
  terminal: boolean;
  /** --allowed-host names (repeatable): extra Host names, beyond loopback and a
   *  specific --host, that a tokened browser session is privileged under --
   *  typically a reverse proxy's public name. See wsAuth.privilegedHostnames. */
  allowedHosts: string[];
  /** --rotate-token: replace the persisted server token before starting. */
  rotateToken: boolean;
  /** --pty-host (development only): keep the agents' terminals in a separate
   *  long-lived process, so restarting the server doesn't end them. */
  ptyHost: boolean;
  /** --pty-host-socket: where that process listens (default under ~/.pixel-agents). */
  ptyHostSocket?: string;
  /** --background: start the server as a process of its own, detached from
   *  this terminal, print where it runs and exit (backgroundStart.ts). */
  background: boolean;
  /** --stop: stop the running standalone server(s) and exit, starting nothing. */
  stop: boolean;
}

/** Thrown by parseArgs on an invalid --port. Kept separate from process.exit so
 *  the parsing logic stays a pure, unit-testable function -- main() is the only
 *  place that turns a bad argument into an exit code. */
export class CliArgsError extends Error {}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    host: '127.0.0.1',
    terminal: true,
    allowedHosts: [],
    rotateToken: false,
    ptyHost: false,
    background: false,
    stop: false,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' || argv[i] === '-p') {
      const raw = argv[i + 1];
      if (raw === undefined) {
        throw new CliArgsError(
          `Missing value for ${argv[i]}: expected an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < MIN_PORT || parsed > MAX_PORT) {
        throw new CliArgsError(
          `Invalid --port "${raw}": must be an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      args.port = parsed;
      i++;
    } else if (argv[i] === '--host' && argv[i + 1]) {
      args.host = argv[i + 1];
      i++;
    } else if (argv[i] === '--allowed-host') {
      const raw = argv[i + 1];
      const name = normalizeHostname(raw);
      if (name === null || (WILDCARD_HOSTNAMES as readonly string[]).includes(name)) {
        throw new CliArgsError(
          raw === undefined
            ? 'Missing value for --allowed-host: expected a host name, e.g. my-mac.tailnet.ts.net.'
            : `Invalid --allowed-host "${raw}": expected a host name, e.g. my-mac.tailnet.ts.net.`,
        );
      }
      args.allowedHosts.push(raw as string);
      i++;
    } else if (argv[i] === '--rotate-token') {
      args.rotateToken = true;
    } else if (argv[i] === '--no-terminal') {
      args.terminal = false;
    } else if (argv[i] === '--pty-host') {
      args.ptyHost = true;
    } else if (argv[i] === '--pty-host-socket') {
      const raw = argv[i + 1];
      if (!raw) throw new CliArgsError('Missing value for --pty-host-socket: expected a path.');
      args.ptyHost = true;
      args.ptyHostSocket = path.resolve(raw);
      i++;
    } else if (argv[i] === '--stop') {
      args.stop = true;
    } else if (argv[i] === '--background') {
      args.background = true;
    } else if (argv[i] === '--help') {
      console.log(`Usage: pixel-agents [options]

Options:
  --port, -p <number>   Port to listen on (default: OS-assigned ephemeral port)
  --host <string>       Host to bind to (default: 127.0.0.1)
  --allowed-host <name> Also accept the tokened URL at this host name, e.g. a
                        reverse proxy's (Tailscale Serve). Repeatable. Without
                        it, only localhost and a specific --host are privileged
  --rotate-token        Replace the server token. Every URL that carried the
                        old one (bookmarks, other devices) stops working
  --no-terminal         Disable the embedded terminal (watch agents only; no
                        launching or attaching from the browser)
  --pty-host            Development only: run agents' terminals in a separate
                        process that outlives the server, so restarting it
                        (e.g. to update it) leaves agents running
  --pty-host-socket <path>
                        That process's socket (implies --pty-host)
  --background          Start the server detached from this terminal, print
                        its URL and exit. Its output goes to
                        ~/.pixel-agents/server.log; stop it with kill <pid>.
                        Without --pty-host, stopping it ends its agents
  --stop                Stop the running standalone server and exit. Agents
                        in a PTY host keep running; the others end and are
                        resumed by the next server
  --help                Show this help message`);
      process.exit(0);
    }
  }
  return args;
}

// ── Hooks consent ─────────────────────────────────────────────
// First-run consent is asked IN THE APP, not here: the server sends a
// hooksConsentRequest to privileged (tokened) connections during the
// webviewReady handshake (clientMessageHandler.ts), and the browser renders
// the dialog — the same UX the VS Code webview shows. The CLI itself never
// prompts; a headless run just starts without hooks until consent is granted
// through the UI. The one exception that needs no dialog is the silent-grant
// migration below (our hooks already installed by a pre-consent version).

/**
 * Copy the bundled hook script into ~/.pixel-agents/hooks/, reporting failure.
 *
 * Callers run this BEFORE installing the settings.json entries and abort when
 * it returns false: an entry whose command points at a missing script makes
 * Claude Code spawn a dead `node` process for every event, which is strictly
 * worse than no hooks at all.
 */
function copyHookScriptOrReport(packageRoot: string, context = ''): boolean {
  if (copyHookScript(packageRoot)) return true;
  console.error(`[Pixel Agents] Hooks NOT installed${context}: hook script missing.`);
  return false;
}

// ── Terminal status reporting ─────────────────────────────────

/**
 * Log one clear line about terminal availability, plus a security warning when
 * a working terminal is bound to a non-loopback address.
 *
 * The reason string matters: the most likely failure (npm >=11.16 gating
 * node-pty's install scripts, so it imports but can't spawn) is invisible
 * otherwise -- the user would just see a + Agent button that does nothing.
 *
 * Opting out with --no-terminal is not a failure, so it gets a quiet
 * confirmation instead of the reinstall hint, and skips the non-loopback shell
 * warning (there is no shell surface to warn about).
 */
function reportTerminalStatus(
  ptyManager: TerminalSessions,
  host: string,
  enabledByFlag: boolean,
): void {
  if (!enabledByFlag) {
    console.log(
      '[Pixel Agents] Terminal disabled (--no-terminal): agents can be watched but not launched from the browser.',
    );
    return;
  }

  if (!ptyManager.isAvailable()) {
    console.warn(
      `[Pixel Agents] Terminal disabled: ${ptyManager.unavailableReason()}\n` +
        `[Pixel Agents] The office still works; you just can't launch agents from the browser.\n` +
        `[Pixel Agents] To enable it, reinstall so the optional PTY module is present.`,
    );
    return;
  }

  console.log(`[Pixel Agents] Terminal enabled (via ${ptyManager.moduleId()})`);

  if (!isLoopbackHost(host)) {
    console.warn(
      `[Pixel Agents] WARNING: bound to ${host}, not loopback. The terminal is a shell:\n` +
        `[Pixel Agents] anyone who can reach this port AND has the auth token can run commands\n` +
        `[Pixel Agents] as you, and plain HTTP sends that token unencrypted. Behind a reverse\n` +
        `[Pixel Agents] proxy (e.g. Tailscale Serve), keep --host 127.0.0.1 and pass the proxy's\n` +
        `[Pixel Agents] name with --allowed-host instead.`,
    );
  }
}

// ── PTY host (development only) ───────────────────────────────

/** Connect to the PTY host, starting one (dist/pty-host.js) if none runs. */
async function connectPtyHost(distRoot: string, socketPath: string): Promise<RemotePtySessions> {
  const problem = socketPathProblem(socketPath);
  if (problem) throw new Error(problem);
  const sessions = await RemotePtySessions.connect({
    socketPath,
    startHost: () =>
      startPtyHostProcess(path.join(distRoot, PTY_HOST_SCRIPT), socketPath, ptyHostLogFile()),
  });
  const running = sessions.survivors().length;
  console.log(
    `[Pixel Agents] PTY host (pid ${sessions.hostPid}) on ${socketPath}: ${running} running terminal(s). ` +
      `Restarting this server leaves them running; stopping the host ends them.`,
  );
  return sessions;
}

/**
 * The terminals for agents this server launches. Construction is cheap -- the
 * native module is resolved (and probed) lazily on first use, so a user who
 * never opens a terminal never pays for it. With --no-terminal, a disabled
 * manager reports "unavailable" through the same plumbing (availability
 * broadcast, session route, launcher), so nothing downstream special-cases it.
 *
 * --pty-host (development only) moves them into a separate process that
 * outlives this one, so a restart leaves running agents alone. Throws when no
 * PTY host can be reached.
 */
async function openTerminalSessions(args: CliArgs, distRoot: string): Promise<TerminalSessions> {
  if (!args.terminal) return PtySessionManager.disabled(TERMINAL_DISABLED_BY_FLAG_REASON);
  if (args.ptyHost) {
    return connectPtyHost(distRoot, args.ptyHostSocket ?? defaultPtyHostSocket());
  }
  return new PtySessionManager();
}

// ── Background start ──────────────────────────────────────────

/** The URL the operator opens: a reachable host (a wildcard bind address is
 *  not one) and the token that makes the session privileged. */
function officeUrl(host: string, port: number, token: string): string {
  const displayHost = host === '0.0.0.0' || host === '::' || host === '' ? '127.0.0.1' : host;
  return `http://${displayHost}:${port}/?token=${token}`;
}

/**
 * `--background`: start this CLI again without the flag as a detached
 * process, print where it runs and return this process's exit code.
 *
 * Refused while a standalone server runs: the new one would only reuse it
 * (PixelAgentsServer.start) and stay alive as a second process serving nothing.
 */
async function runInBackground(args: CliArgs, argv: readonly string[]): Promise<number> {
  const running = new PixelAgentsServer().otherStandaloneServers()[0];
  if (running) {
    console.error(
      `[Pixel Agents] A standalone server is already running (PID ${running.pid}): ${officeUrl(running.standalone?.host ?? args.host, running.port, running.token)}\n` +
        `[Pixel Agents] Stop it first: kill ${running.pid}`,
    );
    return 1;
  }
  const logFile = serverLogFile();
  const started = await startBackgroundServer(__filename, backgroundServerArgs(argv), logFile);
  if (started.outcome === 'exited') {
    console.error(
      `[Pixel Agents] The server ended before it was up (exit code ${started.code ?? 'none'}). Its log, ${logFile}:\n` +
        logTail(logFile, BACKGROUND_START_LOG_TAIL_LINES),
    );
    return 1;
  }
  if (started.outcome === 'starting') {
    console.log(
      `[Pixel Agents] The server (PID ${started.pid}) is still starting. Its URL will be in ${logFile}`,
    );
    return 0;
  }
  console.log(
    `\n  Pixel Agents server running in the background at ${officeUrl(args.host, started.config.port, started.config.token)}\n\n` +
      `  PID ${started.pid} · log: ${logFile} · stop: kill ${started.pid}\n`,
  );
  return 0;
}

/**
 * `--stop`: stop every standalone server running on this machine (found in
 * the server registry) and return this process's exit code. The PTY host is
 * left alone, so its agents keep running for the next server.
 */
async function stopRunningServers(): Promise<number> {
  const pids = new PixelAgentsServer().otherStandaloneServers().map((server) => server.pid);
  if (pids.length === 0) {
    console.log('[Pixel Agents] No standalone server is running.');
    return 0;
  }
  const left = await stopServers(pids);
  if (left.length > 0) {
    console.error(`[Pixel Agents] Still running after SIGTERM: PID ${left.join(', ')}`);
    return 1;
  }
  console.log(`[Pixel Agents] Stopped the standalone server (PID ${pids.join(', ')}).`);
  return 0;
}

// ── Main ──────────────────────────────────────────────────────

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[Pixel Agents] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (args.stop) process.exit(await stopRunningServers());
  if (args.background) process.exit(await runInBackground(args, process.argv.slice(2)));

  // dist/ contains both the CLI bundle and the assets/ + webview/ directories
  const distRoot = __dirname;
  const packageRoot = path.dirname(distRoot);
  const staticDir = path.join(distRoot, 'webview');

  // ── Load assets on startup (same pipeline as VS Code extension) ──
  // External asset directories are merged at startup too, so directories added
  // in a previous session survive a restart. buildAssetCache is the shared
  // loader used by both the standalone server and the VS Code adapter.
  console.log('[Pixel Agents] Loading assets...');
  const assetCache: AssetCache = await buildAssetCache(
    distRoot,
    readConfig().externalAssetDirectories,
  );
  // A first run starts with the bundled maps beside the bundled default layout.
  seedDefaultMaps(distRoot);
  const profileCount = getCharacterProfiles().length;
  const charCount = assetCache.characters.characters.length;
  const petCount = assetCache.pets?.pets.length ?? 0;
  const furnitureCount = assetCache.furniture?.catalog.length ?? 0;
  console.log(
    `[Pixel Agents] Assets loaded: ${profileCount} character profiles, ${charCount} external characters, ${petCount} pets, ${furnitureCount} furniture items`,
  );

  // ── Store + adapter (shared settings + standalone-scoped agents/seats) ──
  const store = new AgentStateStore();
  const adapter = new FileStateAdapter({ namespace: 'standalone' });
  store.setAdapter(adapter);

  // characters.json is shared with the VS Code surface (and hand-editable): follow it.
  const characterProfilesWatcher = watchCharacterProfiles(
    (message) => store.broadcast(message),
    store,
  );
  // So is maps.json (the maps beside the main one).
  const mapsWatcher = watchMaps((message) => store.broadcast(message));

  // ── Create server ──
  const server = new PixelAgentsServer();

  // Terminals for agents this server launches.
  const ptyManager = await openTerminalSessions(args, distRoot).catch((err: unknown) => {
    console.error(`[Pixel Agents] --pty-host: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });

  try {
    // Create runtime first (before server.start, so we can pass it in)
    const runtime = new AgentRuntime(store, claudeProvider);

    // Agents whose terminals outlived the last server (--pty-host): back in
    // the office before any browser connects.
    const reattached = reattachTerminalAgents({
      store,
      runtime,
      ptyManager,
      provider: claudeProvider,
    });
    if (reattached.length > 0) {
      console.log(`[Pixel Agents] Reattached ${reattached.length} running agent(s)`);
    }
    // In process, the last server's terminals ended with it: their sessions
    // are resumed below, once the server is up. The list is read now, before
    // a connecting office or a launch saves over it.
    const endedWithLastServer = args.ptyHost ? [] : endedTerminalAgents(store);

    // Wire hook events: HTTP POST -> runtime -> hookEventHandler -> agents
    server.onHookEvent((providerId, event) => {
      runtime.handleHookEvent(providerId, event);
    });

    // onSetHooksEnabled side effect: install/uninstall the named provider's
    // hooks when the user toggles in the UI (or answers the consent ask).
    // Captures config from the outer scope after server.start().
    let currentConfig: { port: number; token: string } | null = null;
    const onSetHooksEnabled = async (providerId: string, enabled: boolean): Promise<void> => {
      if (!currentConfig) return;
      const provider = hookProviderById(providerId);
      if (!provider) return; // unknown id: nothing to install into
      if (enabled) {
        // An explicit toggle in the UI IS the consent to modify the
        // provider's settings file. The bundled claude-hook.js script belongs
        // to the Claude provider alone; another provider's install must
        // neither copy it nor be blocked by it.
        grantHooksConsent(provider.id);
        if (
          provider.id === claudeProvider.id &&
          !copyHookScriptOrReport(packageRoot, ' (user toggle)')
        ) {
          return;
        }
        try {
          await provider.installHooks(
            `http://127.0.0.1:${currentConfig.port}`,
            currentConfig.token,
          );
        } catch (err) {
          console.error(`[Pixel Agents] ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
        console.log('[Pixel Agents] Hooks installed (user toggle)');
      } else {
        try {
          await provider.uninstallHooks();
          console.log('[Pixel Agents] Hooks uninstalled (user toggle)');
        } catch (err) {
          console.error(`[Pixel Agents] ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };

    // onReloadAssets side effect: re-run the shared loaders (bundled + external
    // dirs) after an external-asset-directory change, then re-broadcast the
    // updated sprites to the requesting client. Mutates the assetCache object in
    // place so already-open sockets (which captured the same reference) and
    // future webviewReady handshakes both observe the new assets. Only
    // characters/pets/furniture can come from external dirs, so only those three
    // are reloaded and re-sent (mirrors the VS Code reload path).
    const onReloadAssets: ReloadAssetsSideEffect = async (send): Promise<void> => {
      const externalDirs = readConfig().externalAssetDirectories;
      const [characters, pets, furniture] = await Promise.all([
        loadExternalCharacters(externalDirs),
        loadAllPets(distRoot, externalDirs),
        loadAllFurniture(distRoot, externalDirs),
      ]);
      assetCache.characters = characters;
      assetCache.pets = pets;
      assetCache.furniture = furniture;
      send({ type: 'characterSpritesLoaded', characters: characters.characters });
      if (pets) {
        send({
          type: 'petSpritesLoaded',
          pets: pets.pets,
          petNames: pets.manifests.map((m) => m.name),
        });
      }
      if (furniture) {
        send({
          type: 'furnitureAssetsLoaded',
          catalog: furniture.catalog,
          sprites: Object.fromEntries(furniture.sprites),
        });
      }
      console.log('[Pixel Agents] Assets reloaded (external directory change)');
    };

    const config = await server.start({
      store,
      runtime,
      embedded: false,
      host: args.host,
      port: args.port,
      staticDir,
      assetCache,
      onSetHooksEnabled,
      onReloadAssets,
      ptyManager,
      packageRoot,
      allowedHosts: args.allowedHosts,
      rotateToken: args.rotateToken,
    });
    currentConfig = { port: config.port, token: config.token };
    if (args.rotateToken) {
      console.log(
        '[Pixel Agents] Server token rotated: URLs carrying the old token no longer grant access. Open the new URL below on each device.',
      );
    }

    reportTerminalStatus(ptyManager, args.host, args.terminal);

    // An installed usage bridge runs the script from ~/.pixel-agents/hooks/:
    // bring it up to this version's copy.
    for (const provider of hookProviders) provider.usageBridge?.refreshScript(packageRoot);

    // Sync runtime refs with persisted settings BEFORE first scan tick. The
    // runtime's single hooksEnabled ref follows the Claude provider until the
    // scanners grow per-provider awareness alongside the Settings UI.
    runtime.hooksEnabled.current = getHooksEnabled(claudeProvider.id);
    runtime.watchAllSessions.current = adapter.getSetting('pixel-agents.watchAllSessions', false);

    // Install hooks on startup if the persisted setting says so — gated on the
    // one-time consent to modify ~/.claude/settings.json.
    if (runtime.hooksEnabled.current) {
      let consent = getHooksConsent(claudeProvider.id) === 'granted';
      if (!consent && (await claudeProvider.areHooksInstalled())) {
        // Our hooks are already installed and already firing — a pre-consent
        // version put them there. Grant and continue with NO prompt: the
        // install below is the 14 -> 12 migration, and it only ever REDUCES
        // scope (it drops UserPromptSubmit and TaskCreated, the two events that
        // forwarded prompt text and were consumed by nothing). Asking would buy
        // this user no protection they do not already have, so they are not
        // asked. A fresh install still is, in full — in the browser UI, when a
        // tokened client connects (clientMessageHandler's webviewReady).
        grantHooksConsent(claudeProvider.id);
        consent = true;
      }
      if (!consent) {
        console.log(
          '[Pixel Agents] Hooks not installed: modifying ~/.claude/settings.json needs one-time approval — open the URL below to review and approve it.',
        );
      } else if (copyHookScriptOrReport(packageRoot)) {
        try {
          await claudeProvider.installHooks(`http://127.0.0.1:${config.port}`, config.token);
          console.log('[Pixel Agents] Hooks installed');
        } catch (err) {
          console.error(`[Pixel Agents] ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } else {
      // Without this line, a persisted hooks-off makes startup skip the entire
      // consent/install flow with zero output — indistinguishable from a bug.
      console.log(
        '[Pixel Agents] Hooks disabled — enable "Instant Detection (Hooks)" in the UI settings to install them.',
      );
    }

    // Resume the sessions the last server's shutdown ended, before the scans
    // start: a scan must not adopt one of their transcripts as an external agent.
    // Not beside another standalone server: the saved list is shared, and
    // the sessions in it are the ones that server is running.
    const otherServers = server.otherStandaloneServers();
    if (otherServers.length > 0 && endedWithLastServer.length > 0) {
      console.log(
        `[Pixel Agents] Saved sessions not resumed: another standalone server is running (PID ${otherServers[0].pid})`,
      );
    } else {
      const resumed = resumeTerminalAgents(
        { store, runtime, ptyManager, provider: claudeProvider },
        endedWithLastServer,
        { bypassPermissions: adapter.getSetting('pixel-agents.bypassPermissions', false) },
      );
      if (resumed.length > 0) {
        console.log(`[Pixel Agents] Resumed ${resumed.length} session(s) from the last run`);
      }
    }

    // Start scanning for external sessions (Claude running in user's terminal)
    const cwd = process.cwd();
    const dirs = claudeProvider.getSessionDirs?.(cwd);
    if (dirs && dirs[0]) {
      const projectDir = dirs[0];
      console.log(`[Pixel Agents] Scanning project dir: ${projectDir}`);
      runtime.startProjectScan(projectDir);
      runtime.startExternalScanning(projectDir);
      runtime.startStaleCheck();
    }

    // The URL the operator opens has to be REACHABLE (a wildcard bind address
    // is a bind target, not an address you can browse to — `--host 0.0.0.0`
    // used to print a dead `http://0.0.0.0:PORT`) and has to carry the token,
    // which is what makes the session it loads privileged enough to approve a
    // hook install (see standaloneTokenValid in httpServer.ts). Under `--host
    // 0.0.0.0` the office stays readable from the LAN at this machine's own
    // address; only the consent-bearing toggle needs the token.
    console.log(
      `\n  Pixel Agents server running at ${officeUrl(args.host, config.port, config.token)}\n`,
    );

    // ── Graceful shutdown ──
    let shuttingDown = false;
    async function shutdown(): Promise<void> {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log('\nShutting down...');
      // Stop, not dispose, and before the terminals go: the saved list keeps
      // every agent, for the next server to reattach (PTY host) or to resume
      // its session (in process), and no scanner runs while they exit.
      runtime.stop();
      // In process the saved list keeps only the sessions to resume: external
      // agents are found again by the next server's scans. Read now, while
      // every terminal agent is still in it.
      const toResume = args.ptyHost ? null : endedTerminalAgents(store);
      // In process: kill child terminals and wait for them: exiting now would
      // cancel the SIGKILL escalation and leave a child that ignores SIGHUP
      // orphaned on a dead server. With the PTY host: just disconnect; the
      // agents keep running.
      await ptyManager.shutdown();
      if (toResume) adapter.saveAgents(toResume);
      characterProfilesWatcher.dispose();
      mapsWatcher.dispose();
      server.stop();
      process.exit(0);
    }

    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

// Only auto-run when this file is executed directly (`node dist/cli.js`), not
// when it's imported for its exports (e.g. `parseArgs` in tests) -- importing
// it unconditionally used to start a real server and install real Claude
// hooks as a side effect of module load.
if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
