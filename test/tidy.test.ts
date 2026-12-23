import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Store } from '../src/store/store.ts';
import { git, sandbox, settle, until, type Sandbox } from './helpers.ts';

let s: Sandbox;
beforeEach(() => {
  s = sandbox();
});
afterEach(() => s.cleanup());

const create = (name: string, prompt: string): string =>
  s.herd.create({ name, repo: s.repo, tasks: [{ key: 'A', title: 'a', prompt }] }).id;
const visible = (): string[] => s.herd.statusAll().map((e) => e.name);

test('hides, restores, and reappears when work resumes', async () => {
  const [one, two] = [create('one', 'WRITE a=1'), create('two', 'BLOCK why?')];
  s.herd.start(one);
  s.herd.start(two);
  await settle(s.herd, one);
  await settle(s.herd, two);
  expect(s.herd.hideDone()).toBe(1);
  expect(visible()).toEqual(['two']);
  expect(s.herd.statusAll(true)).toHaveLength(2);
  s.herd.hide(two);
  expect(visible()).toEqual([]);
  s.herd.hide(one, false);
  expect(visible()).toEqual(['one']);
  s.herd.resume(two, 'A', 'go on');
  expect(visible().sort()).toEqual(['one', 'two']);
  await settle(s.herd, two);
});

test('removes record, logs and worktrees but keeps the branch', async () => {
  const id = create('one', 'WRITE a.txt=1');
  s.herd.start(id);
  const { branch, commit } = (await settle(s.herd, id)).tasks[0]!;
  const { worktree } = s.herd.result(id, 'A');
  const other = create('two', 'x');
  s.herd.remove(id);
  expect(() => s.herd.status(id)).toThrow(/unknown group/);
  expect([worktree, join(s.env.TASKHERD_HOME!, 'logs', id), join(s.env.TASKHERD_HOME!, 'worktrees', id)].filter(existsSync)).toEqual([]);
  expect(git(s.repo, 'rev-parse', branch)).toBe(commit);
  expect(git(s.repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  expect(s.herd.status(other).tasks).toHaveLength(1);
  s.herd.remove(other); // never started: nothing on disk yet
  expect(s.herd.statusAll(true)).toEqual([]);
});

test('refuses while running or with uncommitted work, and changes nothing', async () => {
  const id = create('one', 'WRITE a.txt=1\nSLEEP 60000');
  s.herd.start(id);
  await until(() => s.herd.status(id).tasks[0]!.detail === 'Write');
  expect(() => s.herd.remove(id)).toThrow(/still running/);
  expect(() => s.herd.hide(id)).toThrow(/still running/);
  s.herd.cancel(id);
  await until(() => s.herd.status(id).counts.cancelled === 1);
  expect(() => s.herd.remove(id)).toThrow(/uncommitted work in A/);
  const { worktree } = s.herd.result(id, 'A');
  expect(existsSync(join(worktree, 'a.txt'))).toBe(true);
  writeFileSync(join(worktree, 'a.txt'), '');
  git(worktree, 'clean', '-fq');
  s.herd.remove(id);
  expect(existsSync(worktree)).toBe(false);
});

test('upgrades a database from before groups had that name', () => {
  const dir = join(s.dir, 'old');
  mkdirSync(dir);
  const make = `const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.exec(\`
    CREATE TABLE epics (id TEXT PRIMARY KEY, name TEXT NOT NULL, repo TEXT NOT NULL, baseCommit TEXT NOT NULL, maxParallel INTEGER NOT NULL, timeoutMinutes REAL NOT NULL, stallMinutes REAL NOT NULL, allow TEXT NOT NULL, createdAt INTEGER NOT NULL) STRICT;
    CREATE TABLE tasks (epicId TEXT NOT NULL REFERENCES epics(id), key TEXT NOT NULL, position INTEGER NOT NULL, dependsOn TEXT NOT NULL, state TEXT NOT NULL, updatedAt INTEGER, PRIMARY KEY (epicId, key)) STRICT;
    CREATE TABLE runs (epicId TEXT NOT NULL, key TEXT NOT NULL, runNo INTEGER NOT NULL, PRIMARY KEY (epicId, key, runNo)) STRICT;
    INSERT INTO epics VALUES ('g','Old','r','c',1,1,1,'[]',1);
    INSERT INTO tasks VALUES ('g','A',0,'[]','done',1);
    INSERT INTO runs VALUES ('g','A',1);\`)`;
  execFileSync(process.execPath, ['-e', make, join(dir, 'taskherd.db')], { stdio: 'ignore' });
  for (let i = 0; i < 2; i++) {
    const store = new Store(dir);
    expect(store.groups()).toMatchObject([{ name: 'Old', hidden: false }]);
    expect(store.tasks('g')).toMatchObject([{ groupId: 'g', key: 'A', state: 'done' }]);
    expect(store.runs('g', 'A')).toHaveLength(1);
    expect(store.updateTask('g', 'A', { state: 'failed' })).toBe(true);
    store.updateTask('g', 'A', { state: 'done' });
    if (i === 1) store.deleteGroup('g'); // the foreign key must follow the new name
    store.close();
  }
});
