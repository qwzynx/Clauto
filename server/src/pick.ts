// Native file/folder dialogs, opened on the machine the server runs on.
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { isMac, isWin, which } from './platform.ts';

export type PickKind = 'dir' | 'file';
export type PickResult = { path: string } | { cancelled: true } | { unsupported: true };

const MAC_SCRIPT = `on run argv
  set kind to item 1 of argv
  set ttl to item 2 of argv
  set startDir to item 3 of argv
  try
    if kind is "dir" then
      return POSIX path of (choose folder with prompt ttl default location (POSIX file startDir))
    else
      return POSIX path of (choose file with prompt ttl of type {"md", "public.text"} default location (POSIX file startDir))
    end if
  on error number -128
    return ""
  end try
end run`;

const WIN_SCRIPT = `Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
if ($env:PICK_KIND -eq 'dir') {
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = $env:PICK_TITLE
  if ($env:PICK_START) { $d.SelectedPath = $env:PICK_START }
  if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }
} else {
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Title = $env:PICK_TITLE
  $d.Filter = 'Markdown (*.md)|*.md|All files (*.*)|*.*'
  if ($env:PICK_START) { $d.InitialDirectory = $env:PICK_START }
  if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.FileName) }
}`;

/** The nearest existing folder at or above `start`, so the dialog opens somewhere useful. */
function startFolder(start: string, fallback: string): string {
  let dir = start;
  try {
    if (dir && existsSync(dir) && !statSync(dir).isDirectory()) dir = dirname(dir);
    while (dir && !existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  } catch {
    dir = '';
  }
  return dir && existsSync(dir) ? dir : fallback;
}

function commandFor(kind: PickKind, title: string, start: string): { cmd: string; args: string[]; env?: NodeJS.ProcessEnv } | null {
  if (isMac) {
    return { cmd: 'osascript', args: ['-e', MAC_SCRIPT, kind, title, start.endsWith('/') ? start : `${start}/`] };
  }
  if (isWin) {
    const ps = which('powershell.exe') ?? which('pwsh.exe');
    if (!ps) return null;
    return {
      cmd: ps,
      args: ['-NoProfile', '-STA', '-NonInteractive', '-Command', WIN_SCRIPT],
      env: { ...process.env, PICK_KIND: kind, PICK_TITLE: title, PICK_START: start },
    };
  }
  // Linux/BSD needs a display to show anything
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return null;
  const dir = start.endsWith('/') ? start : `${start}/`;
  if (which('zenity')) {
    const args = ['--file-selection', '--title', title, '--filename', dir];
    if (kind === 'dir') args.push('--directory');
    else args.push('--file-filter', 'Markdown | *.md', '--file-filter', 'All files | *');
    // GTK hands the dialog to the desktop portal, which refuses a caller running as a background
    // service (zenity then exits at once as if cancelled), so draw GTK's own dialog instead.
    return { cmd: 'zenity', args, env: { ...process.env, GDK_DEBUG: 'no-portals', GTK_USE_PORTAL: '0' } };
  }
  if (which('kdialog')) {
    const args = kind === 'dir' ? ['--title', title, '--getexistingdirectory', dir] : ['--title', title, '--getopenfilename', dir, '*.md|Markdown'];
    return { cmd: 'kdialog', args };
  }
  return null;
}

export function pickPath(kind: PickKind, title: string, start: string, home: string): Promise<PickResult> {
  const c = commandFor(kind, title, startFolder(start, home));
  if (!c) return Promise.resolve({ unsupported: true });
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(c.cmd, c.args, { env: c.env ?? process.env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: false });
    const timer = setTimeout(() => child.kill(), 10 * 60_000);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ unsupported: true });
    });
    child.on('close', () => {
      clearTimeout(timer);
      const path = out.trim().replace(/\n.*/s, '');
      resolve(path ? { path: path.length > 1 ? path.replace(/[\\/]+$/, '') : path } : { cancelled: true });
    });
  });
}
