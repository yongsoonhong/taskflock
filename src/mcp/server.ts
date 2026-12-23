import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { Flock } from '../core/flock.ts';
import { groupShape } from '../core/plan.ts';
import { UserError } from '../types.ts';

function reply(fn: () => unknown): CallToolResult {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(fn(), null, 2) }] };
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e); // stdout belongs to the protocol
    return { isError: true, content: [{ type: 'text', text: (e as Error).message }] };
  }
}

const groupId = z.string().describe('Group id returned by create_group');
const key = z.string().describe('Task key, e.g. "T1"');

export function buildServer(flock: Flock): McpServer {
  const server = new McpServer({ name: 'taskflock', version: '0.1.0' }, {
    instructions: 'Runs a group of tasks as separate AI CLI sessions, each in its own git worktree and branch. '
      + 'Call create_group, then start; runs continue in the background, so check status later rather than in a tight loop. '
      + 'For review comments or bug fixes use resume_task, which continues the same session. '
      + 'Nothing is pushed or merged: branches are left for a person to review.',
  });

  server.registerTool('create_group', {
    description: 'Register a group and its tasks. Starts nothing.',
    inputSchema: groupShape.shape,
  }, (args) => reply(() => flock.create(args)));

  server.registerTool('start', {
    description: 'Start pending tasks in the background, in dependency order. Returns immediately.',
    inputSchema: { groupId, keys: z.array(z.string()).optional().describe('Default: all. Dependencies are included') },
  }, (a) => reply(() => flock.start(a.groupId, a.keys)));

  server.registerTool('status', {
    description: 'State of every task: waiting, running, done or stuck (with the reason), plus session id, branch and commit.',
    inputSchema: { groupId: groupId.optional().describe('Default: all groups that are not hidden') },
    annotations: { readOnlyHint: true },
  }, (a) => reply(() => (a.groupId ? flock.status(a.groupId) : flock.statusAll())));

  server.registerTool('resume_task', {
    description: 'Send a follow-up (answer, review comment, bug report) to a finished or stuck task. '
      + 'Continues the same session on the same branch and adds a commit.',
    inputSchema: { groupId, key, message: z.string().min(1) },
  }, (a) => reply(() => flock.resume(a.groupId, a.key, a.message)));

  server.registerTool('get_result', {
    description: "One task in detail: the agent's summary, worktree path and run history.",
    inputSchema: { groupId, key },
    annotations: { readOnlyHint: true },
  }, (a) => reply(() => flock.result(a.groupId, a.key)));

  server.registerTool('hide_group', {
    description: "Take a group out of the user's overview, or put it back. Deletes nothing. Only when the user asks.",
    inputSchema: { groupId, hidden: z.boolean().default(true) },
  }, (a) => reply(() => flock.hide(a.groupId, a.hidden)));

  server.registerTool('cancel', {
    description: 'Stop running tasks and unqueue waiting ones. Files stay in the worktree; the task can be resumed.',
    inputSchema: { groupId, keys: z.array(z.string()).optional().describe('Default: all') },
    annotations: { destructiveHint: true },
  }, (a) => reply(() => flock.cancel(a.groupId, a.keys)));

  return server;
}

export async function serve(): Promise<void> {
  await buildServer(new Flock()).connect(new StdioServerTransport());
}
