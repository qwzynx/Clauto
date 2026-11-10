<script lang="ts" module>
  /** Ctrl and Alt are latched: tap one, then the key it goes with. */
  export interface Mods {
    ctrl: boolean;
    alt: boolean;
  }

  const ESC = '\x1b';
  /** xterm's modifier parameter: 1 + Alt 2 + Ctrl 4. */
  const modParam = (m: Mods) => 1 + (m.alt ? 2 : 0) + (m.ctrl ? 4 : 0);

  /** A cursor or editing key, with the modifiers held, as the terminal expects it. */
  export function keySequence(key: string, m: Mods, appCursor: boolean): string {
    const finals: Record<string, string> = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' };
    const tilde: Record<string, string> = { pgup: '5', pgdn: '6', del: '3' };
    const p = modParam(m);
    if (finals[key]) return p > 1 ? `${ESC}[1;${p}${finals[key]}` : `${ESC}${appCursor ? 'O' : '['}${finals[key]}`;
    if (tilde[key]) return p > 1 ? `${ESC}[${tilde[key]};${p}~` : `${ESC}[${tilde[key]}~`;
    if (key === 'esc') return ESC;
    // Ctrl+Tab has no terminal meaning; Alt+Tab is ESC then Tab like any Alt key.
    if (key === 'tab') return m.alt ? `${ESC}\t` : '\t';
    return '';
  }

  /** A typed character with the latched modifiers applied: Ctrl+C is ^C, Alt+B is ESC b. */
  export function withMods(data: string, m: Mods): string {
    let out = data;
    if (m.ctrl && data.length === 1) {
      const c = data.toUpperCase().charCodeAt(0);
      if (c >= 64 && c <= 95) out = String.fromCharCode(c - 64); // @ A–Z [ \ ] ^ _
      else if (data === ' ') out = '\x00';
      else if (data === '?') out = '\x7f';
    }
    return m.alt ? ESC + out : out;
  }
</script>

<script lang="ts">
  import Icon from '../Icon.svelte';

  // The keys a phone keyboard doesn't have, in one row above it. Pressing one never takes the focus from the
  // terminal, so the keyboard stays up.
  let {
    mods = $bindable({ ctrl: false, alt: false }),
    onkey,
    ontext,
    onpaste,
    disabled = false,
  }: { mods: Mods; onkey: (key: string) => void; ontext: (text: string) => void; onpaste: () => void; disabled?: boolean } = $props();

  const groups: { id: string; label: string; aria: string; kind: 'mod' | 'key' | 'text' }[][] = [
    [
      { id: 'esc', label: 'esc', aria: 'Escape', kind: 'key' },
      { id: 'tab', label: 'tab', aria: 'Tab', kind: 'key' },
      { id: 'ctrl', label: 'ctrl', aria: 'Control', kind: 'mod' },
      { id: 'alt', label: 'alt', aria: 'Alt', kind: 'mod' },
    ],
    [
      { id: 'left', label: '←', aria: 'Left arrow', kind: 'key' },
      { id: 'down', label: '↓', aria: 'Down arrow', kind: 'key' },
      { id: 'up', label: '↑', aria: 'Up arrow', kind: 'key' },
      { id: 'right', label: '→', aria: 'Right arrow', kind: 'key' },
    ],
    [
      { id: '~', label: '~', aria: 'Tilde', kind: 'text' },
      { id: '/', label: '/', aria: 'Slash', kind: 'text' },
      { id: '|', label: '|', aria: 'Pipe', kind: 'text' },
      { id: '-', label: '-', aria: 'Hyphen', kind: 'text' },
      { id: '_', label: '_', aria: 'Underscore', kind: 'text' },
    ],
    [
      { id: 'home', label: 'home', aria: 'Home', kind: 'key' },
      { id: 'end', label: 'end', aria: 'End', kind: 'key' },
      { id: 'pgup', label: 'pgup', aria: 'Page up', kind: 'key' },
      { id: 'pgdn', label: 'pgdn', aria: 'Page down', kind: 'key' },
    ],
  ];

  function press(k: (typeof groups)[number][number]) {
    if (disabled) return;
    navigator.vibrate?.(8);
    if (k.kind === 'mod') {
      mods = { ...mods, [k.id]: !mods[k.id as keyof Mods] };
      return;
    }
    if (k.kind === 'key') onkey(k.id);
    else ontext(k.id);
  }

  // Keep the focus (and the keyboard) on the terminal: buttons act on pointerup, never take focus on pointerdown.
  const hold = (e: PointerEvent) => e.preventDefault();
</script>

<div class="keys" role="toolbar" aria-label="Extra keys">
  <div class="row">
    {#each groups as g, gi}
      {#if gi > 0}<span class="sep" aria-hidden="true"></span>{/if}
      {#each g as k (k.id)}
        <button
          type="button"
          class="k"
          class:mod={k.kind === 'mod'}
          class:wide={k.label.length > 2}
          aria-label={k.aria}
          aria-pressed={k.kind === 'mod' ? mods[k.id as keyof Mods] : undefined}
          tabindex="-1"
          {disabled}
          onpointerdown={hold}
          onclick={() => press(k)}>{k.label}</button>
      {/each}
    {/each}
  </div>
  <button type="button" class="k paste" aria-label="Paste" title="Paste" tabindex="-1" {disabled} onpointerdown={hold} onclick={onpaste}>
    <Icon name="clipboard" size={18} />
  </button>
</div>

<style>
  .keys {
    display: flex;
    align-items: stretch;
    gap: 6px;
    padding: 6px 8px calc(6px + env(safe-area-inset-bottom, 0px));
    background: var(--glass-nav);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border-top: 1px solid var(--line-subtle);
  }
  .row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    overflow-x: auto;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
    /* Fade the row out at the edge, so it reads as scrollable. */
    mask-image: linear-gradient(to right, #000 calc(100% - 20px), transparent);
  }
  .row::-webkit-scrollbar {
    display: none;
  }
  .sep {
    flex: none;
    width: 1px;
    height: 22px;
    margin: 0 4px;
    background: var(--line);
  }
  .k {
    flex: none;
    min-width: 40px;
    height: 40px;
    padding: 0 10px;
    display: grid;
    place-items: center;
    border-radius: var(--r-sm);
    border: 1px solid var(--line);
    background: var(--surface-1);
    color: var(--ink-1);
    font-family: var(--font-mono);
    font-size: 15px;
    line-height: 1;
    box-shadow: 0 1px 0 var(--line);
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 80ms, transform 80ms;
  }
  .k.wide {
    font-size: 12px;
    letter-spacing: 0.02em;
    text-transform: lowercase;
  }
  .k:active:not(:disabled) {
    background: var(--pressed);
    transform: translateY(1px);
    box-shadow: none;
  }
  .k.mod[aria-pressed='true'] {
    background: var(--usage-solid);
    border-color: var(--usage-solid);
    color: var(--ink-inverse);
  }
  .k:disabled {
    opacity: 0.45;
  }
  .paste {
    color: var(--ink-2);
  }
  @media (prefers-reduced-motion: reduce) {
    .k {
      transition: none;
    }
  }
</style>
