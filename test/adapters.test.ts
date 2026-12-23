import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { claude } from '../src/adapters/claude.ts';
import { grok } from '../src/adapters/grok.ts';
import { findReport } from '../src/adapters/report.ts';
import { findExecutable } from '../src/adapters/resolve.ts';
import type { Adapter } from '../src/adapters/types.ts';
import { judge } from '../src/runner/run.ts';

const feed = (adapter: Adapter, events: unknown[], code: number | null = 0, stderr = '') => {
  const p = adapter.parser();
  for (const e of events) p.push(typeof e === 'string' ? e : JSON.stringify(e));
  return { p, outcome: p.finish(code, stderr) };
};

describe('claude', () => {
  test('reads session, activity, report and cost', () => {
    const { p, outcome } = feed(claude, [
      { type: 'system', subtype: 'hook_started', session_id: 'early' },
      { type: 'system', subtype: 'init', session_id: 's1' },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit' }] } },
      { type: 'result', is_error: false, structured_output: { status: 'done', summary: 'ok' }, total_cost_usd: 0.5, permission_denials: [{}] },
    ]);
    expect(p.sessionId).toBe('s1');
    expect(p.activity).toBe('Edit');
    expect(outcome).toEqual({ ok: true, report: { status: 'done', summary: 'ok' }, costUsd: 0.5, permissionDenials: 1 });
    expect(judge(outcome)).toMatchObject({ state: 'done', reason: null, summary: 'ok (1 tool call(s) were denied)' });
  });

  test('a failed resume does not count as a confirmed session', () => {
    const { p, outcome } = feed(claude, [{ type: 'result', is_error: true, session_id: 'x', errors: ['No conversation found'] }], 1);
    expect(p.sessionId).toBeUndefined();
    expect(outcome).toMatchObject({ ok: false, error: 'No conversation found' });
  });

  test('never enables a permission bypass', () => {
    for (const a of [claude, grok]) {
      const { args } = a.command({ sessionId: 's', resume: false, prompt: 'p', promptFile: 'f', allow: ['Bash(npm test)'] });
      expect(args.join(' ')).not.toMatch(/dangerously|bypass|yolo|always-approve/);
      expect(args).toContain('Bash(npm test)');
    }
  });
});

describe('grok', () => {
  test('reads documented events and a report split across chunks', () => {
    const { p, outcome } = feed(grok, [
      { type: 'thought', data: 'hm' },
      { type: 'tool_call', toolName: 'read_file' },
      { type: 'text', data: 'Done.\nTASKFLOCK_REP' },
      { type: 'text', data: 'ORT {"status":"blocked","summary":"s","question":"q?"}' },
      { type: 'end', stopReason: 'end_turn', sessionId: 'abc123' },
    ]);
    expect(p.sessionId).toBe('abc123');
    expect(outcome.report).toEqual({ status: 'blocked', summary: 's', question: 'q?' });
  });

  test.each([
    ['an error event', [{ type: 'error', message: "Couldn't start session: x" }], 1, /start session/],
    ['running out of turns', [{ type: 'end', stopReason: 'max_turn_requests', sessionId: 'a' }], 0, /max_turn_requests/],
    ['no end event', [{ type: 'text', data: 'hi' }], 0, /no end event/],
  ])('fails on %s', (_, events, code, message) => {
    const { outcome } = feed(grok, events, code);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(message);
  });
});

test('unreadable output never throws and is a failure', () => {
  for (const a of [claude, grok]) {
    expect(feed(a, ['garbage', '[]', 'null', '{"type":', { type: 'assistant' }], 1, 'boom').outcome).toMatchObject({ ok: false, error: 'boom' });
  }
});

test('success without a report is not trusted', () => {
  expect(judge({ ok: true })).toMatchObject({ state: 'blocked' });
});

test('findReport uses the last valid marker line and tolerates code marks', () => {
  expect(findReport('TASKFLOCK_REPORT {"status":"blocked","summary":"a"}\n`TASKFLOCK_REPORT {"status":"done","summary":"b"}`')).toEqual({ status: 'done', summary: 'b' });
  expect(findReport('TASKFLOCK_REPORT {"status":"maybe","summary":"a"}')).toBeUndefined();
  expect(findReport('nothing')).toBeUndefined();
});

describe('findExecutable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taskflock-bin-'));
  afterEach(() => vi.unstubAllEnvs());

  test('looks through npm .cmd shims to the real program', () => {
    writeFileSync(join(dir, 'grok.cmd'), '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n)\r\n"%_prog%"  "%dp0%\\pkg\\cli.js" %*');
    vi.stubEnv('TASKFLOCK_GROK_BIN', join(dir, 'grok.cmd'));
    const exe = findExecutable(grok);
    expect(exe.file).toBe(process.execPath);
    expect(exe.prefix[0]!.replaceAll('\\', '/')).toMatch(/pkg\/cli\.js$/);
    rmSync(dir, { recursive: true });
  });

  test('explains a missing CLI', () => {
    vi.stubEnv('TASKFLOCK_GROK_BIN', '');
    vi.stubEnv('PATH', '');
    expect(() => findExecutable(grok)).toThrow(/not found on PATH/);
  });
});
