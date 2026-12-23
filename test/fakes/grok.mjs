// Follows the public headless-mode guide: reads no stdin, prints sessionId only on "end".
import { readFileSync } from 'node:fs';
import { act, fail, openSession, parseFlags } from './behaviour.mjs';

if (process.argv[2] === '--version') {
  console.log('grok 9.9.9 (fake)');
  process.exit(0);
}
const f = parseFlags(process.argv.slice(2), {
  switches: ['--no-auto-update', '--always-approve', '--yolo'],
  values: ['--prompt-file', '--output-format', '--resume', '--session-id', '--model', '--allow', '--deny'],
});
if (f['--output-format']?.[0] !== 'streaming-json') fail('bad output format');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const resume = Boolean(f['--resume']);
const sessionId = (f['--resume'] ?? f['--session-id'])[0];
const prompt = readFileSync(f['--prompt-file'][0], 'utf8');
if (!prompt.includes('TASKFLOCK_REPORT')) fail('prompt does not ask for a report');
const s = openSession(sessionId, resume, prompt);
if (s.missing) {
  out({ type: 'error', message: "Couldn't start session: not found" });
  process.exit(1);
}
const r = await act(prompt, s.history, (toolName) => out({ type: 'tool_call', toolCallId: 'c1', toolName, status: 'in_progress' }));
if (r.error) {
  out({ type: 'error', message: r.error });
  process.exit(1);
}
const text = `All set.\n${r.report ? `TASKFLOCK_REPORT ${JSON.stringify(r.report)}` : ''}`;
// Text arrives in chunks that may split the report line anywhere.
for (let i = 0; i < text.length; i += 7) out({ type: 'text', data: text.slice(i, i + 7) });
out({ type: 'end', stopReason: 'end_turn', sessionId, requestId: 'r1' });
