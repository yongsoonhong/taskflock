import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { Herd } from '../core/herd.ts';
import { epicShape } from '../core/plan.ts';
import { UserError } from '../types.ts';

function reply(fn: () => unknown): CallToolResult {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(fn(), null, 2) }] };
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e); // stdout belongs to the protocol
    return { isError: true, content: [{ type: 'text', text: (e as Error).message }] };
  }
}

const epicId = z.string().describe('Epic id returned by create_epic');
const key = z.string().describe('Task key, e.g. "US1"');

export function buildServer(herd: Herd): McpServer {
  const server = new McpServer({ name: 'taskherd', version: '0.1.0' }, {
    instructions: 'Runs the tasks of an epic as separate AI CLI sessions, each in its own git worktree and branch. '
      + 'Call create_epic, then start; runs continue in the background, so check status later rather than in a tight loop. '
      + 'For review comments or bug fixes use resume_task, which continues the same session. '
      + 'Nothing is pushed or merged: branches are left for a person to review.',
  });

  server.registerTool('create_epic', {
    description: 'Register an epic and its tasks. Starts nothing.',
    inputSchema: epicShape.shape,
  }, (args) => reply(() => herd.create(args)));

  server.registerTool('start', {
    description: 'Start pending tasks in the background, in dependency order. Returns immediately.',
    inputSchema: { epicId, keys: z.array(z.string()).optional().describe('Default: all. Dependencies are included') },
  }, (a) => reply(() => herd.start(a.epicId, a.keys)));

  server.registerTool('status', {
    description: 'State of every task: waiting, running, done or stuck (with the reason), plus session id, branch and commit.',
    inputSchema: { epicId: epicId.optional().describe('Default: all epics that are not hidden') },
    annotations: { readOnlyHint: true },
  }, (a) => reply(() => (a.epicId ? herd.status(a.epicId) : herd.statusAll())));

  server.registerTool('resume_task', {
    description: 'Send a follow-up (answer, review comment, bug report) to a finished or stuck task. '
      + 'Continues the same session on the same branch and adds a commit.',
    inputSchema: { epicId, key, message: z.string().min(1) },
  }, (a) => reply(() => herd.resume(a.epicId, a.key, a.message)));

  server.registerTool('get_result', {
    description: "One task in detail: the agent's summary, worktree path and run history.",
    inputSchema: { epicId, key },
    annotations: { readOnlyHint: true },
  }, (a) => reply(() => herd.result(a.epicId, a.key)));

  server.registerTool('hide_epic', {
    description: "Take an epic out of the user's overview, or put it back. Deletes nothing. Only when the user asks.",
    inputSchema: { epicId, hidden: z.boolean().default(true) },
  }, (a) => reply(() => herd.hide(a.epicId, a.hidden)));

  server.registerTool('cancel', {
    description: 'Stop running tasks and unqueue waiting ones. Files stay in the worktree; the task can be resumed.',
    inputSchema: { epicId, keys: z.array(z.string()).optional().describe('Default: all') },
    annotations: { destructiveHint: true },
  }, (a) => reply(() => herd.cancel(a.epicId, a.keys)));

  return server;
}

export async function serve(): Promise<void> {
  await buildServer(new Herd()).connect(new StdioServerTransport());
}
