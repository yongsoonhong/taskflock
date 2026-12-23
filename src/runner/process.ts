import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Executable } from '../adapters/resolve.ts';
import type { Command, OutputParser } from '../adapters/types.ts';
import { cleanEnv } from '../git/git.ts';
import { NESTED_ENV } from '../core/config.ts';

export function isAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Stops a process this runner started, and everything it started. */
function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
      setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch { /* already gone */ }
      }, 5000).unref();
    } catch { /* already gone */ }
  }
}

export interface Running {
  pid: number | undefined;
  kill(): void;
  exit: Promise<{ code: number | null; stderr: string }>;
}

export function runCli(
  exe: Executable, command: Command, cwd: string, parser: OutputParser, onLine: (line: string) => void,
): Running {
  const child = spawn(exe.file, [...exe.prefix, ...command.args], {
    cwd,
    env: { ...cleanEnv(), [NESTED_ENV]: '1' },
    windowsHide: true,
    detached: process.platform !== 'win32', // own process group, so killTree reaches grandchildren
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (d: string) => {
    stderr = (stderr + d).slice(-8000);
  });
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    if (!line.trim()) return;
    parser.push(line);
    onLine(line);
  });
  child.stdin.on('error', () => { /* the CLI exited before reading its prompt; its exit code tells */ });
  child.stdin.end(command.stdin ?? '');
  const exit = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.on('error', (e) => resolve({ code: null, stderr: e.message }));
    child.on('close', (code) => resolve({ code, stderr }));
  });
  return { pid: child.pid, kill: () => { if (child.pid) killTree(child.pid); }, exit };
}
