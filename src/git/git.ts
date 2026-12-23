import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class GitError extends Error {}

// Windows looks for programs in the working directory before PATH, so a repository
// holding its own git.exe would have it run. This turns that off, for child processes too.
if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1';

/** GIT_* variables from a calling hook would redirect git to another repository. */
export function cleanEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY)$/i.test(k)),
  );
}

export function git(cwd: string, ...args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd, encoding: 'utf8', windowsHide: true, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20,
    }).trim();
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; message: string };
    throw new GitError(`git ${args[0]}: ${(err.stderr || err.stdout || err.message).trim()}`);
  }
}

const tryGit = (cwd: string, ...args: string[]): string | null => {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
};

export const repoRoot = (path: string): string | null => tryGit(path, 'rev-parse', '--show-toplevel');
export const resolveCommit = (repo: string, ref: string): string | null =>
  tryGit(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
export const head = (worktree: string): string => git(worktree, 'rev-parse', 'HEAD');

/** Uses the repository's identity, or a neutral one when none is configured. */
function identity(cwd: string): string[] {
  return tryGit(cwd, 'config', 'user.email') && tryGit(cwd, 'config', 'user.name')
    ? []
    : ['-c', 'user.name=taskflock', '-c', 'user.email=taskflock@localhost'];
}

export async function ensureWorktree(repo: string, path: string, branch: string, base: string): Promise<void> {
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      if (resolveCommit(repo, `refs/heads/${branch}`)) git(repo, 'worktree', 'add', '--force', path, branch);
      else git(repo, 'worktree', 'add', '--no-track', '-b', branch, path, base);
      return;
    } catch (e) {
      // Tasks starting together can briefly contend for git's lock files.
      if (attempt >= 6 || !/lock|File exists/i.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 100 * attempt));
    }
  }
}

/** True if the worktree holds anything that is not committed on its branch. */
export const isDirty = (worktree: string): boolean => git(worktree, 'status', '--porcelain') !== '';

/** Deletes the folder. Git itself refuses if there is uncommitted work. The branch stays. */
export const removeWorktree = (repo: string, path: string): void => void git(repo, 'worktree', 'remove', path);

/** Merges a commit; on conflict restores the worktree and returns the conflicting files. */
export function mergeCommit(worktree: string, commit: string, label: string): string[] {
  if (tryGit(worktree, 'merge-base', '--is-ancestor', commit, 'HEAD') !== null) return [];
  try {
    git(worktree, ...identity(worktree), 'merge', '--no-edit', '-m', `Merge ${label}`, commit);
    return [];
  } catch (e) {
    const files = (tryGit(worktree, 'diff', '--name-only', '--diff-filter=U') ?? '').split('\n').filter(Boolean);
    tryGit(worktree, 'merge', '--abort');
    if (files.length === 0) throw e;
    return files;
  }
}

/** Commits everything in the worktree, if there is anything. Returns the resulting HEAD. */
export function commitAll(worktree: string, branch: string, message: string): string {
  const current = tryGit(worktree, 'symbolic-ref', '--short', 'HEAD');
  if (current !== branch) throw new GitError(`the agent left branch ${branch} (now on ${current ?? 'a detached HEAD'})`);
  git(worktree, 'add', '-A');
  if (git(worktree, 'status', '--porcelain')) git(worktree, ...identity(worktree), 'commit', '-m', message);
  return head(worktree);
}
