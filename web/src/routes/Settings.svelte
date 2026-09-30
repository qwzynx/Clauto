<script lang="ts">
  import { onMount } from 'svelte';
  import type { Effort, Rung, Settings } from '../../../shared/types.ts';
  import { EVEN_WEEK, WEEKDAYS, weekCapToday } from '../../../shared/limits.ts';
  import { api } from '../lib/api.ts';
  import { pct } from '../lib/format.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import Toggle from '../components/Toggle.svelte';
  import LimitSlider from '../components/LimitSlider.svelte';
  import HoursClock from '../components/HoursClock.svelte';
  import Icon from '../components/Icon.svelte';
  import Segmented from '../components/Segmented.svelte';

  let s = $state<Settings>(structuredClone($state.snapshot(app.state!.settings)));
  let system = $state<{
    serviceInstalled: boolean;
    service: { kind: 'systemd' | 'launchd' | 'startup'; bootSupported: boolean; description: string; installCommand: string };
    dataDir: string; addresses: { address: string; tailnet: boolean }[]; port: number; trusted: boolean } | null>(null);
  let pin = $state('');
  let key = $state('');
  let calib = $state({ window: '', week: '' });
  let saving = $state(false);
  let notifPerm = $state(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');

  let models = $state<string[]>([]);
  const ideaModels = $derived([...new Set([...s.ladder.map((r) => r.model), ...models])]);

  onMount(() => {
    api.get<typeof system>('/system').then((r) => (system = r)).catch(() => {});
    api.get<string[]>('/models').then((m) => (models = m)).catch(() => {});
  });

  const saved = $derived(JSON.stringify(app.state!.settings));
  const dirty = $derived(JSON.stringify(s) !== saved);

  async function save() {
    saving = true;
    try {
      const r = await api.put<{ settings: Settings; message: string | null }>('/settings', s);
      s = r.settings;
      toast('info', 'Settings saved', r.message ?? '');
    } catch (e) {
      toast('error', 'Could not save', (e as Error).message);
    } finally {
      saving = false;
    }
  }

  async function setPin() {
    try {
      await api.post('/pin', { pin });
      pin = '';
      toast('info', 'PIN set', 'Devices on your LAN will ask for it once.');
    } catch (e) {
      toast('error', 'Could not set PIN', (e as Error).message);
    }
  }

  async function saveKey(value: string | null) {
    try {
      await api.put('/api-key', { key: value });
      key = '';
      toast('info', value ? 'API key saved' : 'API key removed', '');
    } catch (e) {
      toast('error', 'Could not save the key', (e as Error).message);
    }
  }

  async function calibrate() {
    const c = calib;
    try {
      await api.post('/usage/calibrate', { windowPct: c.window === '' ? null : Number(c.window), weekPct: c.week === '' ? null : Number(c.week) });
      calib = { window: '', week: '' };
      toast('info', 'Calibrated', 'Estimates now use your numbers.');
    } catch (e) {
      toast('error', 'Could not calibrate', (e as Error).message);
    }
  }

  async function refresh() {
    toast('info', 'Checking usage…', 'Asking Claude for its current limits.');
    const r = await api.post<{ ok: boolean; error: string | null }>('/usage/refresh', {}).catch((e) => ({ ok: false, error: e.message }));
    if (!r.ok) toast('error', 'Usage check failed', r.error ?? '');
  }

  async function askNotify() {
    if (typeof Notification === 'undefined') return;
    notifPerm = await Notification.requestPermission();
  }

  function moveRung(i: number, d: number) {
    const l = s.ladder;
    const j = i + d;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
  }
  const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
  const u = $derived(app.state!.usage);
  const dayTotal = $derived(s.weeklyDays.reduce((a, b) => a + b, 0));
  const current = (kind: 'window' | 'week') => (u.source === 'none' ? null : u[kind].usedPct);
</script>

<div class="flex flex-wrap items-end gap-3">
  <div class="mr-auto">
    <h1 class="page-title">Settings</h1>
    <p class="mt-0.5 text-sm text-ink-2">Stored locally in {system?.dataDir ?? '~/.local/share/clauto'}.</p>
  </div>
</div>

<div class="mt-5 grid gap-4 lg:grid-cols-2">
  <section class="card p-5 lg:col-span-2">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 class="font-semibold">Claude account</h2>
        <p class="mt-1 max-w-2xl text-[13px] text-ink-3">
          {#if s.billing === 'api'}
            Runs still go through Claude Code, but bill an Anthropic API key per token instead of your plan. Plans have no say here, so the 5-hour and weekly limits below are spending budgets you set.
          {:else}
            Runs use the Claude plan that <code class="mono">claude</code> is logged in to, within its 5-hour and weekly limits.
          {/if}
        </p>
      </div>
      <Segmented options={[['subscription', 'Subscription'], ['api', 'API key']] as const} bind:value={s.billing} label="Billing" />
    </div>
    {#if s.billing === 'api'}
      <div class="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <span class="text-sm font-medium">API key</span>
          <p class="mt-0.5 text-xs text-ink-3">
            {#if app.state!.apiKeyHint === 'env'}Using ANTHROPIC_API_KEY from Clauto's environment. Enter a key to use another one.
            {:else if app.state!.apiKeyHint}Saved key ending {app.state!.apiKeyHint}. Stored only in clauto.db on this computer.
            {:else}No key yet. Create one in the Anthropic Console. It's stored only in clauto.db on this computer.{/if}
          </p>
          {#if system?.trusted}
            <div class="mt-2 flex gap-2">
              <input class="input mono h-9 min-w-0 flex-1 text-[13px]" type="password" autocomplete="off" placeholder="sk-ant-…" bind:value={key} />
              <button class="btn h-9" onclick={() => saveKey(key)} disabled={!key.trim()}>Save key</button>
              {#if app.state!.apiKeyHint && app.state!.apiKeyHint !== 'env'}<button class="btn btn-ghost h-9" onclick={() => saveKey(null)}>Remove</button>{/if}
            </div>
          {:else}
            <p class="mt-2 text-[13px] text-ink-2">The key can only be changed from this computer or your tailnet.</p>
          {/if}
        </div>
        <div class="flex flex-wrap gap-4">
          <label class="text-sm font-medium">Per 5-hour window
            <span class="mt-1.5 flex items-center gap-1.5 font-normal text-ink-3">$<input class="input tabular h-9 w-28" type="number" min="0.1" step="0.5" bind:value={s.apiWindowUsd} /></span>
          </label>
          <label class="text-sm font-medium">Per week
            <span class="mt-1.5 flex items-center gap-1.5 font-normal text-ink-3">$<input class="input tabular h-9 w-28" type="number" min="0.1" step="1" bind:value={s.apiWeekUsd} /></span>
          </label>
          <p class="w-full text-xs text-ink-3">These count as 100%. Autopilot's budget and weekly cap are shares of them. Costs are Claude Code's list-price figures for each run.</p>
        </div>
      </div>
    {/if}
  </section>

  <section class="card p-5">
    <h2 class="font-semibold">Usage limits for autopilot</h2>
    <p class="mt-1 text-[13px] text-ink-3">Autopilot runs cards while there's budget left in the current 5-hour window, and stops completely once the week reaches the cap.</p>
    <div class="mt-3 divide-y divide-line">
      <LimitSlider bind:value={s.windowBudgetPct} label="Budget per 5-hour window" hint="Autopilot waits for the next window once this much is used." current={current('window')} />
      <LimitSlider bind:value={s.weeklyCapPct} label="Weekly cap" hint="Reaching it stops autopilot until you change these limits." current={current('week')} />
      <Toggle
        bind:checked={s.weeklyRamp}
        label="Plan the cap by day"
        hint="Choose how much of the weekly cap each day may use. What a day leaves unused carries over; once today's share is used, autopilot waits until midnight."
      />
      {#if s.weeklyRamp}
        <div class="pb-2">
          {#each WEEKDAYS as day, i}
            <LimitSlider bind:value={s.weeklyDays[i]} label={day} hint="{pct((s.weeklyDays[i] * s.weeklyCapPct) / 100)} of the week" min={0} compact />
          {/each}
          <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
            <span>
              Total <span class="tabular font-medium {dayTotal === 100 ? 'text-ink' : 'text-serious'}">{dayTotal}%</span> of the cap{dayTotal < 100 ? ', so the week ends below it' : dayTotal > 100 ? ', so the cap is reached before Sunday' : ''}
              · today up to {weekCapToday(s, new Date(app.now))}% of the week
            </span>
            <button type="button" class="btn btn-ghost h-8 text-xs" onclick={() => (s.weeklyDays = [...EVEN_WEEK])}>Spread evenly</button>
          </div>
        </div>
      {/if}
      <Toggle bind:checked={s.resumeOnWeeklyReset} label="Resume automatically after the weekly reset" hint="Off: a reached cap waits for you." />
    </div>
  </section>

  <section class="card p-5">
    <h2 class="font-semibold">Icebox ideas</h2>
    <p class="mt-1 text-[13px] text-ink-3">Before a card starts, autopilot tops each project's Icebox up to 5 ideas of its own. These runs always use this model and effort.</p>
    <label class="mt-3 block">
      <span class="text-sm font-medium">Model</span>
      <input class="input mono mt-1.5 h-9" list="idea-models" bind:value={s.ideas.model} aria-label="Model for Icebox ideas" />
      <datalist id="idea-models">{#each ideaModels as m}<option value={m}></option>{/each}</datalist>
    </label>
    <div class="mt-3">
      <span class="text-sm font-medium">Effort</span>
      <div class="mt-1.5 flex flex-wrap gap-1.5">
        {#each EFFORTS as e}<button type="button" class="chip" aria-pressed={s.ideas.effort === e} onclick={() => (s.ideas.effort = e)}>{e}</button>{/each}
      </div>
    </div>
  </section>

  <section class="card p-5">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="font-semibold">Active hours</h2>
        <p class="mt-1 text-[13px] text-ink-3">Only run autopilot during these hours, e.g. overnight.</p>
      </div>
      <Toggle bind:checked={s.activeHours.enabled} label="On" />
    </div>
    <div class="mt-2">
      <HoursClock bind:start={s.activeHours.start} bind:end={s.activeHours.end} disabled={!s.activeHours.enabled} />
    </div>
  </section>

  <section class="card p-5">
    <h2 class="font-semibold">Notifications</h2>
    <div class="mt-2 divide-y divide-line">
      <Toggle bind:checked={s.notifications.desktop} label="Desktop notifications" hint="Shown on this PC via notify-send, even with no window open." />
      <Toggle bind:checked={s.notifications.blocked} label="Card moved to Blocked" />
      <Toggle bind:checked={s.notifications.testing} label="Card ready in Testing" />
      <Toggle bind:checked={s.notifications.done} label="Card moved to Done" />
      <Toggle bind:checked={s.notifications.limits} label="Limits reached or reset" />
      <Toggle bind:checked={s.notifications.errors} label="Errors" />
    </div>
    <div class="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
      <Icon name="bell" size={15} />
      {#if notifPerm === 'granted'}This browser shows notifications while Clauto is in the background.
      {:else if notifPerm === 'unsupported'}This browser can't show notifications.
      {:else}<button class="btn h-8 text-[13px]" onclick={askNotify}>Also notify on this device</button>{/if}
    </div>
  </section>

  <section class="card p-5">
    <h2 class="font-semibold">Usage data</h2>
    {#if u.source === 'api'}
      <p class="mt-1 text-[13px] text-ink-3">With an API key Clauto adds up what each run costs, so there's nothing to calibrate.</p>
      <p class="tabular mt-3 text-sm">${u.spentUsd?.window.toFixed(2)} this 5-hour window · ${u.spentUsd?.week.toFixed(2)} this week</p>
    {:else}
    <p class="mt-1 text-[13px] text-ink-3">
      Clauto reads your real 5-hour and weekly percentages from Claude every few minutes and after every run. Until it can, it counts usage itself; enter what Claude's own usage screen shows to calibrate it.
    </p>
    <div class="mt-3 rounded-xl border border-line p-3">
      <div class="flex items-center gap-2 text-sm font-medium">
        <span class="h-2 w-2 rounded-full" style="background: var(--series-1)"></span>Claude
        <span class="ml-auto text-xs font-normal text-ink-3">{u.source === 'server' ? 'live' : u.source === 'local' ? (u.calibrated ? 'calibrated' : 'not calibrated') : 'no data'}</span>
      </div>
      <div class="mt-2 flex flex-wrap items-end gap-2">
        <label class="text-xs text-ink-3">5h now %<input class="input tabular mt-1 h-8 w-20 text-sm" type="number" min="0" max="100" bind:value={calib.window} /></label>
        <label class="text-xs text-ink-3">week now %<input class="input tabular mt-1 h-8 w-20 text-sm" type="number" min="0" max="100" bind:value={calib.week} /></label>
        <button class="btn h-8 text-[13px]" onclick={calibrate} disabled={calib.window === '' && calib.week === ''}>Calibrate</button>
        <button class="btn btn-ghost h-8 text-[13px]" onclick={refresh}><Icon name="refresh" size={14} /> Check now</button>
      </div>
    </div>
    {/if}
  </section>

  <section class="card p-5 lg:col-span-2">
    <details>
      <summary class="cursor-pointer font-semibold">Models the dial chooses from</summary>
      <p class="mt-2 text-[13px] text-ink-3">Cheapest first. Low picks from the start of the list, Max from the end, and how big the prompt looks moves the pick within that band.</p>
      <div class="mt-4 max-w-xl">
        <ol class="space-y-1.5">
          {#each s.ladder as r, i}
            <li class="flex items-center gap-2">
              <span class="tabular w-5 text-xs text-ink-3">{i + 1}</span>
              <input class="input mono h-8 flex-1" bind:value={r.model} aria-label="Model" />
              <select class="input h-8 w-24 text-[13px]" bind:value={r.effort} aria-label="Effort">{#each EFFORTS as e}<option>{e}</option>{/each}</select>
              <button class="btn btn-ghost h-8 px-1.5" onclick={() => moveRung(i, -1)} aria-label="Up"><Icon name="down" size={14} class="rotate-180" /></button>
              <button class="btn btn-ghost h-8 px-1.5" onclick={() => s.ladder.splice(i, 1)} disabled={s.ladder.length <= 1} aria-label="Remove"><Icon name="close" size={14} /></button>
            </li>
          {/each}
        </ol>
        <button class="btn btn-ghost mt-2 h-8 text-[13px]" onclick={() => s.ladder.push({ ...(s.ladder.at(-1) as Rung) })}><Icon name="plus" size={14} /> Add step</button>
      </div>
      <label class="mt-5 block">
        <span class="text-sm font-medium">Note added to Low prompts</span>
        <textarea class="input mt-1.5 h-20 py-2 text-sm" bind:value={s.economyNote}></textarea>
      </label>
    </details>
  </section>

  <section class="card p-5">
    <h2 class="font-semibold">Access from your phone</h2>
    <p class="mt-1 text-[13px] text-ink-3">This computer and your Tailscale tailnet get in without a PIN. Other devices on your LAN enter the PIN once.</p>
    {#if system}
      <ul class="mt-3 space-y-1 font-mono text-[13px]">
        <li>http://localhost:{system.port}</li>
        {#each system.addresses as a}<li>http://{a.address}:{system.port} <span class="font-sans text-xs text-ink-3">{a.tailnet ? 'tailnet · no PIN' : 'LAN · PIN'}</span></li>{/each}
      </ul>
    {/if}
    {#if system?.trusted}
      <div class="mt-4 flex gap-2">
        <input class="input tabular h-9 w-40" inputmode="numeric" maxlength="12" placeholder={app.state!.pinSet ? 'New PIN' : 'Set a PIN'} bind:value={pin} />
        <button class="btn h-9" onclick={setPin} disabled={!/^\d{4,12}$/.test(pin)}>{app.state!.pinSet ? 'Change PIN' : 'Set PIN'}</button>
      </div>
      <p class="mt-1.5 text-xs text-ink-3">4–12 digits. Changing it signs out every LAN device.</p>
    {:else}
      <p class="mt-3 text-[13px] text-ink-2">The PIN can only be changed from this computer or your tailnet.</p>
    {/if}
  </section>

  <section class="card p-5">
    <h2 class="font-semibold">Running 24/7</h2>
    <div class="mt-2 divide-y divide-line">
      {#if !system || system.service.bootSupported}
        <Toggle bind:checked={s.startOnBoot} label="Start on boot" hint="Starts before you log in (systemd lingering). Without it, Clauto starts when you log in." disabled={!system?.serviceInstalled} />
      {/if}
    </div>
    {#if system && !system.serviceInstalled}
      <p class="mt-3 text-[13px] text-ink-2">Install once so Clauto keeps running with no window open, and shows up in your app launcher:</p>
      <code class="mt-2 block rounded-lg bg-surface-2 px-3 py-2 font-mono text-[13px]">{system.service.installCommand}</code>
    {:else if system}
      <p class="mt-3 flex items-center gap-2 text-[13px] text-ink-2"><span class="text-good"><Icon name="check" size={15} /></span> {system.service.description}</p>
    {/if}
  </section>
</div>

{#if dirty}
  <div class="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 backdrop-blur">
    <div class="mx-auto flex max-w-[1320px] items-center gap-3 px-4 py-3 sm:px-6">
      <span class="text-sm text-ink-2">Unsaved changes</span>
      <span class="flex-1"></span>
      <button class="btn btn-ghost" onclick={() => (s = structuredClone($state.snapshot(app.state!.settings)))}>Discard</button>
      <button class="btn btn-primary" onclick={save} disabled={saving}>Save</button>
    </div>
  </div>
{/if}
