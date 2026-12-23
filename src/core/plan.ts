import { z } from 'zod';
import { UserError, type GroupSpec } from '../types.ts';

export const taskShape = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, 'use letters, digits, "-" or "_", at most 40')
    .describe('Short id, unique in the group, e.g. "T1"'),
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).describe('Full instructions. The agent sees only this, the title and the repository.'),
  cli: z.enum(['claude', 'grok']).default('claude'),
  model: z.string().regex(/^[^-\s]\S*$/).optional(),
  dependsOn: z.array(z.string()).default([]).describe('Keys that must be done first; their branches are merged in'),
});

export const groupShape = z.strictObject({
  name: z.string().min(1).max(100),
  repo: z.string().min(1).describe('Absolute path of a local git repository'),
  base: z.string().regex(/^[^-\s]\S*$/).optional().describe('Branch or commit to start from. Default: HEAD'),
  maxParallel: z.number().int().min(1).max(16).default(3),
  timeoutMinutes: z.number().positive().max(1440).default(60).describe('A run is stopped after this long'),
  stallMinutes: z.number().positive().default(10).describe('A run this quiet is shown as stalled'),
  allow: z.array(z.string().regex(/^[A-Za-z]/)).default([])
    .describe('Extra permission rules for the agents, e.g. "Bash(npm test)". Default: file edits only'),
  tasks: z.array(taskShape).min(1).max(50),
});

export function parseGroup(input: unknown): GroupSpec {
  const parsed = groupShape.safeParse(input);
  if (!parsed.success) {
    throw new UserError(parsed.error.issues.map((i) => `${i.path.join('.') || 'group'}: ${i.message}`).join('; '));
  }
  const spec = parsed.data;
  const seen = new Set<string>();
  for (const t of spec.tasks) {
    // Case-insensitive: keys become folder and branch names, which collide on Windows and macOS.
    const k = t.key.toLowerCase();
    if (seen.has(k)) throw new UserError(`duplicate task key "${t.key}"`);
    seen.add(k);
  }
  const byKey = new Map(spec.tasks.map((t) => [t.key, t]));
  for (const t of spec.tasks) {
    for (const d of t.dependsOn) if (!byKey.has(d)) throw new UserError(`${t.key} depends on unknown task "${d}"`);
  }
  const mark = new Map<string, 'open' | 'closed'>();
  const visit = (key: string, path: string[]): void => {
    if (mark.get(key) === 'closed') return;
    if (mark.get(key) === 'open') throw new UserError(`dependency cycle: ${[...path, key].join(' -> ')}`);
    mark.set(key, 'open');
    for (const d of byKey.get(key)!.dependsOn) visit(d, [...path, key]);
    mark.set(key, 'closed');
  };
  for (const t of spec.tasks) visit(t.key, []);
  return spec;
}
