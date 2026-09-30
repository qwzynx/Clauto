<script lang="ts">
  import Panel from '../ui/Panel.svelte';
  import BrandMark from '../ui/BrandMark.svelte';
  import Icon from './Icon.svelte';

  // Shown above Now when there are no projects yet.
  let { class: cls = '', style = undefined }: { class?: string; style?: string } = $props();
</script>

<div class={cls} {style}>
  <Panel label="Get started">
    <div class="ob">
      <span class="mark"><BrandMark size={28} /></span>
      <div class="txt">
        <h2 class="t-section">Set up your first project</h2>
        <p>Point Clauto at a git repo and its Obsidian Kanban board. Autopilot then works through the cards in This week, inside your usage budget.</p>
      </div>
      <a href="#/projects/new" class="btn btn-primary"><Icon name="plus" size={16} /> Add project</a>
    </div>
  </Panel>
</div>

<style>
  .ob {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 16px;
    min-width: 0;
  }
  .mark {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: var(--r-lg);
    background: var(--usage-wash);
    color: var(--usage);
  }
  .txt {
    flex: 1 1 18rem;
    min-width: 0;
  }
  .txt p {
    max-width: 62ch;
    margin-top: 2px;
    font-size: 13px;
    line-height: 19px;
    color: var(--ink-2);
  }
</style>
