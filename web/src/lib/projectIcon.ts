import type { Action } from 'svelte/action';

/**
 * Puts a project's icon over its letter mark: the app's own icon from its folder, or the one the server makes from its
 * name. The letters stay underneath until the image has loaded, and come back when it can't (offline, a removed project).
 * Use on the mark itself: `<span class="mono" use:projectIcon={p.id}>{letters}</span>`.
 */
export const projectIcon: Action<HTMLElement, number | null | undefined> = (node, id) => {
  let img: HTMLImageElement | null = null;

  function set(next: number | null | undefined) {
    img?.remove();
    img = null;
    node.classList.remove('picon');
    if (next == null) return;
    const el = document.createElement('img');
    el.className = 'picon-img';
    el.alt = '';
    el.decoding = 'async';
    el.draggable = false;
    el.onload = () => {
      if (img !== el) return;
      node.appendChild(el);
      node.classList.add('picon');
    };
    el.onerror = () => {
      if (img === el) img = null;
    };
    img = el;
    el.src = `/api/projects/${next}/icon`;
  }

  set(id);
  return {
    update: set,
    destroy() {
      img?.remove();
      img = null;
    },
  };
};
