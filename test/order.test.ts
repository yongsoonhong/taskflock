import { writeFileSync } from 'node:fs';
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
  s.flock.create({ name: 'My Group', repo: s.repo, tasks, ...extra }).id;
const show = (ref: string, file: string): string => git(s.repo, 'show', `${ref}:${file}`);

test('respects order, merges dependencies and limits parallel runs', async () => {
  const id = create([
    task('C', 'WRITE c.txt=c', { dependsOn: ['A', 'B'] }),
    task('A', 'SLEEP 500\nWRITE a.txt=a'),
    task('B', 'SLEEP 500\nWRITE b.txt=b'),
    task('D', 'WRITE d.txt=d'),
  ], { maxParallel: 1 });
  let most = 0;
  s.flock.start(id);
  expect(taskOf(s.flock.status(id), 'C').detail).toMatch(/waiting for A \(\w+\), B \(\w+\)/);
  await until(() => {
    const e = s.flock.status(id);
    most = Math.max(most, e.counts.running);
    return e.counts.done === 4;
  });
  expect(most).toBe(1);
  const c = taskOf(s.flock.status(id), 'C');
  expect([show(c.branch, 'a.txt'), show(c.branch, 'b.txt'), show(c.branch, 'c.txt')]).toEqual(['a', 'b', 'c']);
});

test('runs independent tasks at the same time', async () => {
  const id = create([task('A', 'SLEEP 1500'), task('B', 'SLEEP 1500'), task('C', 'SLEEP 1500')]);
  expect(s.flock.start(id).counts.running).toBe(3);
  expect((await settle(s.flock, id)).counts.done).toBe(3);
});

test('starting one task includes its dependencies only', async () => {
  const id = create([task('A', 'WRITE a=1'), task('B', 'WRITE b=1', { dependsOn: ['A'] }), task('C', 'WRITE c=1')]);
  s.flock.start(id, ['B']);
  await until(() => s.flock.status(id).counts.done === 2);
  expect(taskOf(s.flock.status(id), 'C').state).toBe('pending');
});

test('a merge conflict blocks the task and leaves a clean worktree', async () => {
  const id = create([
    task('A', 'WRITE same.txt=a'), task('B', 'WRITE same.txt=b'), task('C', 'WRITE c.txt=c', { dependsOn: ['A', 'B'] }),
  ]);
  s.flock.start(id);
  await until(() => s.flock.status(id).counts.stuck === 1);
  expect(taskOf(s.flock.status(id), 'C')).toMatchObject({ state: 'blocked', detail: expect.stringContaining('merging B conflicts in same.txt') });
  const { worktree } = s.flock.result(id, 'C');
  expect(git(worktree, 'status', '--porcelain')).toBe('');

  // The way out that the message describes: merge by hand, then resume.
  const b = taskOf(s.flock.status(id), 'B').branch;
  expect(() => git(worktree, 'merge', b)).toThrow();
  expect(git(worktree, 'diff', '--name-only', '--diff-filter=U')).toBe('same.txt');
  writeFileSync(join(worktree, 'same.txt'), 'both\n');
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-qm', 'merge');
  s.flock.resume(id, 'C', 'go on');
  expect(taskOf(await settle(s.flock, id), 'C')).toMatchObject({ state: 'done', detail: 'did the work' });
  expect(show(taskOf(s.flock.status(id), 'C').branch, 'c.txt')).toBe('c');
});

test('a failed dependency holds back its dependents until it is fixed', async () => {
  const id = create([task('A', 'ERROR nope'), task('B', 'WRITE b=1', { dependsOn: ['A'] })]);
  s.flock.start(id);
  expect(taskOf(await settle(s.flock, id), 'B')).toMatchObject({ state: 'queued', detail: 'waiting for A (failed)' });
  s.flock.resume(id, 'A', 'WRITE a=1');
  await until(() => s.flock.status(id).counts.done === 2);
});
