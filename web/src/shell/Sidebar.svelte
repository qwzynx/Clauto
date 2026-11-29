<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import Toggle from '../components/Toggle.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import StatusDot from '../ui/StatusDot.svelte';
  import AppMenu from './AppMenu.svelte';
  import Keys from './Keys.svelte';
  import { app, simple, ui } from '../lib/store.svelte.ts';
  import { route } from '../lib/router.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { monogram } from '../lib/monogram.ts';
  import { projectIcon } from '../lib/projectIcon.ts';
  import { pending, setDesktopWidget } from '../lib/actions.ts';
  import { PREF, persisted } from '../lib/prefs.svelte.ts';
  import { navList, activeIndex } from './nav.ts';

  // The left column on a wide window with a mouse: the Clauto menu and search, the destinations, then the projects
  // in priority order like a library of playlists (each opens its page), and the desktop widget switch at the foot.
  const s = $derived(app.state);
  const nav = $derived(navList(simple()));
  const here = $derived(activeIndex(route.parts[0], nav));
  const main = $derived(nav.filter((n) => n.id !== 'settings'));
  const settings = $derived(nav.find((n) => n.id === 'settings')!);
  const openId = $derived(route.parts[0] === 'projects' && route.parts[1] ? Number(route.parts[1]) : null);
  const workingId = $derived(s && (s.autopilot.mode === 'working' || s.autopilot.mode === 'pausing') ? (s.autopilot.current?.projectId ?? null) : null);

  const projects = $derived(
    (s?.projects ?? []).map((p) => {
      const b = s?.boards.find((x) => x.projectId === p.id);
      const week = b?.counts?.['This week'] ?? 0;
      return {
        p,
        mark: monogram(p.name),
        working: p.id === workingId,
        error: b?.error ?? null,
        // Simple mode has no autopilot to skip a project.
        off: !p.enabled && !simple(),
        meta: !p.enabled && !simple() ? 'paused' : week ? String(week) : '',
        metaTip: !p.enabled && !simple() ? 'Autopilot skips this project' : week ? `${week} in This week` : 'Nothing in This week',
      };
    }),
  );

  const widget = $derived(s?.widget);
  let widgetSync = $state(0);
  async function toggleWidget(on: boolean) {
    await setDesktopWidget(on);
    widgetSync++;
  }
  const link = $derived(app.link);

  // On the Cockpit the sidebar folds to a rail of icons, so the instruments get the width; it opens on a click and
  // stays open there from then on (until folded again). Every other page has it open.
  const cockpitWide = persisted<boolean>(PREF.cockpitSidebar, false);
  const onCockpit = $derived((route.parts[0] ?? '') === '');
  const rail = $derived(onCockpit && !cockpitWide.value);
  const tip = (t: string) => (rail ? t : '');
</script>

<aside class="side" class:rail aria-label="Sidebar">
  <div class="brand"><AppMenu compact={rail} /></div>
  <button type="button" class="search" aria-label={rail ? 'Search and commands' : undefined} use:tooltip={tip('Search · Ctrl K')} onclick={() => (ui.paletteOpen = true)}>
    <Icon name="search" size={15} /><span class="search-t">Search</span><Keys keys="mod+k" />
  </button>

  <nav class="nav" aria-label="Main">
    {#each main as item (item.id)}
      {@const on = nav.indexOf(item) === here}
      <a class="item" class:on href={item.href} aria-current={on ? 'page' : undefined} aria-label={rail ? item.label : undefined} use:tooltip={tip(item.label)}><Icon name={item.icon} size={17} /><span>{item.label}</span></a>
    {/each}
  </nav>

  <section class="projects" aria-labelledby="side-projects">
    <div class="sec-head">
      <a id="side-projects" href="#/projects" class="sec-title" use:tooltip={'All projects: order and switches'}>Projects</a>
      <a href="#/projects/new" class="add" aria-label="Add a project" use:tooltip={'Add a project'}><Icon name="plus" size={15} /></a>
    </div>
    <ul class="plist">
      {#each projects as x (x.p.id)}
        <li>
          <a
            class="pitem"
            class:on={openId === x.p.id}
            class:off={x.off}
            class:working={x.working}
            class:failed={!!x.error}
            href="#/projects/{x.p.id}"
            aria-current={openId === x.p.id ? 'page' : undefined}
            aria-label={rail ? `${x.p.name}${x.working ? (simple() ? ', a card is running here' : ', autopilot working here') : x.error ? ', board error' : x.off ? ', off' : ''}` : undefined}
            use:tooltip={tip(`${x.p.name}${x.working ? (simple() ? ' · a card is running here' : ' · autopilot working here') : x.error ? ' · board error' : x.off ? ' · off' : ''}`)}
          >
            <span class="mono" style="--c: {x.mark.color}" aria-hidden="true" use:projectIcon={x.p.id}>{x.mark.letters}</span>
            <span class="pname">{x.p.name}</span>
            {#if x.working}
              <span class="pmeta live"><Spinner size={11} label="Working" /></span>
            {:else if x.error}
              <span class="pmeta warn" use:tooltip={x.error}><Icon name="alert" size={13} /></span>
            {:else}
              <span class="pmeta tabular" use:tooltip={x.metaTip}>{x.meta}</span>
            {/if}
          </a>
        </li>
      {:else}
        <li><a class="pitem empty" href="#/projects/new" aria-label={rail ? 'Connect a project' : undefined} use:tooltip={tip('Connect a project')}><Icon name="plus" size={14} /><span class="pname">Connect a project</span></a></li>
      {/each}
    </ul>
  </section>

  <div class="foot">
    <a class="item" class:on={nav.indexOf(settings) === here} href={settings.href} aria-current={nav.indexOf(settings) === here ? 'page' : undefined} aria-label={rail ? settings.label : undefined} use:tooltip={tip(settings.label)}><Icon name="settings" size={17} /><span>{settings.label}</span></a>
    {#if onCockpit}
      <button type="button" class="item fold" aria-label={rail ? 'Open the sidebar' : 'Fold the sidebar'} aria-expanded={!rail} use:tooltip={rail ? 'Open the sidebar' : 'Fold the sidebar on the Cockpit'} onclick={() => (cockpitWide.value = rail)}>
        <Icon name="panel-left" size={17} /><span>Fold the sidebar</span>
      </button>
    {/if}
    {#if widget}
      <div class="item widget" class:failed={widget.state === 'error'} use:tooltip={widget.state === 'error' ? (widget.error ?? 'The desktop widget stopped') : "A small always-on-top bar showing how well you use each provider's week"}>
        {#if widget.state === 'installing' || widget.state === 'starting'}<Spinner size={15} />{:else}<Icon name={widget.state === 'error' ? 'alert' : 'circle'} size={17} />{/if}
        <span>Desktop widget</span>
        {#key widgetSync}<Toggle bare label="Desktop widget" checked={s?.settings.desktopWidget ?? false} disabled={pending.widget} onchange={toggleWidget} />{/key}
      </div>
    {/if}
    <div class="conn" use:tooltip={tip(link === 'live' ? 'Live' : link === 'reconnecting' ? 'Reconnecting…' : 'Offline')}><StatusDot tone={link === 'live' ? 'good' : link === 'reconnecting' ? 'warning' : 'critical'} size="sm" />{link === 'live' ? 'Live' : link === 'reconnecting' ? 'Reconnecting…' : 'Offline'}</div>
  </div>
</aside>

<style>
  .side {
    position: sticky;
    top: 0;
    display: flex;
    flex-direction: column;
    gap: 16px;
    width: 236px;
    height: calc(100dvh - var(--player-h, 0px));
    padding: 12px 12px 12px;
    box-sizing: border-box;
    overflow: hidden;
    background: var(--sidebar, var(--surface-2));
    border-right: 1px solid var(--line-subtle);
  }
  .brand {
    display: flex;
    padding: 2px 0 0;
  }
  /* ---- the rail: the same column with its words folded away ---- */
  .side {
    transition: width var(--dur-3) var(--ease-out);
  }
  .side.rail {
    width: 64px;
    padding: 12px 10px;
    align-items: stretch;
  }
  .rail .brand {
    justify-content: center;
  }
  .rail .search {
    justify-content: center;
    padding: 0;
    border-color: transparent;
    background: transparent;
  }
  .rail .search-t,
  .rail .search :global(.keys),
  .rail .item > span,
  .rail .pname,
  .rail .pmeta,
  .rail .sec-head,
  .rail .widget {
    display: none;
  }
  .rail .item {
    justify-content: center;
    padding: 0;
  }
  .rail .projects {
    margin: 0;
    padding: 6px 0 0;
    border-top: 1px solid var(--line-subtle);
  }
  .rail .plist {
    align-items: center;
    gap: 4px;
  }
  .rail .pitem {
    position: relative;
    justify-content: center;
    width: 40px;
    padding: 0;
  }
  .rail .mono {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    font-size: 10.5px;
  }
  .rail .pitem.off .mono {
    opacity: 0.5;
  }
  /* Autopilot's project, or a board that can't be read: a dot on the mark. */
  .rail .pitem.working::after,
  .rail .pitem.failed::after {
    content: '';
    position: absolute;
    top: 0;
    right: 2px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 2px var(--sidebar, var(--surface-2));
  }
  .rail .pitem.failed::after {
    background: var(--warning);
  }
  .rail .conn {
    justify-content: center;
    padding: 6px 0 0;
    font-size: 0;
  }
  .fold {
    width: 100%;
    text-align: left;
  }
  .fold:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .rail .fold :global(svg) {
    transform: scaleX(-1);
  }
  .search {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 36px;
    padding: 0 6px 0 11px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface-1);
    color: var(--ink-3);
    font-size: calc(13px * var(--fs, 1));
    text-align: left;
    transition: border-color var(--dur-2), color var(--dur-2);
  }
  .search-t {
    flex: 1;
    white-space: nowrap;
  }
  @media (hover: hover) {
    .search:hover {
      border-color: var(--line-strong);
      color: var(--ink-2);
    }
  }
  .nav,
  .foot {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 11px;
    min-height: 36px;
    padding: 0 10px;
    border-radius: var(--r-md);
    color: var(--ink-2);
    font-size: calc(14px * var(--fs, 1));
    font-weight: 500;
    transition: background-color var(--dur-2), color var(--dur-2);
  }
  .item > span {
    flex: 1;
    min-width: 0;
  }
  a.item:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .item.on {
    background: var(--surface-3);
    color: var(--ink-1);
  }
  /* A long library scrolls on its own: the destinations above and the footer below stay put. */
  .projects {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    min-height: 96px;
    overflow-y: auto;
    overscroll-behavior: contain;
    margin: 0 -4px;
    padding: 0 4px;
  }
  .sec-head {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--sidebar, var(--surface-2));
  }
  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 28px;
    padding: 0 4px 2px 10px;
  }
  .sec-title {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .sec-title:hover {
    color: var(--ink-1);
  }
  .add {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: var(--r-sm);
    color: var(--ink-3);
  }
  .add:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .plist {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .pitem {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 32px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    color: var(--ink-2);
    font-size: calc(13.5px * var(--fs, 1));
    transition: background-color var(--dur-2), color var(--dur-2);
  }
  .pitem:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .pitem.on {
    background: var(--surface-3);
    color: var(--ink-1);
  }
  .pitem.off .pname {
    color: var(--ink-3);
  }
  .pitem.empty {
    gap: 8px;
    color: var(--ink-3);
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .pname {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pmeta {
    flex: none;
    display: inline-flex;
    align-items: center;
    min-width: 14px;
    justify-content: flex-end;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .pmeta.live {
    color: var(--good-ink);
  }
  .pmeta.warn {
    color: var(--warning-ink);
  }
  .foot {
    flex: none;
    margin-top: auto;
    padding-top: 10px;
    border-top: 1px solid var(--line-subtle);
  }
  .widget.failed {
    color: var(--warning-ink);
  }
  .conn {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px 0;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  @media (pointer: coarse) {
    .item,
    .pitem {
      min-height: 44px;
    }
  }
</style>
