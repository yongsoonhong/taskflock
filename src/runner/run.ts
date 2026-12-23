import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { adapters, finalPrompt } from '../adapters/index.ts';
import { findExecutable } from '../adapters/resolve.ts';
import { tickMs } from '../core/config.ts';
import { schedule } from '../core/schedule.ts';
import { commitAll, ensureWorktree, mergeCommit } from '../git/git.ts';
import type { Store } from '../store/store.ts';
import { UserError, type Group, type Outcome, type Task, type TaskState } from '../types.ts';
import { runCli, type Running } from './process.ts';

interface Final {
  state: TaskState;
  reason: string | null;
  summary?: string | null;
  commit?: string;
  costUsd?: number | undefined;
}

export function buildPrompt(group: Group, task: Task): string {
  if (task.sessionStarted) return task.nextMessage ?? 'Continue the task.';
  return [
    `You are working on one task of "${group.name}".`,
    `Task ${task.key}: ${task.title}`,
    task.prompt,
    ...(task.nextMessage ? [`Additional instructions: ${task.nextMessage}`] : []),
    'Rules:\n'
    + '- You are in your own git worktree. Work only inside the current directory.\n'
    + '- Do not commit, push or switch branches: that is done for you after you finish.\n'
    + `- Create and edit files with your file tools. ${group.allow.length
      ? `Only these other tool uses are allowed: ${group.allow.join(', ')}.` : 'Shell commands are not allowed.'}\n`
    + '- Nobody can answer questions while you work. If you need a decision, stop and report status "blocked" with your question.\n'
    + '- Report "done" only if the task is complete.',
  ].join('\n\n');
}

export function judge(outcome: Outcome): Final {
  const costUsd = outcome.costUsd;
  if (!outcome.ok) return { state: 'failed', reason: outcome.error ?? 'unknown error', costUsd };
  const r = outcome.report;
  // An agent that stopped without saying "done" is not assumed to be done.
  if (!r) return { state: 'blocked', reason: 'the agent ended without a status report', costUsd };
  if (r.status === 'blocked') return { state: 'blocked', reason: r.question ?? r.summary, summary: r.summary, costUsd };
  const denied = outcome.permissionDenials ?? 0;
  return { state: 'done', reason: null, summary: denied ? `${r.summary} (${denied} tool call(s) were denied)` : r.summary, costUsd };
}

/** Body of the detached process that owns one run of one task. */
export async function runTask(store: Store, groupId: string, key: string, runNo: number): Promise<void> {
  const group = store.group(groupId);
  const task = store.task(groupId, key);
  const mine = { state: 'running' as const, runNo };
  if (!group || !task || !store.updateTask(groupId, key, { runnerPid: process.pid, heartbeatAt: Date.now() }, mine)) return;
  const logPath = store.runs(groupId, key).at(-1)!.logPath;
  mkdirSync(dirname(logPath), { recursive: true });

  const parser = adapters[task.cli].parser();
  let running: Running | undefined;
  let stop: 'cancelled' | 'timeout' | undefined;
  let activityAt = Date.now();
  const deadline = Date.now() + group.timeoutMinutes * 60_000;
  const tick = (): void => {
    const owned = store.updateTask(groupId, key, {
      heartbeatAt: Date.now(), activityAt, ...(parser.activity ? { activity: parser.activity } : {}),
    }, mine);
    const cancelled = !owned || store.task(groupId, key)!.cancelRequested;
    if (!stop && (cancelled || Date.now() > deadline)) stop = cancelled ? 'cancelled' : 'timeout';
    if (stop) running?.kill();
  };
  const timer = setInterval(tick, tickMs());

  let final: Final;
  try {
    final = await work();
  } catch (e) {
    final = { state: 'failed', reason: (e as Error).message };
  }
  clearInterval(timer);
  if (stop === 'cancelled') final = { state: 'cancelled', reason: null, costUsd: final.costUsd };
  if (stop === 'timeout') final = { state: 'failed', reason: `stopped after ${group.timeoutMinutes} minutes`, costUsd: final.costUsd };

  // Together, so nobody sees a finished task whose run has no result yet.
  store.transaction(() => {
    store.updateTask(groupId, key, {
      state: final.state, reason: final.reason, runnerPid: null, childPid: null, cancelRequested: false,
      // The message is spent once a session has received it; otherwise a retry still needs it.
      ...(store.task(groupId, key)!.sessionStarted ? { nextMessage: null } : {}),
      ...(final.summary !== undefined ? { summary: final.summary } : {}),
      ...(final.commit ? { commit: final.commit } : {}),
    }, mine);
    store.endRun(groupId, key, runNo, final.state, final.commit ?? null, final.costUsd);
  });
  schedule(store, groupId);

  async function work(): Promise<Final> {
    const { worktree, branch } = task!;
    const exe = findExecutable(adapters[task!.cli]);
    await ensureWorktree(group!.repo, worktree, branch, group!.baseCommit);
    for (const dep of task!.dependsOn) {
      const commit = store.task(groupId, dep)?.commit;
      if (!commit) throw new UserError(`${dep} has no commit`);
      const conflicts = mergeCommit(worktree, commit, `${dep} into ${key}`);
      if (conflicts.length) return { state: 'blocked', reason: `merging ${dep} conflicts in ${conflicts.join(', ')}; merge ${dep}'s branch in the worktree, then resume` };
    }

    const prompt = finalPrompt(task!.cli, buildPrompt(group!, task!));
    const promptFile = `${logPath}.prompt.txt`;
    writeFileSync(promptFile, prompt);
    writeFileSync(logPath, '');
    if (stop) return { state: 'cancelled', reason: null };
    const command = adapters[task!.cli].command({
      sessionId: task!.sessionId!, resume: task!.sessionStarted, prompt, promptFile, model: task!.model, allow: group!.allow,
    });
    let confirmed = task!.sessionStarted;
    running = runCli(exe, command, worktree, parser, (line) => {
      appendFileSync(logPath, line + '\n');
      activityAt = Date.now();
      if (!confirmed && parser.sessionId) {
        confirmed = true;
        store.updateTask(groupId, key, { sessionId: parser.sessionId, sessionStarted: true }, mine);
      }
    });
    store.updateTask(groupId, key, { childPid: running.pid ?? null }, mine);
    const { code, stderr } = await running.exit;
    if (stderr) appendFileSync(`${logPath}.stderr.txt`, stderr);

    const verdict = judge(parser.finish(code, stderr));
    if (verdict.state !== 'done' && verdict.state !== 'blocked') return verdict;
    if (stop) return verdict;
    const label = runNo === 1 ? task!.title : `${task!.title} (run ${runNo})`;
    try {
      return { ...verdict, commit: commitAll(worktree, branch, `${key}: ${label}`) };
    } catch (e) {
      return { ...verdict, state: 'blocked', reason: `could not commit: ${(e as Error).message}` };
    }
  }
}
