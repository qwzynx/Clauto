/**
 * Accessibility preferences (Settings › Accessibility). Device-local, persisted, and applied to <html>
 * so CSS can react: data-motion, --fs, data-contrast, data-palette. index.html repeats the same few
 * lines before first paint so nothing flashes; keep the two in step.
 *
 *   a11y.motion = 'reduce';   // reads and writes are reactive
 */
import { PREF, persisted, writePref } from './prefs.svelte.ts';

export type MotionPref = 'system' | 'reduce' | 'full';
export type ContrastPref = 'system' | 'more';
export type PalettePref = 'default' | 'cvd';
export type NotifyTime = 'normal' | 'long' | 'sticky';

/** Text size steps, in percent. */
export const TEXT_SIZES = [90, 100, 112.5, 125, 150] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

const motion = persisted<MotionPref>(PREF.a11yMotion, 'system');
const textSize = persisted<number>(PREF.a11yTextSize, 100);
const contrast = persisted<ContrastPref>(PREF.a11yContrast, 'system');
const palette = persisted<PalettePref>(PREF.a11yPalette, 'default');
const singleKeys = persisted<boolean>(PREF.a11ySingleKeys, true);
const notifyTime = persisted<NotifyTime>(PREF.a11yNotifyTime, 'normal');

// Stored values are checked on the way out: junk in localStorage falls back to the default.
export const a11y = {
  get motion(): MotionPref {
    return motion.value === 'reduce' || motion.value === 'full' ? motion.value : 'system';
  },
  set motion(v: MotionPref) {
    motion.value = v;
  },
  get textSize(): TextSize {
    return (TEXT_SIZES as readonly number[]).includes(textSize.value) ? (textSize.value as TextSize) : 100;
  },
  set textSize(v: TextSize) {
    textSize.value = v;
  },
  get contrast(): ContrastPref {
    return contrast.value === 'more' ? 'more' : 'system';
  },
  set contrast(v: ContrastPref) {
    contrast.value = v;
  },
  get palette(): PalettePref {
    return palette.value === 'cvd' ? 'cvd' : 'default';
  },
  set palette(v: PalettePref) {
    palette.value = v;
  },
  /** Single-character shortcuts (/, ?, [, g d…) are on. Off: only shortcuts with Ctrl, Alt or ⌘ fire (WCAG 2.1.4). */
  get singleKeys(): boolean {
    return singleKeys.value !== false;
  },
  set singleKeys(v: boolean) {
    singleKeys.value = v;
  },
  get notifyTime(): NotifyTime {
    return notifyTime.value === 'long' || notifyTime.value === 'sticky' ? notifyTime.value : 'normal';
  },
  set notifyTime(v: NotifyTime) {
    notifyTime.value = v;
  },
};

/** True while anything is different from the defaults. */
export function a11yChanged(): boolean {
  return a11y.motion !== 'system' || a11y.textSize !== 100 || a11y.contrast !== 'system' || a11y.palette !== 'default' || !a11y.singleKeys || a11y.notifyTime !== 'normal';
}

/** Back to the defaults: every setting here, nothing else. Removes the stored values, so the defaults apply. */
export function resetA11y() {
  for (const k of [PREF.a11yMotion, PREF.a11yTextSize, PREF.a11yContrast, PREF.a11yPalette, PREF.a11ySingleKeys, PREF.a11yNotifyTime]) writePref(k, undefined);
}

function apply() {
  const el = document.documentElement;
  const set = (name: 'motion' | 'contrast' | 'palette', v: string | null) => (v ? (el.dataset[name] = v) : delete el.dataset[name]);
  set('motion', a11y.motion === 'system' ? null : a11y.motion);
  set('contrast', a11y.contrast === 'more' ? 'more' : null);
  set('palette', a11y.palette === 'cvd' ? 'cvd' : null);
  if (a11y.textSize === 100) el.style.removeProperty('--fs');
  else el.style.setProperty('--fs', String(a11y.textSize / 100));
}

if (typeof document !== 'undefined') {
  $effect.root(() => {
    $effect(apply);
  });
  apply();
}
