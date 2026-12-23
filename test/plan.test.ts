import { expect, test } from 'vitest';
import { parseGroup } from '../src/core/plan.ts';

const task = (key: string, dependsOn: string[] = []) => ({ key, title: key, prompt: 'x', dependsOn });
const group = (...tasks: object[]) => ({ name: 'E', repo: '/r', tasks });

test('fills in defaults', () => {
  const e = parseGroup(group({ key: 'A', title: 'a', prompt: 'x' }));
  expect(e).toMatchObject({ maxParallel: 3, allow: [], tasks: [{ cli: 'claude', dependsOn: [] }] });
});

test.each([
  ['a cycle', group(task('A', ['C']), task('B', ['A']), task('C', ['B'])), /cycle: A -> C -> B -> A/],
  ['self dependency', group(task('A', ['A'])), /cycle/],
  ['an unknown dependency', group(task('A', ['Z'])), /unknown task "Z"/],
  ['keys that differ only in case', group(task('a'), task('A')), /duplicate/],
  ['path traversal in a key', group(task('../x')), /key/],
  ['an option posing as a base', { ...group(task('A')), base: '--exec=x' }, /base/],
  ['an option posing as a model', group({ ...task('A'), model: '--yolo' }), /model/],
  ['an option posing as a permission rule', { ...group(task('A')), allow: ['--yolo'] }, /allow/],
  ['an unknown CLI', group({ ...task('A'), cli: 'other' }), /cli/],
  ['misspelled fields', group({ ...task('A'), dependOn: [] }), /dependOn/],
  ['no tasks', group(), /tasks/],
])('rejects %s', (_, input, message) => {
  expect(() => parseGroup(input)).toThrow(message);
});
