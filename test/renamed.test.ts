import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { home } from '../src/core/config.ts';
import { Flock } from '../src/core/flock.ts';
import { Store } from '../src/store/store.ts';
import { sandbox, type Sandbox } from './helpers.ts';

let s: Sandbox;
let user: string;
beforeEach(() => {
  s = sandbox();
  user = mkdtempSync(join(tmpdir(), 'taskflock-user-'));
  vi.stubEnv('TASKFLOCK_HOME', undefined);
  vi.stubEnv('USERPROFILE', user);
  vi.stubEnv('HOME', user);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await s.cleanup();
  rmSync(user, { recursive: true, force: true });
});

test('a new user gets .taskflock', () => {
  expect(home()).toBe(join(user, '.taskflock'));
});

test('groups from before the rename are still there', () => {
  const old = join(user, '.taskherd');
  mkdirSync(old);
  expect(home()).toBe(old);

  const first = new Flock(new Store(old));
  const { id } = first.create({ name: 'Earlier work', repo: s.repo, tasks: [{ key: 'T1', title: 'One', prompt: 'x' }] });
  first.close();
  renameSync(join(old, 'taskflock.db'), join(old, 'taskherd.db'));

  const now = new Flock();
  expect(now.statusAll().map((g) => g.id)).toEqual([id]);
  now.close();

  mkdirSync(join(user, '.taskflock'));
  expect(home()).toBe(join(user, '.taskflock'));
});
