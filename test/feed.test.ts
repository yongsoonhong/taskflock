import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { GroupView } from '../src/core/flock.ts';
import { sandbox, until, type Sandbox } from './helpers.ts';

let s: Sandbox;
beforeEach(() => {
  s = sandbox();
});
afterEach(() => s.cleanup());

test('the desktop app backend opens, starts, resumes, cancels and reports errors', async () => {
  const file = join(s.dir, 'group.json');
  writeFileSync(file, JSON.stringify({ name: '购物车', repo: './repo', tasks: [
    { key: 'A', title: 'a', prompt: 'BLOCK 哪种颜色？' }, { key: 'B', title: 'b', prompt: 'SLEEP 60000' },
  ] }));
  const child = spawn(process.execPath, ['src/cli/main.ts', '_feed'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const seen: { type: string; groups?: GroupView[]; message?: string; groupId?: string }[] = [];
  createInterface({ input: child.stdout }).on('line', (l) => seen.push(JSON.parse(l)));
  const send = (o: object | string) => child.stdin.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n');
  const group = () => seen.findLast((m) => m.type === 'status')?.groups?.[0];
  const state = (key: string) => group()?.tasks.find((t) => t.key === key);

  await until(() => seen.length === 1);
  expect(seen[0]).toEqual({ type: 'status', groups: [], hidden: [] });
  send({ action: 'open', file });
  await until(() => group()?.name === '购物车');
  expect(state('A')!.state).toBe('pending');
  const groupId = seen.find((m) => m.type === 'opened')!.groupId;
  send({ action: 'start', groupId });
  await until(() => state('A')?.state === 'blocked');
  expect(state('A')!.detail).toBe('哪种颜色？');
  send({ action: 'resume', groupId, key: 'A', message: '蓝色' });
  await until(() => state('A')?.state === 'done');
  send({ action: 'cancel', groupId, key: 'B' });
  await until(() => state('B')?.state === 'cancelled');

  send({ action: 'hide', groupId });
  await until(() => seen.at(-1)?.groups?.length === 0);
  expect(seen.at(-1)).toMatchObject({ hidden: [{ id: groupId, name: '购物车' }] });
  send({ action: 'unhide', groupId });
  await until(() => group()?.name === '购物车');

  send('not json');
  send({ action: 'resume', groupId, key: 'Z', message: 'x' });
  await until(() => seen.filter((m) => m.type === 'error').length === 2);
  expect(seen.findLast((m) => m.type === 'error')!.message).toMatch(/unknown task "Z"/);

  child.stdin.end();
  await until(() => child.exitCode === 0);
});
