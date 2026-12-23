import { expect, test } from 'vitest';
import { parseEpic } from '../src/core/plan.ts';

const task = (key: string, dependsOn: string[] = []) => ({ key, title: key, prompt: 'x', dependsOn });
const epic = (...tasks: object[]) => ({ name: 'E', repo: '/r', tasks });

test('fills in defaults', () => {
  const e = parseEpic(epic({ key: 'A', title: 'a', prompt: 'x' }));
  expect(e).toMatchObject({ maxParallel: 3, allow: [], tasks: [{ cli: 'claude', dependsOn: [] }] });
});

test.each([
  ['a cycle', epic(task('A', ['C']), task('B', ['A']), task('C', ['B'])), /cycle: A -> C -> B -> A/],
  ['self dependency', epic(task('A', ['A'])), /cycle/],
  ['an unknown dependency', epic(task('A', ['Z'])), /unknown task "Z"/],
  ['keys that differ only in case', epic(task('a'), task('A')), /duplicate/],
  ['path traversal in a key', epic(task('../x')), /key/],
  ['an option posing as a base', { ...epic(task('A')), base: '--exec=x' }, /base/],
  ['an option posing as a model', epic({ ...task('A'), model: '--yolo' }), /model/],
  ['an option posing as a permission rule', { ...epic(task('A')), allow: ['--yolo'] }, /allow/],
  ['an unknown CLI', epic({ ...task('A'), cli: 'other' }), /cli/],
  ['misspelled fields', epic({ ...task('A'), dependOn: [] }), /dependOn/],
  ['no tasks', epic(), /tasks/],
])('rejects %s', (_, input, message) => {
  expect(() => parseEpic(input)).toThrow(message);
});
