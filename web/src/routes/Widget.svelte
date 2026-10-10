<script lang="ts" module>
  /** What the desktop widget's window offers the page (desktop/preload.cjs). Each call resolves to the side it is docked to. */
  interface WidgetBridge {
    expand(height: number): Promise<Edge>;
    collapse(): Promise<Edge>;
    moveTo(x: number, y: number): Promise<Edge>;
    dock(): Promise<Edge>;
    openApp(): Promise<void>;
  }
  type Edge = 'left' | 'right';
  declare global {
    interface Window {
      clautoWidget?: WidgetBridge;
    }
  }
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { PROVIDER_SHORT } from '../../../shared/types.ts';
  import { app } from '../lib/store.svelte.ts';
  import { setDesktopWidget } from '../lib/actions.ts';
  import { clockTime, countdownShort, pct } from '../lib/format.ts';
  import { averageRateLeft } from '../shell/status.svelte.ts';
  import StatusDot from '../ui/StatusDot.svelte';
  import Icon from '../components/Icon.svelte';

  // The desktop widget (server/src/widget.ts runs it in its own always-on-top window, desktop/main.js):
  // a circle at the side of the screen with what is left of the window budget per hour, averaged over
  // the accounts, and a panel with each account's numbers when it is clicked. Opened in a browser, with
  // no window to move, it shows the same thing in the corner of the page.
  const bridge = typeof window !== 'undefined' ? window.clautoWidget : undefined;

  const avg = $derived(averageRateLeft());
  const live = $derived(app.connected && !!app.state);
  const tone = $derived(live ? avg.tone : 'off');

  let open = $state(false);
  /** Laid out but not shown yet: the window grows to the panel's measured height first. */
  let measuring = $state(false);
  let edge = $state<Edge>('right');
  let panel = $state<HTMLElement>();

  onMount(() => {
    document.documentElement.classList.add('widget-mode');
    document.title = 'Clauto widget';
    // A reload (the server restarting) starts folded: fold the window to match, in case it was open.
    void bridge?.collapse().then((e) => (edge = e));
    return () => document.documentElement.classList.remove('widget-mode');
  });

  /** "1.8", "12", "99+"; "–" without a reading. */
  function rate(n: number | null): string {
    if (n === null || !Number.isFinite(n)) return '–';
    if (n >= 99.5) return '99+';
    return n < 10 ? n.toFixed(1).replace(/\.0$/, '') : String(Math.round(n));
  }
  const RING = 2 * Math.PI * 19;
  const share = $derived(live && avg.leftShare !== null ? Math.max(0, Math.min(1, avg.leftShare)) : 0);
  const summary = $derived(
    !live
      ? 'Window rate left: not connected to Clauto'
      : avg.perHour === null
        ? 'Window rate left: no usage reading yet'
        : `Window rate left: ${rate(avg.perHour)}% an hour on average${tone === 'warning' ? ', and use is running faster than that' : ''}`,
  );

  async function expand() {
    measuring = true;
    open = true;
    await tick();
    const h = Math.ceil((panel?.offsetHeight ?? 240) + 8);
    if (bridge) edge = await bridge.expand(h);
    measuring = false;
  }
  async function collapse() {
    if (!open) return;
    open = false;
    if (bridge) edge = await bridge.collapse();
  }

  // The panel's height follows what it shows (an account added, a line that appears).
  $effect(() => {
    if (!open || !panel || !bridge || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (open && !measuring && panel) void bridge.expand(Math.ceil(panel.offsetHeight + 8));
    });
    ro.observe(panel);
    return () => ro.disconnect();
  });

  // Drag the folded circle to move it; a press that doesn't move is a click.
  let press: { x: number; y: number; dx: number; dy: number; id: number } | null = null;
  let dragging = false;
  let dragged = false;
  let frame = 0;
  function down(e: PointerEvent) {
    if (!bridge || open || e.button !== 0) return;
    press = { x: e.screenX, y: e.screenY, dx: e.screenX - window.screenX, dy: e.screenY - window.screenY, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!press || !bridge || e.pointerId !== press.id) return;
    if (!dragging && Math.hypot(e.screenX - press.x, e.screenY - press.y) < 4) return;
    dragging = true;
    const p = press;
    const at = { x: e.screenX - p.dx, y: e.screenY - p.dy };
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => void bridge.moveTo(at.x, at.y));
  }
  async function up(e: PointerEvent) {
    if (!press || e.pointerId !== press.id) return;
    press = null;
    if (!dragging) return;
    dragging = false;
    dragged = true;
    cancelAnimationFrame(frame);
    if (bridge) edge = await bridge.dock();
  }
  function click() {
    if (dragged) {
      dragged = false;
      return;
    }
    if (open) void collapse();
    else void expand();
  }

  function key(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      void collapse();
    }
  }

  const openApp = () => (bridge ? void bridge.openApp() : window.open('/', '_blank'));
</script>

<svelte:window onkeydown={key} onblur={() => bridge && void collapse()} />

{#snippet circle(size: number)}
  <svg class="dial" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
    <circle class="track" cx="24" cy="24" r="19" />
    <circle class="arc" cx="24" cy="24" r="19" stroke-dasharray="{share * RING} {RING}" transform="rotate(-90 24 24)" />
  </svg>
  <span class="value tabular">
    <span class="num">{live ? rate(avg.perHour) : '–'}</span>
    <span class="unit">%/h</span>
  </span>
{/snippet}

<div class="widget edge-{edge}" class:open class:browser={!bridge} data-tone={tone}>
  {#if !open}
    <button
      type="button"
      class="dot"
      aria-label="{summary}. Show details"
      aria-expanded="false"
      title={summary}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onclick={click}
    >
      {@render circle(48)}
    </button>
  {:else}
    <section class="details" class:measuring bind:this={panel} aria-label="Window rate left">
      <header class="head">
        <button type="button" class="dot small" aria-label="Hide details" aria-expanded="true" onclick={() => void collapse()}>
          {@render circle(40)}
        </button>
        <div class="title">
          <div class="big tabular">{live ? rate(avg.perHour) : '–'}<span>% / hour left</span></div>
          <div class="sub">
            {#if !live}
              {app.auth.needed ? 'Open Clauto to sign in' : 'Connecting to Clauto…'}
            {:else if avg.accounts.length > 1}
              Average of {avg.accounts.length} accounts, 5-hour window budget
            {:else}
              Of the 5-hour window budget
            {/if}
          </div>
        </div>
      </header>

      {#if live && !avg.accounts.length}
        <p class="empty">No usage reading yet. Clauto checks every few minutes.</p>
      {/if}
      {#each live ? avg.accounts : [] as r (r.provider)}
        <div class="account" class:over={r.over}>
          <div class="account-head">
            <span class="name"><span class="mark" class:codex={r.provider === 'codex'} aria-hidden="true">{r.provider === 'claude' ? '✳' : '⌘'}</span>{PROVIDER_SHORT[r.provider]}</span>
            <strong class="tabular">{rate(r.perHour)}%/h</strong>
          </div>
          {#if r.fresh}
            <p class="line">No window running: {pct(r.budget)} budget over the next 5h</p>
          {:else}
            <p class="line tabular">{pct(r.used)} of {pct(r.budget)} used · resets in {countdownShort(r.resetsAt, app.now)}</p>
            {#if r.leftPct <= 0}
              <p class="line warn">Budget used up until the reset</p>
            {:else if r.pace !== null}
              <p class="line tabular" class:warn={r.over}>
                Pace now {rate(r.pace)}%/h{#if r.budgetAt} · budget runs out at {clockTime(r.budgetAt)}{/if}
              </p>
            {/if}
          {/if}
        </div>
      {/each}

      <footer class="foot">
        <span class="link-state"><StatusDot tone={app.connected ? 'good' : 'warning'} size="sm" />{app.connected ? 'Live' : 'Reconnecting'}</span>
        <button type="button" class="btn btn-ghost btn-sm" onclick={openApp}><Icon name="external" size={13} />Open Clauto</button>
        {#if bridge}
          <button type="button" class="btn btn-ghost btn-sm" onclick={() => void setDesktopWidget(false)} title="Turn the desktop widget off (turn it back on from the dashboard)">
            <Icon name="close" size={13} />Turn off
          </button>
        {/if}
      </footer>
    </section>
  {/if}
</div>

<style>
  .widget {
    --tone: var(--usage);
    position: fixed;
    top: 4px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-1);
    user-select: none;
  }
  .widget[data-tone='warning'] {
    --tone: var(--warning-ink);
  }
  .widget[data-tone='off'] {
    --tone: var(--ink-4);
  }
  .edge-right {
    right: 4px;
  }
  .edge-left {
    left: 4px;
  }
  /* In a browser tab there is no window to move: the corner of the page. */
  .browser {
    top: 16px;
  }
  .browser.edge-right {
    right: 16px;
  }

  .dot {
    position: relative;
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    padding: 0;
    border-radius: 50%;
    border: 0;
    background: color-mix(in srgb, var(--surface-raised) 90%, transparent);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.18);
    color: var(--ink-1);
    touch-action: none;
  }
  /* Folded it stays out of the way until the pointer comes near. */
  .widget:not(.open) .dot {
    opacity: 0.55;
    transition: opacity var(--dur-2, 150ms) var(--ease-out, ease-out);
  }
  .widget:not(.open) .dot:hover,
  .widget:not(.open) .dot:focus-visible {
    opacity: 1;
  }
  .dot.small {
    width: 40px;
    height: 40px;
    flex: none;
    box-shadow: none;
    background: var(--surface-2);
  }
  .dial {
    position: absolute;
    inset: 0;
    margin: auto;
  }
  .track {
    fill: none;
    stroke: var(--usage-track);
    stroke-width: 3.5;
  }
  .arc {
    fill: none;
    stroke: var(--tone);
    stroke-width: 3.5;
    stroke-linecap: round;
    transition: stroke-dasharray var(--dur-3, 240ms) var(--ease-out, ease-out);
  }
  .value {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1;
  }
  .num {
    font-size: 13px;
    font-weight: 650;
    letter-spacing: -0.03em;
  }
  .small .num {
    font-size: 11px;
  }
  .unit {
    margin-top: 1px;
    font-size: 7px;
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.02em;
  }

  .details {
    width: 296px;
    padding: 10px 12px 8px;
    border: 1px solid var(--line);
    border-radius: var(--r-xl, 14px);
    background: var(--surface-raised);
    box-shadow: 0 2px 4px rgb(0 0 0 / 0.12);
  }
  .details.measuring {
    visibility: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  /* The circle stays on the side the widget is docked to, where the folded one was. */
  .edge-right .head {
    flex-direction: row-reverse;
    text-align: right;
  }
  .title {
    min-width: 0;
    flex: 1;
  }
  .big {
    font-size: calc(22px * var(--fs, 1));
    line-height: calc(26px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.04em;
    color: var(--tone);
  }
  .big span {
    margin-left: 4px;
    font-size: calc(11px * var(--fs, 1));
    font-weight: 550;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .sub,
  .line,
  .empty {
    color: var(--ink-3);
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
  }
  .empty {
    margin: 10px 0 2px;
  }
  .account {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--line-subtle);
  }
  .account-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .name {
    display: flex;
    align-items: center;
    gap: 5px;
    font-weight: 600;
  }
  .mark {
    color: var(--limit);
  }
  .mark.codex {
    color: var(--series-aqua);
  }
  .over strong,
  .line.warn {
    color: var(--warning-ink);
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-top: 10px;
    padding-top: 6px;
    border-top: 1px solid var(--line-subtle);
  }
  .link-state {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-right: auto;
    color: var(--ink-3);
    font-size: calc(11px * var(--fs, 1));
  }
  .foot .btn {
    gap: 4px;
    height: 26px;
    padding-inline: 8px;
    font-size: calc(11px * var(--fs, 1));
  }
</style>
