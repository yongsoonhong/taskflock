import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { git, sandbox, settle, taskOf, until, type Sandbox } from './helpers.ts';

let s: Sandbox;
beforeEach(() => {
  s = sandbox();
});
afterEach(() => s.cleanup());

const task = (key: string, prompt: string, extra: object = {}) => ({ key, title: `Story ${key}`, prompt, ...extra });
const create = (tasks: object[], extra: object = {}): string =>
  s.flock.create({ name: 'My Group', repo: s.repo, tasks, ...extra }).id;
const show = (ref: string, file: string): string => git(s.repo, 'show', `${ref}:${file}`);

test('cancel stops the agent, keeps its files, and allows resuming', async () => {
  const id = create([task('A', 'WRITE a.txt=1\nSLEEP 60000'), task('B', 'x', { dependsOn: ['A'] })]);
  s.flock.start(id);
  await until(() => taskOf(s.flock.status(id), 'A').detail === 'Write');
  const pid = s.flock.store.task(id, 'A')!.childPid!;
  s.flock.cancel(id);
  await until(() => s.flock.status(id).counts.cancelled === 2);
  expect(() => process.kill(pid, 0)).toThrow();
  expect(existsSync(join(s.flock.result(id, 'A').worktree, 'a.txt'))).toBe(true);
  s.flock.resume(id, 'A', 'RECALL');
  expect(taskOf(await settle(s.flock, id, 'A'), 'A')).toMatchObject({ state: 'done', detail: expect.stringContaining('a.txt=1') });
});

test('stops a run that takes too long and flags a quiet one', async () => {
  const id = create([task('A', 'SLEEP 60000')], { timeoutMinutes: 0.05, stallMinutes: 0.01 });
  s.flock.start(id);
  await until(() => taskOf(s.flock.status(id), 'A').state === 'stalled');
  expect(s.flock.status(id).counts).toMatchObject({ running: 0, stuck: 1 });
  await until(() => taskOf(s.flock.status(id), 'A').state === 'failed');
  expect(taskOf(s.flock.status(id), 'A').detail).toMatch(/stopped after/);
});

test('notices a dead runner and will not double up on a surviving agent', async () => {
  const id = create([task('A', 'WRITE a.txt=1\nSLEEP 4000')]);
  s.flock.start(id);
  await until(() => taskOf(s.flock.status(id), 'A').detail === 'Write');
  process.kill(s.flock.store.task(id, 'A')!.runnerPid!, 'SIGKILL');
  await until(() => taskOf(s.flock.status(id), 'A').state === 'failed');
  expect(taskOf(s.flock.status(id), 'A').detail).toMatch(/runner process died/);
  const child = s.flock.store.task(id, 'A')!.childPid!;
  const alive = () => {
    try {
      return process.kill(child, 0);
    } catch {
      return false;
    }
  };
  if (alive()) expect(() => s.flock.resume(id, 'A', 'RECALL')).toThrow(/outlived its runner/);
  await until(() => !alive());
  s.flock.resume(id, 'A', 'RECALL');
  expect(taskOf(await settle(s.flock, id), 'A')).toMatchObject({ state: 'done', detail: expect.stringContaining('a.txt=1') });
});

test('accepts commits made by the agent, but not a switched branch', async () => {
  const id = create([task('A', 'WRITE a.txt=1\nCOMMIT'), task('B', 'WRITE b.txt=1\nSWITCH')]);
  s.flock.start(id);
  const e = await settle(s.flock, id);
  expect(taskOf(e, 'A').state).toBe('done');
  expect(show(taskOf(e, 'A').commit!, 'a.txt')).toBe('1');
  expect(taskOf(e, 'B')).toMatchObject({ state: 'blocked', detail: expect.stringContaining('left branch') });
});

test('a missing CLI is a clear failure that can be retried', async () => {
  const id = create([task('A', 'WRITE a.txt=1')]);
  const good = process.env.TASKFLOCK_CLAUDE_BIN!;
  process.env.TASKFLOCK_CLAUDE_BIN = join(s.dir, 'nope');
  s.flock.start(id);
  expect(taskOf(await settle(s.flock, id), 'A')).toMatchObject({ state: 'failed', sessionId: null, detail: expect.stringContaining('missing file') });
  process.env.TASKFLOCK_CLAUDE_BIN = good;
  s.flock.resume(id, 'A', 'try again');
  expect(taskOf(await settle(s.flock, id), 'A').state).toBe('done');
  expect(show(taskOf(s.flock.status(id), 'A').branch, 'a.txt')).toBe('1'); // the original prompt was sent
});

test('a runner that is slow to start is not taken for dead', async () => {
  vi.stubEnv('TASKFLOCK_TICK_MS', '1'); // lost after 15 ms, far less than a process needs to start
  try {
    const { id } = s.flock.create({ name: 'slow', repo: s.repo, tasks: [{ key: 'A', title: 'a', prompt: 'WRITE a=1' }] });
    s.flock.start(id);
    expect(taskOf(await settle(s.flock, id), 'A').state).toBe('done');
  } finally {
    vi.unstubAllEnvs();
  }
});
