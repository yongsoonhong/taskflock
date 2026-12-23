import { readFileSync } from 'node:fs';
import { act, fail, openSession, parseFlags } from './behaviour.mjs';

if (process.argv[2] === '--version') {
  console.log('9.9.9 (fake)');
  process.exit(0);
}
const f = parseFlags(process.argv.slice(2), {
  switches: ['-p', '--verbose', '--strict-mcp-config'],
  values: ['--output-format', '--resume', '--session-id', '--permission-mode', '--permission-prompts', '--json-schema', '--model', '--allowedTools'],
});
if (!f['-p'] || !f['--verbose'] || f['--output-format']?.[0] !== 'stream-json') fail('bad output flags');
JSON.parse(f['--json-schema'][0]);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const resume = Boolean(f['--resume']);
const session_id = (f['--resume'] ?? f['--session-id'])[0];
const prompt = readFileSync(0, 'utf8');
const s = openSession(session_id, resume, prompt);
if (s.missing) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id, errors: [`No conversation found with session ID: ${session_id}`] });
  process.exit(1);
}
out({ type: 'system', subtype: 'init', session_id });
const r = await act(prompt, s.history, (name) => out({ type: 'assistant', session_id, message: { content: [{ type: 'tool_use', name }] } }));
out({
  type: 'result', subtype: r.error ? 'error_during_execution' : 'success', is_error: Boolean(r.error), session_id,
  ...(r.error ? { errors: [r.error] } : { result: 'ok', structured_output: r.report }), total_cost_usd: 0.01, permission_denials: [],
});
process.exit(r.error ? 1 : 0);
