<script lang="ts">
  import Skeleton from './Skeleton.svelte';

  // The loading shape of each page, so boot never shows three identical pulsing cards.
  let { route = 'dashboard' }: { route?: 'dashboard' | 'history' | 'runs' | 'run' | 'projects' | 'project' | 'settings' | string } = $props();
  const rows = $derived(route === 'history' ? 6 : route === 'runs' ? 8 : route === 'projects' ? 3 : 5);
  const k = Math.SQRT1_2;
</script>

{#snippet track(px: number, sw: number)}
  {@const c = px / 2}
  {@const r = c - sw / 2 - 2}
  <svg width={px} height={px} viewBox="0 0 {px} {px}" fill="none" aria-hidden="true">
    <path d="M {c + r * k} {c - r * k} A {r} {r} 0 1 0 {c + r * k} {c + r * k}" stroke="var(--surface-3)" stroke-width={sw} stroke-linecap="round" />
  </svg>
{/snippet}

{#snippet listRows(n: number)}
  {#each Array(n) as _, i (i)}
    <div class="sk-row">
      <Skeleton w={28} h={28} r={999} />
      <div class="sk-lines"><Skeleton w="{60 - ((i * 13) % 25)}%" h={12} /><Skeleton w="{35 - ((i * 7) % 15)}%" h={10} /></div>
      <Skeleton w={44} h={12} />
    </div>
  {/each}
{/snippet}

<div class="rs" aria-busy="true" aria-label="Loading">
  {#if route === 'dashboard'}
    <div class="dash">
      <div class="panel now">
        <Skeleton w={120} h={11} />
        <div class="gauges">{@render track(84, 8)}{@render track(84, 8)}</div>
        <div class="lanes"><Skeleton h={8} r={999} /><Skeleton w="80%" h={8} r={999} /><Skeleton w="60%" h={8} r={999} /></div>
      </div>
      <div class="panel"><Skeleton w={90} h={11} /><Skeleton h={88} r={10} class="mt" /><div class="btnrow"><Skeleton w={96} h={36} r={10} /></div></div>
      <div class="panel">{@render listRows(5)}</div>
      <div class="panel"><Skeleton w={110} h={11} /><Skeleton h={120} r={10} class="mt" /></div>
    </div>
  {:else if route === 'project' || route === 'settings'}
    <div class="form">
      <div class="nav">{#each Array(5) as _, i (i)}<Skeleton w="{70 + ((i * 17) % 30)}%" h={12} />{/each}</div>
      <div class="col">
        {#each [0, 1] as p (p)}
          <div class="panel">
            <Skeleton w={140} h={14} />
            {#each [0, 1, 2] as f (f)}<div class="fld"><Skeleton w={120} h={11} /><Skeleton h={36} r={10} /></div>{/each}
          </div>
        {/each}
      </div>
    </div>
  {:else if route === 'run'}
    <div class="col">
      <div class="panel facts">{#each Array(4) as _, i (i)}<div><Skeleton w={60} h={10} /><Skeleton w={90} h={16} class="mt-s" /></div>{/each}</div>
      <div class="panel"><Skeleton w={100} h={12} /><Skeleton h={80} r={10} class="mt" /></div>
      <div class="panel"><Skeleton w={80} h={12} /><Skeleton h={200} r={12} class="mt" /></div>
    </div>
  {:else}
    {#if route === 'history'}<Skeleton w={80} h={11} class="mb" />{/if}
    <div class="panel panel-flush">{@render listRows(rows)}</div>
  {/if}
</div>

<style>
  .rs :global(.mt) {
    margin-top: 12px;
  }
  .rs :global(.mt-s) {
    margin-top: 6px;
  }
  .rs :global(.mb) {
    margin-bottom: 10px;
  }
  .dash {
    display: grid;
    gap: 12px;
  }
  @media (min-width: 768px) {
    .dash {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
    }
    .now {
      grid-column: 1 / -1;
    }
  }
  .gauges {
    display: flex;
    gap: 24px;
    margin: 16px 0;
  }
  .lanes {
    display: grid;
    gap: 10px;
  }
  .btnrow {
    display: flex;
    justify-content: flex-end;
    margin-top: 12px;
  }
  .sk-row {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    padding: 12px 16px;
    border-top: 1px solid var(--line-subtle);
  }
  .sk-row:first-child {
    border-top: 0;
  }
  .sk-lines {
    display: grid;
    gap: 6px;
  }
  .form {
    display: grid;
    gap: 16px;
  }
  @media (min-width: 1024px) {
    .form {
      grid-template-columns: 200px minmax(0, 1fr);
    }
  }
  .nav {
    display: none;
    gap: 14px;
    padding-top: 8px;
  }
  @media (min-width: 1024px) {
    .nav {
      display: grid;
      align-content: start;
    }
  }
  .col {
    display: grid;
    gap: 16px;
  }
  .fld {
    display: grid;
    gap: 8px;
    margin-top: 18px;
  }
  .facts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: 16px;
  }
</style>
