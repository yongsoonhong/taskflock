// Turns a recording into an animated SVG: node docs/demo/render.mjs <recording.json> <out.svg>
import { readFileSync, writeFileSync } from 'node:fs';
import { renderEpic } from '../../src/cli/render.ts';

const [, , input, output] = process.argv;
const recording = JSON.parse(readFileSync(input, 'utf8'));
const COLUMNS = 118;
const CHAR = 8.4;
const LINE = 20;
const COLORS = { 1: '#f0f6fc', 31: '#ff7b72', 32: '#7ee787', 33: '#e3b341', 36: '#79c0ff', 90: '#8b949e' };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Replay: real order and content, with waiting time shortened.
const screens = [];
let note = '';
let status;
for (const f of recording) {
  if (f.kind === 'note') note = f.value;
  else status = f.value;
  if (!status) continue;
  const text = `\x1b[36m>\x1b[0m ${note}\n\n${renderEpic(status, { color: true, width: COLUMNS })}`;
  if (screens.at(-1)?.text !== text) screens.push({ t: f.t, text, note: f.kind === 'note' });
}
const seconds = screens.map((s, i) => {
  const real = ((screens[i + 1]?.t ?? s.t) - s.t) / 1000;
  return i === screens.length - 1 ? 4 : s.note ? 1.8 : Math.min(0.9, Math.max(0.25, real / 10));
});
const total = seconds.reduce((a, b) => a + b, 0);

function line(raw, y) {
  let column = 0;
  let color = '#c9d1d9';
  let out = '';
  for (const part of raw.split(/(\x1b\[\d+m)/)) {
    const code = /^\x1b\[(\d+)m$/.exec(part)?.[1];
    if (code) color = COLORS[code] ?? '#c9d1d9';
    else if (part) {
      // SVG collapses repeated spaces, so place each column's text on its own.
      // textLength keeps the columns aligned in any monospace font.
      for (const m of part.matchAll(/\S+(?: \S+)*/g)) {
        out += `<text x="${((column + m.index) * CHAR + 20).toFixed(1)}" y="${y}" fill="${color}" textLength="${(m[0].length * CHAR).toFixed(1)}">${esc(m[0])}</text>`;
      }
      column += part.length;
    }
  }
  return out;
}
const height = Math.max(...screens.map((s) => s.text.split('\n').length)) * LINE + 34;
const width = Math.round(COLUMNS * CHAR + 40);
let at = 0;
const groups = screens.map((s, i) => {
  const from = at / total;
  at += seconds[i];
  const to = at / total;
  const [values, times] = i === 0
    ? ['visible;hidden', `0;${to.toFixed(5)}`]
    : i === screens.length - 1
      ? ['hidden;visible', `0;${from.toFixed(5)}`]
      : ['hidden;visible;hidden', `0;${from.toFixed(5)};${to.toFixed(5)}`];
  // Without animation support only the last screen shows.
  return `<g visibility="${i === screens.length - 1 ? 'visible' : 'hidden'}"><animate attributeName="visibility" calcMode="discrete" dur="${total.toFixed(2)}s" repeatCount="indefinite" values="${values}" keyTimes="${times}"/>`
    + `${s.text.split('\n').map((l, n) => line(l, 32 + n * LINE)).join('')}</g>`;
});
writeFileSync(output, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="Consolas, Menlo, monospace" font-size="14" role="img" aria-label="taskherd runs five user stories and resumes one session for a review comment">
<rect width="100%" height="100%" rx="8" fill="#0d1117"/>
${groups.join('\n')}
</svg>
`);
console.log(`${screens.length} screens, ${total.toFixed(0)} s`);
