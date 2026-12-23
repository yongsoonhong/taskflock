import type { GroupView, ViewState } from '../core/flock.ts';

const LOOK: Record<ViewState, [icon: string, color: number]> = {
  pending: ['·', 90], queued: ['·', 90], running: ['▶', 36], done: ['✔', 32],
  blocked: ['!', 33], stalled: ['!', 33], failed: ['✖', 31], cancelled: ['-', 90],
};

const fit = (s: string, width: number): string => (s.length > width ? `${s.slice(0, width - 1)}…` : s.padEnd(width));

export function renderGroup(e: GroupView, opts: { color: boolean; width: number }): string {
  const paint = (code: number, s: string): string => (opts.color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const keyWidth = Math.max(4, ...e.tasks.map((t) => t.key.length));
  const titleWidth = Math.min(34, Math.max(5, ...e.tasks.map((t) => t.title.length)));
  const fixed = 2 + keyWidth + 2 + titleWidth + 2 + 6 + 2 + 9 + 2 + 8 + 2 + 7 + 2;
  const row = (key: string, title: string, cli: string, state: string, session: string, commit: string): string =>
    [fit(key, keyWidth), fit(title, titleWidth), fit(cli, 6), state, fit(session, 8), fit(commit, 7)].join('  ');
  const c = e.counts;
  return [
    `${paint(1, e.name)}  ${paint(90, e.id)}`,
    [
      paint(36, `${c.running} running`), paint(32, `${c.done} done`), paint(33, `${c.stuck} stuck`),
      paint(90, `${c.waiting} waiting`), ...(c.cancelled ? [paint(90, `${c.cancelled} cancelled`)] : []),
    ].join('  '),
    '',
    paint(90, `  ${row('TASK', 'TITLE', 'CLI', fit('STATE', 9), 'SESSION', 'COMMIT')}  DETAIL`),
    ...e.tasks.map((t) => {
      const [icon, color] = LOOK[t.state];
      const detail = (t.detail ?? '').replace(/\s+/g, ' ');
      return `${paint(color, icon)} ${row(
        t.key, t.title, t.cli, paint(color, fit(t.state, 9)), t.sessionId?.slice(0, 8) ?? '-', t.commit?.slice(0, 7) ?? '-',
      )}  ${fit(detail, Math.max(12, opts.width - fixed)).trimEnd()}`;
    }),
  ].join('\n');
}
