import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { adapters, finalPrompt } from '../adapters/index.ts';
import { findExecutable, type Executable } from '../adapters/resolve.ts';
import { git } from '../git/git.ts';
import { runCli } from '../runner/process.ts';
import type { CliName, Outcome } from '../types.ts';

export interface Check {
  name: string;
  ok: boolean;
  /** Raw local error text. Shown only with --details, as it may contain paths. */
  details?: string | undefined;
}

/** Exercises a real CLI in an empty temporary repository. Yields only pass or fail by default. */
export async function* doctor(cli: CliName, model?: string): AsyncGenerator<Check> {
  const adapter = adapters[cli];
  let exe: Executable;
  try {
    exe = findExecutable(adapter);
  } catch (e) {
    yield { name: `${cli} is installed`, ok: false, details: (e as Error).message };
    return;
  }
  const v = spawnSync(exe.file, [...exe.prefix, '--version'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const version = /\d+\.\d+\.\d+/.exec(v.stdout ?? '')?.[0];
  yield { name: `${cli} is installed${version ? ` (version ${version})` : ''}`, ok: v.status === 0, details: v.stderr };
  if (v.status !== 0) return;

  const dir = mkdtempSync(join(tmpdir(), 'taskflock-doctor-'));
  try {
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    const word = `heron${Math.floor(Math.random() * 1e6)}`;
    const sessionId = randomUUID();
    const run = async (text: string, resume: boolean): Promise<{ outcome: Outcome; seen: string | undefined }> => {
      const promptFile = join(dir, 'prompt.txt');
      const prompt = finalPrompt(cli, text);
      writeFileSync(promptFile, prompt);
      const parser = adapter.parser();
      const running = runCli(exe, adapter.command({ sessionId, resume, prompt, promptFile, model, allow: [] }), repo, parser, () => {});
      const timer = setTimeout(() => running.kill(), 180_000);
      const { code, stderr } = await running.exit;
      clearTimeout(timer);
      return { outcome: parser.finish(code, stderr), seen: parser.sessionId };
    };

    const first = await run(`Create a file named note.txt containing exactly the word ${word}. Then report done.`, false);
    yield { name: 'runs a prompt without interaction', ok: first.outcome.ok, details: first.outcome.error };
    if (!first.outcome.ok) return;
    yield { name: 'uses the session id it was given', ok: first.seen === sessionId };
    yield { name: 'returns a readable status report', ok: first.outcome.report?.status === 'done' };
    const file = join(repo, 'note.txt');
    yield { name: 'may edit files', ok: existsSync(file) && readFileSync(file, 'utf8').includes(word) };

    rmSync(file, { force: true }); // so the word can only come from the session's memory
    const second = await run('Which word did I ask you to write to note.txt? Do not use tools. Put the word in the report summary.', true);
    yield { name: 'resumes a session', ok: second.outcome.ok && second.seen === sessionId, details: second.outcome.error };
    yield { name: 'remembers the earlier conversation', ok: second.outcome.report?.summary.includes(word) ?? false };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
