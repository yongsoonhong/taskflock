import type { Outcome } from '../types.ts';

export interface CommandInput {
  sessionId: string;
  resume: boolean;
  prompt: string;
  /** A file holding the prompt, for CLIs that do not read stdin. */
  promptFile: string;
  model?: string | undefined;
  allow: string[];
}

export interface Command {
  args: string[];
  stdin?: string;
}

/** Turns one run's output lines into progress and a final outcome. */
export interface OutputParser {
  push(line: string): void;
  /** Set once the CLI has confirmed the session. */
  readonly sessionId: string | undefined;
  /** What the agent is doing now, e.g. "Edit". Never contains file contents. */
  readonly activity: string | undefined;
  finish(exitCode: number | null, stderr: string): Outcome;
}

export interface Adapter {
  readonly binary: string;
  /** Environment variable that overrides where the CLI is found. */
  readonly binaryEnv: string;
  command(input: CommandInput): Command;
  parser(): OutputParser;
}

export type JsonObject = Record<string, unknown>;

export function parseObject(line: string): JsonObject | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : undefined;
  } catch {
    return undefined;
  }
}

export const lastLines = (s: string, max = 400): string => s.trim().slice(-max).trim();
