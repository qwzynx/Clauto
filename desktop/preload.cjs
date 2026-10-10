// What the widget page (web/src/routes/Widget.svelte) may ask of its window. Each call resolves to the
// side of the screen the widget is docked to, 'left' or 'right'.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('clautoWidget', {
  /** Open the panel, `height` px tall. */
  expand: (height) => ipcRenderer.invoke('widget:expand', Number(height)),
  /** Fold back to the circle. */
  collapse: () => ipcRenderer.invoke('widget:collapse'),
  /** While dragging the circle: put the window's top-left corner here (screen coordinates). */
  moveTo: (x, y) => ipcRenderer.invoke('widget:move', Number(x), Number(y)),
  /** After a drag: snap to the nearer side of the screen. */
  dock: () => ipcRenderer.invoke('widget:dock'),
  /** Open Clauto in the browser. */
  openApp: () => ipcRenderer.invoke('widget:open'),
});
