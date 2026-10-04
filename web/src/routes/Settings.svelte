<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import type { Effort, Settings } from '../../../shared/types.ts';
  import { weekCapToday, weekdayIndex } from '../../../shared/limits.ts';
  import { api } from '../lib/api.ts';
  import { ago } from '../lib/format.ts';
  import { app, pending, toast } from '../lib/store.svelte.ts';
  import { refreshUsage } from '../lib/actions.ts';
  import { route, go, guardNavigation } from '../lib/router.svelte.ts';
  import { dur, motion } from '../lib/motion.svelte.ts';
  import { clearUiPrefs, setTheme, theme, type Theme } from '../lib/prefs.svelte.ts';
  import { a11y, a11yChanged, resetA11y, type TextSize } from '../lib/a11y.svelte.ts';
  import Toggle from '../components/Toggle.svelte';
  import Segmented from '../components/Segmented.svelte';
  import HoursClock from '../components/HoursClock.svelte';
  import Icon from '../components/Icon.svelte';
  import PageHeader from '../ui/PageHeader.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import Field from '../ui/Field.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import SaveBar from '../ui/SaveBar.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import StatusDot, { type Tone } from '../ui/StatusDot.svelte';
  import CopyButton from '../ui/CopyButton.svelte';
  import Section from '../components/settings/Section.svelte';
  import SectionNav from '../components/settings/SectionNav.svelte';
  import LimitRow from '../components/settings/LimitRow.svelte';
  import WeekPlanner from '../components/settings/WeekPlanner.svelte';
  import ModelLadder from '../components/settings/ModelLadder.svelte';

  const SECTIONS = [
    { id: 'account', label: 'Account & billing' },
    { id: 'limits', label: 'Autopilot limits' },
    { id: 'schedule', label: 'Active hours' },
    { id: 'models', label: 'Models' },
    { id: 'usage-data', label: 'Usage data' },
    { id: 'notifications', label: 'Notifications' },
    { id: 'access', label: 'Access' },
    { id: 'service', label: 'Running 24/7' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'accessibility', label: 'Accessibility' },
  ] as const;
  const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
  const SIZES = [['90', '90%'], ['100', '100%'], ['112.5', '112.5%'], ['125', '125%'], ['150', '150%']] as const;
  type SizeKey = (typeof SIZES)[number][0];

  const clone = (x: Settings): Settings => structuredClone($state.snapshot(x));
  let s = $state<Settings>(clone(app.state!.settings));
  let system = $state<{
    serviceInstalled: boolean;
    service: { kind: 'systemd' | 'launchd' | 'startup'; bootSupported: boolean; description: string; installCommand: string };
    dataDir: string;
    addresses: { address: string; tailnet: boolean }[];
    port: number;
    trusted: boolean;
  } | null>(null);
  let models = $state<string[]>([]);
  let pin = $state('');
  let pinDialog = $state(false);
  let key = $state('');
  let savingKey = $state(false);
  // A number field that was cleared binds null, not '': both mean "not given".
  let calib = $state<{ window: number | string | null; week: number | string | null }>({ window: '', week: '' });
  let saving = $state(false);
  let notifPerm = $state<string>(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');

  // What /system and /models answered; a failure is shown (with Retry) where the missing data would leave a blank.
  let systemError = $state('');
  let modelsError = $state('');
  let loadingSystem = $state(false);
  let loadingModels = $state(false);
  async function loadSystem() {
    loadingSystem = true;
    try {
      system = await api.get<typeof system>('/system');
      systemError = '';
    } catch (e) {
      systemError = e instanceof Error ? e.message : 'Request failed';
    } finally {
      loadingSystem = false;
    }
  }
  async function loadModels() {
    loadingModels = true;
    try {
      models = await api.get<string[]>('/models');
      modelsError = '';
    } catch (e) {
      modelsError = e instanceof Error ? e.message : 'Request failed';
    } finally {
      loadingModels = false;
    }
  }
  onMount(() => {
    void loadSystem();
    void loadModels();
  });

  // ---- dirty tracking: the form vs the settings the server has ------------------
  const saved = $derived(app.state!.settings);
  function changes(a: unknown, b: unknown): number {
    if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b) ? 0 : 1;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const x = a as Record<string, unknown>;
      const y = b as Record<string, unknown>;
      let n = 0;
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) n += changes(x[k], y[k]);
      return n;
    }
    return a === b ? 0 : 1;
  }
  const count = $derived(changes($state.snapshot(s), $state.snapshot(saved)));
  const dirty = $derived(count > 0);

  $effect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });
  // Moving between the sections of this page isn't leaving it.
  $effect(() => guardNavigation((to) => dirty && to.parts[0] !== 'settings'));

  // Settings changed elsewhere (another device) while the form is untouched: follow them quietly.
  let base = JSON.stringify($state.snapshot(app.state!.settings));
  $effect(() => {
    const next = JSON.stringify($state.snapshot(saved));
    untrack(() => {
      if (next === base) return;
      if (JSON.stringify($state.snapshot(s)) === base) s = JSON.parse(next);
      base = next;
    });
  });

  async function save() {
    if (!(s.apiWindowUsd >= 0.1) || !(s.apiWeekUsd >= 0.1)) {
      toast('error', 'Could not save', 'The dollar budgets must be at least $0.10.');
      return;
    }
    saving = true;
    try {
      const r = await api.put<{ settings: Settings; message: string | null }>('/settings', s);
      const next = r.settings ?? clone(s);
      if (app.state) app.state.settings = next; // don't wait for the next state push
      s = clone(next);
      base = JSON.stringify(next);
      toast('info', 'Settings saved', r.message ?? '');
    } catch (e) {
      toast('error', 'Could not save', (e as Error).message);
    } finally {
      saving = false;
    }
  }
  const discard = () => (s = clone(saved));

  // ---- immediate actions (not part of the form) -----------------------------------
  const pinOk = $derived(/^\d{6,12}$/.test(pin));
  function askPin() {
    if (!pinOk) return;
    if (app.state!.pinSet) pinDialog = true;
    else void setPin();
  }
  async function setPin() {
    pinDialog = false;
    try {
      await api.post('/pin', { pin });
      pin = '';
      toast('info', 'PIN set', 'Devices on your LAN will ask for it once.');
    } catch (e) {
      toast('error', 'Could not set PIN', (e as Error).message);
    }
  }
  async function saveKey(value: string | null) {
    savingKey = true;
    try {
      await api.put('/api-key', { key: value });
      key = '';
      toast('info', value ? 'API key saved' : 'API key removed', '');
    } catch (e) {
      toast('error', 'Could not save the key', (e as Error).message);
    } finally {
      savingKey = false;
    }
  }
  const given = (v: unknown) => v !== null && v !== undefined && v !== '';
  async function calibrate() {
    try {
      await api.post('/usage/calibrate', { windowPct: given(calib.window) ? Number(calib.window) : null, weekPct: given(calib.week) ? Number(calib.week) : null });
      calib = { window: '', week: '' };
      toast('info', 'Calibrated', 'Estimates now use your numbers.');
    } catch (e) {
      toast('error', 'Could not calibrate', (e as Error).message);
    }
  }
  async function askNotify() {
    if (typeof Notification === 'undefined') return;
    notifPerm = await Notification.requestPermission();
  }
  function clearPrefs() {
    clearUiPrefs();
    toast('info', 'Cleared', 'Saved drafts and view preferences on this device were removed.');
  }
  function resetAccessibility() {
    resetA11y();
    toast('info', 'Accessibility settings reset', 'Back to the defaults on this device.');
  }

  // ---- derived display ----------------------------------------------------------
  const u = $derived(app.state!.usage);
  const current = (kind: 'window' | 'week') => (u.source === 'none' ? null : u[kind].usedPct);
  const today = $derived(weekdayIndex(new Date(app.now)));
  const todayCap = $derived(weekCapToday(s, new Date(app.now)));
  const ideaModels = $derived([...new Set([s.ideas.model, ...s.ladder.map((r) => r.model), ...models])]);
  const usageTone = $derived<Tone>(u.source === 'server' ? 'good' : u.source === 'local' ? (u.calibrated ? 'idle' : 'warning') : 'off');
  const usageText = $derived(
    u.source === 'server'
      ? `Live · updated ${ago(u.updatedAt, app.now)}`
      : u.source === 'local'
        ? u.calibrated
          ? 'Estimated · calibrated by you'
          : 'Estimated · not calibrated'
        : 'No data yet',
  );
  const keyHint = $derived(app.state!.apiKeyHint);
  const timeOk = (v: string) => /^\d{2}:\d{2}$/.test(v);

  // ---- section nav: scrollspy + deep links ----------------------------------------
  let active = $state<string>(SECTIONS.some((x) => x.id === route.parts[1]) ? route.parts[1] : SECTIONS[0].id);
  let quiet = 0; // the spy pauses while a scroll we started is under way
  let deepFrame = 0;

  function scrollToSection(id: string, smooth: boolean) {
    const el = document.getElementById(`settings-${id}`);
    if (!el) return;
    quiet = performance.now() + (smooth ? 900 : 100);
    el.scrollIntoView({ behavior: smooth && !motion.reduced ? 'smooth' : 'auto', block: 'start' });
  }
  // A click in the section index: scroll there, and put the section in the address (silently: that's what we are already showing).
  function pick(id: string) {
    active = id;
    go(`/settings/${id}`, { replace: true, silent: true });
    scrollToSection(id, true);
  }
  // A link from elsewhere (the palette's "Settings: Limits", #/settings/limits): scroll there. route.nav counts every
  // navigation, so following the very address we are on still scrolls. The spy's silent address updates don't count.
  $effect(() => {
    void route.nav;
    untrack(() => {
      const id = route.parts[1];
      if (route.parts[0] !== 'settings' || !id || !SECTIONS.some((x) => x.id === id)) return;
      active = id;
      cancelAnimationFrame(deepFrame);
      deepFrame = requestAnimationFrame(() => scrollToSection(id, false));
    });
  });
  $effect(() => () => cancelAnimationFrame(deepFrame));

  let spyFrame = 0;
  function spy() {
    spyFrame = 0;
    if (performance.now() < quiet) return;
    const first = document.getElementById(`settings-${SECTIONS[0].id}`);
    // The section's own scroll margin, plus what the page keeps clear under the sticky top bar.
    const clear = (first ? parseFloat(getComputedStyle(first).scrollMarginTop) : 24) + (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0);
    const line = clear + 24;
    let cur: string = SECTIONS[0].id;
    for (const sec of SECTIONS) {
      const el = document.getElementById(`settings-${sec.id}`);
      if (el && el.getBoundingClientRect().top <= line) cur = sec.id;
    }
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = SECTIONS[SECTIONS.length - 1].id;
    if (cur !== active) {
      active = cur;
      // Keep the address on the section in view, so a reload or a copied link returns here (no scroll: we are there).
      go(`/settings/${cur}`, { replace: true, silent: true });
    }
  }
  const onscroll = () => {
    if (!spyFrame) spyFrame = requestAnimationFrame(spy);
  };
  $effect(() => () => cancelAnimationFrame(spyFrame));
</script>

<svelte:window {onscroll} />

<div class="page settings">
  <PageHeader title="Settings" subtitle={system ? `Stored locally in ${system.dataDir}.` : 'Stored locally on this computer.'} />

  <div class="layout">
    <SectionNav items={SECTIONS} {active} onselect={pick} />

    <div class="col">
      <!-- 1 · Account & billing -->
      <Section id="account" icon="user" title="Account & billing">
        <Field label="Default prompt provider" for="default-provider">
          <select id="default-provider" class="input" bind:value={s.defaultProvider}>
            <option value="claude">Claude</option><option value="codex">Codex (ChatGPT)</option>
          </select>
        </Field>
        <div class="well">
          <h3 class="t-label">Codex · ChatGPT account</h3>
          <p class="hint">Install the current Codex CLI with <code>npm install -g @openai/codex</code>, then run <code>codex login</code> on this computer and sign in with ChatGPT. Clauto uses that login for Codex runs.</p>
          <Field label="Codex model" for="codex-model">
            <input id="codex-model" class="input" bind:value={s.codexModel} placeholder="default" spellcheck="false" />
            <p class="hint">Use “default” for the CLI default, or enter a model available to your account. The dial adjusts reasoning effort; Max uses xhigh.</p>
          </Field>
          <button type="button" class="btn btn-sm" onclick={() => refreshUsage('codex')} disabled={pending.usage}>Check Codex usage</button>
          {#if app.state?.providerErrors.codex}<p class="hint">{app.state.providerErrors.codex}</p>{/if}
        </div>
        <div class="row-between">
          <p class="note">
            {#if s.billing === 'api'}
              Runs still go through Claude Code, but bill an Anthropic API key per token instead of your plan. Plans have no say here, so the 5-hour and weekly limits become spending budgets you set.
            {:else}
              Runs use the Claude plan that <code class="t-mono">claude</code> is logged in to, within its 5-hour and weekly limits.
            {/if}
          </p>
          <Segmented options={[['subscription', 'Subscription'], ['api', 'API key']] as const} bind:value={s.billing} label="Billing" />
        </div>

        {#if s.billing === 'api'}
          <div class="stack" transition:slide={{ duration: dur(220) }}>
            <div class="zone">
              {#if system?.trusted}
                <Field
                  label="API key"
                  for="api-key"
                  hint={keyHint === 'env'
                    ? "Using ANTHROPIC_API_KEY from Clauto's environment. Enter a key to use another one."
                    : keyHint
                      ? `Saved key ending ${keyHint}. Stored only in clauto.db on this computer.`
                      : "No key yet. Create one in the Anthropic Console. It's stored only in clauto.db on this computer."}
                >
                  <form class="inline" onsubmit={(e) => { e.preventDefault(); if (key.trim()) void saveKey(key); }}>
                    <input id="api-key" class="input input-mono grow" type="password" autocomplete="off" placeholder="sk-ant-…" bind:value={key} />
                    <button class="btn btn-secondary" type="submit" disabled={!key.trim() || savingKey}>Save key</button>
                    {#if keyHint && keyHint !== 'env'}<button class="btn btn-danger" type="button" onclick={() => saveKey(null)} disabled={savingKey}>Remove</button>{/if}
                  </form>
                </Field>
              {:else}
                <p class="fl">API key</p>
                <p class="note mt-1">The key can only be changed from this computer or your tailnet.</p>
              {/if}
            </div>
            <div class="zone">
              <div class="pair">
                <Field label="Per 5-hour window" for="usd-window">
                  <div class="input-group">
                    <span class="input-adorn" aria-hidden="true">$</span>
                    <input id="usd-window" class="input tabular" type="number" inputmode="decimal" min="0.1" step="0.5" bind:value={s.apiWindowUsd} />
                  </div>
                </Field>
                <Field label="Per week" for="usd-week">
                  <div class="input-group">
                    <span class="input-adorn" aria-hidden="true">$</span>
                    <input id="usd-week" class="input tabular" type="number" inputmode="decimal" min="0.1" step="1" bind:value={s.apiWeekUsd} />
                  </div>
                </Field>
              </div>
              <p class="note mt-3">These count as 100%. Autopilot's budget and weekly cap are shares of them. Costs are Claude Code's list-price figures for each run.</p>
            </div>
          </div>
        {/if}
      </Section>

      <!-- 2 · Autopilot limits -->
      <Section id="limits" icon="sliders" title="Autopilot limits" intro="These limits apply separately to Claude and Codex. Paired cards wait until both accounts have room; a single-provider project uses only its selected account.">
        <LimitRow
          bind:value={s.windowBudgetPct}
          id="lim-window"
          label="Budget per 5-hour window"
          hint="Autopilot waits for the next window once this much is used."
          current={current('window')}
          valueText={(v) => `${v}% of each 5-hour window`}
        />
        <LimitRow
          bind:value={s.weeklyCapPct}
          id="lim-week"
          label="Weekly cap"
          hint="Reaching it stops autopilot until you change these limits."
          current={current('week')}
          valueText={(v) => `${v}% of the week`}
        />
        <div class="zone tight">
          <Toggle
            bind:checked={s.weeklyRamp}
            label="Plan the cap by day"
            hint="Choose how much of the weekly cap each day may use. What a day leaves unused carries over; once today's share is used, autopilot waits until midnight."
          />
          {#if s.weeklyRamp}
            <div transition:slide={{ duration: dur(220) }}>
              <WeekPlanner bind:days={s.weeklyDays} cap={s.weeklyCapPct} {today} {todayCap} />
            </div>
          {/if}
        </div>
        <div class="zone tight">
          <Toggle bind:checked={s.resumeOnWeeklyReset} label="Resume automatically after the weekly reset" hint="Off: a reached cap waits for you." />
        </div>
      </Section>

      <!-- 3 · Active hours -->
      <Section id="schedule" icon="clock" title="Active hours" intro="Only run autopilot during these hours, e.g. overnight.">
        <Toggle bind:checked={s.activeHours.enabled} label="Limit autopilot to these hours" />
        <div class="hours" class:off={!s.activeHours.enabled}>
          <div class="clockbox">
            <HoursClock bind:start={s.activeHours.start} bind:end={s.activeHours.end} disabled={!s.activeHours.enabled} />
            <p class="note center">Drag the handles or use the arrow keys · 15-minute steps</p>
          </div>
          <div class="times">
            <Field label="Start" for="hours-start">
              <input id="hours-start" class="input tabular" type="time" step="900" value={s.activeHours.start} disabled={!s.activeHours.enabled} oninput={(e) => timeOk(e.currentTarget.value) && (s.activeHours.start = e.currentTarget.value)} />
            </Field>
            <Field label="End" for="hours-end">
              <input id="hours-end" class="input tabular" type="time" step="900" value={s.activeHours.end} disabled={!s.activeHours.enabled} oninput={(e) => timeOk(e.currentTarget.value) && (s.activeHours.end = e.currentTarget.value)} />
            </Field>
          </div>
        </div>
      </Section>

      <!-- 4 · Models -->
      <Section id="models" icon="sparkle" title="Models" intro="The dial chooses from this list, cheapest first. Low picks from the start, Max from the end, and how big the prompt looks moves the pick within that band.">
        {#if modelsError}
          <p class="note warnline" role="status">
            <Icon name="alert" size={14} />Couldn't load the list of models ({modelsError}). You can still type any model name.
            <button type="button" class="btn btn-ghost btn-sm" onclick={loadModels} disabled={loadingModels} aria-busy={loadingModels || undefined}>Retry</button>
          </p>
        {/if}
        <ModelLadder bind:ladder={s.ladder} {models} />
        <div class="zone">
          <Field label="Note added to Low prompts" for="economy-note" hint="Appended to prompts sent in the Low region of the dial.">
            <textarea id="economy-note" class="input" rows="3" bind:value={s.economyNote}></textarea>
          </Field>
        </div>
        <div class="zone">
          <h3 class="sub">Icebox ideas</h3>
          <p class="note">Before a card starts, autopilot tops each project's Icebox up to 5 ideas of its own. These runs always use this model and effort.</p>
          <div class="stack mt">
            <Field label="Model" for="idea-model">
              <input id="idea-model" class="input input-mono" list="idea-models" bind:value={s.ideas.model} spellcheck="false" />
              <datalist id="idea-models">{#each ideaModels as m}<option value={m}></option>{/each}</datalist>
            </Field>
            <div class="field-like">
              <span class="fl">Effort</span>
              <div class="seg-wrap"><Segmented options={EFFORTS.map((e) => [e, e] as const)} bind:value={s.ideas.effort} label="Effort for Icebox ideas" size="sm" /></div>
            </div>
          </div>
        </div>
      </Section>

      <!-- 5 · Usage data -->
      <Section id="usage-data" icon="chart" title="Usage data">
        {#if u.source === 'api'}
          <p class="note">With an API key Clauto adds up what each run costs, so there's nothing to calibrate.</p>
          <p class="spend tabular">
            <strong>${u.spentUsd?.window.toFixed(2) ?? '0.00'}</strong> this 5-hour window · <strong>${u.spentUsd?.week.toFixed(2) ?? '0.00'}</strong> this week
          </p>
        {:else}
          <p class="status"><StatusDot tone={usageTone} /> <span>{usageText}</span></p>
          <p class="note">Clauto reads your real 5-hour and weekly percentages from Claude every few minutes and after every run. Until it can, it counts usage itself; enter what Claude's own usage screen shows to calibrate it.</p>
          <form class="calib" onsubmit={(e) => { e.preventDefault(); void calibrate(); }}>
            <Field label="5-hour window now" for="calib-window">
              <div class="input-group"><input id="calib-window" class="input tabular" type="number" inputmode="decimal" min="0" max="100" bind:value={calib.window} /><span class="input-adorn" aria-hidden="true">%</span></div>
            </Field>
            <Field label="Week now" for="calib-week">
              <div class="input-group"><input id="calib-week" class="input tabular" type="number" inputmode="decimal" min="0" max="100" bind:value={calib.week} /><span class="input-adorn" aria-hidden="true">%</span></div>
            </Field>
            <div class="calib-actions">
              <button class="btn btn-secondary" type="submit" disabled={!given(calib.window) && !given(calib.week)}>Calibrate</button>
              <button class="btn btn-ghost" type="button" onclick={() => refreshUsage()} disabled={pending.usage} aria-busy={pending.usage || undefined}>
                {#if pending.usage}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}Check now
              </button>
            </div>
          </form>
        {/if}
      </Section>

      <!-- 6 · Notifications -->
      <Section id="notifications" icon="bell" title="Notifications">
        <div class="toggles">
          <Toggle bind:checked={s.notifications.desktop} label="Desktop notifications" hint="Shown on this PC via notify-send, even with no window open." />
          <Toggle bind:checked={s.notifications.blocked} label="Card moved to Blocked" />
          <Toggle bind:checked={s.notifications.testing} label="Card ready in Testing" />
          <Toggle bind:checked={s.notifications.done} label="Card moved to Done" />
          <Toggle bind:checked={s.notifications.limits} label="Limits reached or reset" />
          <Toggle bind:checked={s.notifications.errors} label="Errors" />
        </div>
        <div class="zone browser">
          <div class="b-text">
            <p class="b-title">This browser</p>
            <p class="note">
              {#if notifPerm === 'granted'}Shows notifications while Clauto is in the background.
              {:else if notifPerm === 'unsupported'}This browser can't show notifications.
              {:else if notifPerm === 'denied'}Blocked. Allow notifications for this site in your browser's settings.
              {:else}Get notified here too, not only on the PC running Clauto.{/if}
            </p>
          </div>
          {#if notifPerm === 'granted'}
            <span class="tag tag-good"><Icon name="check" size={12} />On</span>
          {:else if notifPerm === 'default'}
            <button class="btn btn-secondary btn-sm" onclick={askNotify}>Also notify on this device</button>
          {/if}
        </div>
      </Section>

      <!-- 7 · Access -->
      <Section id="access" icon="lock" title="Access from other devices" intro="This computer and your Tailscale tailnet get in without a PIN. Other devices on your LAN enter the PIN once.">
        {#if systemError && !system}
          <ErrorState compact title="Couldn't load the addresses" description={systemError} onretry={loadSystem} retrying={loadingSystem} />
        {/if}
        {#if system}
          <ul class="addrs">
            <li><span class="url">http://localhost:{system.port}</span><span class="tag">this computer</span><CopyButton text="http://localhost:{system.port}" label="Copy address" /></li>
            {#each system.addresses as a}
              <li>
                <span class="url">http://{a.address}:{system.port}</span>
                <span class="tag" class:tag-good={a.tailnet}>{a.tailnet ? 'tailnet · no PIN' : 'LAN · PIN'}</span>
                <CopyButton text="http://{a.address}:{system.port}" label="Copy address" />
              </li>
            {/each}
          </ul>
        {/if}
        <div class="zone">
          {#if system?.trusted}
            <Field label="PIN" for="pin-input" hint="6–12 digits. Changing it signs out every LAN device.">
              <form class="inline" onsubmit={(e) => { e.preventDefault(); askPin(); }}>
                <!-- Masked like a password, but numeric and one-time-code shaped so browsers don't offer to save it. -->
                <input id="pin-input" class="input tabular pin" type="password" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder={app.state!.pinSet ? 'New PIN' : 'Set a PIN'} bind:value={pin} />
                <button class="btn btn-secondary" type="submit" disabled={!pinOk}>{app.state!.pinSet ? 'Change PIN' : 'Set PIN'}</button>
              </form>
            </Field>
          {:else if system}
            <p class="fl">PIN</p>
            <p class="note mt-1">The PIN can only be changed from this computer or your tailnet.</p>
          {/if}
        </div>
      </Section>

      <!-- 8 · Running 24/7 -->
      <Section id="service" icon="bolt" title="Running 24/7">
        {#if systemError && !system}
          <ErrorState compact title="Couldn't load the service status" description={systemError} onretry={loadSystem} retrying={loadingSystem} />
        {/if}
        {#if !system || system.service.bootSupported}
          <Toggle bind:checked={s.startOnBoot} label="Start on boot" hint="Starts before you log in (systemd lingering). Without it, Clauto starts when you log in." disabled={!system?.serviceInstalled} />
        {/if}
        {#if system && !system.serviceInstalled}
          <div class="zone">
            <p class="note">Install once so Clauto keeps running with no window open, and shows up in your app launcher:</p>
            <div class="cmd"><code>{system.service.installCommand}</code><CopyButton text={system.service.installCommand} label="Copy command" /></div>
          </div>
        {:else if system}
          <p class="svc"><span class="ok"><Icon name="circle-check" size={16} /></span>{system.service.description}</p>
        {/if}
      </Section>

      <!-- 9 · Appearance -->
      <Section id="appearance" icon="sun" title="Appearance" intro="This device only. Applies immediately.">
        <div class="row-between">
          <span class="b-title" id="theme-l">Theme</span>
          <Segmented options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const} value={theme.pref} label="Theme" onchange={(t: Theme) => setTheme(t)} />
        </div>
        <div class="zone row-between">
          <p class="note">Drafts, the dial, the last project and list filters are remembered in this browser.</p>
          <button class="btn btn-secondary btn-sm" onclick={clearPrefs}>Clear saved drafts &amp; UI preferences</button>
        </div>
      </Section>

      <!-- 10 · Accessibility -->
      <Section id="accessibility" icon="accessibility" title="Accessibility" intro="This device only. Applies immediately.">
        <div class="arow">
          <div class="atext">
            <span class="b-title">Motion</span>
            <p class="hint">System follows your device. Reduce stops sliding and fading; Full keeps animation even if your device asks for less.</p>
          </div>
          <Segmented options={[['system', 'System'], ['reduce', 'Reduce'], ['full', 'Full']] as const} bind:value={a11y.motion} label="Motion" />
        </div>
        <div class="arow">
          <div class="atext">
            <span class="b-title">Text size</span>
            <p class="hint">Makes the text across Clauto smaller or larger. 100% is the default.</p>
          </div>
          <Segmented options={SIZES} value={String(a11y.textSize) as SizeKey} label="Text size" onchange={(v) => (a11y.textSize = Number(v) as TextSize)} />
        </div>
        <div class="arow">
          <div class="atext">
            <span class="b-title">Contrast</span>
            <p class="hint">More makes text darker, borders and focus rings stronger, and bars solid. System follows your device.</p>
          </div>
          <Segmented options={[['system', 'System'], ['more', 'More']] as const} bind:value={a11y.contrast} label="Contrast" />
        </div>
        <div class="arow">
          <div class="atext">
            <span class="b-title">Status colors</span>
            <p class="hint">Color-blind safe shows good as blue and trouble as orange, and adds a shape to each status dot.</p>
          </div>
          <Segmented options={[['default', 'Default'], ['cvd', 'Color-blind safe']] as const} bind:value={a11y.palette} label="Status colors" />
        </div>
        <div class="arow">
          <div class="atext">
            <span class="b-title">Notification time</span>
            <p class="hint">How long a message stays on screen. Hovering or focusing it always holds it, and it can always be closed.</p>
          </div>
          <Segmented options={[['normal', 'Normal'], ['long', 'Longer'], ['sticky', 'Until closed']] as const} bind:value={a11y.notifyTime} label="Notification time" />
        </div>
        <div class="zone tight">
          <Toggle
            bind:checked={a11y.singleKeys}
            label="Single-key shortcuts"
            hint="/ for a new prompt, ? for help, [ for the sidebar, and g then a letter to go to a page. Turn off if a stray key press gets in your way (voice control, switch access). Shortcuts with Ctrl, Alt or ⌘ keep working."
          />
        </div>
        <div class="zone row-between">
          <p class="note">These settings stay on this device and aren't part of the form above.</p>
          <button type="button" class="btn btn-secondary btn-sm" onclick={resetAccessibility} disabled={!a11yChanged()}>Reset accessibility settings</button>
        </div>
      </Section>
    </div>
  </div>

  <SaveBar visible={dirty} {count} {saving} onsave={save} ondiscard={discard} />
</div>

<Dialog bind:open={pinDialog} title="Change the PIN?" description="Every device on your LAN is signed out and needs the new PIN." size="sm" sheet="never">
  <p class="note">Your tailnet and this computer are not affected.</p>
  {#snippet footer()}
    <button class="btn btn-ghost" onclick={() => (pinDialog = false)}>Cancel</button>
    <button class="btn btn-primary" onclick={setPin}>Change PIN</button>
  {/snippet}
</Dialog>

<style>
  .settings {
    --sticky-offset: calc(var(--topbar-h, 64px) + 52px);
  }
  .layout {
    min-width: 0;
  }
  .col {
    display: grid;
    gap: 16px;
    min-width: 0;
    margin-top: 8px;
  }
  @media (min-width: 1024px) {
    .settings {
      --sticky-offset: calc(var(--topbar-h, 64px) + 16px);
    }
    .layout {
      display: grid;
      grid-template-columns: 200px minmax(0, 720px);
      gap: 0 40px;
      align-items: start;
    }
    .col {
      margin-top: 0;
    }
  }

  .note {
    max-width: 64ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .note.center {
    margin-top: 8px;
    text-align: center;
    color: var(--ink-3);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
  }
  .mt {
    margin-top: 12px;
  }
  .mt-1 {
    margin-top: 4px;
  }
  .mt-3 {
    margin-top: 12px;
  }
  .stack {
    display: grid;
    gap: 16px;
  }
  .zone {
    margin-top: 16px;
    padding-top: 16px;
    border-top: 1px solid var(--line-subtle);
    min-width: 0;
  }
  .zone.tight {
    margin-top: 8px;
    padding-top: 4px;
  }
  .row-between {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
  }
  .row-between > .note {
    flex: 1 1 320px;
    min-width: 0;
  }
  /* Accessibility: a name and its one-line hint on the left, the choice on the right. */
  .arow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 12px 0;
  }
  .arow + .arow {
    border-top: 1px solid var(--line-subtle);
  }
  .arow:first-of-type {
    padding-top: 0;
  }
  .atext {
    flex: 1 1 280px;
    min-width: 0;
  }
  /* A long button label wraps in a narrow column (large text on a phone) instead of pushing the page sideways. */
  .settings :global(.btn) {
    max-width: 100%;
    padding-block: 5px;
    white-space: normal;
    text-align: center;
  }
  .warnline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-bottom: 12px;
    color: var(--warning-ink);
  }
  .inline {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .inline .grow {
    flex: 1 1 200px;
    min-width: 0;
  }
  .pin {
    width: 160px;
    max-width: 100%;
  }
  .pair {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 12px 16px;
    max-width: 420px;
  }
  .sub {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 600;
    margin-bottom: 2px;
  }
  .field-like {
    display: grid;
    gap: 6px;
    min-width: 0;
  }
  .fl {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .seg-wrap {
    max-width: 100%;
    min-width: 0;
  }
  .hours {
    display: grid;
    gap: 16px 32px;
    margin-top: 8px;
    transition: opacity var(--dur-3);
  }
  .clockbox {
    width: 220px;
    max-width: 100%;
    margin-inline: auto;
  }
  .times {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    align-content: center;
    min-width: 0;
  }
  @media (min-width: 560px) {
    .hours {
      grid-template-columns: 220px minmax(0, 1fr);
      align-items: center;
    }
    .clockbox {
      margin: 0;
    }
    .times {
      grid-template-columns: minmax(0, 180px);
    }
  }
  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    font-size: calc(14px * var(--fs, 1));
    font-weight: 550;
  }
  .spend {
    margin-top: 12px;
    font-size: calc(15px * var(--fs, 1));
    color: var(--ink-2);
  }
  .spend strong {
    color: var(--ink-1);
    font-weight: 650;
  }
  .calib {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 12px;
    margin-top: 16px;
    padding: 14px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .calib > :global(.field) {
    width: 136px;
  }
  .calib-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .toggles {
    display: grid;
  }
  .toggles > :global(* + *) {
    border-top: 1px solid var(--line-subtle);
  }
  .browser {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
  }
  .b-text {
    flex: 1 1 260px;
    min-width: 0;
  }
  .b-title {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 500;
  }
  .addrs {
    display: grid;
    margin: 4px 0 0;
    padding: 0;
    list-style: none;
  }
  .addrs li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    padding: 6px 0;
    border-top: 1px solid var(--line-subtle);
  }
  .addrs li:first-child {
    border-top: 0;
  }
  .url {
    flex: 1 1 auto;
    min-width: 0;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: calc(13px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .addrs .tag {
    flex: none;
  }
  .svc {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 8px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .ok {
    display: inline-flex;
    margin-top: 1px;
    color: var(--good-ink);
  }
  .cmd {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
    padding: 6px 6px 6px 12px;
    border-radius: var(--r-sm, 10px);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .cmd code {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: calc(13px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
</style>
