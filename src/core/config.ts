import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** Data from before the tool was renamed stays where it is: git worktrees point into that folder. */
export function home(): string {
  if (process.env.TASKFLOCK_HOME) return resolve(process.env.TASKFLOCK_HOME);
  const [now, before] = ['.taskflock', '.taskherd'].map((d) => join(homedir(), d)) as [string, string];
  return !existsSync(now) && existsSync(before) ? before : now;
}

/** How often a runner writes its heartbeat and checks for cancellation. */
export const tickMs = (): number => Number(process.env.TASKFLOCK_TICK_MS) || 1000;

/** A runner whose heartbeat is older than this, and whose process is gone, is considered dead. */
export const lostAfterMs = (): number => tickMs() * 15;

/** Set in the environment of every agent, so agents cannot start further agents. */
export const NESTED_ENV = 'TASKFLOCK_NESTED';
