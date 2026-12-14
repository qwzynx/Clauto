// A window for windows.mjs to put around the widget: electron window.mjs --kind=full|top|max|plain [--cursor=none|off] [--at=x,y,w,h]
// The cursor over it can be no cursor (none), or turned off for as long as the window is in front (off).
// It prints "shown" once it is there, and "press" for every button that goes down on it.
import { app, BrowserWindow } from 'electron';
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const kind = arg('kind') ?? 'plain';
const [x, y, width, height] = (arg('at') ?? '100,100,500,400').split(',').map(Number);
app.setPath('userData', arg('data'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ x, y, width, height, title: `clauto test ${arg('title') ?? kind}`, frame: kind !== 'full', show: false, alwaysOnTop: kind === 'top', fullscreen: kind === 'full', backgroundColor: '#204060' });
  win.webContents.on('console-message', (e) => console.log(e.message));
  await win.loadURL(`data:text/html,<body style="margin:0;height:100vh;cursor:${arg('cursor') === 'none' ? 'none' : 'default'}" onmousedown="console.log('press')">`);
  if (kind === 'max') win.maximize();
  win.show();
  win.focus();
  if (arg('cursor') === 'off') {
    const { default: koffi } = await import('koffi');
    const ShowCursor = koffi.load('user32.dll').func('int __stdcall ShowCursor(int show)');
    while (ShowCursor(0) >= 0);
  }
  console.log('shown');
});
