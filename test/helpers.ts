import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Flock, type GroupView, type TaskView } from '../src/core/flock.ts';

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export interface Sandbox {
  dir: string;
  repo: string;
  env: Record<string, string>;
  flock: Flock;
  cleanup(): Promise<void>;
}

/** A private taskflock home, a git repository and fake CLIs. */
export function sandbox(): Sandbox {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'taskflock-test-')));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'base\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  const env = {
    TASKFLOCK_HOME: join(dir, 'home'),
    TASKFLOCK_TICK_MS: '100',
    TASKFLOCK_CLAUDE_BIN: resolve('test/fakes/claude.mjs'),
    TASKFLOCK_GROK_BIN: resolve('test/fakes/grok.mjs'),
    FAKE_SESSIONS: join(dir, 'sessions'),
  };
  Object.assign(process.env, env);
  const flock = new Flock();
  return {
    dir, repo, env, flock,
    async cleanup() {
      for (const e of flock.store.groups()) flock.cancel(e.id);
      await until(() => flock.statusAll().every((e) => e.counts.running === 0));
      await new Promise((r) => setTimeout(r, 200)); // let runners close the database
      flock.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

export async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const taskOf = (e: GroupView, key: string): TaskView => e.tasks.find((t) => t.key === key)!;

/** Waits until no task is running or about to be, then returns the status. */
export async function settle(flock: Flock, id: string, ...keys: string[]): Promise<GroupView> {
  await until(() => {
    const tasks = flock.status(id).tasks.filter((t) => !keys.length || keys.includes(t.key));
    return tasks.every((t) => t.state !== 'running' && t.state !== 'stalled' && t.detail !== 'waiting for a free slot');
  });
  return flock.status(id);
}
