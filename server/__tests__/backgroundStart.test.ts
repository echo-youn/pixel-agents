import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import {
  backgroundServerArgs,
  logTail,
  serverLogFile,
  startBackgroundServer,
  stopServers,
} from '../src/backgroundStart.js';

describe('pixel-agents --background', () => {
  it('runs the server with the same arguments, without --background', () => {
    expect(backgroundServerArgs(['--pty-host', '--background', '--port', '3100'])).toEqual([
      '--pty-host',
      '--port',
      '3100',
    ]);
  });

  it('logs under ~/.pixel-agents', () => {
    expect(serverLogFile()).toBe(path.join(os.homedir(), '.pixel-agents', 'server.log'));
  });

  it('reports a server that ended before it served, with its output in a 0600 log', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-bg-'));
    const script = path.join(dir, 'fails.js');
    fs.writeFileSync(
      script,
      'console.log("first"); console.error("cannot listen"); process.exit(3);',
    );
    const logFile = path.join(dir, 'logs', 'server.log');
    fs.mkdirSync(path.dirname(logFile));
    fs.writeFileSync(logFile, 'a previous run\n');

    expect(await startBackgroundServer(script, [], logFile)).toEqual({
      outcome: 'exited',
      code: 3,
    });
    expect(logTail(logFile, 1)).toBe('cannot listen');
    expect(logTail(logFile, 20)).toBe('first\ncannot listen');
    if (process.platform !== 'win32') expect(fs.statSync(logFile).mode & 0o777).toBe(0o600);
  });

  it('--stop ends a running process and reports none left', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    const ended = new Promise((resolve) => child.once('exit', resolve));
    expect(await stopServers([child.pid as number])).toEqual([]);
    await ended;
    expect(child.signalCode).toBe('SIGTERM');
  });
});
