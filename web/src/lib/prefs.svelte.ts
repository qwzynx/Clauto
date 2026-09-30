/** Typed, persisted UI preferences (JSON in localStorage). Reading and writing never throws. */

/** Every key Clauto stores. The first four predate the redesign and must keep their names. */
export const PREF = {
  theme: 'clauto-theme', // raw 'light' | 'dark' (read by index.html before paint); use setTheme()
  draft: 'clauto-draft',
  dial: 'clauto-dial',
  project: 'clauto-project',
  sidebar: 'clauto.ui.sidebar',
  historyFilters: 'clauto.ui.historyFilters',
  runsFilters: 'clauto.ui.runsFilters',
  insightsTab: 'clauto.ui.insightsTab',
  logWrap: 'clauto.ui.logWrap',
} as const;

export type PrefKey = (typeof PREF)[keyof typeof PREF];

export function readPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

export function writePref(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode or storage full: the preference just isn't remembered
  }
}

/**
 * A reactive value backed by localStorage. `p.value = x` writes through.
 * Create it once per key at module or component top level:
 *   const dial = persisted(PREF.dial, 0.5);  dial.value = 0.9;
 */
export function persisted<T>(key: string, fallback: T): { value: T } {
  let v = $state(readPref(key, fallback));
  return {
    get value() {
      return v;
    },
    set value(next: T) {
      v = next;
      writePref(key, next);
    },
  };
}

export type Theme = 'system' | 'light' | 'dark';

export function getTheme(): Theme {
  try {
    const t = localStorage.getItem(PREF.theme);
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch {
    return 'system';
  }
}

/** Sets and remembers the theme ('system' follows the OS again). Stored raw: index.html reads it. */
export function setTheme(t: Theme) {
  try {
    if (t === 'system') localStorage.removeItem(PREF.theme);
    else localStorage.setItem(PREF.theme, t);
  } catch {}
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/** Settings › Appearance › "Clear saved drafts & UI preferences". Keeps the theme. */
export function clearUiPrefs() {
  try {
    for (const k of Object.values(PREF)) if (k !== PREF.theme) localStorage.removeItem(k);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith('clauto.ui.')) localStorage.removeItem(k);
    }
  } catch {}
}
