export type CliName = 'claude' | 'grok';

/** Stored states. "stalled" is derived at read time, never stored. */
export type TaskState = 'pending' | 'queued' | 'running' | 'done' | 'blocked' | 'failed' | 'cancelled';

export interface TaskSpec {
  key: string;
  title: string;
  prompt: string;
  cli: CliName;
  model?: string | undefined;
  dependsOn: string[];
}

export interface GroupSpec {
  name: string;
  repo: string;
  base?: string | undefined;
  maxParallel: number;
  timeoutMinutes: number;
  stallMinutes: number;
  /** Extra permission rules passed to the CLI, e.g. "Bash(npm test)". */
  allow: string[];
  tasks: TaskSpec[];
}

export interface Group {
  id: string;
  name: string;
  repo: string;
  baseCommit: string;
  maxParallel: number;
  timeoutMinutes: number;
  stallMinutes: number;
  allow: string[];
  /** Left out of overviews. Purely cosmetic: everything still works. */
  hidden: boolean;
  createdAt: number;
}

export interface Task extends TaskSpec {
  groupId: string;
  position: number;
  state: TaskState;
  reason: string | null;
  summary: string | null;
  sessionId: string | null;
  /** True once the CLI has confirmed the session exists, so it can be resumed. */
  sessionStarted: boolean;
  branch: string;
  worktree: string;
  commit: string | null;
  runNo: number;
  nextMessage: string | null;
  cancelRequested: boolean;
  runnerPid: number | null;
  childPid: number | null;
  heartbeatAt: number | null;
  activity: string | null;
  activityAt: number | null;
  updatedAt: number;
}

export interface Run {
  groupId: string;
  key: string;
  runNo: number;
  message: string | null;
  startedAt: number;
  endedAt: number | null;
  state: TaskState | null;
  commit: string | null;
  costUsd: number | null;
  logPath: string;
}

export interface Report {
  status: 'done' | 'blocked';
  summary: string;
  question?: string | undefined;
}

export interface Outcome {
  ok: boolean;
  error?: string | undefined;
  report?: Report | undefined;
  costUsd?: number | undefined;
  permissionDenials?: number | undefined;
}

/** An error whose message is meant for the caller, not a bug. */
export class UserError extends Error {}
