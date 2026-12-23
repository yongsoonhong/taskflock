// Shared behaviour of the fake CLIs. A prompt is a script of directives, one per line:
//   WRITE file=text   RECALL   BLOCK question   SLEEP ms   CRASH   GARBAGE   NOREPORT   COMMIT   SWITCH   ERROR text
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Parses argv against the documented flags, rejecting unknown ones as the real CLIs do. */
export function parseFlags(argv, { values, switches }) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (switches.includes(flag)) out[flag] = true;
    else if (values.includes(flag)) {
      const v = argv[++i];
      if (v === undefined) fail(`missing value for ${flag}`);
      (out[flag] ??= []).push(v);
    } else fail(`unknown option ${flag}`);
  }
  return out;
}

export function fail(message, code = 1) {
  process.stderr.write(message + '\n');
  process.exit(code);
}

const sessionFile = (id) => join(process.env.FAKE_SESSIONS, `${id}.txt`);

/** Sessions persist on disk, so resuming only works with an id that was really created. */
export function openSession(id, resume, prompt) {
  mkdirSync(process.env.FAKE_SESSIONS, { recursive: true });
  if (!UUID.test(id)) fail('invalid session id');
  const file = sessionFile(id);
  if (resume && !existsSync(file)) return { missing: true };
  if (!resume && existsSync(file)) fail('session id already in use');
  const history = resume ? readFileSync(file, 'utf8') : '';
  appendFileSync(file, prompt + '\n');
  return { history };
}

export async function act(prompt, history, emit) {
  const report = { status: 'done', summary: 'did the work' };
  const result = { report };
  for (const line of prompt.split('\n')) {
    const [, word, rest = ''] = /^([A-Z]+)(?: (.*))?$/.exec(line.trim()) ?? [];
    if (word === 'WRITE') {
      const [file, text] = rest.split('=');
      emit('Write');
      writeFileSync(file, text + '\n');
    } else if (word === 'RECALL') report.summary = `first message was: ${history.match(/WRITE (.*)/)?.[1] ?? 'unknown'}`;
    else if (word === 'BLOCK') Object.assign(report, { status: 'blocked', summary: 'stopped', question: rest });
    else if (word === 'SLEEP') await new Promise((r) => setTimeout(r, Number(rest)));
    else if (word === 'CRASH') fail('segfault, sort of', 3);
    else if (word === 'GARBAGE') process.stdout.write('not json\n{"type":\n[]\nnull\n{"type":"brand_new_event"}\n');
    else if (word === 'NOREPORT') result.report = undefined;
    else if (word === 'ERROR') result.error = rest;
    else if (word === 'COMMIT') {
      execFileSync('git', ['add', '-A']);
      execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', 'by agent']);
    } else if (word === 'SWITCH') execFileSync('git', ['switch', '-qc', 'elsewhere']);
  }
  return result;
}
