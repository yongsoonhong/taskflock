// Copies the example into a new folder as its own git repository: node examples/setup.mjs <folder>
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = process.argv[2] && resolve(process.argv[2]);
if (!target || existsSync(target)) {
  console.error('usage: node examples/setup.mjs <new folder>');
  process.exit(1);
}
const here = fileURLToPath(new URL('.', import.meta.url));
const app = join(target, 'todo-app');
mkdirSync(target, { recursive: true });
cpSync(join(here, 'todo-app'), app, { recursive: true });
renameSync(join(app, 'gitignore'), join(app, '.gitignore'));
cpSync(join(here, 'todo-tasks.json'), join(target, 'todo-tasks.json'));
const git = (...args) => execFileSync('git', args, { cwd: app });
git('init', '-q', '-b', 'main');
git('add', '-A');
git('-c', 'user.name=example', '-c', 'user.email=example@localhost', 'commit', '-qm', 'Initial app');
console.log(join(target, 'todo-tasks.json'));
