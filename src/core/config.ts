import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const home = (): string => resolve(process.env.TASKHERD_HOME ?? join(homedir(), '.taskherd'));

/** How often a runner writes its heartbeat and checks for cancellation. */
export const tickMs = (): number => Number(process.env.TASKHERD_TICK_MS) || 1000;

/** A runner whose heartbeat is older than this, and whose process is gone, is considered dead. */
export const lostAfterMs = (): number => tickMs() * 15;

/** Set in the environment of every agent, so agents cannot start further agents. */
export const NESTED_ENV = 'TASKHERD_NESTED';
