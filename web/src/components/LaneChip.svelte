<script lang="ts">
  // A board lane as a tag with a status dot (B §2.3). null → the card is new ("new", dashed).
  let { lane }: { lane: string | null } = $props();
  const dot = $derived(
    (
      {
        icebox: 'var(--neutral)',
        backlog: 'var(--neutral)',
        'this week': 'var(--ink-3)',
        doing: 'var(--usage)',
        testing: 'var(--warning)',
        blocked: 'var(--critical)',
        done: 'var(--good)',
      } as Record<string, string>
    )[(lane ?? '').trim().toLowerCase()] ?? 'var(--neutral)',
  );
</script>

<span class="tag lane" class:new={lane === null} title={lane && lane.length > 18 ? lane : undefined}>
  <span class="dot" style="background: {dot}"></span><span class="name">{lane ?? 'new'}</span>
</span>

<style>
  .lane {
    max-width: 14em;
  }
  .new {
    background: transparent;
    border: 1px dashed var(--line-strong);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (forced-colors: active) {
    .dot {
      background: CanvasText !important;
    }
  }
</style>
