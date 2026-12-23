import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { EpicView, ResultView } from '../src/core/herd.ts';
import { sandbox, settle, type Sandbox } from './helpers.ts';

let s: Sandbox;
beforeEach(() => {
  s = sandbox();
});
afterEach(() => s.cleanup());

async function connect(): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['src/cli/main.ts', 'mcp'], env: { ...(process.env as Record<string, string>), ...s.env },
  }));
  return client;
}

async function call<T>(client: Client, name: string, args: object): Promise<T> {
  const r = await client.callTool({ name, arguments: args as Record<string, unknown> });
  const text = (r.content as { text: string }[])[0]!.text;
  if (r.isError) throw new Error(text);
  return JSON.parse(text) as T;
}

test('an AI client can run an epic, disconnect, come back and resume', async () => {
  const first = await connect();
  expect((await first.listTools()).tools.map((t) => t.name).sort()).toEqual(
    ['cancel', 'create_epic', 'get_result', 'hide_epic', 'resume_task', 'start', 'status'],
  );
  const { id } = await call<EpicView>(first, 'create_epic', {
    name: 'Via MCP', repo: s.repo,
    tasks: [
      { key: 'US1', title: 'one', prompt: 'SLEEP 1500\nWRITE a.txt=1' },
      { key: 'US2', title: 'two', prompt: 'WRITE b.txt=1', cli: 'grok', dependsOn: ['US1'] },
    ],
  });
  expect((await call<EpicView>(first, 'start', { epicId: id })).counts).toMatchObject({ running: 1, waiting: 1 });
  await first.close(); // the server process ends here; the runs must not

  const second = await connect();
  await settle(s.herd, id, 'US1', 'US2');
  await expect.poll(async () => (await call<EpicView>(second, 'status', { epicId: id })).counts.done, { timeout: 15_000 }).toBe(2);
  await call(second, 'resume_task', { epicId: id, key: 'US1', message: 'RECALL' });
  await settle(s.herd, id, 'US1');
  const r = await call<ResultView>(second, 'get_result', { epicId: id, key: 'US1' });
  expect(r).toMatchObject({ state: 'done', runs: 2, summary: 'first message was: a.txt=1' });
  await expect(call(second, 'status', { epicId: 'nope' })).rejects.toThrow(/unknown epic/);
  await expect(call(second, 'create_epic', { name: 'x', repo: s.repo, tasks: [] })).rejects.toThrow();
  await second.close();
});

const cli = (...args: string[]) => spawnSync(process.execPath, ['src/cli/main.ts', ...args], { encoding: 'utf8' });

test('command line: create, start, watch, result', async () => {
  const file = join(s.dir, 'epic.json');
  writeFileSync(file, JSON.stringify({ name: 'Cli', repo: './repo', tasks: [{ key: 'US1', title: 'one', prompt: 'SLEEP 300\nWRITE a=1' }] }));
  const made = cli('create', file, '--start');
  expect(made.stderr).toBe('');
  const id = /cli-[0-9a-f]{6}/.exec(made.stdout)![0];
  const watched = cli('status', id, '--watch');
  expect(watched.stdout).toMatch(/1 done/);
  expect((JSON.parse(cli('status', id, '--json').stdout) as EpicView[])[0]!.counts.done).toBe(1);
  expect(JSON.parse(cli('result', id, 'US1').stdout)).toMatchObject({ state: 'done' });
  expect(cli('status', 'nope')).toMatchObject({ status: 1, stderr: 'taskherd: unknown epic "nope"\n' });
  expect(cli('bogus').status).toBe(1);
});

test('doctor reports a missing CLI without leaking the path', () => {
  process.env.TASKHERD_GROK_BIN = join(s.dir, 'secret-place');
  const r = cli('doctor', 'grok');
  expect(r.status).toBe(1);
  expect(r.stdout).toMatch(/FAIL {2}grok is installed/);
  expect(r.stdout + r.stderr).not.toMatch(/secret-place/);
});
