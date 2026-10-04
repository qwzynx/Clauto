/**
 * Tooltip action:  <button use:tooltip={'Refresh usage'}>  or  use:tooltip={{ text, placement: 'bottom' }}
 * Hover shows it after 400ms (fine pointers only), keyboard focus shows it at once, never on touch.
 * One shared bubble lives in the top layer (popover="manual"), so it also shows above open dialogs.
 * It describes the element (aria-describedby) unless the text equals its aria-label.
 * WCAG 1.4.13: Esc dismisses it, and it stays while the pointer moves from the element onto the bubble.
 */
export type TooltipOptions = string | { text: string; placement?: 'top' | 'bottom' | 'left' | 'right' } | null | undefined;

let host: HTMLElement | null = null;
let showTimer: ReturnType<typeof setTimeout> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let overBubble = false;
let owner: HTMLElement | null = null;

export function ensureTooltipHost(): HTMLElement {
  if (host && host.isConnected) return host;
  host = document.getElementById('clauto-tooltip');
  if (!host) {
    host = document.createElement('div');
    host.id = 'clauto-tooltip';
    host.className = 'tooltip-bubble';
    host.setAttribute('role', 'tooltip');
    host.setAttribute('popover', 'manual');
    // The pointer may travel onto the bubble to read it (or select its text) without it vanishing.
    host.addEventListener('pointerenter', () => {
      overBubble = true;
      cancelHide();
    });
    host.addEventListener('pointerleave', () => {
      overBubble = false;
      if (owner) hideSoon(owner);
    });
    document.body.appendChild(host);
  }
  return host;
}

function cancelHide() {
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = null;
}

/** Hide after a moment, so the pointer can cross the gap between the element and the bubble. */
function hideSoon(node: HTMLElement) {
  cancelHide();
  hideTimer = setTimeout(() => {
    hideTimer = null;
    if (!overBubble) hide(node);
  }, 160);
}

/** Esc dismisses a showing tooltip first; the next Esc reaches whatever else was listening (a dialog, a menu). */
function onEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !owner) return;
  e.preventDefault();
  e.stopPropagation();
  hide();
}

function norm(o: TooltipOptions) {
  if (!o) return { text: '', placement: 'top' as const };
  return typeof o === 'string' ? { text: o, placement: 'top' as const } : { text: o.text, placement: o.placement ?? 'top' };
}

function place(node: HTMLElement, placement: 'top' | 'bottom' | 'left' | 'right') {
  const h = ensureTooltipHost();
  const r = node.getBoundingClientRect();
  const b = h.getBoundingClientRect();
  const gap = 6;
  let p = placement;
  if (p === 'top' && r.top - b.height - gap < 4) p = 'bottom';
  if (p === 'bottom' && r.bottom + b.height + gap > innerHeight - 4) p = 'top';
  let x = p === 'left' ? r.left - b.width - gap : p === 'right' ? r.right + gap : r.left + r.width / 2 - b.width / 2;
  let y = p === 'top' ? r.top - b.height - gap : p === 'bottom' ? r.bottom + gap : r.top + r.height / 2 - b.height / 2;
  x = Math.max(4, Math.min(innerWidth - b.width - 4, x));
  y = Math.max(4, Math.min(innerHeight - b.height - 4, y));
  h.style.left = `${Math.round(x)}px`;
  h.style.top = `${Math.round(y)}px`;
}

function show(node: HTMLElement, text: string, placement: 'top' | 'bottom' | 'left' | 'right') {
  if (!text) return;
  const h = ensureTooltipHost();
  cancelHide();
  if (!owner) document.addEventListener('keydown', onEscape, true);
  owner = node;
  h.textContent = text;
  try {
    if (!h.matches(':popover-open')) h.showPopover();
  } catch {
    h.style.display = 'block';
  }
  place(node, placement);
  h.dataset.show = '';
}

function hide(node?: HTMLElement) {
  if (showTimer) clearTimeout(showTimer);
  showTimer = null;
  if (node && owner !== node) return;
  cancelHide();
  if (owner) document.removeEventListener('keydown', onEscape, true);
  owner = null;
  overBubble = false;
  if (!host) return;
  delete host.dataset.show;
  try {
    if (host.matches(':popover-open')) host.hidePopover();
  } catch {
    host.style.display = 'none';
  }
}

export function tooltip(node: HTMLElement, opts: TooltipOptions) {
  let { text, placement } = norm(opts);
  const canHover = () => matchMedia('(hover: hover) and (pointer: fine)').matches;
  const described = () => text && text !== node.getAttribute('aria-label');

  function syncAria() {
    if (described()) node.setAttribute('aria-describedby', 'clauto-tooltip');
    else if (node.getAttribute('aria-describedby') === 'clauto-tooltip') node.removeAttribute('aria-describedby');
  }
  syncAria();

  const enter = () => {
    if (!canHover()) return;
    if (owner === node) {
      cancelHide(); // back on the element (from the bubble) while it is still showing
      return;
    }
    if (showTimer) clearTimeout(showTimer);
    showTimer = setTimeout(() => show(node, text, placement), 400);
  };
  const leave = () => hide(node);
  const leaveSoon = () => {
    if (showTimer) clearTimeout(showTimer);
    showTimer = null;
    if (owner === node) hideSoon(node);
  };
  const focus = () => {
    if (node.matches(':focus-visible')) show(node, text, placement);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') hide(node);
  };

  node.addEventListener('pointerenter', enter);
  node.addEventListener('pointerleave', leaveSoon);
  node.addEventListener('pointerdown', leave);
  node.addEventListener('focus', focus);
  node.addEventListener('blur', leave);
  node.addEventListener('keydown', key);

  return {
    update(o: TooltipOptions) {
      ({ text, placement } = norm(o));
      syncAria();
      if (owner === node) {
        if (text) show(node, text, placement);
        else hide(node);
      }
    },
    destroy() {
      hide(node);
      node.removeEventListener('pointerenter', enter);
      node.removeEventListener('pointerleave', leaveSoon);
      node.removeEventListener('pointerdown', leave);
      node.removeEventListener('focus', focus);
      node.removeEventListener('blur', leave);
      node.removeEventListener('keydown', key);
    },
  };
}
