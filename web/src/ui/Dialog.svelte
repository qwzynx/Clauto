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
    dragY = 0;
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

  // ---- bottom sheet: drag the handle or the header down to dismiss -----------------------------
  // Past a distance (or a quick flick) the sheet closes from where it is; short of that it springs back.
  // Direct manipulation, so it follows the finger even with reduced motion; only the spring-back is animated.
  const DISMISS_PX = 96;
  let dragY = $state(0);
  let dragging = $state(false);
  let dragH = $state(1);
  let dragFrom: { id: number; y: number; t: number } | null = null;

  function dragStart(e: PointerEvent) {
    if (!asSheet || !dismissible || closing || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const t = e.target as HTMLElement;
    // Only the handle and the header's empty space grab the sheet; its buttons keep being buttons.
    if (!t.closest('.grab, .dlg-head') || t.closest('button, a, input, select, textarea, summary, [role="button"]')) return;
    dragFrom = { id: e.pointerId, y: e.clientY, t: e.timeStamp };
    dragH = dlg.offsetHeight || 1;
    dragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function dragMove(e: PointerEvent) {
    if (!dragFrom || e.pointerId !== dragFrom.id) return;
    // Down only; pulling up meets a little resistance instead of lifting the sheet off the bottom edge.
    const dy = e.clientY - dragFrom.y;
    dragY = dy > 0 ? dy : dy / 6;
  }
  function dragEnd(e: PointerEvent) {
    if (!dragFrom || e.pointerId !== dragFrom.id) return;
    const dy = dragY;
    const speed = dy / Math.max(1, e.timeStamp - dragFrom.t); // px per ms
    dragFrom = null;
    dragging = false;
    if (e.type !== 'pointercancel' && (dy > DISMISS_PX || (dy > 36 && speed > 0.6))) open = false;
    else dragY = 0;
  }
</script>

<dialog
  bind:this={dlg}
  class="dlg dlg-{size}"
  class:sheet={asSheet}
  class:full={asSheet && full}
  class:closing
  class:dragging
  style={dragY ? `transform: translateY(${dragY}px); --drag-p: ${Math.min(1, Math.max(0, dragY) / dragH)}` : undefined}
  aria-labelledby="{uid}-title"
  aria-describedby={description ? `${uid}-desc` : undefined}
  onclose={onNativeClose}
  oncancel={onCancel}
  onkeydown={onKeydown}
  onpointerdown={onPointerDown}
  onclick={onClick}
>
  {#if rendered}
    <!-- The pointer handlers are an extra way to dismiss a sheet (drag it down); ✕ and Esc are the accessible ones. -->
    <div class="dlg-box" tabindex="-1" role="presentation" onpointerdown={dragStart} onpointermove={dragMove} onpointerup={dragEnd} onpointercancel={dragEnd}>
      {#if asSheet}<div class="grab" aria-hidden="true"><span class="handle"></span></div>{/if}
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
    animation: dialog-in 340ms var(--ease-emphasized);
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
  /* The grab zone around the handle: a roomier target than the 4px bar itself. touch-action keeps the finger from scrolling the page. */
  .grab {
    display: flex;
    justify-content: center;
    padding: 8px 0 2px;
    flex-shrink: 0;
    cursor: grab;
    touch-action: none;
  }
  .handle {
    width: 36px;
    height: 4px;
    border-radius: 999px;
    background: var(--line-strong);
    transition: background-color var(--dur-2);
  }
  .grab:hover .handle,
  .dlg.dragging .handle {
    background: var(--ink-3);
  }
  .dlg.dragging,
  .dlg.dragging .grab {
    cursor: grabbing;
  }
  /* Letting go short of the threshold: the sheet springs back. While the finger is down it follows it with no easing. */
  .dlg.sheet {
    transition: transform var(--dur-4) var(--ease-spring);
  }
  .dlg.sheet.dragging {
    transition: none;
  }
  /* The scrim thins out as the sheet is pulled away. */
  .dlg.sheet::backdrop {
    opacity: calc(1 - var(--drag-p, 0) * 0.8);
  }
  .sheet .dlg-head {
    padding: 4px 12px 10px 16px;
    touch-action: none;
  }
  @media (pointer: coarse) {
    .grab {
      padding-top: 12px;
      padding-bottom: 6px;
    }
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
