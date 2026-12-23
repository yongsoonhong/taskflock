import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Flock } from '../core/flock.ts';
import { UserError } from '../types.ts';

/** Reads a group file. A relative "repo" is taken from the file's folder. */
export function readGroupFile(path: string): unknown {
  const file = resolve(path);
  let spec: unknown;
  try {
    spec = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new UserError(`cannot read ${file}: ${(e as Error).message}`);
  }
  if (spec !== null && typeof spec === 'object' && 'repo' in spec && typeof spec.repo === 'string') {
    spec.repo = resolve(dirname(file), spec.repo);
  }
  return spec;
}

interface Request {
  action?: string;
  groupId?: string;
  key?: string;
  message?: string;
  file?: string;
}

/**
 * The desktop app's backend. Writes one JSON line per status change and
 * reads one JSON request per line, until stdin closes.
 */
export async function feed(flock: Flock): Promise<void> {
  const send = (o: object): void => void process.stdout.write(JSON.stringify(o) + '\n');
  let last = '';
  const publish = (): void => {
    const all = flock.statusAll(true);
    const message = {
      type: 'status', groups: all.filter((e) => !e.hidden), hidden: all.filter((e) => e.hidden).map(({ id, name }) => ({ id, name })),
    };
    const now = JSON.stringify(message);
    if (now !== last) send(message);
    last = now;
  };
  const handle = (r: Request): void => {
    const id = r.groupId ?? '';
    switch (r.action) {
      case 'start': return void flock.start(id);
      case 'resume': return void flock.resume(id, r.key ?? '', r.message ?? '');
      case 'cancel': return void flock.cancel(id, r.key ? [r.key] : undefined);
      case 'hide': return void flock.hide(id);
      case 'unhide':
        flock.hide(id, false);
        return send({ type: 'opened', groupId: id });
      case 'hideDone': return void flock.hideDone();
      case 'remove': return flock.remove(id);
      case 'open': return send({ type: 'opened', groupId: flock.create(readGroupFile(r.file ?? '')).id });
      default: throw new UserError(`unknown action "${r.action}"`);
    }
  };
  const guard = (fn: () => void): void => {
    try {
      fn();
    } catch (e) {
      send({ type: 'error', message: (e as Error).message });
    }
  };
  guard(publish);
  const timer = setInterval(() => guard(publish), 1000);
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.trim()) guard(() => handle(JSON.parse(line) as Request));
    guard(publish);
  }
  clearInterval(timer);
}
