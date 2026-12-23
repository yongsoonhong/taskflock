import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync as Database } from 'node:sqlite';
import type { Group, Run, Task, TaskState } from '../types.ts';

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
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, repo TEXT NOT NULL, baseCommit TEXT NOT NULL,
  maxParallel INTEGER NOT NULL, timeoutMinutes REAL NOT NULL, stallMinutes REAL NOT NULL,
  allow TEXT NOT NULL, createdAt INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS tasks (
  groupId TEXT NOT NULL REFERENCES groups(id), key TEXT NOT NULL, position INTEGER NOT NULL,
  title TEXT NOT NULL, prompt TEXT NOT NULL, cli TEXT NOT NULL, model TEXT, dependsOn TEXT NOT NULL,
  state TEXT NOT NULL, reason TEXT, summary TEXT, sessionId TEXT, sessionStarted INTEGER NOT NULL DEFAULT 0,
  branch TEXT NOT NULL, worktree TEXT NOT NULL, "commit" TEXT, runNo INTEGER NOT NULL DEFAULT 0,
  nextMessage TEXT, cancelRequested INTEGER NOT NULL DEFAULT 0, runnerPid INTEGER, childPid INTEGER,
  heartbeatAt INTEGER, activity TEXT, activityAt INTEGER, updatedAt INTEGER NOT NULL,
  PRIMARY KEY (groupId, key)
) STRICT;
CREATE TABLE IF NOT EXISTS runs (
  groupId TEXT NOT NULL, key TEXT NOT NULL, runNo INTEGER NOT NULL, message TEXT,
  startedAt INTEGER NOT NULL, endedAt INTEGER, state TEXT, "commit" TEXT, costUsd REAL, logPath TEXT NOT NULL,
  PRIMARY KEY (groupId, key, runNo)
) STRICT;`;

type Row = Record<string, unknown>;
type Value = string | number | null;

const toGroup = (r: Row): Group => ({ ...r, allow: JSON.parse(r.allow as string), hidden: r.hidden === 1 }) as unknown as Group;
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
    mkdirSync(dir, { recursive: true, mode: 0o700 }); // prompts and logs are private to the user
    const { DatabaseSync } = loadSqlite();
    const before = join(dir, 'taskherd.db'); // the tool's earlier name
    this.#db = new DatabaseSync(existsSync(before) ? before : join(dir, 'taskflock.db'), { timeout: 10_000 });
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    if (this.#isOld()) this.transaction(() => this.#isOld() && this.#upgrade());
    this.#db.exec(SCHEMA);
  }

  #has(sql: string): boolean {
    return this.#db.prepare(sql).get() !== undefined;
  }

  /** Early versions called a group an "epic". */
  #isOld(): boolean {
    const table = "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ";
    return this.#has(`${table}'epics'`) && !this.#has(`${table}'groups'`);
  }

  #upgrade(): void {
    if (!this.#has("SELECT 1 FROM pragma_table_info('epics') WHERE name = 'hidden'")) {
      this.#db.exec('ALTER TABLE epics ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
    }
    this.#db.exec('ALTER TABLE epics RENAME TO groups');
    for (const table of ['tasks', 'runs']) this.#db.exec(`ALTER TABLE ${table} RENAME COLUMN epicId TO groupId`);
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

  insertGroup(group: Group, tasks: Task[]): void {
    this.transaction(() => {
      this.#insert('groups', group);
      for (const t of tasks) this.#insert('tasks', t);
    });
  }

  insertRun(run: Run): void {
    this.#insert('runs', run);
  }

  group(id: string): Group | undefined {
    const r = this.#db.prepare('SELECT * FROM groups WHERE id = ?').get(id);
    return r && toGroup(r);
  }

  setHidden(id: string, hidden: boolean): void {
    this.#db.prepare('UPDATE groups SET hidden = ? WHERE id = ?').run(Number(hidden), id);
  }

  deleteGroup(id: string): void {
    this.transaction(() => {
      for (const table of ['runs', 'tasks']) this.#db.prepare(`DELETE FROM ${table} WHERE groupId = ?`).run(id);
      this.#db.prepare('DELETE FROM groups WHERE id = ?').run(id);
    });
  }

  groups(): Group[] {
    return this.#db.prepare('SELECT * FROM groups ORDER BY createdAt DESC').all().map(toGroup);
  }

  task(groupId: string, key: string): Task | undefined {
    const r = this.#db.prepare('SELECT * FROM tasks WHERE groupId = ? AND key = ?').get(groupId, key);
    return r && toTask(r);
  }

  tasks(groupId: string): Task[] {
    return this.#db.prepare('SELECT * FROM tasks WHERE groupId = ? ORDER BY position').all(groupId).map(toTask);
  }

  runs(groupId: string, key: string): Run[] {
    return this.#db
      .prepare('SELECT * FROM runs WHERE groupId = ? AND key = ? ORDER BY runNo')
      .all(groupId, key) as unknown as Run[];
  }

  /**
   * Updates a task. With `where`, only if it is still in that state and run.
   * Returns false if it had moved on, so a late writer cannot overwrite newer state.
   */
  updateTask(groupId: string, key: string, patch: Partial<Task>, where?: { state: TaskState; runNo: number }): boolean {
    const entries = Object.entries({ ...patch, updatedAt: Date.now() });
    const sql = `UPDATE tasks SET ${entries.map(([k]) => `"${k}" = ?`)} WHERE groupId = ? AND key = ?`
      + (where ? ' AND state = ? AND runNo = ?' : '');
    const res = this.#db.prepare(sql).run(
      ...entries.map(([, v]) => encode(v)), groupId, key, ...(where ? [where.state, where.runNo] : []),
    );
    return Number(res.changes) > 0;
  }

  endRun(groupId: string, key: string, runNo: number, state: TaskState, commit: string | null, costUsd?: number): void {
    this.#db
      .prepare('UPDATE runs SET endedAt = ?, state = ?, "commit" = ?, costUsd = ? WHERE groupId = ? AND key = ? AND runNo = ?')
      .run(Date.now(), state, commit, costUsd ?? null, groupId, key, runNo);
  }
}
