import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAlive } from '../runner/process.ts';
import type { Store } from '../store/store.ts';
import type { Task } from '../types.ts';
import { home, lostAfterMs } from './config.ts';

/** The CLI entry point, as .ts from source or .js once built. */
const entry = (): string =>
  fileURLToPath(new URL(`../cli/main${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`, import.meta.url));

function spawnRunner(store: Store, task: Task, runNo: number): void {
  // Detached, so runs survive the MCP client or terminal that started them.
  const child = spawn(process.execPath, [entry(), '_run', task.groupId, task.key, String(runNo)], {
    detached: true, stdio: 'ignore', windowsHide: true, cwd: home(),
  });
  child.on('error', () => { /* no heartbeat will arrive, so reconcile() reports it */ });
  child.unref();
  // Recorded here, not only by the runner itself: on a busy machine it may take long to start,
  // and until then reconcile() would think it had died.
  if (child.pid) store.updateTask(task.groupId, task.key, { runnerPid: child.pid }, { state: 'running', runNo });
}

/** Starts every queued task whose dependencies are done, up to the group's limit. */
export function schedule(store: Store, groupId: string): void {
  const claimed = store.transaction(() => {
    const group = store.group(groupId)!;
    const tasks = store.tasks(groupId);
    const done = new Set(tasks.filter((t) => t.state === 'done').map((t) => t.key));
    const free = group.maxParallel - tasks.filter((t) => t.state === 'running').length;
    const ready = tasks
      .filter((t) => t.state === 'queued' && t.dependsOn.every((d) => done.has(d)))
      .slice(0, Math.max(0, free));
    const now = Date.now();
    for (const t of ready) {
      const runNo = t.runNo + 1;
      store.updateTask(groupId, t.key, {
        state: 'running', reason: null, runNo, runnerPid: null, childPid: null,
        heartbeatAt: now, activity: 'preparing', activityAt: now,
      });
      store.insertRun({
        groupId, key: t.key, runNo, message: t.nextMessage, startedAt: now, endedAt: null, state: null,
        commit: null, costUsd: null, logPath: join(home(), 'logs', groupId, `${t.key}-${runNo}.jsonl`),
      });
    }
    return ready;
  });
  for (const t of claimed) spawnRunner(store, t, t.runNo + 1);
}

/** Finds runs whose runner died (crash, reboot) and marks them failed, so they can be resumed. */
export function reconcile(store: Store, groupId: string): void {
  let changed = false;
  for (const t of store.tasks(groupId)) {
    if (t.state !== 'running' || Date.now() - (t.heartbeatAt ?? 0) < lostAfterMs() || isAlive(t.runnerPid)) continue;
    const reason = 'the runner process died; resume to continue the same session';
    store.transaction(() => {
      if (!store.updateTask(groupId, t.key, { state: 'failed', reason, runnerPid: null }, { state: 'running', runNo: t.runNo })) return;
      store.endRun(groupId, t.key, t.runNo, 'failed', null);
      changed = true;
    });
  }
  if (changed) schedule(store, groupId);
}
