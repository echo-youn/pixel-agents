import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  BACKGROUND_START_POLL_MS,
  BACKGROUND_START_TIMEOUT_MS,
  SERVER_JSON_DIR,
  SERVER_LOG_FILE,
  SERVER_STOP_TIMEOUT_MS,
  SERVERS_DIR,
} from './constants.js';
import { isServerConfig, type ServerConfig } from './serverConfig.js';

/**
 * `pixel-agents --background`: start the standalone server as a process of
 * its own, detached from the terminal that asked, and report where it runs.
 * The server it starts is this same CLI without `--background`; its output
 * goes to a log file, and SIGTERM stops it as it stops a foreground one.
 */

/** The background server's log: ~/.pixel-agents/server.log. */
export function serverLogFile(): string {
  return path.join(os.homedir(), SERVER_JSON_DIR, SERVER_LOG_FILE);
}

/** The arguments the background server runs with: the caller's, without `--background`. */
export function backgroundServerArgs(argv: readonly string[]): string[] {
  return argv.filter((arg) => arg !== '--background');
}

/** The registry entry the server with this pid wrote, or null while it has none. */
function registryEntryOf(pid: number): ServerConfig | null {
  const dir = path.join(os.homedir(), SERVER_JSON_DIR, SERVERS_DIR);
  let files: string[];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const file = files.find((f) => f.startsWith(`${pid}-`) && f.endsWith('.json'));
  if (!file) return null;
  try {
    const entry = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as unknown;
    return isServerConfig(entry) ? entry : null;
  } catch {
    return null; // mid-write: the next poll reads it whole
  }
}

/** How a background start ended. */
export type BackgroundStart =
  | { outcome: 'running'; pid: number; config: ServerConfig }
  | { outcome: 'exited'; code: number | null }
  | { outcome: 'starting'; pid: number };

/**
 * Start `script` (the CLI bundle) with `args` as a detached process writing to
 * `logFile`, and wait until it serves.
 *
 * The log is truncated on every start and created 0600: it holds the tokened
 * URL. "Serves" = the process wrote its own entry in the server registry.
 *
 * @returns `running` with the server's registry entry; `exited` when the process
 *   ended before serving (the log says why); `starting` when it neither served
 *   nor ended within BACKGROUND_START_TIMEOUT_MS (it keeps running).
 */
export async function startBackgroundServer(
  script: string,
  args: readonly string[],
  logFile: string,
): Promise<BackgroundStart> {
  fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
  const log = fs.openSync(logFile, 'w', 0o600);
  // The mode above applies only when the file is created: a log left by an
  // earlier start keeps its own.
  fs.fchmodSync(log, 0o600);
  const child = spawn(process.execPath, [script, ...args], {
    detached: true,
    stdio: ['ignore', log, log],
    env: process.env,
  });
  fs.closeSync(log);

  let exit: { code: number | null } | null = null;
  child.once('exit', (code) => {
    exit = { code };
  });
  child.once('error', () => {
    exit = { code: null };
  });

  const pid = child.pid;
  const deadline = Date.now() + BACKGROUND_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, BACKGROUND_START_POLL_MS));
    // Read through a function: TypeScript narrows `exit` to null across the await.
    const ended = ((): { code: number | null } | null => exit)();
    if (ended || pid === undefined) return { outcome: 'exited', code: ended?.code ?? null };
    const config = registryEntryOf(pid);
    if (config) {
      child.unref();
      return { outcome: 'running', pid, config };
    }
  }
  child.unref();
  return pid === undefined ? { outcome: 'exited', code: null } : { outcome: 'starting', pid };
}

/** Whether a process with this pid exists (signal 0 checks, sends nothing). */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * `pixel-agents --stop`: send SIGTERM to the servers with these pids (each
 * shuts down as on Ctrl+C) and wait until they ended.
 *
 * @returns the pids still running after SERVER_STOP_TIMEOUT_MS; empty when all ended.
 */
export async function stopServers(pids: readonly number[]): Promise<number[]> {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  const deadline = Date.now() + SERVER_STOP_TIMEOUT_MS;
  let left = pids.filter(isRunning);
  while (left.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, BACKGROUND_START_POLL_MS));
    left = left.filter(isRunning);
  }
  return left;
}

/** The last `lines` lines of the log, for a start that failed. */
export function logTail(logFile: string, lines: number): string {
  try {
    return fs.readFileSync(logFile, 'utf-8').trimEnd().split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}
