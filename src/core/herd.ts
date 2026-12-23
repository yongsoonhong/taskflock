import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { isDirty, removeWorktree, repoRoot, resolveCommit } from '../git/git.ts';
import { isAlive } from '../runner/process.ts';
import { Store } from '../store/store.ts';
import { UserError, type Epic, type Run, type Task, type TaskState } from '../types.ts';
import { home, NESTED_ENV } from './config.ts';
import { parseEpic } from './plan.ts';
import { reconcile, schedule } from './schedule.ts';

export type ViewState = TaskState | 'stalled';

export interface TaskView {
  key: string;
  title: string;
  cli: string;
  state: ViewState;
  detail: string | null;
  sessionId: string | null;
  branch: string;
  commit: string | null;
  runs: number;
}

export interface EpicView {
  id: string;
  name: string;
  hidden: boolean;
  counts: { waiting: number; running: number; done: number; stuck: number; cancelled: number };
  tasks: TaskView[];
}

export interface ResultView extends TaskView {
  summary: string | null;
  worktree: string;
  history: Run[];
}

const STUCK: ViewState[] = ['blocked', 'failed', 'stalled'];

/** Everything the CLI and the MCP server can do. */
export class Herd {
  readonly store: Store;

  constructor(store = new Store(home())) {
    this.store = store;
  }

  close(): void {
    this.store.close();
  }

  create(input: unknown): EpicView {
    this.#refuseNested();
    const spec = parseEpic(input);
    if (!isAbsolute(spec.repo)) throw new UserError('repo must be an absolute path');
    const repo = existsSync(spec.repo) ? repoRoot(spec.repo) : null;
    if (!repo) throw new UserError(`not a git repository: ${spec.repo}`);
    const baseCommit = resolveCommit(repo, spec.base ?? 'HEAD');
    if (!baseCommit) throw new UserError(spec.base ? `unknown base "${spec.base}"` : 'the repository has no commits yet');

    const slug = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'epic';
    const id = `${slug}-${randomBytes(3).toString('hex')}`;
    const now = Date.now();
    const { tasks, name, maxParallel, timeoutMinutes, stallMinutes, allow } = spec;
    this.store.insertEpic(
      { id, name, repo, baseCommit, maxParallel, timeoutMinutes, stallMinutes, allow, hidden: false, createdAt: now },
      tasks.map((t, position): Task => ({
        ...t, epicId: id, position, state: 'pending', reason: null, summary: null,
        sessionId: null, sessionStarted: false, branch: `taskherd/${id}/${t.key}`,
        worktree: join(home(), 'worktrees', id, t.key), commit: null, runNo: 0, nextMessage: null,
        cancelRequested: false, runnerPid: null, childPid: null, heartbeatAt: null,
        activity: null, activityAt: null, updatedAt: now,
      })),
    );
    return this.status(id);
  }

  /** Queues pending tasks: the given ones and what they depend on, or all. */
  start(epicId: string, keys?: string[]): EpicView {
    this.#refuseNested();
    this.#epic(epicId);
    const all = new Map(this.store.tasks(epicId).map((t) => [t.key, t]));
    const wanted = new Set<string>();
    const add = (key: string): void => {
      if (wanted.has(key)) return;
      const t = all.get(key) ?? this.#task(epicId, key);
      wanted.add(key);
      t.dependsOn.forEach(add);
    };
    (keys?.length ? keys : [...all.keys()]).forEach(add);
    this.store.transaction(() => {
      for (const key of wanted) {
        this.store.updateTask(epicId, key, { state: 'queued', sessionId: randomUUID() }, { state: 'pending', runNo: 0 });
      }
    });
    this.store.setHidden(epicId, false); // work in progress should be seen
    schedule(this.store, epicId);
    return this.status(epicId);
  }

  /** Sends a follow-up to the task's own session, in its own worktree. */
  resume(epicId: string, key: string, message: string): EpicView {
    this.#refuseNested();
    this.#epic(epicId);
    reconcile(this.store, epicId);
    if (!message.trim()) throw new UserError('message is empty');
    this.store.transaction(() => {
      const t = this.#task(epicId, key);
      if (t.state === 'pending') throw new UserError(`${key} has not been started; use start`);
      if (t.state === 'queued' || t.state === 'running') throw new UserError(`${key} is ${t.state}; wait or cancel it first`);
      if (isAlive(t.childPid)) {
        throw new UserError(`the agent process of ${key} (pid ${t.childPid}) outlived its runner; stop it before resuming`);
      }
      this.store.updateTask(epicId, key, {
        state: 'queued', reason: null, nextMessage: message, childPid: null, cancelRequested: false,
        // An unconfirmed session id may be half-created, so a fresh start gets a fresh id.
        ...(t.sessionStarted ? {} : { sessionId: randomUUID() }),
      });
    });
    this.store.setHidden(epicId, false);
    schedule(this.store, epicId);
    return this.status(epicId);
  }

  cancel(epicId: string, keys?: string[]): EpicView {
    this.#refuseNested();
    this.#epic(epicId);
    const targets = keys?.length ? keys.map((k) => this.#task(epicId, k)) : this.store.tasks(epicId);
    this.store.transaction(() => {
      for (const { key } of targets) {
        const t = this.store.task(epicId, key)!;
        if (t.state === 'queued') this.store.updateTask(epicId, key, { state: 'cancelled', reason: null });
        // The runner owns its child process, so it does the stopping.
        if (t.state === 'running') this.store.updateTask(epicId, key, { cancelRequested: true });
      }
    });
    return this.status(epicId);
  }

  status(epicId: string): EpicView {
    const epic = this.#epic(epicId);
    if (!process.env[NESTED_ENV]) reconcile(this.store, epicId);
    const tasks = this.store.tasks(epicId);
    const views = tasks.map((t) => view(epic, t, tasks));
    const count = (...states: ViewState[]): number => views.filter((v) => states.includes(v.state)).length;
    return {
      id: epic.id,
      name: epic.name,
      hidden: epic.hidden,
      counts: {
        waiting: count('pending', 'queued'), running: count('running'), done: count('done'),
        stuck: count(...STUCK), cancelled: count('cancelled'),
      },
      tasks: views,
    };
  }

  /** Every epic, newest first; hidden ones only on request. */
  statusAll(includeHidden = false): EpicView[] {
    return this.store.epics().filter((e) => includeHidden || !e.hidden).map((e) => this.status(e.id));
  }

  /** Takes an epic out of overviews, or puts it back. Nothing is deleted. */
  hide(epicId: string, hidden = true): EpicView {
    this.#refuseNested();
    if (hidden) this.#refuseRunning(epicId);
    this.#epic(epicId);
    this.store.setHidden(epicId, hidden);
    return this.status(epicId);
  }

  /** Hides every epic whose tasks are all done. Returns how many. */
  hideDone(): number {
    const done = this.statusAll().filter((e) => e.counts.done === e.tasks.length);
    for (const e of done) this.hide(e.id);
    return done.length;
  }

  /**
   * Deletes an epic's record, logs and worktrees. Its branches, and so all committed work, stay.
   * Refuses while something runs or a worktree has uncommitted changes.
   */
  remove(epicId: string): void {
    this.#refuseNested();
    const epic = this.#epic(epicId);
    this.#refuseRunning(epicId);
    const tasks = this.store.tasks(epicId);
    const alive = tasks.find((t) => isAlive(t.childPid));
    if (alive) throw new UserError(`the agent process of ${alive.key} (pid ${alive.childPid}) is still running; stop it first`);
    const present = tasks.filter((t) => existsSync(t.worktree));
    const dirty = present.filter((t) => isDirty(t.worktree)).map((t) => t.key);
    if (dirty.length) {
      throw new UserError(`uncommitted work in ${dirty.join(', ')} would be lost (see ${join(home(), 'worktrees', epicId)}); commit or discard it first, or hide the epic`);
    }
    for (const t of present) removeWorktree(epic.repo, t.worktree);
    for (const kind of ['worktrees', 'logs']) {
      rmSync(join(home(), kind, epicId), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    this.store.deleteEpic(epicId);
  }

  result(epicId: string, key: string): ResultView {
    const v = this.status(epicId).tasks.find((t) => t.key === key);
    const t = this.#task(epicId, key);
    return { ...v!, summary: t.summary, worktree: t.worktree, history: this.store.runs(epicId, key) };
  }

  #refuseNested(): void {
    if (process.env[NESTED_ENV]) throw new UserError('agents started by taskherd cannot manage taskherd sessions');
  }

  #refuseRunning(epicId: string): void {
    const running = this.status(epicId).tasks.filter((t) => t.state === 'running' || t.state === 'stalled').map((t) => t.key);
    if (running.length) throw new UserError(`${running.join(', ')} still running; wait or cancel first`);
  }

  #epic(id: string): Epic {
    const e = this.store.epic(id);
    if (!e) throw new UserError(`unknown epic "${id}"`);
    return e;
  }

  #task(epicId: string, key: string): Task {
    const t = this.store.task(epicId, key);
    if (!t) throw new UserError(`unknown task "${key}" in ${epicId}`);
    return t;
  }
}

function view(epic: Epic, t: Task, all: Task[]): TaskView {
  let state: ViewState = t.state;
  let detail = t.reason ?? (t.state === 'done' ? t.summary : null);
  if (t.state === 'running') {
    const quiet = Date.now() - (t.activityAt ?? Date.now());
    detail = t.cancelRequested ? 'stopping' : t.activity;
    if (quiet > epic.stallMinutes * 60_000) {
      state = 'stalled';
      detail = `no output for ${Math.round(quiet / 60_000)} min (last: ${t.activity})`;
    }
  } else if (t.state === 'queued') {
    const waiting = all.filter((d) => t.dependsOn.includes(d.key) && d.state !== 'done');
    detail = waiting.length ? `waiting for ${waiting.map((d) => `${d.key} (${d.state})`).join(', ')}` : 'waiting for a free slot';
  }
  return {
    key: t.key, title: t.title, cli: t.cli, state, detail,
    sessionId: t.sessionStarted ? t.sessionId : null, branch: t.branch, commit: t.commit, runs: t.runNo,
  };
}
