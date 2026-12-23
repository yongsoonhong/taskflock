import type { Outcome } from '../types.ts';
import { REPORT_SCHEMA, toReport } from './report.ts';
import { lastLines, parseObject, type Adapter, type JsonObject, type OutputParser } from './types.ts';

class ClaudeParser implements OutputParser {
  sessionId: string | undefined;
  activity: string | undefined;
  #result: JsonObject | undefined;

  push(line: string): void {
    const e = parseObject(line);
    if (!e) return;
    // Only "init" proves the session exists: a failed resume echoes the requested id in its result.
    if (e.type === 'system' && e.subtype === 'init' && typeof e.session_id === 'string') {
      this.sessionId = e.session_id;
      this.activity = 'started';
    } else if (e.type === 'assistant') {
      const content = (e.message as JsonObject | undefined)?.content;
      for (const c of Array.isArray(content) ? (content as JsonObject[]) : []) {
        if (c.type === 'tool_use') this.activity = c.name === 'StructuredOutput' ? 'reporting' : String(c.name);
        else if (c.type === 'thinking' || c.type === 'text') this.activity = 'thinking';
      }
    } else if (e.type === 'result') {
      this.#result = e;
    }
  }

  finish(exitCode: number | null, stderr: string): Outcome {
    const r = this.#result;
    if (!r) return { ok: false, error: lastLines(stderr) || `claude exited with code ${exitCode} and no result` };
    const costUsd = typeof r.total_cost_usd === 'number' ? r.total_cost_usd : undefined;
    if (r.is_error || exitCode !== 0) {
      const detail = Array.isArray(r.errors) && r.errors.length ? r.errors.join('; ') : r.result ?? r.subtype;
      return { ok: false, error: lastLines(String(detail)) || `claude exited with code ${exitCode}`, costUsd };
    }
    return {
      ok: true,
      report: toReport(r.structured_output),
      costUsd,
      permissionDenials: Array.isArray(r.permission_denials) ? r.permission_denials.length : 0,
    };
  }
}

export const claude: Adapter = {
  binary: 'claude',
  binaryEnv: 'TASKFLOCK_CLAUDE_BIN',
  command: ({ sessionId, resume, prompt, model, allow }) => ({
    args: [
      '-p', '--output-format', 'stream-json', '--verbose',
      resume ? '--resume' : '--session-id', sessionId,
      '--permission-mode', 'acceptEdits',
      // Nobody is there to answer: anything that would prompt is denied.
      '--permission-prompts', 'none',
      '--strict-mcp-config',
      '--json-schema', JSON.stringify(REPORT_SCHEMA),
      ...(model ? ['--model', model] : []),
      ...allow.flatMap((rule) => ['--allowedTools', rule]),
    ],
    stdin: prompt,
  }),
  parser: () => new ClaudeParser(),
};
