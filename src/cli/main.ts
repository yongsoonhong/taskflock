#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { Herd, type EpicView } from '../core/herd.ts';
import { runTask } from '../runner/run.ts';
import { UserError, type CliName } from '../types.ts';
import { buildApp, openApp } from './app.ts';
import { doctor } from './doctor.ts';
import { feed, readEpicFile } from './feed.ts';
import { renderEpic } from './render.ts';

const HELP = `taskherd - run the tasks of an epic as separate, resumable AI CLI sessions

  taskherd create <epic.json> [--start]     register an epic ("repo" may be relative to the file)
  taskherd start <epic> [task...]           start all or some tasks in the background
  taskherd status [epic] [--watch] [--json] [--all]
  taskherd result <epic> <task>             summary, worktree and run history, as JSON
  taskherd resume <epic> <task> <message>   continue the same session with a follow-up
  taskherd cancel <epic> [task...]
  taskherd hide <epic> | --done             take an epic, or all finished ones, off the overview
  taskherd unhide <epic>                    put it back (find it with status --all)
  taskherd remove <epic>                    delete its record, logs and worktrees; branches stay
  taskherd app [--build]                    open the desktop app (Windows)
  taskherd doctor <claude|grok> [--model m] [--details]
                                            test a real CLI in a temporary repo (uses a little quota)
  taskherd mcp                              run the MCP server on stdio

Data is kept in ~/.taskherd (set TASKHERD_HOME to change).`;

const show = (epics: EpicView[]): string =>
  epics.map((e) => renderEpic(e, {
    color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR, width: process.stdout.columns ?? 160,
  })).join('\n\n') || 'No epics yet.';

const active = (epics: EpicView[]): boolean =>
  epics.some((e) => e.tasks.some((t) => t.state === 'running' || t.state === 'stalled'));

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
    if (!args[i]) throw new UserError(`missing <${name}>; see taskherd --help`);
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

  const herd = new Herd();
  try {
    switch (command) {
      case '_run':
        await runTask(herd.store, need(0, 'epic'), need(1, 'task'), Number(need(2, 'run')));
        return 0;
      case '_feed':
        await feed(herd);
        return 0;
      case 'create': {
        const epic = herd.create(readEpicFile(need(0, 'epic.json')));
        console.log(show([opt.start ? herd.start(epic.id) : epic]));
        return 0;
      }
      case 'start':
        console.log(show([herd.start(need(0, 'epic'), args.slice(1))]));
        return 0;
      case 'resume':
        console.log(show([herd.resume(need(0, 'epic'), need(1, 'task'), args.slice(2).join(' '))]));
        return 0;
      case 'cancel':
        console.log(show([herd.cancel(need(0, 'epic'), args.slice(1))]));
        return 0;
      case 'hide':
        if (opt.done) console.log(`Hidden: ${herd.hideDone()}`);
        else console.log(`Hidden: ${herd.hide(need(0, 'epic')).name}`);
        return 0;
      case 'unhide':
        console.log(show([herd.hide(need(0, 'epic'), false)]));
        return 0;
      case 'remove':
        herd.remove(need(0, 'epic'));
        console.log('Removed. Its branches are still in the repository.');
        return 0;
      case 'result':
        console.log(JSON.stringify(herd.result(need(0, 'epic'), need(1, 'task')), null, 2));
        return 0;
      case 'status': {
        const read = (): EpicView[] => (args[0] ? [herd.status(args[0])] : herd.statusAll(opt.all));
        if (opt.json) {
          console.log(JSON.stringify(read(), null, 2));
          return 0;
        }
        let epics = read();
        let idle = 0;
        while (opt.watch) {
          // Home, then clear to the end: repaints without flicker.
          process.stdout.write(`\x1b[H\x1b[2J${show(epics)}\n`);
          // Two quiet polls: between one task ending and the next starting nothing runs for a moment.
          idle = active(epics) ? 0 : idle + 1;
          if (idle >= 2) return 0;
          await new Promise((r) => setTimeout(r, 1000));
          epics = read();
        }
        console.log(show(epics));
        return 0;
      }
      default:
        throw new UserError(`unknown command "${command}"; see taskherd --help`);
    }
  } finally {
    herd.close();
  }
}

try {
  const code = await main(process.argv.slice(2));
  if (code >= 0) process.exitCode = code;
} catch (e) {
  const usage = e instanceof UserError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
  console.error(usage ? `taskherd: ${(e as Error).message}` : e);
  process.exitCode = 1;
}
