import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, extname, join, resolve } from 'node:path';
import { UserError } from '../types.ts';
import type { Adapter } from './types.ts';

export interface Executable {
  file: string;
  prefix: string[];
}

function direct(path: string): Executable {
  const ext = extname(path).toLowerCase();
  if (['.js', '.mjs', '.cjs'].includes(ext)) return { file: process.execPath, prefix: [path] };
  if (ext !== '.cmd' && ext !== '.bat') return { file: path, prefix: [] };
  // Node cannot start .cmd files without a shell, and a shell would reinterpret our arguments.
  // npm's shims name the real program on their last line, so start that instead.
  const targets = [...readFileSync(path, 'utf8').matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:exe|[cm]?js))"/gi)]
    .map((m) => m[1]!)
    .filter((t) => t.toLowerCase() !== 'node.exe');
  const target = targets.at(-1);
  if (!target) throw new UserError(`cannot run ${path} directly; point the override variable at the .exe or .js file`);
  return direct(join(dirname(path), target));
}

export function findExecutable(adapter: Adapter): Executable {
  const override = process.env[adapter.binaryEnv];
  if (override) {
    if (!existsSync(override)) throw new UserError(`${adapter.binaryEnv} points to a missing file`);
    return direct(resolve(override));
  }
  const names = process.platform === 'win32'
    ? [`${adapter.binary}.exe`, `${adapter.binary}.cmd`]
    : [adapter.binary];
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const path = join(dir.replace(/^"|"$/g, ''), name);
      if (existsSync(path)) return direct(path);
    }
  }
  throw new UserError(`"${adapter.binary}" was not found on PATH (set ${adapter.binaryEnv} to override)`);
}
