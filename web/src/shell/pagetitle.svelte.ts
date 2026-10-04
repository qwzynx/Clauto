/**
 * Watches the page's <h1 id="page-title"> inside <main>: its text, whether it is on screen,
 * and (after a route change) moves focus to it. The top bar shows the title once the h1 scrolls away.
 */
export const pageTitle = $state({ text: '', visible: true });

let focusNext = false;

/** Ask the watcher to focus the h1 as soon as the new page has rendered one. */
export function focusTitleSoon() {
  focusNext = true;
}

export function watchTitle(main: HTMLElement, topOffset: () => number): () => void {
  let io: IntersectionObserver | null = null;
  let titleMo: MutationObserver | null = null;
  let cur: HTMLElement | null = null;
  let frame = 0;

  function attach() {
    frame = 0;
    const el = main.querySelector<HTMLElement>('#page-title');
    if (el !== cur) {
      io?.disconnect();
      titleMo?.disconnect();
      io = titleMo = null;
      cur = el;
      if (!el) {
        pageTitle.text = '';
        pageTitle.visible = true;
      } else {
        io = new IntersectionObserver(([e]) => (pageTitle.visible = e.isIntersecting), { rootMargin: `-${topOffset()}px 0px 0px 0px` });
        io.observe(el);
        // Only the heading's own text matters here, not the clock-driven text elsewhere on the page.
        titleMo = new MutationObserver(schedule);
        titleMo.observe(el, { childList: true, subtree: true, characterData: true });
      }
    }
    if (el) {
      pageTitle.text = el.textContent?.trim() ?? '';
      if (focusNext) {
        focusNext = false;
        const a = document.activeElement;
        const typing = a instanceof HTMLElement && main.contains(a) && a !== el && (a.matches('input,textarea,select') || a.isContentEditable);
        if (!typing) el.focus({ preventScroll: true });
      }
    }
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(attach);
  };
  // A page swap adds or removes elements (childList). Text edits are not watched across the whole page: the
  // "2m ago" labels change every second and would wake this for nothing; the heading is watched on its own above.
  const mo = new MutationObserver(schedule);
  mo.observe(main, { childList: true, subtree: true });
  schedule();
  return () => {
    mo.disconnect();
    io?.disconnect();
    titleMo?.disconnect();
    if (frame) cancelAnimationFrame(frame);
  };
}
