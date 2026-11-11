/** Typed, persisted UI preferences (JSON in localStorage). Reading and writing never throws. */

/** Every localStorage key Clauto uses. The first four predate the redesign and must keep their names. */
export const PREF = {
  theme: 'clauto-theme', // raw 'light' | 'dark' (read by index.html before paint); use setTheme()
  draft: 'clauto-draft',
  dial: 'clauto-dial',
  project: 'clauto-project',
  sidebar: 'clauto.ui.sidebar',
  /** The sidebar left open on the Cockpit, where it folds to a rail of icons by default. */
  cockpitSidebar: 'clauto.ui.cockpitSidebar',
  /** The Activity page's project and who filters. */
  historyFilters: 'clauto.ui.historyFilters',
  insightsPeriod: 'clauto.ui.insightsPeriod',
  insightsMeasure: 'clauto.ui.insightsMeasure',
  insightsProvider: 'clauto.ui.insightsProvider',
  logWrap: 'clauto.ui.logWrap',
  manual: 'clauto.ui.manual',
  /** The dashboard's "Getting started" checklist: { dismissed?, started? } (started: autopilot has been on at least once). */
  gettingStarted: 'clauto.ui.gettingStarted',
  seenEvent: 'clauto.ui.seenEvent',
  /** The one-time "Install Clauto as an app" toast on a phone has been shown (lib/install.svelte.ts). */
  installOffered: 'clauto.ui.installOffered',
  provider: 'clauto.provider',
  /** The in-app terminal's text size on this device (routes/Terminal.svelte). */
  termFont: 'clauto.ui.termFont',
  // Settings › Accessibility (lib/a11y.svelte.ts). index.html reads these before first paint, so keep the names.
  a11yMotion: 'clauto.a11y.motion',
  a11yTextSize: 'clauto.a11y.textSize',
  a11yContrast: 'clauto.a11y.contrast',
  a11yPalette: 'clauto.a11y.palette',
  a11ySingleKeys: 'clauto.a11y.singleKeys',
  a11yNotifyTime: 'clauto.a11y.notifyTime',
} as const;

export type PrefKey = (typeof PREF)[keyof typeof PREF];

/** Kept when the saved drafts and view preferences are cleared: how the app looks and behaves for this person. */
const KEPT = new Set<string>([PREF.theme, PREF.a11yMotion, PREF.a11yTextSize, PREF.a11yContrast, PREF.a11yPalette, PREF.a11ySingleKeys, PREF.a11yNotifyTime]);

export function readPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

// One live copy per key, shared by every persisted() on it: a write or a clear reaches them all.
const live = $state<Record<string, unknown>>({});

export function writePref(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode or storage full: the preference just isn't remembered
  }
  if (value === undefined) delete live[key];
  else if (key in live) live[key] = value;
}

/**
 * A reactive value backed by localStorage. `p.value = x` writes through.
 * Create it once per key at module or component top level:
 *   const dial = persisted(PREF.dial, 0.5);  dial.value = 0.9;
 * clearUiPrefs() sends every one of them back to its fallback.
 */
export function persisted<T>(key: string, fallback: T): { value: T } {
  if (!(key in live)) live[key] = readPref(key, fallback);
  return {
    get value() {
      const v = live[key];
      return (v === undefined ? fallback : v) as T;
    },
    set value(next: T) {
      live[key] = next;
      writePref(key, next);
    },
  };
}

/**
 * persisted() for a key that used to have another name: the old value is read once when the new key has none, stored
 * under the new key, and the old key is removed.
 */
export function persistedFrom<T>(key: string, oldKey: string, fallback: T): { value: T } {
  try {
    if (localStorage.getItem(key) === null) {
      const old = localStorage.getItem(oldKey);
      if (old !== null) localStorage.setItem(key, old);
    }
    localStorage.removeItem(oldKey);
  } catch {
    // storage blocked: the old value is simply not carried over
  }
  return persisted(key, fallback);
}

// ---- theme: one reactive store the whole app reads (Settings, the Clauto menu, palette) ----

export type Theme = 'system' | 'light' | 'dark';

const osDark = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)') : null;

function storedTheme(): Theme {
  try {
    const t = localStorage.getItem(PREF.theme);
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch {
    return 'system';
  }
}

/** `pref` is what was chosen; `dark` is whether the OS is dark (used while `pref` is 'system'). */
export const theme = $state({ pref: storedTheme(), dark: osDark?.matches ?? false });

/** The theme that is showing right now. */
export function effectiveTheme(): 'light' | 'dark' {
  return theme.pref === 'dark' || (theme.pref === 'system' && theme.dark) ? 'dark' : 'light';
}

// The browser chrome color follows the shown theme (same values as --bg; index.html does this before first paint).
const CHROME = { light: '#f5f5f2', dark: '#111110' } as const;

function paintTheme() {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', CHROME[t]);
}

osDark?.addEventListener('change', (e) => {
  theme.dark = e.matches;
  paintTheme();
});
if (typeof document !== 'undefined') paintTheme();

export function getTheme(): Theme {
  return theme.pref;
}

/** Sets and remembers the theme ('system' follows the OS again). Stored raw: index.html reads it. */
export function setTheme(t: Theme) {
  theme.pref = t;
  try {
    if (t === 'system') localStorage.removeItem(PREF.theme);
    else localStorage.setItem(PREF.theme, t);
  } catch {}
  paintTheme();
}

// ---- clearing ----

const resetters = new Set<() => void>();

/** Run `fn` when the UI preferences are cleared: for state that mirrors a key without persisted(). */
export function onClearPrefs(fn: () => void): () => void {
  resetters.add(fn);
  return () => resetters.delete(fn);
}

/** Settings › Appearance › "Clear saved drafts & UI preferences". Keeps the theme and the accessibility settings. */
export function clearUiPrefs() {
  const doomed = new Set<string>(Object.values(PREF).filter((k) => !KEPT.has(k)));
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith('clauto.ui.')) doomed.add(k);
    }
    for (const k of doomed) localStorage.removeItem(k);
  } catch {}
  // Live values go back to their defaults right away, not only after a reload.
  for (const k of doomed) delete live[k];
  for (const fn of resetters) fn();
}
