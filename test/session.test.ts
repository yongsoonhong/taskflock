import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { git, sandbox, settle, taskOf, type Sandbox } from './helpers.ts';

let s: Sandbox;
beforeEach(() => {
  s = sandbox();
});
afterEach(() => s.cleanup());

const task = (key: string, prompt: string, extra: object = {}) => ({ key, title: `Story ${key}`, prompt, ...extra });
const create = (tasks: object[], extra: object = {}): string =>
  s.flock.create({ name: 'My Group', repo: s.repo, tasks, ...extra }).id;
const show = (ref: string, file: string): string => git(s.repo, 'show', `${ref}:${file}`);

describe.each(['claude', 'grok'])('with %s', (cli) => {
  test('runs, commits on its own branch, then resumes the same session', async () => {
    const id = create([task('T1', 'WRITE a.txt=one', { cli })]);
    expect(s.flock.start(id).tasks[0]!.state).toBe('running');
    const first = taskOf(await settle(s.flock, id), 'T1');
    expect(first).toMatchObject({ state: 'done', detail: 'did the work', runs: 1, sessionId: expect.any(String) });
    expect(show(first.branch, 'a.txt')).toBe('one');
    expect(git(s.repo, 'rev-parse', first.branch)).toBe(first.commit);
    expect(git(s.repo, 'log', '-1', '--format=%s', first.branch)).toBe('T1: Story T1');

    s.flock.resume(id, 'T1', 'RECALL\nWRITE a.txt=two');
    const second = taskOf(await settle(s.flock, id), 'T1');
    expect(second).toMatchObject({ state: 'done', runs: 2, sessionId: first.sessionId });
    expect(second.detail).toBe('first message was: a.txt=one');
    expect(show(second.branch, 'a.txt')).toBe('two');
    expect(git(s.repo, 'rev-parse', `${second.commit}^`)).toBe(first.commit);

    // The user's own checkout is never touched.
    expect(git(s.repo, 'status', '--porcelain')).toBe('');
    expect(git(s.repo, 'branch', '--show-current')).toBe('main');
  });

  test('reports blocked, failed and crashed runs, and survives odd output', async () => {
    const id = create([
      task('ASK', 'WRITE part.txt=x\nBLOCK Which colour?', { cli }),
      task('ERR', 'ERROR quota exceeded', { cli }),
      task('CRASH', 'CRASH', { cli }),
      task('ODD', 'GARBAGE\nWRITE o.txt=1', { cli }),
      task('MUTE', 'NOREPORT', { cli }),
    ], { maxParallel: 5 });
    s.flock.start(id);
    const e = await settle(s.flock, id);
    expect(taskOf(e, 'ASK')).toMatchObject({ state: 'blocked', detail: 'Which colour?' });
    expect(show(taskOf(e, 'ASK').branch, 'part.txt')).toBe('x');
    expect(taskOf(e, 'ERR')).toMatchObject({ state: 'failed', detail: 'quota exceeded' });
    expect(taskOf(e, 'CRASH')).toMatchObject({ state: 'failed', detail: expect.stringContaining('segfault') });
    expect(taskOf(e, 'ODD').state).toBe('done');
    expect(taskOf(e, 'MUTE')).toMatchObject({ state: 'blocked', detail: expect.stringContaining('without a status report') });
    expect(e.counts).toEqual({ waiting: 0, running: 0, done: 1, stuck: 4, cancelled: 0 });
  });
});

test('refuses misuse', async () => {
  expect(() => create([task('A', 'x')], { repo: s.dir })).toThrow(/not a git repository/);
  expect(() => create([task('A', 'x')], { repo: 'relative' })).toThrow(/absolute/);
  expect(() => create([task('A', 'x')], { base: 'nope' })).toThrow(/unknown base/);
  expect(() => s.flock.status('nope')).toThrow(/unknown group/);
  const id = create([task('A', 'SLEEP 1000')]);
  expect(() => s.flock.resume(id, 'A', 'x')).toThrow(/not been started/);
  s.flock.start(id);
  expect(() => s.flock.resume(id, 'A', 'x')).toThrow(/is running/);
  vi.stubEnv('TASKFLOCK_NESTED', '1');
  expect(() => create([task('A', 'x')])).toThrow(/cannot manage/);
  expect(() => s.flock.start(id)).toThrow(/cannot manage/);
  vi.unstubAllEnvs();
  await settle(s.flock, id);
});

test('keeps a history of runs with logs', async () => {
  const id = create([task('A', 'WRITE a=1')]);
  s.flock.start(id);
  await settle(s.flock, id);
  s.flock.resume(id, 'A', 'BLOCK why?');
  await settle(s.flock, id);
  const { history } = s.flock.result(id, 'A');
  expect(history.map((r) => [r.runNo, r.state, r.message])).toEqual([[1, 'done', null], [2, 'blocked', 'BLOCK why?']]);
  expect(readFileSync(history[0]!.logPath, 'utf8')).toContain('"type":"result"');
});
