import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { repoRoot, resolveCommit } from '../git/git.ts';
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
      { id, name, repo, baseCommit, maxParallel, timeoutMinutes, stallMinutes, allow, createdAt: now },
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
      counts: {
        waiting: count('pending', 'queued'), running: count('running'), done: count('done'),
        stuck: count(...STUCK), cancelled: count('cancelled'),
      },
      tasks: views,
    };
  }

  statusAll(): EpicView[] {
    return this.store.epics().map((e) => this.status(e.id));
  }

  result(epicId: string, key: string): ResultView {
    const v = this.status(epicId).tasks.find((t) => t.key === key);
    const t = this.#task(epicId, key);
    return { ...v!, summary: t.summary, worktree: t.worktree, history: this.store.runs(epicId, key) };
  }

  #refuseNested(): void {
    if (process.env[NESTED_ENV]) throw new UserError('agents started by taskherd cannot manage taskherd sessions');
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
