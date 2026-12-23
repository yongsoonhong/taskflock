import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { isDirty, removeWorktree, repoRoot, resolveCommit } from '../git/git.ts';
import { isAlive } from '../runner/process.ts';
import { Store } from '../store/store.ts';
import { UserError, type Group, type Run, type Task, type TaskState } from '../types.ts';
import { home, NESTED_ENV } from './config.ts';
import { parseGroup } from './plan.ts';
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

export interface GroupView {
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
export class Flock {
  readonly store: Store;

  constructor(store = new Store(home())) {
    this.store = store;
  }

  close(): void {
    this.store.close();
  }

  create(input: unknown): GroupView {
    this.#refuseNested();
    const spec = parseGroup(input);
    if (!isAbsolute(spec.repo)) throw new UserError('repo must be an absolute path');
    const repo = existsSync(spec.repo) ? repoRoot(spec.repo) : null;
    if (!repo) throw new UserError(`not a git repository: ${spec.repo}`);
    const baseCommit = resolveCommit(repo, spec.base ?? 'HEAD');
    if (!baseCommit) throw new UserError(spec.base ? `unknown base "${spec.base}"` : 'the repository has no commits yet');

    const slug = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'group';
    const id = `${slug}-${randomBytes(3).toString('hex')}`;
    const now = Date.now();
    const { tasks, name, maxParallel, timeoutMinutes, stallMinutes, allow } = spec;
    this.store.insertGroup(
      { id, name, repo, baseCommit, maxParallel, timeoutMinutes, stallMinutes, allow, hidden: false, createdAt: now },
      tasks.map((t, position): Task => ({
        ...t, groupId: id, position, state: 'pending', reason: null, summary: null,
        sessionId: null, sessionStarted: false, branch: `taskflock/${id}/${t.key}`,
        worktree: join(home(), 'worktrees', id, t.key), commit: null, runNo: 0, nextMessage: null,
        cancelRequested: false, runnerPid: null, childPid: null, heartbeatAt: null,
        activity: null, activityAt: null, updatedAt: now,
      })),
    );
    return this.status(id);
  }

  /** Queues pending tasks: the given ones and what they depend on, or all. */
  start(groupId: string, keys?: string[]): GroupView {
    this.#refuseNested();
    this.#group(groupId);
    const all = new Map(this.store.tasks(groupId).map((t) => [t.key, t]));
    const wanted = new Set<string>();
    const add = (key: string): void => {
      if (wanted.has(key)) return;
      const t = all.get(key) ?? this.#task(groupId, key);
      wanted.add(key);
      t.dependsOn.forEach(add);
    };
    (keys?.length ? keys : [...all.keys()]).forEach(add);
    this.store.transaction(() => {
      for (const key of wanted) {
        this.store.updateTask(groupId, key, { state: 'queued', sessionId: randomUUID() }, { state: 'pending', runNo: 0 });
      }
    });
    this.store.setHidden(groupId, false); // work in progress should be seen
    schedule(this.store, groupId);
    return this.status(groupId);
  }

  /** Sends a follow-up to the task's own session, in its own worktree. */
  resume(groupId: string, key: string, message: string): GroupView {
    this.#refuseNested();
    this.#group(groupId);
    reconcile(this.store, groupId);
    if (!message.trim()) throw new UserError('message is empty');
    this.store.transaction(() => {
      const t = this.#task(groupId, key);
      if (t.state === 'pending') throw new UserError(`${key} has not been started; use start`);
      if (t.state === 'queued' || t.state === 'running') throw new UserError(`${key} is ${t.state}; wait or cancel it first`);
      if (isAlive(t.childPid)) {
        throw new UserError(`the agent process of ${key} (pid ${t.childPid}) outlived its runner; stop it before resuming`);
      }
      this.store.updateTask(groupId, key, {
        state: 'queued', reason: null, nextMessage: message, childPid: null, cancelRequested: false,
        // An unconfirmed session id may be half-created, so a fresh start gets a fresh id.
        ...(t.sessionStarted ? {} : { sessionId: randomUUID() }),
      });
    });
    this.store.setHidden(groupId, false);
    schedule(this.store, groupId);
    return this.status(groupId);
  }

  cancel(groupId: string, keys?: string[]): GroupView {
    this.#refuseNested();
    this.#group(groupId);
    const targets = keys?.length ? keys.map((k) => this.#task(groupId, k)) : this.store.tasks(groupId);
    this.store.transaction(() => {
      for (const { key } of targets) {
        const t = this.store.task(groupId, key)!;
        if (t.state === 'queued') this.store.updateTask(groupId, key, { state: 'cancelled', reason: null });
        // The runner owns its child process, so it does the stopping.
        if (t.state === 'running') this.store.updateTask(groupId, key, { cancelRequested: true });
      }
    });
    return this.status(groupId);
  }

  status(groupId: string): GroupView {
    const group = this.#group(groupId);
    if (!process.env[NESTED_ENV]) reconcile(this.store, groupId);
    const tasks = this.store.tasks(groupId);
    const views = tasks.map((t) => view(group, t, tasks));
    const count = (...states: ViewState[]): number => views.filter((v) => states.includes(v.state)).length;
    return {
      id: group.id,
      name: group.name,
      hidden: group.hidden,
      counts: {
        waiting: count('pending', 'queued'), running: count('running'), done: count('done'),
        stuck: count(...STUCK), cancelled: count('cancelled'),
      },
      tasks: views,
    };
  }

  /** Every group, newest first; hidden ones only on request. */
  statusAll(includeHidden = false): GroupView[] {
    return this.store.groups().filter((e) => includeHidden || !e.hidden).map((e) => this.status(e.id));
  }

  /** Takes a group out of overviews, or puts it back. Nothing is deleted. */
  hide(groupId: string, hidden = true): GroupView {
    this.#refuseNested();
    if (hidden) this.#refuseRunning(groupId);
    this.#group(groupId);
    this.store.setHidden(groupId, hidden);
    return this.status(groupId);
  }

  /** Hides every group whose tasks are all done. Returns how many. */
  hideDone(): number {
    const done = this.statusAll().filter((e) => e.counts.done === e.tasks.length);
    for (const e of done) this.hide(e.id);
    return done.length;
  }

  /**
   * Deletes a group's record, logs and worktrees. Its branches, and so all committed work, stay.
   * Refuses while something runs or a worktree has uncommitted changes.
   */
  remove(groupId: string): void {
    this.#refuseNested();
    const group = this.#group(groupId);
    this.#refuseRunning(groupId);
    const tasks = this.store.tasks(groupId);
    const alive = tasks.find((t) => isAlive(t.childPid));
    if (alive) throw new UserError(`the agent process of ${alive.key} (pid ${alive.childPid}) is still running; stop it first`);
    const present = tasks.filter((t) => existsSync(t.worktree));
    const dirty = present.filter((t) => isDirty(t.worktree)).map((t) => t.key);
    if (dirty.length) {
      throw new UserError(`uncommitted work in ${dirty.join(', ')} would be lost (see ${join(home(), 'worktrees', groupId)}); commit or discard it first, or hide the group`);
    }
    for (const t of present) removeWorktree(group.repo, t.worktree);
    for (const kind of ['worktrees', 'logs']) {
      rmSync(join(home(), kind, groupId), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    this.store.deleteGroup(groupId);
  }

  result(groupId: string, key: string): ResultView {
    const v = this.status(groupId).tasks.find((t) => t.key === key);
    const t = this.#task(groupId, key);
    return { ...v!, summary: t.summary, worktree: t.worktree, history: this.store.runs(groupId, key) };
  }

  #refuseNested(): void {
    if (process.env[NESTED_ENV]) throw new UserError('agents started by taskflock cannot manage taskflock sessions');
  }

  #refuseRunning(groupId: string): void {
    const running = this.status(groupId).tasks.filter((t) => t.state === 'running' || t.state === 'stalled').map((t) => t.key);
    if (running.length) throw new UserError(`${running.join(', ')} still running; wait or cancel first`);
  }

  #group(id: string): Group {
    const e = this.store.group(id);
    if (!e) throw new UserError(`unknown group "${id}"`);
    return e;
  }

  #task(groupId: string, key: string): Task {
    const t = this.store.task(groupId, key);
    if (!t) throw new UserError(`unknown task "${key}" in ${groupId}`);
    return t;
  }
}

function view(group: Group, t: Task, all: Task[]): TaskView {
  let state: ViewState = t.state;
  let detail = t.reason ?? (t.state === 'done' ? t.summary : null);
  if (t.state === 'running') {
    const quiet = Date.now() - (t.activityAt ?? Date.now());
    detail = t.cancelRequested ? 'stopping' : t.activity;
    if (quiet > group.stallMinutes * 60_000) {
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
