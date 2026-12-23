#!/usr/bin/env node
// Runs commands/<name>.mjs. Each command exports run(args) and returns the text to print.
import { existsSync } from 'node:fs';

const [name, ...args] = process.argv.slice(2);
const file = new URL(`./commands/${name}.mjs`, import.meta.url);
if (!name || !/^[a-z]+$/.test(name) || !existsSync(file)) {
  console.error('usage: todo <command> [args]');
  process.exit(1);
}
try {
  const { run } = await import(file.href);
  console.log(await run(args));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
