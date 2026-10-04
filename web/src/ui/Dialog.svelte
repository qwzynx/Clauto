<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import { media } from '../lib/media.svelte.ts';
  import { dur } from '../lib/motion.svelte.ts';

  // Native <dialog> + showModal(): top layer, focus trap, Esc, focus restore for free.
  // Below 768px (sheet="auto") it is a bottom sheet. Close by ✕, Esc, scrim tap or your footer buttons.
  let {
    open = $bindable(false),
    title,
    description = undefined,
    size = 'md',
    sheet = 'auto',
    full = false,
    dismissible = true,
    onclose = undefined,
    id = undefined,
    children,
    footer = undefined,
    headerActions = undefined,
  }: {
    open: boolean;
    title: string;
    description?: string;
    size?: 'sm' | 'md' | 'lg';
    sheet?: 'auto' | 'always' | 'never';
    /** As a sheet, take the full height. */
    full?: boolean;
    /** False: no ✕, Esc and scrim taps do nothing (the footer must close it). */
    dismissible?: boolean;
    /** Called after it has closed, whatever closed it. */
    onclose?: () => void;
    id?: string;
    children: Snippet;
    footer?: Snippet;
    headerActions?: Snippet;
  } = $props();

  const auto = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  const uid = $derived(id ?? auto);
  const asSheet = $derived(sheet === 'always' || (sheet === 'auto' && media.phone));

  let dlg: HTMLDialogElement;
  let rendered = $state(false);
  let closing = $state(false);
  let returnTo: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    if (open) {
      if (timer) clearTimeout(timer);
      closing = false;
      if (!dlg.open) void show();
    } else if (dlg.open && !closing) {
      closing = true;
      timer = setTimeout(() => dlg.open && dlg.close(), dur(asSheet ? 240 : 160));
    }
  });

  // Render the content first: showModal() picks the focus target from what is in the dialog, and
  // aria-labelledby needs its heading to exist.
  async function show() {
    returnTo = document.activeElement as HTMLElement | null;
    rendered = true;
    await tick();
    if (!open || dlg.open) {
      if (!open && !dlg.open) rendered = false; // closed again before it showed
      return;
    }
    dlg.showModal();
    initialFocus();
  }

  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
  /** Focus what the person most likely wants: an [autofocus] / [data-autofocus] element, else the first control in the
   *  body, then the footer (the least destructive button comes first), then the header's ✕, else the box itself. */
  function initialFocus() {
    const first = (root: Element | null) => root?.querySelector<HTMLElement>(FOCUSABLE) ?? null;
    const el =
      dlg.querySelector<HTMLElement>('[autofocus], [data-autofocus]') ?? first(dlg.querySelector('.dlg-body')) ?? first(dlg.querySelector('.dlg-foot')) ?? first(dlg.querySelector('.dlg-head'));
    // A touch screen would raise its keyboard for a text field the person has not tapped.
    const typing = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range'].includes(el.type));
    (el && !(typing && media.coarse) ? el : dlg.querySelector<HTMLElement>('.dlg-box'))?.focus({ preventScroll: true });
  }

  function onNativeClose() {
    // Chrome closes a modal on a repeated Esc even after `cancel` was prevented: a dialog that can't be
    // dismissed (work in progress) opens again.
    if (open && !dismissible) {
      if (!dlg.open) dlg.showModal();
      initialFocus();
      return;
    }
    closing = false;
    rendered = false;
    if (open) open = false;
    if (returnTo?.isConnected && (document.activeElement === document.body || !document.activeElement)) returnTo.focus({ preventScroll: true });
    returnTo = null;
    onclose?.();
  }
  function onCancel(e: Event) {
    e.preventDefault();
    if (dismissible) open = false;
  }
  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !dismissible) e.preventDefault();
  }
  // A click whose target is the <dialog> itself landed on the scrim (the content fills the box). It only closes the
  // dialog when the press began there too: dragging a text selection out of the box and letting go must not.
  let pressedScrim = false;
  function onPointerDown(e: PointerEvent) {
    pressedScrim = e.target === dlg;
  }
  function onClick(e: MouseEvent) {
    const close = e.target === dlg && pressedScrim && dismissible;
    pressedScrim = false;
    if (close) open = false;
  }
  $effect(() => () => {
    if (timer) clearTimeout(timer);
  });
</script>

<dialog
  bind:this={dlg}
  class="dlg dlg-{size}"
  class:sheet={asSheet}
  class:full={asSheet && full}
  class:closing
  aria-labelledby="{uid}-title"
  aria-describedby={description ? `${uid}-desc` : undefined}
  onclose={onNativeClose}
  oncancel={onCancel}
  onkeydown={onKeydown}
  onpointerdown={onPointerDown}
  onclick={onClick}
>
  {#if rendered}
    <div class="dlg-box" tabindex="-1">
      {#if asSheet}<span class="handle" aria-hidden="true"></span>{/if}
      <header class="dlg-head">
        <div class="dlg-titles">
          <h2 id="{uid}-title" class="dlg-title">{title}</h2>
          {#if description}<p id="{uid}-desc" class="dlg-desc">{description}</p>{/if}
        </div>
        {#if headerActions}{@render headerActions()}{/if}
        {#if dismissible}
          <button type="button" class="btn btn-ghost btn-icon btn-sm dlg-x" aria-label="Close" onclick={() => (open = false)}><Icon name="close" size={18} /></button>
        {/if}
      </header>
      <div class="dlg-body">{@render children()}</div>
      {#if footer}<footer class="dlg-foot">{@render footer()}</footer>{/if}
    </div>
  {/if}
</dialog>

<style>
  .dlg {
    margin: auto;
    width: min(var(--w), calc(100vw - 32px));
    max-width: none;
    max-height: 88dvh;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-2xl);
    background: var(--surface-raised);
    color: var(--ink-1);
    box-shadow: var(--e3);
    overflow: hidden;
  }
  /* showModal() may focus the dialog itself; its content carries the visible focus. */
  .dlg:focus,
  .dlg:focus-visible {
    outline: none;
  }
  .dlg-sm {
    --w: 440px;
  }
  .dlg-md {
    --w: 560px;
  }
  .dlg-lg {
    --w: 720px;
  }
  .dlg[open] {
    display: flex;
    animation: dialog-in 220ms var(--ease-out);
  }
  .dlg.closing {
    animation: dialog-out 160ms var(--ease-in) forwards;
  }
  .dlg::backdrop {
    background: var(--scrim, rgb(20 20 18 / 0.4));
    animation: fade-in 220ms var(--ease-out);
  }
  .dlg.closing::backdrop {
    animation: fade-out 160ms var(--ease-in) forwards;
  }
  @media (min-width: 768px) {
    .dlg::backdrop {
      backdrop-filter: var(--glass-blur-sm, blur(2px));
    }
  }
  .dlg-box {
    display: flex;
    flex-direction: column;
    width: 100%;
    min-height: 0;
    max-height: inherit;
    outline: none;
  }
  .dlg-head {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 18px 16px 12px 20px;
  }
  .dlg-titles {
    flex: 1;
    min-width: 0;
    padding-top: 3px;
  }
  .dlg-title {
    font-size: calc(16px * var(--fs, 1));
    line-height: calc(22px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  .dlg-desc {
    margin-top: 2px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .dlg-x {
    margin-top: -2px;
  }
  .dlg-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 0 20px 20px;
  }
  .dlg-foot {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 20px;
    border-top: 1px solid var(--line-subtle);
  }

  /* Bottom sheet */
  .dlg.sheet {
    width: 100%;
    max-width: 100%;
    max-height: 92dvh;
    margin: auto 0 0;
    border-bottom: 0;
    border-radius: var(--r-2xl) var(--r-2xl) 0 0;
  }
  .dlg.sheet[open] {
    animation: sheet-in 320ms var(--ease-sheet);
  }
  .dlg.sheet.closing {
    animation: sheet-out 240ms var(--ease-in) forwards;
  }
  .dlg.sheet.full {
    height: 100dvh;
    max-height: 100dvh;
    border-radius: 0;
  }
  .handle {
    align-self: center;
    width: 36px;
    height: 4px;
    margin-top: 8px;
    border-radius: 999px;
    background: var(--line-strong);
    flex-shrink: 0;
  }
  .sheet .dlg-head {
    padding: 10px 12px 10px 16px;
  }
  .sheet .dlg-body {
    padding: 0 16px 16px;
  }
  .sheet .dlg-body:last-child,
  .sheet .dlg-foot {
    padding-bottom: calc(12px + env(safe-area-inset-bottom));
  }
  .sheet .dlg-foot {
    padding-inline: 16px;
  }
  .sheet .dlg-foot :global(.btn) {
    flex: 1 1 0;
  }
  @media (forced-colors: active) {
    .dlg {
      border: 1px solid CanvasText;
    }
  }
</style>
