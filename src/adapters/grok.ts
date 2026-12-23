import type { Outcome } from '../types.ts';
import { findReport, REPORT_INSTRUCTION } from './report.ts';
import { lastLines, parseObject, type Adapter, type JsonObject, type OutputParser } from './types.ts';

// Written from the public docs (docs.grok.com/build/cli and the xai-org/grok-build user guide,
// read December 2026), not yet verified against a real `grok` binary.

class GrokParser implements OutputParser {
  sessionId: string | undefined;
  activity: string | undefined;
  #text = '';
  #end: JsonObject | undefined;
  #error: JsonObject | undefined;

  push(line: string): void {
    const e = parseObject(line);
    if (!e) return;
    switch (e.type) {
      case 'text':
        this.#text += String(e.data ?? '');
        this.activity = 'thinking';
        break;
      case 'thought':
        this.activity = 'thinking';
        break;
      case 'tool_call':
        this.activity = String(e.toolName ?? e.title ?? 'tool');
        break;
      case 'end':
        this.#end = e;
        if (typeof e.sessionId === 'string') this.sessionId = e.sessionId;
        break;
      case 'error':
        this.#error = e;
        break;
      // The docs call the event list non-exhaustive: ignore the rest.
    }
  }

  finish(exitCode: number | null, stderr: string): Outcome {
    const cost = (this.#end ?? this.#error)?.total_cost_usd;
    const costUsd = typeof cost === 'number' ? cost : undefined;
    if (this.#error) return { ok: false, error: lastLines(String(this.#error.message ?? 'unknown error')), costUsd };
    if (exitCode !== 0 || !this.#end) {
      return { ok: false, error: lastLines(stderr) || `grok exited with code ${exitCode} and no end event`, costUsd };
    }
    const stop = this.#end.stopReason;
    if (stop !== 'end_turn') return { ok: false, error: `grok stopped early: ${String(stop)}`, costUsd };
    return { ok: true, report: findReport(this.#text), costUsd };
  }
}

export const grok: Adapter = {
  binary: 'grok',
  binaryEnv: 'TASKFLOCK_GROK_BIN',
  command: ({ sessionId, resume, promptFile, model, allow }) => ({
    args: [
      // Headless grok does not read stdin, and a prompt argument could hit the OS length limit.
      '--prompt-file', promptFile,
      '--output-format', 'streaming-json',
      '--no-auto-update',
      resume ? '--resume' : '--session-id', sessionId,
      ...(model ? ['--model', model] : []),
      ...['Read', 'Grep', 'Edit', 'Write', ...allow].flatMap((rule) => ['--allow', rule]),
    ],
  }),
  parser: () => new GrokParser(),
};

export const grokPrompt = (prompt: string): string => `${prompt}\n\n${REPORT_INSTRUCTION}`;
