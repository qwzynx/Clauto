// What the widget (widget.js) has to know about the other windows on Windows, which Electron doesn't tell: whether a
// full-screen app or game covers its screen, whether the cursor is hidden (a game aims with the mouse), and which
// windows are always on top too, so it can stay under them. On Linux the window manager does all of it for a dock
// window, and macOS keeps the widget out of full-screen spaces. It asks Windows itself, through koffi; where that
// isn't installed the widget works as before, only without stepping aside.

const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_CAPTION = 0x00c00000;
const WS_THICKFRAME = 0x00040000;
const WS_EX_TOPMOST = 0x00000008;
const GW_HWNDNEXT = 2;
const GA_ROOT = 2;
const MONITOR_DEFAULTTONEAREST = 2;
const CURSOR_SHOWING = 1;
const CURSOR_SUPPRESSED = 2;
// Not resized, moved or activated: only put behind the window named.
const ONLY_ORDER = 0x0001 | 0x0002 | 0x0010 | 0x0200;
/** More windows than any desktop has: the list can change while it is walked. */
const MAX_WINDOWS = 5000;

/** Windows' own: the desktop, the taskbar, Start, Alt+Tab. Some fill the screen, but they say nothing about the app behind them. */
const SHELL = new Set([
  'Progman',
  'WorkerW',
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'MultitaskingViewFrame',
  'XamlExplorerHostIslandWindow',
  'TaskSwitcherWnd',
  'ForegroundStaging',
  'Windows.UI.Core.CoreWindow',
]);

/** Whether a window fills the whole screen it is on, and not only because it is maximized (which, with the taskbar hidden or on another screen, reaches just as far). */
export function fillsScreen({ rect, screen, style, maximized }) {
  if (maximized && style & (WS_CAPTION | WS_THICKFRAME)) return false;
  return rect.left <= screen.left && rect.top <= screen.top && rect.right >= screen.right && rect.bottom >= screen.bottom;
}

/**
 * The calls, bound once, or an error where koffi can't be loaded. `hwnd`s are numbers (see handleOf).
 * - `covered(self)`: a full-screen app is on the screen the window `self` is on.
 * - `elsewhere(self)`: the cursor isn't on `self` for the user, wherever it is: an app has hidden it, or it is on an
 *   always-on-top window that covers `self` there.
 * - `sink(self)`: put `self` under every other always-on-top window; whether there was one under it.
 */
export async function windowsDesktop() {
  const { default: koffi } = await import('koffi');
  const user32 = koffi.load('user32.dll');
  const RECT = koffi.struct('CLAUTO_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
  const MONITORINFO = koffi.struct('CLAUTO_MONITORINFO', { cbSize: 'uint32', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32' });
  koffi.struct('CLAUTO_POINT', { x: 'int32', y: 'int32' });
  const CURSORINFO = koffi.struct('CLAUTO_CURSORINFO', { cbSize: 'uint32', flags: 'uint32', hCursor: 'intptr', x: 'int32', y: 'int32' });

  const GetForegroundWindow = user32.func('intptr __stdcall GetForegroundWindow()');
  const GetWindow = user32.func('intptr __stdcall GetWindow(intptr hwnd, uint32 cmd)');
  const GetWindowLongW = user32.func('int32 __stdcall GetWindowLongW(intptr hwnd, int index)');
  const GetWindowRect = user32.func('int __stdcall GetWindowRect(intptr hwnd, _Out_ CLAUTO_RECT *rect)');
  const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr hwnd, _Out_ uint8 *name, int max)');
  const IsWindowVisible = user32.func('int __stdcall IsWindowVisible(intptr hwnd)');
  const IsIconic = user32.func('int __stdcall IsIconic(intptr hwnd)');
  const IsZoomed = user32.func('int __stdcall IsZoomed(intptr hwnd)');
  const MonitorFromWindow = user32.func('intptr __stdcall MonitorFromWindow(intptr hwnd, uint32 flags)');
  const GetMonitorInfoW = user32.func('int __stdcall GetMonitorInfoW(intptr monitor, _Inout_ CLAUTO_MONITORINFO *info)');
  const WindowFromPoint = user32.func('intptr __stdcall WindowFromPoint(CLAUTO_POINT point)');
  const GetAncestor = user32.func('intptr __stdcall GetAncestor(intptr hwnd, uint32 flags)');
  const GetCursorInfo = user32.func('int __stdcall GetCursorInfo(_Inout_ CLAUTO_CURSORINFO *info)');
  const SetWindowPos = user32.func('int __stdcall SetWindowPos(intptr hwnd, intptr after, int x, int y, int cx, int cy, uint32 flags)');

  const screenOf = (hwnd) => MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
  const isTopmost = (hwnd) => (GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_TOPMOST) !== 0;
  function isShell(hwnd) {
    const name = Buffer.alloc(512);
    const n = GetClassNameW(hwnd, name, 256);
    return SHELL.has(name.toString('utf16le', 0, n * 2));
  }
  function isFull(hwnd) {
    if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return false;
    const rect = {};
    const info = { cbSize: koffi.sizeof(MONITORINFO), rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 }, rcWork: { left: 0, top: 0, right: 0, bottom: 0 }, dwFlags: 0 };
    if (!GetWindowRect(hwnd, rect) || !GetMonitorInfoW(screenOf(hwnd), info)) return false;
    return fillsScreen({ rect, screen: info.rcMonitor, style: GetWindowLongW(hwnd, GWL_STYLE), maximized: IsZoomed(hwnd) !== 0 });
  }

  /** The full-screen app found last: it still covers its screen while another one is used, as a game does with a chat beside it. */
  let full = 0;
  return {
    covered(self) {
      const front = GetForegroundWindow();
      const here = screenOf(self);
      if (front && front !== self && screenOf(front) === here && !isShell(front)) full = isFull(front) ? front : 0;
      else if (full && (screenOf(full) !== here || !isFull(full))) full = 0;
      return full !== 0;
    },
    elsewhere(self) {
      const info = { cbSize: koffi.sizeof(CURSORINFO), flags: 0, hCursor: 0, x: 0, y: 0 };
      if (!GetCursorInfo(info)) return false;
      // Games turn it off, or leave it on as no cursor at all. With touch or a pen, or no mouse, Windows "suppresses"
      // it, whatever the app wants: that says nothing, and a tap on the widget is meant.
      const hidden = !(info.flags & CURSOR_SHOWING) || info.hCursor === 0;
      if (hidden && !(info.flags & CURSOR_SUPPRESSED)) return true;
      // The widget is under every other always-on-top window (sink), and over all the rest.
      const there = GetAncestor(WindowFromPoint({ x: info.x, y: info.y }), GA_ROOT);
      return there !== 0 && there !== self && isTopmost(there);
    },
    sink(self) {
      let last = 0;
      for (let hwnd = GetWindow(self, GW_HWNDNEXT), n = 0; hwnd && n < MAX_WINDOWS; hwnd = GetWindow(hwnd, GW_HWNDNEXT), n++) {
        if (!isTopmost(hwnd)) break;
        last = hwnd;
      }
      if (last) SetWindowPos(self, last, 0, 0, 0, 0, ONLY_ORDER);
      return last !== 0;
    },
  };
}

/** A window's handle as the number the calls take, from Electron's getNativeWindowHandle(). */
export const handleOf = (win) => {
  const b = win.getNativeWindowHandle();
  return b.length >= 8 ? Number(b.readBigInt64LE(0)) : b.readInt32LE(0);
};
