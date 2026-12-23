#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { Flock, type GroupView } from '../core/flock.ts';
import { runTask } from '../runner/run.ts';
import { UserError, type CliName } from '../types.ts';
import { buildApp, openApp } from './app.ts';
import { doctor } from './doctor.ts';
import { feed, readGroupFile } from './feed.ts';
import { renderGroup } from './render.ts';

const HELP = `taskflock - run a group of tasks as separate, resumable AI CLI sessions

  taskflock create <group.json> [--start]     register a group ("repo" may be relative to the file)
  taskflock start <group> [task...]           start all or some tasks in the background
  taskflock status [group] [--watch] [--json] [--all]
  taskflock result <group> <task>             summary, worktree and run history, as JSON
  taskflock resume <group> <task> <message>   continue the same session with a follow-up
  taskflock cancel <group> [task...]
  taskflock hide <group> | --done             take a group, or all finished ones, off the overview
  taskflock unhide <group>                    put it back (find it with status --all)
  taskflock remove <group>                    delete its record, logs and worktrees; branches stay
  taskflock app [--build]                     open the desktop app (Windows)
  taskflock doctor <claude|grok> [--model m] [--details]
                                             test a real CLI in a temporary repo (uses a little quota)
  taskflock mcp                               run the MCP server on stdio

Data is kept in ~/.taskflock (set TASKFLOCK_HOME to change).`;

const show = (groups: GroupView[]): string =>
  groups.map((e) => renderGroup(e, {
    color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR, width: process.stdout.columns ?? 160,
  })).join('\n\n') || 'No groups yet.';

const active = (groups: GroupView[]): boolean =>
  groups.some((e) => e.tasks.some((t) => t.state === 'running' || t.state === 'stalled'));

async function main(argv: string[]): Promise<number> {
  const { values: opt, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      all: { type: 'boolean' }, build: { type: 'boolean' }, done: { type: 'boolean' }, start: { type: 'boolean' }, watch: { type: 'boolean', short: 'w' }, json: { type: 'boolean' },
      model: { type: 'string' }, details: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, ...args] = positionals;
  if (opt.help || !command || command === 'help') {
    console.log(HELP);
    return 0;
  }
  const need = (i: number, name: string): string => {
    if (!args[i]) throw new UserError(`missing <${name}>; see taskflock --help`);
    return args[i];
  };

  if (command === 'mcp') {
    const { serve } = await import('../mcp/server.ts');
    await serve();
    return -1; // stay alive until the client disconnects
  }
  if (command === 'app') {
    if (opt.build) console.log(buildApp());
    else openApp();
    return 0;
  }
  if (command === 'doctor') {
    const cli = need(0, 'claude|grok');
    if (cli !== 'claude' && cli !== 'grok') throw new UserError(`unknown CLI "${cli}"`);
    let ok = true;
    for await (const c of doctor(cli satisfies CliName, opt.model)) {
      ok &&= c.ok;
      console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}`);
      if (!c.ok && opt.details && c.details) console.log(`      ${c.details.trim()}`);
    }
    if (!ok && !opt.details) console.log('\nAdd --details for local error text. It may contain paths: check it before sharing.');
    return ok ? 0 : 1;
  }

  const flock = new Flock();
  try {
    switch (command) {
      case '_run':
        await runTask(flock.store, need(0, 'group'), need(1, 'task'), Number(need(2, 'run')));
        return 0;
      case '_feed':
        await feed(flock);
        return 0;
      case 'create': {
        const group = flock.create(readGroupFile(need(0, 'group.json')));
        console.log(show([opt.start ? flock.start(group.id) : group]));
        return 0;
      }
      case 'start':
        console.log(show([flock.start(need(0, 'group'), args.slice(1))]));
        return 0;
      case 'resume':
        console.log(show([flock.resume(need(0, 'group'), need(1, 'task'), args.slice(2).join(' '))]));
        return 0;
      case 'cancel':
        console.log(show([flock.cancel(need(0, 'group'), args.slice(1))]));
        return 0;
      case 'hide':
        if (opt.done) console.log(`Hidden: ${flock.hideDone()}`);
        else console.log(`Hidden: ${flock.hide(need(0, 'group')).name}`);
        return 0;
      case 'unhide':
        console.log(show([flock.hide(need(0, 'group'), false)]));
        return 0;
      case 'remove':
        flock.remove(need(0, 'group'));
        console.log('Removed. Its branches are still in the repository.');
        return 0;
      case 'result':
        console.log(JSON.stringify(flock.result(need(0, 'group'), need(1, 'task')), null, 2));
        return 0;
      case 'status': {
        const read = (): GroupView[] => (args[0] ? [flock.status(args[0])] : flock.statusAll(opt.all));
        if (opt.json) {
          console.log(JSON.stringify(read(), null, 2));
          return 0;
        }
        let groups = read();
        let idle = 0;
        while (opt.watch) {
          // Home, then clear to the end: repaints without flicker.
          process.stdout.write(`\x1b[H\x1b[2J${show(groups)}\n`);
          // Two quiet polls: between one task ending and the next starting nothing runs for a moment.
          idle = active(groups) ? 0 : idle + 1;
          if (idle >= 2) return 0;
          await new Promise((r) => setTimeout(r, 1000));
          groups = read();
        }
        console.log(show(groups));
        return 0;
      }
      default:
        throw new UserError(`unknown command "${command}"; see taskflock --help`);
    }
  } finally {
    flock.close();
  }
}

try {
  const code = await main(process.argv.slice(2));
  if (code >= 0) process.exitCode = code;
} catch (e) {
  const usage = e instanceof UserError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
  console.error(usage ? `taskflock: ${(e as Error).message}` : e);
  process.exitCode = 1;
}
