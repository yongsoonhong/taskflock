import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { git } from '../src/git/git.ts';

test.runIf(process.platform === 'win32')('a git.exe inside the repository is not run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taskflock-planted-'));
  try {
    copyFileSync(join(process.env.SystemRoot!, 'System32', 'whoami.exe'), join(dir, 'git.exe'));
    expect(git(dir, '--version')).toMatch(/^git version/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
