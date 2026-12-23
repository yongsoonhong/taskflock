import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from '../types.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = join(root, 'app', 'windows');
const exe = join(root, 'dist', 'app', 'taskflock.exe');

/** Compiles the app with the C# compiler that is part of Windows. Nothing is downloaded. */
export function buildApp(): string {
  if (process.platform !== 'win32') throw new UserError('the desktop app is for Windows; use "taskflock status --watch" here');
  const inputs = ['App.cs', 'MainWindow.xaml', 'app.manifest', 'taskflock.ico'].map((f) => join(source, f));
  if (existsSync(exe) && inputs.every((f) => statSync(f).mtimeMs <= statSync(exe).mtimeMs)) return exe;
  const net = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const csc = join(net, 'csc.exe');
  if (!existsSync(csc)) throw new UserError('the .NET Framework 4 compiler was not found');
  mkdirSync(join(root, 'dist', 'app'), { recursive: true });
  const [code, xaml, manifest, icon] = inputs;
  const refs = ['PresentationFramework', 'PresentationCore', 'WindowsBase'].map((r) => `/r:${join(net, 'WPF', r)}.dll`);
  const r = spawnSync(csc, [
    '/nologo', '/target:winexe', '/optimize+', '/codepage:65001', `/out:${exe}`, `/win32manifest:${manifest}`, `/win32icon:${icon}`,
    `/resource:${xaml},MainWindow.xaml`, ...refs, '/r:System.Xaml.dll', '/r:System.Web.Extensions.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', code!,
  ], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new UserError(`could not build the app (if it is open, close it first):\n${r.stdout}`);
  return exe;
}

export function openApp(): void {
  spawn(buildApp(), [], { cwd: root, detached: true, stdio: 'ignore' }).unref();
}
