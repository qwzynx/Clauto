/** Tiny hash router: #/, #/history, #/runs/12, #/projects/3 ... */
export const route = $state({ path: '/', parts: [] as string[] });

function sync() {
  const path = location.hash.replace(/^#/, '') || '/';
  route.path = path;
  route.parts = path.split('/').filter(Boolean);
}

sync();
window.addEventListener('hashchange', () => {
  sync();
  window.scrollTo({ top: 0 });
});

export function go(path: string) {
  location.hash = path;
}
