import type { Report } from '../types.ts';
import { parseObject } from './types.ts';

export const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'blocked'] },
    summary: { type: 'string', description: 'What changed, or what was tried, in one to three sentences' },
    question: { type: 'string', description: 'When blocked: the decision or information needed' },
  },
  required: ['status', 'summary'],
};

const MARKER = 'TASKFLOCK_REPORT';

/** For CLIs without a schema flag we rely on: ask for the report as a marked last line. */
export const REPORT_INSTRUCTION = `End your final message with exactly one line in this form, and nothing after it:
${MARKER} {"status":"done","summary":"what changed"}
or, if you cannot finish:
${MARKER} {"status":"blocked","summary":"what you tried","question":"what you need"}`;

export function toReport(v: unknown): Report | undefined {
  if (v === null || typeof v !== 'object') return undefined;
  const { status, summary, question } = v as Record<string, unknown>;
  if ((status !== 'done' && status !== 'blocked') || typeof summary !== 'string') return undefined;
  return { status, summary, question: typeof question === 'string' && question ? question : undefined };
}

export function findReport(text: string): Report | undefined {
  const line = text.split('\n').findLast((l) => l.includes(MARKER));
  if (!line) return undefined;
  const json = line.slice(line.indexOf(MARKER) + MARKER.length);
  return toReport(parseObject(json.slice(json.indexOf('{'), json.lastIndexOf('}') + 1)));
}
