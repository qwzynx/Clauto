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
# The Explorer-style dialog browsers show for "Save as"; FolderBrowserDialog is the old tree box.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FolderPick {
  [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class FileOpenDialogCom {}
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(uint n, IntPtr types);
    void SetFileTypeIndex(uint i);
    void GetFileTypeIndex(out uint i);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint fos);
    void GetOptions(out uint fos);
    void SetDefaultFolder(IShellItem item);
    void SetFolder(IShellItem item);
    void GetFolder(out IShellItem item);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetResult(out IShellItem item);
  }
  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem item);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(uint mask, out uint attrs);
    void Compare(IShellItem other, uint hint, out int order);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem item);
  public static string Pick(IntPtr owner, string title, string start) {
    var dlg = (IFileDialog)new FileOpenDialogCom();
    uint opts; dlg.GetOptions(out opts);
    dlg.SetOptions(opts | 0x20 | 0x40 | 0x800); // pick folders, file-system items only, path must exist
    if (!string.IsNullOrEmpty(title)) dlg.SetTitle(title);
    if (!string.IsNullOrEmpty(start)) {
      try {
        var iid = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
        IShellItem folder; SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out folder);
        dlg.SetFolder(folder);
      } catch {}
    }
    if (dlg.Show(owner) != 0) return null; // cancelled
    IShellItem res; dlg.GetResult(out res);
    string path; res.GetDisplayName(0x80058000u, out path); // SIGDN_FILESYSPATH
    return path;
  }
}
'@
# A background process may not take the foreground, so a bare dialog opens hidden behind the browser.
# A topmost, invisible owner window brings it to the front.
$o = New-Object System.Windows.Forms.Form
$o.TopMost = $true
$o.ShowInTaskbar = $false
$o.StartPosition = 'Manual'
$o.Location = New-Object System.Drawing.Point(-32000, -32000)
$o.Size = New-Object System.Drawing.Size(1, 1)
$o.Show()
$o.Activate()
if ($env:PICK_KIND -eq 'dir') {
  $p = [FolderPick]::Pick($o.Handle, $env:PICK_TITLE, $env:PICK_START)
  if ($p) { [Console]::Out.Write($p) }
} else {
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Title = $env:PICK_TITLE
  $d.Filter = 'Markdown (*.md)|*.md|All files (*.*)|*.*'
  if ($env:PICK_START) { $d.InitialDirectory = $env:PICK_START }
  if ($d.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($d.FileName) }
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
