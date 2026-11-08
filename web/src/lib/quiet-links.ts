/**
 * Keeps the browser from printing a link's address along the bottom of the window.
 *
 * Chrome, and an installed Clauto window, shows the address of any <a href> the pointer rests on ("…/#/settings/limits").
 * Clauto's links are everywhere and many are styled as buttons, so it would show over nearly everything. A page can't
 * turn that off, and it is drawn the moment the pointer arrives, so hiding the address on hover is too late: an in-app
 * link must not carry an `href` at all while it is in the page.
 *
 * So the address moves to `data-to`, and what an `href` gave the link is given back here: the link role, a place in
 * the tab order, Enter, and the click (a modified or middle click opens a new tab). The pointer cursor is in
 * styles/base.css. Links that leave Clauto (GitHub, mailto:) keep their `href`; where they go is worth seeing.
 *
 * Set up before the app mounts; a MutationObserver treats links that come later (and an `href` that changes).
 */

const TO = 'data-to';
const LINKS = 'a[href]';
const QUIET = `a[${TO}]`;

/** A link that stays inside Clauto and opens in its own window: not one that opens elsewhere, or leaves for another site. */
function isInApp(a: HTMLAnchorElement): boolean {
  const target = a.target;
  return (target === '' || target === '_self') && a.origin === location.origin;
}

function quiet(el: Element): void {
  if (!(el instanceof HTMLAnchorElement) || !el.hasAttribute('href')) return;
  el.removeAttribute(TO);
  if (!isInApp(el)) return;
  el.setAttribute(TO, el.getAttribute('href')!);
  el.removeAttribute('href');
  if (!el.hasAttribute('role')) el.setAttribute('role', 'link');
  if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
}

function sweep(root: Document | Element): void {
  if (root instanceof Element && root.matches(LINKS)) quiet(root);
  root.querySelectorAll(LINKS).forEach(quiet);
}

/** Where a quiet link goes, followed the way the browser follows a link (history, hashchange, a download). */
function follow(a: Element, newTab: boolean): void {
  const to = a.getAttribute(TO);
  if (to === null) return;
  const go = document.createElement('a');
  go.href = to;
  if (a.hasAttribute('download')) go.setAttribute('download', a.getAttribute('download') ?? '');
  if (newTab) {
    go.target = '_blank';
    go.rel = 'noopener';
  }
  go.click();
}

export function quietLinks(): void {
  sweep(document);
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') quiet(r.target as Element);
      else r.addedNodes.forEach((n) => n instanceof Element && sweep(n));
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['href'] });

  // On the window, so a link's own handler (which may call preventDefault to do the navigating itself) has run first.
  window.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || !(e.target instanceof Element)) return;
    const a = e.target.closest(QUIET);
    if (!a) return;
    e.preventDefault();
    follow(a, e.ctrlKey || e.metaKey || e.shiftKey);
  });
  window.addEventListener('auxclick', (e) => {
    if (e.defaultPrevented || e.button !== 1 || !(e.target instanceof Element)) return;
    const a = e.target.closest(QUIET);
    if (!a) return;
    e.preventDefault();
    follow(a, true);
  });
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.key !== 'Enter' || e.repeat || !(e.target instanceof Element)) return;
    const a = e.target.closest(QUIET);
    if (a !== e.target) return;
    e.preventDefault();
    (a as HTMLElement).click();
  });
}
