<script lang="ts">
  import Dialog from '../ui/Dialog.svelte';
  import Keys from './Keys.svelte';
  import { ui } from '../lib/store.svelte.ts';

  // `?`: every shortcut (DESIGN §C). Single keys are ignored while typing in a field.
  const GROUPS: { title: string; rows: [string, string][] }[] = [
    {
      title: 'General',
      rows: [
        ['mod+k', 'Command palette'],
        ['/', 'Focus the prompt'],
        ['?', 'Keyboard shortcuts'],
        ['[', 'Collapse or expand the sidebar (wide screens)'],
        ['escape', 'Close a dialog, menu or sheet'],
      ],
    },
    {
      title: 'Go to',
      rows: [
        ['g d', 'Dashboard'],
        ['g h', 'Board history'],
        ['g r', 'Runs'],
        ['g p', 'Projects'],
        ['g s', 'Settings'],
      ],
    },
    {
      title: 'Prompt',
      rows: [
        ['mod+enter', 'Send'],
        ['mod+.', 'Stop the running prompt'],
        ['alt+1', 'Dial: Low'],
        ['alt+2', 'Dial: Balanced'],
        ['alt+3', 'Dial: Max'],
      ],
    },
    { title: 'Editing', rows: [['mod+s', 'Save (Settings, project)']] },
  ];
</script>

<Dialog bind:open={ui.shortcutsOpen} title="Keyboard shortcuts" size="md">
  <div class="cols">
    {#each GROUPS as g (g.title)}
      <section>
        <h3 class="t-label gt">{g.title}</h3>
        <dl>
          {#each g.rows as [keys, label] (keys)}
            <div class="row">
              <dt>{label}</dt>
              <dd><Keys {keys} /></dd>
            </div>
          {/each}
        </dl>
      </section>
    {/each}
  </div>
</Dialog>

<style>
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
    font-size: 13.5px;
  }
  dt {
    min-width: 0;
  }
  dd {
    margin: 0;
  }
  @media (pointer: coarse) {
    .row dd {
      display: none;
    }
  }
</style>
