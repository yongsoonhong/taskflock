import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { git, sandbox, settle, taskOf, until, type Sandbox } from './helpers.ts';

let s: Sandbox;
beforeEach(() => {
  s = sandbox();
});
afterEach(() => s.cleanup());

const task = (key: string, prompt: string, extra: object = {}) => ({ key, title: `Story ${key}`, prompt, ...extra });
const create = (tasks: object[], extra: object = {}): string =>
  s.herd.create({ name: 'My Group', repo: s.repo, tasks, ...extra }).id;
const show = (ref: string, file: string): string => git(s.repo, 'show', `${ref}:${file}`);

test('cancel stops the agent, keeps its files, and allows resuming', async () => {
  const id = create([task('A', 'WRITE a.txt=1\nSLEEP 60000'), task('B', 'x', { dependsOn: ['A'] })]);
  s.herd.start(id);
  await until(() => taskOf(s.herd.status(id), 'A').detail === 'Write');
  const pid = s.herd.store.task(id, 'A')!.childPid!;
  s.herd.cancel(id);
  await until(() => s.herd.status(id).counts.cancelled === 2);
  expect(() => process.kill(pid, 0)).toThrow();
  expect(existsSync(join(s.herd.result(id, 'A').worktree, 'a.txt'))).toBe(true);
  s.herd.resume(id, 'A', 'RECALL');
  expect(taskOf(await settle(s.herd, id, 'A'), 'A')).toMatchObject({ state: 'done', detail: expect.stringContaining('a.txt=1') });
});

test('stops a run that takes too long and flags a quiet one', async () => {
  const id = create([task('A', 'SLEEP 60000')], { timeoutMinutes: 0.05, stallMinutes: 0.01 });
  s.herd.start(id);
  await until(() => taskOf(s.herd.status(id), 'A').state === 'stalled');
  expect(s.herd.status(id).counts).toMatchObject({ running: 0, stuck: 1 });
  await until(() => taskOf(s.herd.status(id), 'A').state === 'failed');
  expect(taskOf(s.herd.status(id), 'A').detail).toMatch(/stopped after/);
});

test('notices a dead runner and will not double up on a surviving agent', async () => {
  const id = create([task('A', 'WRITE a.txt=1\nSLEEP 4000')]);
  s.herd.start(id);
  await until(() => taskOf(s.herd.status(id), 'A').detail === 'Write');
  process.kill(s.herd.store.task(id, 'A')!.runnerPid!, 'SIGKILL');
  await until(() => taskOf(s.herd.status(id), 'A').state === 'failed');
  expect(taskOf(s.herd.status(id), 'A').detail).toMatch(/runner process died/);
  const child = s.herd.store.task(id, 'A')!.childPid!;
  const alive = () => {
    try {
      return process.kill(child, 0);
    } catch {
      return false;
    }
  };
  if (alive()) expect(() => s.herd.resume(id, 'A', 'RECALL')).toThrow(/outlived its runner/);
  await until(() => !alive());
  s.herd.resume(id, 'A', 'RECALL');
  expect(taskOf(await settle(s.herd, id), 'A')).toMatchObject({ state: 'done', detail: expect.stringContaining('a.txt=1') });
});

test('accepts commits made by the agent, but not a switched branch', async () => {
  const id = create([task('A', 'WRITE a.txt=1\nCOMMIT'), task('B', 'WRITE b.txt=1\nSWITCH')]);
  s.herd.start(id);
  const e = await settle(s.herd, id);
  expect(taskOf(e, 'A').state).toBe('done');
  expect(show(taskOf(e, 'A').commit!, 'a.txt')).toBe('1');
  expect(taskOf(e, 'B')).toMatchObject({ state: 'blocked', detail: expect.stringContaining('left branch') });
});

test('a missing CLI is a clear failure that can be retried', async () => {
  const id = create([task('A', 'WRITE a.txt=1')]);
  const good = process.env.TASKHERD_CLAUDE_BIN!;
  process.env.TASKHERD_CLAUDE_BIN = join(s.dir, 'nope');
  s.herd.start(id);
  expect(taskOf(await settle(s.herd, id), 'A')).toMatchObject({ state: 'failed', sessionId: null, detail: expect.stringContaining('missing file') });
  process.env.TASKHERD_CLAUDE_BIN = good;
  s.herd.resume(id, 'A', 'try again');
  expect(taskOf(await settle(s.herd, id), 'A').state).toBe('done');
  expect(show(taskOf(s.herd.status(id), 'A').branch, 'a.txt')).toBe('1'); // the original prompt was sent
});
