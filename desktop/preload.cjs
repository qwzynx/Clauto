// What the widget page (web/src/routes/Widget.svelte) may ask of its window: a see-through strip down one
// side of the screen (desktop/main.js). Coordinates are the window's own, or the screen's where it says so.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('clautoWidget', {
  /** { edge: 'left' | 'right', ratio: how far down the circle is (0..1), platform }. */
  layout: () => ipcRenderer.invoke('widget:layout'),
  /** Called with a new layout when the screen changes under it. Returns a function that stops the calls. */
  onLayout: (fn) => {
    const on = (_e, layout) => fn(layout);
    ipcRenderer.on('widget:layout', on);
    return () => ipcRenderer.removeListener('widget:layout', on);
  },
  /** Whether the mouse reaches the page (over the widget) or goes through to what is under it. */
  setInteractive: (on) => ipcRenderer.invoke('widget:interactive', on === true),
  /**
   * Windows and macOS: called with where the cursor is over the widget ({ x, y }, window coordinates) while the mouse
   * goes through, and with null once it has left. Returns a function that stops the calls. On Linux the page sees the
   * mouse by itself.
   */
  onCursor: (fn) => {
    const on = (_e, at) => fn(at);
    ipcRenderer.on('widget:cursor', on);
    return () => ipcRenderer.removeListener('widget:cursor', on);
  },
  /** Whether nobody has touched the mouse or keyboard for a few minutes; `fn` is called with it now and as it changes. Returns a function that stops the calls. */
  onAway: (fn) => {
    const on = (_e, away) => fn(away === true);
    ipcRenderer.on('widget:away', on);
    ipcRenderer.invoke('widget:away', true).then((away) => fn(away === true), () => {});
    return () => {
      ipcRenderer.removeListener('widget:away', on);
      void ipcRenderer.invoke('widget:away', false);
    };
  },
  /** Linux: whether the cursor moved just now, as far as X knows; false: the mouse event that says it came is an echo (widget.js). */
  came: () => ipcRenderer.invoke('widget:came'),
  /** A button went down on the widget (true) or was let go: until then it keeps the mouse, wherever it is dragged. */
  hold: (on) => ipcRenderer.invoke('widget:hold', on === true),
  /** A click on the widget never reached the page (`lost`), or only its end did: kept in the log, and a window that keeps losing them is made anew. */
  missed: (why, lost) => ipcRenderer.invoke('widget:missed', String(why).slice(0, 200), lost === true),
  /**
   * Said every second while the page runs, with whether it is hidden, when it last drew a frame, and whether a step
   * someone asked for is waiting to be drawn; a page that goes quiet or stops drawing is reloaded.
   */
  alive: (s) => ipcRenderer.invoke('widget:alive', { hidden: s?.hidden === true, frameAt: Number(s?.frameAt) || 0, waiting: s?.waiting === true }),
  /** The rectangle the mouse reaches: on Linux the window takes its shape, as it can't pass the rest through by itself. */
  setRegion: (r) => ipcRenderer.invoke('widget:region', r && { x: Number(r.x), y: Number(r.y), width: Number(r.width), height: Number(r.height) }),
  /** Slid along the edge: remember how far down (0..1). */
  place: (ratio) => ipcRenderer.invoke('widget:place', Number(ratio)),
  /** Dragged loose: put the window's top-left corner here (screen coordinates). */
  moveTo: (x, y) => ipcRenderer.invoke('widget:move', Number(x), Number(y)),
  /** Let go with the circle's centre here (screen coordinates): join the nearer side. Resolves to the layout and the window's new corner. */
  dock: (x, y) => ipcRenderer.invoke('widget:dock', Number(x), Number(y)),
  /** Open Clauto in the browser. */
  openApp: () => ipcRenderer.invoke('widget:open'),
});
