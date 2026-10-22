<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import BrandMark from './BrandMark.svelte';

  // One empty-state geometry everywhere. icon="brand" shows the Clauto mark, drawing itself in.
  let {
    icon = 'info',
    title,
    description = undefined,
    action = undefined,
    compact = false,
    tone = 'neutral',
  }: { icon?: string; title: string; description?: string; action?: Snippet; compact?: boolean; tone?: 'neutral' | 'warning' | 'critical' } = $props();
</script>

<div class="empty" class:compact role={tone === 'critical' ? 'alert' : tone === 'warning' ? 'status' : undefined}>
  <span class="empty-icon" class:critical={tone === 'critical'} class:warning={tone === 'warning'} class:brand={icon === 'brand'}>
    {#if icon === 'brand'}<BrandMark size={compact ? 24 : 30} animate />{:else}<Icon name={icon} size={compact ? 18 : 22} />{/if}
  </span>
  <p class="empty-title">{title}</p>
  {#if description}<p class="empty-desc">{description}</p>{/if}
  {#if action}<div class="empty-action">{@render action()}</div>{/if}
</div>

<style>
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 40px 16px 36px;
  }
  .empty.compact {
    padding: 16px 12px;
  }
  .empty > * {
    --rise: 6px;
    animation: rise var(--dur-4) var(--ease-out) backwards;
  }
  .empty-title {
    animation-delay: 60ms;
  }
  .empty-desc {
    animation-delay: 100ms;
  }
  .empty-action {
    animation-delay: 140ms;
  }
  /* A tile with two faint rings around it: a quiet place for the icon, not a loading spinner. */
  .empty-icon {
    position: relative;
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    margin-bottom: 16px;
    border-radius: 16px;
    background: linear-gradient(160deg, var(--surface-1-top), var(--surface-2));
    box-shadow:
      inset 0 1px 0 var(--highlight),
      inset 0 0 0 1px var(--line),
      0 6px 16px -8px rgb(0 0 0 / 0.3);
    color: var(--ink-2);
  }
  .empty-icon::before,
  .empty-icon::after {
    content: '';
    position: absolute;
    border-radius: 22px;
    border: 1px solid var(--line-subtle);
    pointer-events: none;
  }
  .empty-icon::before {
    inset: -9px;
    opacity: 0.8;
  }
  .empty-icon::after {
    inset: -19px;
    border-radius: 30px;
    opacity: 0.4;
  }
  .empty-icon.brand {
    background: radial-gradient(circle at 50% 35%, var(--usage-wash), transparent 70%), linear-gradient(160deg, var(--surface-1-top), var(--surface-2));
  }
  .empty-icon.critical {
    background: var(--critical-wash);
    color: var(--critical-ink);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--critical) 25%, transparent);
  }
  .empty-icon.critical::before,
  .empty-icon.critical::after {
    border-color: color-mix(in srgb, var(--critical) 18%, transparent);
  }
  .empty-icon.warning {
    background: var(--warning-wash);
    color: var(--warning-ink);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--warning) 25%, transparent);
  }
  .empty-icon.warning::before,
  .empty-icon.warning::after {
    border-color: color-mix(in srgb, var(--warning) 18%, transparent);
  }
  .compact .empty-icon {
    width: 36px;
    height: 36px;
    margin-bottom: 10px;
    border-radius: 11px;
  }
  .compact .empty-icon::before,
  .compact .empty-icon::after {
    display: none;
  }
  .empty-title {
    font-size: calc(15px * var(--fs, 1));
    line-height: calc(22px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .empty-desc {
    max-width: 44ch;
    margin-top: 4px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
    text-wrap: pretty;
  }
  .empty-action {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 18px;
  }
  .compact .empty-action {
    margin-top: 12px;
  }
</style>
