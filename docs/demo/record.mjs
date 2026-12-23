// Runs the example with the real Claude Code through the MCP server and records every status change.
//   node docs/demo/record.mjs <new folder>    (uses Claude quota)
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(import.meta.dirname, '../..');
const work = resolve(process.argv[2]);
execFileSync(process.execPath, [join(root, 'examples/setup.mjs'), work]);
const env = { ...process.env, TASKFLOCK_HOME: join(work, 'home') };

async function connect() {
  const client = new Client({ name: 'demo', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'src/cli/main.ts'), 'mcp'], env }));
  return {
    close: () => client.close(),
    async call(name, args) {
      const r = await client.callTool({ name, arguments: args });
      if (r.isError) throw new Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    },
  };
}

const start = Date.now();
const frames = [];
const add = (kind, value) => {
  const last = frames.findLast((f) => f.kind === kind);
  if (JSON.stringify(last?.value) !== JSON.stringify(value)) frames.push({ t: Date.now() - start, kind, value });
};
const save = () => writeFileSync(join(work, 'recording.json'), JSON.stringify(frames, null, 1));
async function watch(server, id, until) {
  for (;;) {
    const s = await server.call('status', { groupId: id });
    add('status', s);
    save();
    if (until(s)) return s;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const settled = (s) => s.counts.running === 0 && !s.tasks.some((t) => t.detail === 'waiting for a free slot');

let server = await connect();
const spec = JSON.parse(readFileSync(join(work, 'todo-tasks.json'), 'utf8'));
add('note', 'create_group: 5 tasks');
const { id } = await server.call('create_group', { ...spec, repo: join(work, 'todo-app') });
add('note', 'start');
await server.call('start', { groupId: id });
await watch(server, id, (s) => s.tasks.some((t) => t.sessionId));

add('note', 'client disconnected; the runs continue');
await server.close();
await new Promise((r) => setTimeout(r, 8000));
server = await connect();
add('note', 'client reconnected');
const before = await watch(server, id, settled);
console.log('first pass', JSON.stringify(before.counts), `${Math.round((Date.now() - start) / 1000)}s`);

const first = before.tasks.find((t) => t.key === 'T1');
const message = 'PR review: reject text longer than 100 characters with the error "text is too long (max 100)", and add a test for it.';
// Proves the follow-up changes behaviour: the same command must pass before and fail after.
const { worktree } = await server.call('get_result', { groupId: id, key: 'T1' });
const acceptsLongText = () => spawnSync(process.execPath, ['todo.mjs', 'add', 'x'.repeat(101)], {
  cwd: worktree, env: { ...process.env, TODO_FILE: join(work, 'check.json') },
}).status === 0;
const acceptedBefore = acceptsLongText();
add('note', 'resume_task T1: "PR review: reject text longer than 100 characters"');
await server.call('resume_task', { groupId: id, key: 'T1', message });
const after = (await watch(server, id, settled)).tasks.find((t) => t.key === 'T1');
add('note', 'same session, new commit');
save();
await server.close();
console.log(JSON.stringify({
  state: after.state, sameSession: first.sessionId === after.sessionId, newCommit: first.commit !== after.commit, runs: after.runs,
  longTextAccepted: { before: acceptedBefore, after: acceptsLongText() },
  seconds: Math.round((Date.now() - start) / 1000),
}));
