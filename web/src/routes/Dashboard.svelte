<script lang="ts" module>
  // The entrance stagger runs on the first paint of the session only.
  let introduced = false;
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { PROVIDER_SHORT } from '../../../shared/types.ts';
  import { limitsFor } from '../../../shared/limits.ts';
  import { app, providers } from '../lib/store.svelte.ts';
  import { clockTime } from '../lib/format.ts';
  import { newPrompt } from '../lib/commands.svelte.ts';
  import OnboardingCallout from '../components/OnboardingCallout.svelte';
  import LimitBanner from '../components/now/LimitBanner.svelte';
  import NowCard from '../components/now/NowCard.svelte';
  import UsageCard from '../components/now/UsageCard.svelte';
  import QueuePanel from '../components/now/QueuePanel.svelte';
  import ActivityPanel from '../components/ActivityPanel.svelte';
  import Icon from '../components/Icon.svelte';
  import { autopilotView } from '../shell/status.svelte.ts';
  import { layout } from '../lib/media.svelte.ts';

  // The Cockpit: a sentence on where things stand, then what autopilot is doing beside every account's gauges,
  // then what comes next beside what happened today. Graphs live on Insights.
  const s = $derived(app.state!);
  const intro = !introduced;
  onMount(() => {
    introduced = true;
  });
  const i = (n: number) => (intro ? `--i: ${n}` : undefined);
  const rise = intro ? 'rise' : '';

  const now = $derived(new Date(app.now));
  const greeting = $derived.by(() => {
    const h = now.getHours();
    return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  });
  const date = $derived(now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }));

  // The briefing, in parts so the facts that matter can be set apart: [text, emphasis] pairs.
  const brief = $derived.by(() => {
    const parts: [string, 'em' | 'warn' | null][] = [];
    const ap = autopilotView();
    const cur = s.autopilot.current && s.autopilot.current.taskId ? s.autopilot.current : null;
    if (ap?.working && cur) {
      const project = s.projects.find((p) => p.id === cur.projectId)?.name;
      parts.push(['Autopilot is on ', null], [cur.title, 'em'], [project ? ` in ${project}. ` : '. ', null]);
    } else if (ap) {
      const word = ap.mode === 'off' ? 'off' : ap.headline.toLowerCase();
      parts.push(['Autopilot is ', null], [word, 'em'], [ap.time ? ` (${ap.time}). ` : '. ', null]);
    }
    const p = providers()[0];
    if (p) {
      const u = s.providerUsage[p];
      const limit = limitsFor(s.settings, p).windowBudgetPct;
      const used = u.window.usedPct;
      const name = PROVIDER_SHORT[p];
      const budgetAt = s.forecast?.[p]?.window.budgetAt ?? null;
      if (used === null) parts.push([`${name}'s usage hasn't been read yet.`, null]);
      else if (used >= limit) {
        parts.push([`${name} is `, null], ['past its window budget', 'warn'], [u.window.resetsAt ? ` until ${clockTime(u.window.resetsAt)}.` : '.', null]);
      } else {
        parts.push([`${name} has `, null], [`${Math.round(limit - used)}% of its window budget`, 'em'], [' left', null]);
        if (budgetAt) parts.push(['; at this pace it runs out at ', null], [clockTime(budgetAt), 'warn'], ['.', null]);
        else if (u.window.resetsAt) parts.push(['; the window resets at ', null], [clockTime(u.window.resetsAt), 'em'], ['.', null]);
        else parts.push(['.', null]);
      }
    }
    return parts;
  });
</script>

<div class="cockpit">
  <header class="head">
    <div class="hl">
      <!-- The top bar carries the greeting where there is one; beside the sidebar it sits here. -->
      {#if layout.sidebar}<div class="when">{greeting} · {date}</div>{/if}
      <h1 tabindex="-1">{#each brief as [t, kind], k (k)}{#if kind}<span class={kind}>{t}</span>{:else}{t}{/if}{/each}</h1>
    </div>
    <button type="button" class="btn btn-primary" onclick={() => void newPrompt()}><Icon name="plus" size={16} />New prompt</button>
  </header>

  <OnboardingCallout {s} class={rise} style={i(0)} />
  {#each providers() as p (p)}<LimitBanner usage={s.providerUsage[p]} settings={s.settings} provider={PROVIDER_SHORT[p]} />{/each}

  <div class="crow">
    <div class="main {rise}" style={i(1)}><NowCard {s} /></div>
    <div class="side {rise}" style={i(2)}><UsageCard {s} /></div>
  </div>
  <div class="crow">
    <div class="main {rise}" style={i(3)}><QueuePanel {s} /></div>
    <div class="side {rise}" style={i(4)}><ActivityPanel {s} class="today" /></div>
  </div>
</div>

<style>
  .cockpit {
    display: flex;
    flex-direction: column;
    gap: 20px;
    min-width: 0;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 14px 24px;
  }
  .hl {
    flex: 1 1 480px;
    min-width: 0;
  }
  .when {
    margin-bottom: 6px;
    font-size: calc(13px * var(--fs));
    color: var(--ink-3);
  }
  h1 {
    max-width: 52rem;
    font-size: calc(21px * var(--fs));
    line-height: calc(30px * var(--fs));
    font-weight: 500;
    letter-spacing: -0.015em;
    color: var(--ink-2);
    outline: none;
    text-wrap: pretty;
  }
  h1 .em {
    color: var(--ink-1);
    font-weight: 600;
  }
  h1 .warn {
    color: var(--warning-ink);
    font-weight: 600;
  }
  /* Two columns that wrap: the wide one for what is happening, the narrow one for the gauges and the day.
     Panels in a row share its height, so the row's bottoms line up. */
  .crow {
    display: flex;
    flex-wrap: wrap;
    gap: 20px;
    align-items: stretch;
  }
  .main {
    flex: 999 1 560px;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .side {
    flex: 1 1 360px;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .main > :global(*),
  .side > :global(*) {
    flex: 1;
  }
  /* Today scrolls inside its panel: new events never grow the page under the pointer. */
  .side :global(.today) {
    height: calc(360px * min(var(--fs), 1.25));
    flex: none;
  }
  @media (min-width: 1024px) {
    .side :global(.today) {
      height: auto;
      flex: 1;
      min-height: calc(300px * min(var(--fs), 1.25));
    }
  }
  @media (max-width: 767.98px) {
    .cockpit,
    .crow {
      gap: 12px;
    }
    h1 {
      font-size: calc(18px * var(--fs));
      line-height: calc(27px * var(--fs));
    }
    .head .btn {
      display: none;
    }
  }
</style>
