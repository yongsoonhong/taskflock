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

function spawnRunner(task: Task, runNo: number): void {
  // Detached, so runs survive the MCP client or terminal that started them.
  const child = spawn(process.execPath, [entry(), '_run', task.epicId, task.key, String(runNo)], {
    detached: true, stdio: 'ignore', windowsHide: true, cwd: home(),
  });
  child.on('error', () => { /* no heartbeat will arrive, so reconcile() reports it */ });
  child.unref();
}

/** Starts every queued task whose dependencies are done, up to the epic's limit. */
export function schedule(store: Store, epicId: string): void {
  const claimed = store.transaction(() => {
    const epic = store.epic(epicId)!;
    const tasks = store.tasks(epicId);
    const done = new Set(tasks.filter((t) => t.state === 'done').map((t) => t.key));
    const free = epic.maxParallel - tasks.filter((t) => t.state === 'running').length;
    const ready = tasks
      .filter((t) => t.state === 'queued' && t.dependsOn.every((d) => done.has(d)))
      .slice(0, Math.max(0, free));
    const now = Date.now();
    for (const t of ready) {
      const runNo = t.runNo + 1;
      store.updateTask(epicId, t.key, {
        state: 'running', reason: null, runNo, runnerPid: null, childPid: null,
        heartbeatAt: now, activity: 'preparing', activityAt: now,
      });
      store.insertRun({
        epicId, key: t.key, runNo, message: t.nextMessage, startedAt: now, endedAt: null, state: null,
        commit: null, costUsd: null, logPath: join(home(), 'logs', epicId, `${t.key}-${runNo}.jsonl`),
      });
    }
    return ready;
  });
  for (const t of claimed) spawnRunner(t, t.runNo + 1);
}

/** Finds runs whose runner died (crash, reboot) and marks them failed, so they can be resumed. */
export function reconcile(store: Store, epicId: string): void {
  let changed = false;
  for (const t of store.tasks(epicId)) {
    if (t.state !== 'running' || Date.now() - (t.heartbeatAt ?? 0) < lostAfterMs() || isAlive(t.runnerPid)) continue;
    const reason = 'the runner process died; resume to continue the same session';
    if (store.updateTask(epicId, t.key, { state: 'failed', reason, runnerPid: null }, { state: 'running', runNo: t.runNo })) {
      store.endRun(epicId, t.key, t.runNo, 'failed', null);
      changed = true;
    }
  }
  if (changed) schedule(store, epicId);
}
