// Items are { id: number, text: string, done: boolean }, kept in the file named by TODO_FILE.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const file = () => process.env.TODO_FILE ?? 'todo.json';
export const load = () => (existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : []);
export const save = (items) => writeFileSync(file(), JSON.stringify(items, null, 2));
