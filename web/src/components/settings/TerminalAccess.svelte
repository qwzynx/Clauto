<script lang="ts">
  import { onMount } from 'svelte';
  import { app, toast } from '../../lib/store.svelte.ts';
  import { go } from '../../lib/router.svelte.ts';
  import { ago } from '../../lib/format.ts';
  import { endTerminal, loadTerminal, setTerminalEnabled, term, terminalSessions } from '../../lib/terminal.svelte.ts';
  import Toggle from '../Toggle.svelte';
  import Icon from '../Icon.svelte';
  import Spinner from '../../ui/Spinner.svelte';

  // Settings → Access → Terminal: the switch for opening a shell from your other devices, and the shells running now.
  // Turning it on needs a device that could then use it (server/src/webterm/access.ts); off works from anywhere.
  let busy = $state(false);
  let ending = $state<string | null>(null);

  onMount(() => void loadTerminal());

  const o = $derived(term.overview);
  const on = $derived(o?.enabled ?? false);
  // Turning on is refused unless this device could then use it; say why instead of offering a switch that fails.
  const blocked = $derived(o && !o.access.ok && o.access.code !== 'off' ? o.access.reason : '');
  const sessions = $derived(terminalSessions());
  const name = (id: number) => app.state?.projects.find((p) => p.id === id)?.name ?? `Project ${id}`;

  async function flip(next: boolean) {
    busy = true;
    try {
      const r = await setTerminalEnabled(next);
      if (!next && r.ended) toast('info', 'Terminal turned off', `${r.ended === 1 ? 'The shell' : `${r.ended} shells`} opened from other devices ended.`);
    } catch (e) {
      toast('error', next ? "Couldn't turn the terminal on" : "Couldn't turn the terminal off", (e as Error).message);
      await loadTerminal();
    } finally {
      busy = false;
    }
  }

  async function end(id: string) {
    ending = id;
    try {
      await endTerminal(id);
    } catch (e) {
      toast('error', "Couldn't end the shell", (e as Error).message);
    } finally {
      ending = null;
    }
  }
</script>

<div class="zone">
  {#if !o}
    <p class="note loadline" role="status"><Spinner size={14} />Checking the terminal…</p>
  {:else}
    <Toggle
      checked={on}
      label="Terminal on your other devices"
      hint="Open a shell in a project's folder from your phone. Only devices signed in to this computer's Tailscale account can, never a PIN sign-in, and each new shell shows a notification here."
      disabled={busy || (!on && !!blocked)}
      onchange={flip}
    />
    {#if blocked}
      <p class="why"><Icon name={!o.access.ok && o.access.code === 'unsupported' ? 'info' : 'lock'} size={14} />{blocked}</p>
    {/if}

    {#if sessions.length}
      <ul class="shells" aria-label="Running shells">
        {#each sessions as s (s.id)}
          <li>
            <span class="ic" aria-hidden="true"><Icon name="terminal" size={16} /></span>
            <div class="what">
              <span class="pname">{name(s.projectId)}</span>
              <span class="meta">
                {s.openedBy === 'this computer' ? 'Opened on this computer' : `Opened on ${s.openedBy}`} · {ago(s.startedAt, app.now)}
                {#if s.viewers}<span class="watch">· {s.viewers} watching</span>{/if}
              </span>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" onclick={() => go(`/terminal/${s.projectId}`)}>Show</button>
            <button type="button" class="btn btn-danger btn-sm" disabled={ending === s.id} aria-label="End the shell in {name(s.projectId)}" onclick={() => end(s.id)}>
              {#if ending === s.id}<Spinner size={14} />{/if}End
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>

<style>
  .zone {
    margin-top: 16px;
    padding-top: 16px;
    border-top: 1px solid var(--line-subtle);
    min-width: 0;
  }
  .note,
  .why {
    max-width: 64ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .loadline {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .why {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin-top: 8px;
    color: var(--ink-3);
  }
  .why :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .shells {
    list-style: none;
    margin: 14px 0 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .shells li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 10px 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface-2);
    min-width: 0;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--good-wash);
    color: var(--good-ink);
    flex: none;
  }
  .what {
    flex: 1;
    min-width: 0;
    display: grid;
    line-height: 1.3;
  }
  .pname {
    font-weight: 600;
    font-size: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    font-size: 12.5px;
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
