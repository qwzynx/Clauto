<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../components/Icon.svelte';

  // Form row: label, hint, the control (children), error. Give the control id={for}:
  // Field then links the hint/error to it (aria-describedby, aria-invalid).
  let {
    label,
    hint = undefined,
    error = undefined,
    for: forId,
    layout = 'stack',
    extra = undefined,
    children,
  }: {
    label: string;
    hint?: string;
    error?: string | null;
    for: string;
    layout?: 'stack' | 'row';
    /** Extra content under the hint (links, status). */
    extra?: Snippet;
    children: Snippet;
  } = $props();

  const hintId = $derived(`${forId}-hint`);
  const errId = $derived(`${forId}-error`);

  $effect(() => {
    const el = document.getElementById(forId);
    if (!el) return;
    const ids = [hint ? hintId : '', error ? errId : ''].filter(Boolean).join(' ');
    if (ids) el.setAttribute('aria-describedby', ids);
    else el.removeAttribute('aria-describedby');
    if (error) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  });
</script>

<div class="field" class:field-row={layout === 'row'}>
  <div class="field-text">
    <label for={forId} class="field-label">{label}</label>
    {#if hint}<p id={hintId} class="field-hint">{hint}</p>{/if}
    {#if extra}{@render extra()}{/if}
  </div>
  <div class="field-control">
    {@render children()}
    {#if error}
      <p id={errId} class="field-error" role="alert"><Icon name="alert" size={14} />{error}</p>
    {/if}
  </div>
</div>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .field-text,
  .field-control {
    min-width: 0;
  }
  .field-label {
    display: block;
    font-size: 13px;
    line-height: 19px;
    font-weight: 550;
    color: var(--ink-1);
  }
  .field-hint {
    max-width: 64ch;
    margin-top: 2px;
    font-size: 12px;
    line-height: 17px;
    color: var(--ink-3);
  }
  .field-error {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
    font-size: 12px;
    line-height: 16px;
    color: var(--critical-ink);
  }
  @media (max-width: 767.98px) {
    .field.field-row + :global(*) {
      margin-top: 16px;
    }
  }
  @media (min-width: 768px) {
    .field.field-row {
      display: grid;
      grid-template-columns: minmax(240px, 360px) minmax(0, 1fr);
      gap: 24px;
      align-items: start;
      padding: 16px 0;
      border-top: 1px solid var(--line-subtle);
    }
    .field.field-row:first-child {
      border-top: 0;
      padding-top: 0;
    }
    .field.field-row .field-control {
      padding-top: 2px;
    }
  }
</style>
