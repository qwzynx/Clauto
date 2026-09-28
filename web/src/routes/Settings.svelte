<script lang="ts">
  import { onMount } from 'svelte';
  import type { Effort, ProviderId, Rung, Settings } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { providerName, providerColor } from '../lib/format.ts';
  import Toggle from '../components/Toggle.svelte';
  import LimitSlider from '../components/LimitSlider.svelte';
  import HoursClock from '../components/HoursClock.svelte';
  import Icon from '../components/Icon.svelte';

  let s = $state<Settings>(structuredClone($state.snapshot(app.state!.settings)));
  let system = $state<{
    serviceInstalled: boolean;
    service: { kind: 'systemd' | 'launchd' | 'startup'; bootSupported: boolean; description: string; installCommand: string };
    dataDir: string; addresses: { address: string; tailnet: boolean }[]; port: number; trusted: boolean } | null>(null);
  let pin = $state('');
  let calib = $state<Record<ProviderId, { window: string; week: string }>>({ claude: { window: '', week: '' }, antigravity: { window: '', week: '' } });
  let saving = $state(false);
  let notifPerm = $state(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');

  onMount(() => {
    api.get<typeof system>('/system').then((r) => (system = r)).catch(() => {});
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

  async function calibrate(p: ProviderId) {
    const c = calib[p];
    try {
      await api.post('/usage/calibrate', { provider: p, windowPct: c.window === '' ? null : Number(c.window), weekPct: c.week === '' ? null : Number(c.week) });
      calib[p] = { window: '', week: '' };
      toast('info', 'Calibrated', `${providerName(p)} estimates now use your numbers.`);
    } catch (e) {
      toast('error', 'Could not calibrate', (e as Error).message);
    }
  }

  async function refresh(p: ProviderId) {
    toast('info', 'Checking usage…', 'Sending the cheapest possible prompt.');
    const r = await api.post<{ ok: boolean; error: string | null }>('/usage/refresh', { provider: p }).catch((e) => ({ ok: false, error: e.message }));
    if (!r.ok) toast('error', 'Usage check failed', r.error ?? '');
  }

  async function askNotify() {
    if (typeof Notification === 'undefined') return;
    notifPerm = await Notification.requestPermission();
  }

  function moveRung(p: ProviderId, i: number, d: number) {
    const l = s.ladders[p];
    const j = i + d;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
  }
  const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
  const markers = (kind: 'window' | 'week') => app.state!.usage.filter((u) => u.source !== 'none').map((u) => ({ provider: u.provider, used: u[kind].usedPct }));
</script>

<div class="flex flex-wrap items-end gap-3">
  <div class="mr-auto">
    <h1 class="text-xl font-semibold tracking-tight">Settings</h1>
    <p class="mt-0.5 text-sm text-ink-2">Stored locally in {system?.dataDir ?? '~/.local/share/clauto'}.</p>
  </div>
</div>

<div class="mt-5 grid gap-4 lg:grid-cols-2">
  <section class="card p-5">
    <h2 class="font-semibold">Usage limits for autopilot</h2>
    <p class="mt-1 text-[13px] text-ink-3">Autopilot runs cards while there's budget left in the current 5-hour window, and stops completely once the week reaches the cap.</p>
    <div class="mt-3 divide-y divide-line">
      <LimitSlider bind:value={s.windowBudgetPct} label="Budget per 5-hour window" hint="Autopilot waits for the next window once this much is used." markers={markers('window')} />
      <LimitSlider bind:value={s.weeklyCapPct} label="Weekly cap" hint="Reaching it stops autopilot until you change these limits." markers={markers('week')} />
      <Toggle bind:checked={s.resumeOnWeeklyReset} label="Resume automatically after the weekly reset" hint="Off: a reached cap waits for you." />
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
    <p class="mt-1 text-[13px] text-ink-3">
      Claude reports its real 5-hour and weekly percentages after every run. Antigravity doesn't, so Clauto counts usage itself. Enter what Antigravity's own usage screen shows to calibrate it.
    </p>
    <div class="mt-3 space-y-4">
      {#each app.state!.usage as u}
        <div class="rounded-xl border border-line p-3">
          <div class="flex items-center gap-2 text-sm font-medium">
            <span class="h-2 w-2 rounded-full" style="background: {providerColor(u.provider)}"></span>{providerName(u.provider)}
            <span class="ml-auto text-xs font-normal text-ink-3">{u.source === 'server' ? 'live' : u.source === 'local' ? (u.calibrated ? 'calibrated' : 'not calibrated') : 'no data'}</span>
          </div>
          <div class="mt-2 flex flex-wrap items-end gap-2">
            <label class="text-xs text-ink-3">5h now %<input class="input tabular mt-1 h-8 w-20 text-sm" type="number" min="0" max="100" bind:value={calib[u.provider].window} /></label>
            <label class="text-xs text-ink-3">week now %<input class="input tabular mt-1 h-8 w-20 text-sm" type="number" min="0" max="100" bind:value={calib[u.provider].week} /></label>
            <button class="btn h-8 text-[13px]" onclick={() => calibrate(u.provider)} disabled={calib[u.provider].window === '' && calib[u.provider].week === ''}>Calibrate</button>
            {#if u.provider === 'claude'}<button class="btn btn-ghost h-8 text-[13px]" onclick={() => refresh('claude')}><Icon name="refresh" size={14} /> Check now</button>{/if}
          </div>
        </div>
      {/each}
      <label class="block">
        <span class="text-sm font-medium">When a limit is hit and the reset time is unknown, check every</span>
        <div class="mt-2 flex items-center gap-3">
          <input type="range" min="10" max="15" bind:value={s.probeIntervalMin} class="flex-1 accent-[var(--ink)]" />
          <span class="tabular w-14 text-sm">{s.probeIntervalMin} min</span>
        </div>
      </label>
    </div>
  </section>

  <section class="card p-5 lg:col-span-2">
    <details>
      <summary class="cursor-pointer font-semibold">Models the dial chooses from</summary>
      <p class="mt-2 text-[13px] text-ink-3">Cheapest first. Low picks from the start of the list, Max from the end, and how big the prompt looks moves the pick within that band.</p>
      <div class="mt-4 grid gap-6 md:grid-cols-2">
        {#each ['claude', 'antigravity'] as const as p}
          <div>
            <div class="mb-2 flex items-center gap-2 text-sm font-medium"><span class="h-2 w-2 rounded-full" style="background: {providerColor(p)}"></span>{providerName(p)}</div>
            <ol class="space-y-1.5">
              {#each s.ladders[p] as r, i}
                <li class="flex items-center gap-2">
                  <span class="tabular w-5 text-xs text-ink-3">{i + 1}</span>
                  <input class="input mono h-8 flex-1" bind:value={r.model} aria-label="Model" />
                  <select class="input h-8 w-24 text-[13px]" bind:value={r.effort} aria-label="Effort">{#each EFFORTS as e}<option>{e}</option>{/each}</select>
                  <button class="btn btn-ghost h-8 px-1.5" onclick={() => moveRung(p, i, -1)} aria-label="Up"><Icon name="down" size={14} class="rotate-180" /></button>
                  <button class="btn btn-ghost h-8 px-1.5" onclick={() => s.ladders[p].splice(i, 1)} disabled={s.ladders[p].length <= 1} aria-label="Remove"><Icon name="close" size={14} /></button>
                </li>
              {/each}
            </ol>
            <button class="btn btn-ghost mt-2 h-8 text-[13px]" onclick={() => s.ladders[p].push({ ...(s.ladders[p].at(-1) as Rung) })}><Icon name="plus" size={14} /> Add step</button>
          </div>
        {/each}
      </div>
      <label class="mt-5 block">
        <span class="text-sm font-medium">Note added to Low prompts</span>
        <textarea class="input mt-1.5 h-20 py-2 text-sm" bind:value={s.economyNote}></textarea>
      </label>
      <label class="mt-4 block">
        <span class="text-sm font-medium">Default provider for prompts without a project</span>
        <select class="input mt-1.5 h-9 w-56 text-sm" bind:value={s.defaultProvider}><option value="claude">Claude</option><option value="antigravity">Antigravity</option></select>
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
