// A window for windows.mjs to put around the widget: electron window.mjs --kind=full|top|max|plain [--cursor=none] [--at=x,y,w,h]
// It prints "shown" once it is there, and "press" for every button that goes down on it.
import { app, BrowserWindow } from 'electron';
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const kind = arg('kind') ?? 'plain';
const [x, y, width, height] = (arg('at') ?? '100,100,500,400').split(',').map(Number);
app.setPath('userData', arg('data'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ x, y, width, height, title: `clauto test ${arg('title') ?? kind}`, frame: kind !== 'full', show: false, alwaysOnTop: kind === 'top', fullscreen: kind === 'full', backgroundColor: '#204060' });
  win.webContents.on('console-message', (e) => console.log(e.message));
  await win.loadURL(`data:text/html,<body style="margin:0;height:100vh;cursor:${arg('cursor') ?? 'default'}" onmousedown="console.log('press')">`);
  if (kind === 'max') win.maximize();
  win.show();
  win.focus();
  console.log('shown');
});
