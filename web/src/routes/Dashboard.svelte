<script lang="ts" module>
  // The entrance stagger runs on the first paint of the session only.
  let introduced = false;
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { PROVIDER_SHORT } from '../../../shared/types.ts';
  import { limitsFor } from '../../../shared/limits.ts';
  import { app, providers, simple } from '../lib/store.svelte.ts';
  import { clockTime } from '../lib/format.ts';
  import { newPrompt } from '../lib/commands.svelte.ts';
  import OnboardingCallout from '../components/OnboardingCallout.svelte';
  import Instruments from '../components/cockpit/Instruments.svelte';
  import AutopilotConsole from '../components/cockpit/AutopilotConsole.svelte';
  import ProjectsPanel from '../components/cockpit/ProjectsPanel.svelte';
  import TodayPanel from '../components/cockpit/TodayPanel.svelte';
  import Icon from '../components/Icon.svelte';
  import Keys from '../shell/Keys.svelte';
  import { autopilotView } from '../shell/status.svelte.ts';
  import { layout } from '../lib/media.svelte.ts';

  // The Cockpit, an instrument panel read top to bottom: a sentence on where things stand; a dial per account
  // (can I keep going, how fast am I spending); then autopilot on its own, the projects it works through, and the day.
  // Beside the sidebar it fits one screen: the lists scroll inside their panels, never the page.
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
    if (simple()) {
      // No autopilot to report on: only a card you ran yourself, running or paused.
      const project = cur && s.projects.find((p) => p.id === cur.projectId)?.name;
      if (ap?.working && cur) parts.push(['A card is running', null], [project ? ' in ' : '', null], [project ?? '', 'em'], ['. ', null]);
      else if (ap && cur) parts.push(['', null], [`"${cur.title}"`, 'warn'], [' is paused. ', null]);
    } else if (ap?.working && cur) {
      const project = s.projects.find((p) => p.id === cur.projectId)?.name;
      parts.push(['Autopilot is working', null], [project ? ' in ' : '', null], [project ?? '', 'em'], ['. ', null]);
    } else if (ap) {
      const word = ap.mode === 'off' ? 'off' : ap.headline.toLowerCase();
      parts.push(['Autopilot is ', null], [word, ap.mode === 'paused' ? 'warn' : 'em'], [ap.time ? ` (${ap.time}). ` : '. ', null]);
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
        parts.push([`${name} is `, null], [simple() ? 'at its window limit' : 'past its window budget', 'warn'], [u.window.resetsAt ? ` until ${clockTime(u.window.resetsAt)}.` : '.', null]);
      } else {
        parts.push([`${name} has `, null], [`${Math.round(limit - used)}% of its ${simple() ? 'window' : 'window budget'}`, 'em'], [' left', null]);
        if (budgetAt) parts.push(['; at this pace it runs out at ', null], [clockTime(budgetAt), 'warn'], ['.', null]);
        else if (u.window.resetsAt) parts.push(['; the window resets at ', null], [clockTime(u.window.resetsAt), 'em'], ['.', null]);
        else parts.push(['.', null]);
      }
    }
    return parts;
  });
</script>

<div class="frame">
  <div class="cockpit" class:fit={layout.sidebar}>
    <header class="head">
      <div class="hl">
        <!-- The top bar carries the greeting where there is one; beside the sidebar it sits here. -->
        {#if layout.sidebar}<div class="when">{greeting} · {date}</div>{/if}
        <h1 id="page-title" tabindex="-1">{#each brief as [t, kind], k (k)}{#if kind}<span class={kind}>{t}</span>{:else}{t}{/if}{/each}</h1>
      </div>
      <button type="button" class="btn btn-primary np" onclick={() => void newPrompt()}><Icon name="plus" size={16} />New prompt<Keys keys="/" /></button>
    </header>

    <OnboardingCallout {s} class={rise} style={i(0)} />

    <div class="cluster {rise}" style={i(1)}><Instruments {s} /></div>

    <div class="deck">
      {#if !simple()}<div class="col ap {rise}" style={i(2)}><AutopilotConsole {s} /></div>{/if}
      <div class="col pr {rise}" style={i(3)}><ProjectsPanel {s} /></div>
      <div class="col td {rise}" style={i(4)}><TodayPanel {s} /></div>
    </div>
  </div>
</div>

<style>
  /* The frame is what the layout measures: one row of panels needs about 1110px. */
  .frame {
    container-type: inline-size;
    min-width: 0;
  }
  .cockpit {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  .head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px 24px;
  }
  .hl {
    flex: 1 1 auto;
    min-width: 0;
  }
  .when {
    margin-bottom: 3px;
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  h1 {
    max-width: 60rem;
    font-size: calc(19px * var(--fs));
    line-height: calc(27px * var(--fs));
    font-weight: 500;
    letter-spacing: -0.01em;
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
  .np {
    flex: none;
  }
  .cluster {
    flex: none;
    min-width: 0;
  }
  .cluster > :global(*) {
    height: 100%;
  }
  .deck {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    gap: 16px;
    min-width: 0;
  }
  .col {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .col > :global(*) {
    flex: 1 1 auto;
  }
  .ap {
    flex: 3 1 440px;
  }
  .pr {
    flex: 2 1 300px;
  }
  .td {
    flex: 2 1 340px;
  }
  /* Two rows of panels (a narrower window): each list keeps a height of its own and scrolls inside it. */
  .pr > :global(*),
  .td > :global(*) {
    max-height: 560px;
  }
  /* Beside the sidebar, with room for one row of panels: the Cockpit is one screen tall. The cluster and the brief
     keep their height; the row takes the rest, and the terminal, the projects and the day scroll inside their panels. */
  @container (min-width: 1110px) {
    .cockpit.fit {
      min-height: calc(100dvh - 40px);
    }
    /* A window too short for that still gets panels that work: the page scrolls instead. */
    .fit .deck {
      flex: 1 1 0;
      flex-wrap: nowrap;
      min-height: 380px;
    }
    .fit .col > :global(*) {
      flex: 1 1 0;
      min-height: 0;
      max-height: none;
    }
  }
  @media (max-width: 767.98px) {
    .cockpit,
    .deck {
      gap: 12px;
    }
    h1 {
      font-size: calc(16px * var(--fs));
      line-height: calc(23px * var(--fs));
    }
    .np {
      display: none;
    }
    .pr > :global(*),
    .td > :global(*) {
      max-height: none;
    }
  }
</style>
