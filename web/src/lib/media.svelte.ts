/** Reactive media queries. Breakpoints: phone < 768 ≤ tablet < 1280 ≤ desktop. */
function query(q: string, set: (v: boolean) => void): boolean {
  if (typeof matchMedia === 'undefined') return false;
  const mq = matchMedia(q);
  mq.addEventListener('change', (e) => set(e.matches));
  return mq.matches;
}

export const media = $state({
  /** < 768px */
  phone: false,
  /** 768–1279px */
  tablet: false,
  /** ≥ 1280px */
  desktop: false,
  /** ≥ 1024px */
  lg: false,
  /** touch-first pointer: 44px targets, sheets, no hover tooltips */
  coarse: false,
  /** a pointer that can hover (tooltips allowed) */
  hover: false,
});

/** Where the main navigation lives. It changes with the device, not only the width. */
export const layout = {
  /** At the bottom, under the thumb: phones, and touch tablets below desktop width. */
  get dock(): boolean {
    return media.phone || (media.coarse && !media.desktop);
  },
  /** In a sidebar beside the page: a window 1024px or wider with a mouse or trackpad. */
  get sidebar(): boolean {
    return !layout.dock && media.lg;
  },
  /** In the top bar: a window 768–1023px wide with a mouse or trackpad (icons alone). */
  get topnav(): boolean {
    return !layout.dock && !media.lg;
  },
};

media.phone = query('(max-width: 767.98px)', (v) => (media.phone = v));
media.desktop = query('(min-width: 1280px)', (v) => (media.desktop = v));
media.tablet = query('(min-width: 768px) and (max-width: 1279.98px)', (v) => (media.tablet = v));
media.lg = query('(min-width: 1024px)', (v) => (media.lg = v));
media.coarse = query('(pointer: coarse)', (v) => (media.coarse = v));
media.hover = query('(hover: hover) and (pointer: fine)', (v) => (media.hover = v));

/** True on Apple platforms, where "mod" is ⌘ rather than Ctrl. */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
