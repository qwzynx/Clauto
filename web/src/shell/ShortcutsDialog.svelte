<script lang="ts">
  import Dialog from '../ui/Dialog.svelte';
  import Keys from './Keys.svelte';
  import { ui } from '../lib/store.svelte.ts';
  import { isSingleKey, listShortcuts } from '../lib/shortcuts.svelte.ts';
  import { a11y } from '../lib/a11y.svelte.ts';

  // `?`: every shortcut that is registered right now (the ones for the page you are on included), grouped.
  // Esc is the browser's own, so it is listed by hand. Single keys are ignored while typing in a field.
  const ORDER = ['General', 'Go to', 'Prompt', 'Forms'];
  const TITLES: Record<string, string> = { Forms: 'Editing' };
  type Row = { keys: string; label: string; single: boolean };

  const groups = $derived.by(() => {
    const by = new Map<string, Row[]>();
    const seen = new Set<string>();
    for (const s of listShortcuts()) {
      const keys = Array.isArray(s.keys) ? s.keys[0] : s.keys;
      const group = s.group ?? 'General';
      if (seen.has(`${group}|${keys}`)) continue;
      seen.add(`${group}|${keys}`);
      if (!by.has(group)) by.set(group, []);
      by.get(group)!.push({ keys, label: s.label!, single: isSingleKey(keys) });
    }
    if (!by.has('General')) by.set('General', []);
    by.get('General')!.push({ keys: 'escape', label: 'Close a dialog, menu or sheet', single: false });
    const rank = (g: string) => (ORDER.includes(g) ? ORDER.indexOf(g) : ORDER.length);
    return [...by].sort(([a], [b]) => rank(a) - rank(b)).map(([title, rows]) => ({ title: TITLES[title] ?? title, rows }));
  });
</script>

<Dialog bind:open={ui.shortcutsOpen} title="Keyboard shortcuts" size="md">
  {#if !a11y.singleKeys}
    <p class="notice">
      Single-key shortcuts are off, so the rows marked off don't work. Shortcuts with Ctrl, Alt or ⌘ still do.
      <a class="link" href="#/settings/accessibility" onclick={() => (ui.shortcutsOpen = false)}>Change this in Settings</a>
    </p>
  {/if}
  <div class="cols">
    {#each groups as g (g.title)}
      <section>
        <h3 class="t-label gt">{g.title}</h3>
        <dl>
          {#each g.rows as r (r.keys)}
            {@const off = r.single && !a11y.singleKeys}
            <div class="row" class:off>
              <dt>{r.label}{#if off}<span class="sr-only"> (off)</span>{/if}</dt>
              <dd>
                {#if off}<span class="offtag" aria-hidden="true">off</span>{/if}
                <Keys keys={r.keys} always />
              </dd>
            </div>
          {/each}
        </dl>
      </section>
    {/each}
  </div>
</Dialog>

<style>
  .notice {
    margin-bottom: 14px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--warning-wash);
    color: var(--warning-ink);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
  }
  .cols {
    display: grid;
    gap: 18px 28px;
  }
  @media (min-width: 560px) {
    .cols {
      grid-template-columns: 1fr 1fr;
    }
  }
  .gt {
    margin-bottom: 4px;
    color: var(--ink-3);
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 32px;
    border-bottom: 1px solid var(--line-subtle);
    font-size: calc(13.5px * var(--fs, 1));
  }
  .row.off dt {
    color: var(--ink-3);
  }
  dt {
    min-width: 0;
  }
  dd {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
  }
  .offtag {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-3);
  }
  .row.off dd :global(.keys) {
    opacity: 0.55;
  }
  @media (pointer: coarse) {
    .row dd {
      display: none;
    }
  }
</style>
