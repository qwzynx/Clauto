/**
 * Global keyboard shortcuts: one keydown listener, chords ("g d"), and a list for the `?` dialog.
 *
 *   const off = shortcut({ keys: 'mod+k', label: 'Command palette', group: 'General', run: () => … });
 *   $effect(() => shortcut({ … }));   // inside a component: unregisters on destroy
 *
 * Key syntax: modifiers `mod` (⌘ on Mac, Ctrl elsewhere), `ctrl`, `alt`, `shift`, joined with `+`,
 * then the key: a character ('k', '/', '?', '[', '.', '1') or a name ('enter', 'escape', 'arrowup').
 * A space separates the two steps of a chord: 'g d'. Several alternatives: keys: ['mod+k', 'ctrl+k'].
 * Letters match by physical key when Alt is held (so Alt+1 works on a Mac too).
 *
 * "Single-key shortcuts" (a character with no Ctrl/Alt/⌘: '/', '?', '[', 'g d') can be switched off in
 * Settings › Accessibility (WCAG 2.1.4); then only shortcuts with a modifier, and keys like Esc, fire.
 */
import { untrack } from 'svelte';
import { isMac } from './media.svelte.ts';
import { a11y } from './a11y.svelte.ts';

export interface Shortcut {
  keys: string | string[];
  run: (e: KeyboardEvent) => void;
  /** Only active while this returns true. */
  when?: () => boolean;
  /** Fire even while focus is in an input, textarea, select or contenteditable. */
  allowInInput?: boolean;
  /** Shown in the shortcuts dialog; omit to keep it out of the list. */
  label?: string;
  group?: string;
}

// Raw, replaced rather than mutated: in a deep $state proxy the stored objects come back as proxies, so indexOf(s) never
// found the shortcut again and unregistering left stale entries behind.
let registry = $state.raw<Shortcut[]>([]);

/** Registered shortcuts that have a label, for the `?` dialog. */
export function listShortcuts(): Shortcut[] {
  return registry.filter((s) => s.label);
}

export function shortcut(s: Shortcut): () => void {
  // Untracked: callers register from inside $effect, and reading+writing the list there would loop.
  untrack(() => (registry = [...registry, s]));
  return () => untrack(() => (registry = registry.filter((x) => x !== s)));
}

/** A shortcut made only of character keys, with no Ctrl, Alt or ⌘ ('/', '?', 'g d'): the kind that can be turned off. */
export function isSingleKey(keys: string): boolean {
  return keys.split(' ').every((step) => {
    const parts = step.split('+');
    return parts[parts.length - 1].length === 1 && !parts.some((m) => m === 'mod' || m === 'ctrl' || m === 'alt');
  });
}

/** Human form of a key string, e.g. 'mod+k' → ['⌘','K'] on Mac, ['Ctrl','K'] elsewhere. */
export function keyLabels(keys: string): string[] {
  const names: Record<string, string> = {
    mod: isMac ? '⌘' : 'Ctrl',
    ctrl: 'Ctrl',
    alt: isMac ? '⌥' : 'Alt',
    shift: '⇧',
    enter: '↵',
    escape: 'Esc',
    arrowup: '↑',
    arrowdown: '↓',
    arrowleft: '←',
    arrowright: '→',
    backspace: '⌫',
    ' ': 'Space',
  };
  return keys
    .split(' ')
    .flatMap((step, i) => [...(i ? ['then'] : []), ...step.split('+').map((k) => names[k] ?? (k.length === 1 ? k.toUpperCase() : k))]);
}

function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  if (t instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'submit', 'range', 'reset', 'file', 'color'].includes(t.type);
  return false;
}

/** Normalises an event to 'mod+alt+shift+key'. Shift is implied for printable symbols ('?'). */
function eventKey(e: KeyboardEvent): string {
  let k = e.key.toLowerCase();
  if (e.altKey && /^(Key[A-Z]|Digit\d)$/.test(e.code)) k = e.code.slice(-1).toLowerCase();
  const mods: string[] = [];
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod) mods.push('mod');
  if (isMac && e.ctrlKey) mods.push('ctrl');
  if (e.altKey) mods.push('alt');
  const printableSymbol = k.length === 1 && !/[a-z0-9]/.test(k);
  if (e.shiftKey && !printableSymbol) mods.push('shift');
  return [...mods, k].join('+');
}

let pendingChord: string | null = null;
let chordTimer: ReturnType<typeof setTimeout> | null = null;

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.key === 'Dead') return;
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
  const key = eventKey(e);
  const typing = isTyping(e.target);
  const candidates = registry.filter((s) => (!typing || s.allowInInput) && (!s.when || s.when()));
  const singleOff = !a11y.singleKeys;
  const all = (s: Shortcut) => (Array.isArray(s.keys) ? s.keys : [s.keys]).filter((k) => !singleOff || !isSingleKey(k));

  if (pendingChord) {
    const chord = `${pendingChord} ${key}`;
    pendingChord = null;
    if (chordTimer) clearTimeout(chordTimer);
    const hit = candidates.find((s) => all(s).includes(chord));
    if (hit) {
      e.preventDefault();
      hit.run(e);
      return;
    }
  }
  const hit = candidates.find((s) => all(s).includes(key));
  if (hit) {
    e.preventDefault();
    hit.run(e);
    return;
  }
  // First step of a chord?
  if (!typing && candidates.some((s) => all(s).some((k) => k.startsWith(`${key} `)))) {
    pendingChord = key;
    chordTimer = setTimeout(() => (pendingChord = null), 1200);
  }
}

if (typeof window !== 'undefined') window.addEventListener('keydown', onKey);
