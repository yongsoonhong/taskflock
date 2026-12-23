import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync as Database } from 'node:sqlite';
import type { Epic, Run, Task, TaskState } from '../types.ts';

// node:sqlite prints an ExperimentalWarning on first load. Hide only that one.
function loadSqlite(): typeof import('node:sqlite') {
  const original = process.emitWarning;
  process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
    if (!String(w).includes('SQLite')) (original as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  try {
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = original;
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS epics (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, repo TEXT NOT NULL, baseCommit TEXT NOT NULL,
  maxParallel INTEGER NOT NULL, timeoutMinutes REAL NOT NULL, stallMinutes REAL NOT NULL,
  allow TEXT NOT NULL, createdAt INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS tasks (
  epicId TEXT NOT NULL REFERENCES epics(id), key TEXT NOT NULL, position INTEGER NOT NULL,
  title TEXT NOT NULL, prompt TEXT NOT NULL, cli TEXT NOT NULL, model TEXT, dependsOn TEXT NOT NULL,
  state TEXT NOT NULL, reason TEXT, summary TEXT, sessionId TEXT, sessionStarted INTEGER NOT NULL DEFAULT 0,
  branch TEXT NOT NULL, worktree TEXT NOT NULL, "commit" TEXT, runNo INTEGER NOT NULL DEFAULT 0,
  nextMessage TEXT, cancelRequested INTEGER NOT NULL DEFAULT 0, runnerPid INTEGER, childPid INTEGER,
  heartbeatAt INTEGER, activity TEXT, activityAt INTEGER, updatedAt INTEGER NOT NULL,
  PRIMARY KEY (epicId, key)
) STRICT;
CREATE TABLE IF NOT EXISTS runs (
  epicId TEXT NOT NULL, key TEXT NOT NULL, runNo INTEGER NOT NULL, message TEXT,
  startedAt INTEGER NOT NULL, endedAt INTEGER, state TEXT, "commit" TEXT, costUsd REAL, logPath TEXT NOT NULL,
  PRIMARY KEY (epicId, key, runNo)
) STRICT;`;

type Row = Record<string, unknown>;
type Value = string | number | null;

const toEpic = (r: Row): Epic => ({ ...r, allow: JSON.parse(r.allow as string), hidden: r.hidden === 1 }) as unknown as Epic;
const toTask = (r: Row): Task => ({
  ...r,
  model: r.model ?? undefined,
  dependsOn: JSON.parse(r.dependsOn as string),
  sessionStarted: r.sessionStarted === 1,
  cancelRequested: r.cancelRequested === 1,
}) as unknown as Task;

const encode = (v: unknown): Value =>
  v === undefined || v === null ? null
    : typeof v === 'boolean' ? Number(v)
    : typeof v === 'object' ? JSON.stringify(v)
    : (v as Value);

export class Store {
  readonly #db: Database;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    const { DatabaseSync } = loadSqlite();
    this.#db = new DatabaseSync(join(dir, 'taskherd.db'), { timeout: 10_000 });
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.#db.exec(SCHEMA);
    // Databases made before epics could be hidden.
    if (!this.#hasHidden()) {
      this.transaction(() => {
        if (!this.#hasHidden()) this.#db.exec('ALTER TABLE epics ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
      });
    }
  }

  #hasHidden(): boolean {
    return this.#db.prepare("SELECT 1 FROM pragma_table_info('epics') WHERE name = 'hidden'").get() !== undefined;
  }

  close(): void {
    this.#db.close();
  }

  /** Runs fn holding the write lock, so concurrent processes cannot claim the same task. */
  transaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.#db.exec('COMMIT');
      return out;
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    }
  }

  #insert(table: string, row: object): void {
    const entries = Object.entries(row).filter(([, v]) => v !== undefined);
    this.#db
      .prepare(`INSERT INTO ${table} (${entries.map(([k]) => `"${k}"`)}) VALUES (${entries.map(() => '?')})`)
      .run(...entries.map(([, v]) => encode(v)));
  }

  insertEpic(epic: Epic, tasks: Task[]): void {
    this.transaction(() => {
      this.#insert('epics', epic);
      for (const t of tasks) this.#insert('tasks', t);
    });
  }

  insertRun(run: Run): void {
    this.#insert('runs', run);
  }

  epic(id: string): Epic | undefined {
    const r = this.#db.prepare('SELECT * FROM epics WHERE id = ?').get(id);
    return r && toEpic(r);
  }

  setHidden(id: string, hidden: boolean): void {
    this.#db.prepare('UPDATE epics SET hidden = ? WHERE id = ?').run(Number(hidden), id);
  }

  deleteEpic(id: string): void {
    this.transaction(() => {
      for (const table of ['runs', 'tasks']) this.#db.prepare(`DELETE FROM ${table} WHERE epicId = ?`).run(id);
      this.#db.prepare('DELETE FROM epics WHERE id = ?').run(id);
    });
  }

  epics(): Epic[] {
    return this.#db.prepare('SELECT * FROM epics ORDER BY createdAt DESC').all().map(toEpic);
  }

  task(epicId: string, key: string): Task | undefined {
    const r = this.#db.prepare('SELECT * FROM tasks WHERE epicId = ? AND key = ?').get(epicId, key);
    return r && toTask(r);
  }

  tasks(epicId: string): Task[] {
    return this.#db.prepare('SELECT * FROM tasks WHERE epicId = ? ORDER BY position').all(epicId).map(toTask);
  }

  runs(epicId: string, key: string): Run[] {
    return this.#db
      .prepare('SELECT * FROM runs WHERE epicId = ? AND key = ? ORDER BY runNo')
      .all(epicId, key) as unknown as Run[];
  }

  /**
   * Updates a task. With `where`, only if it is still in that state and run.
   * Returns false if it had moved on, so a late writer cannot overwrite newer state.
   */
  updateTask(epicId: string, key: string, patch: Partial<Task>, where?: { state: TaskState; runNo: number }): boolean {
    const entries = Object.entries({ ...patch, updatedAt: Date.now() });
    const sql = `UPDATE tasks SET ${entries.map(([k]) => `"${k}" = ?`)} WHERE epicId = ? AND key = ?`
      + (where ? ' AND state = ? AND runNo = ?' : '');
    const res = this.#db.prepare(sql).run(
      ...entries.map(([, v]) => encode(v)), epicId, key, ...(where ? [where.state, where.runNo] : []),
    );
    return Number(res.changes) > 0;
  }

  endRun(epicId: string, key: string, runNo: number, state: TaskState, commit: string | null, costUsd?: number): void {
    this.#db
      .prepare('UPDATE runs SET endedAt = ?, state = ?, "commit" = ?, costUsd = ? WHERE epicId = ? AND key = ? AND runNo = ?')
      .run(Date.now(), state, commit, costUsd ?? null, epicId, key, runNo);
  }
}
