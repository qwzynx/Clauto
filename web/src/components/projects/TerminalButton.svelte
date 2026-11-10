<script lang="ts">
  import { onMount } from 'svelte';
  import type { Project } from '../../../../shared/types.ts';
  import { api } from '../../lib/api.ts';
  import { toast } from '../../lib/store.svelte.ts';
  import { go } from '../../lib/router.svelte.ts';
  import { loadTerminal, sessionFor, term } from '../../lib/terminal.svelte.ts';
  import Icon from '../Icon.svelte';
  import Spinner from '../../ui/Spinner.svelte';

  // On this computer it opens a terminal window on the desktop, as it always has. Anywhere else (a phone on the
  // tailnet) it opens the in-app terminal, which runs the shell here and shows it there.
  let { project, small = true, label = 'Open terminal' }: { project: Project; small?: boolean; label?: string } = $props();
  let opening = $state(false);

  onMount(() => {
    if (!term.overview && !term.loading) void loadTerminal();
  });

  const local = $derived(term.overview?.access.local ?? false);
  const running = $derived(!!sessionFor(project.id));

  async function open() {
    if (opening) return;
    const o = term.overview ?? (await loadTerminal());
    if (!o?.access.local) {
      go(`/terminal/${project.id}`);
      return;
    }
    opening = true;
    try {
      await api.post(`/projects/${project.id}/terminal`);
    } catch (e) {
      toast('error', 'Could not open terminal', (e as Error).message);
    } finally {
      opening = false;
    }
  }
</script>

<button type="button" class="btn btn-secondary" class:btn-sm={small}
  disabled={opening || !project.dir} aria-busy={opening || undefined}
  aria-label="{running ? 'Show the running terminal' : 'Open terminal'} for {project.name}"
  title={local ? `Open a terminal in ${project.dir} on this computer` : running ? `A shell is running in ${project.dir}` : `A shell in ${project.dir}, on the computer running Clauto`}
  onclick={open}>
  {#if opening}<Spinner size={16} />{:else}<span class="ic"><Icon name="terminal" size={16} />{#if running}<span class="live" aria-hidden="true"></span>{/if}</span>{/if}
  {label}
</button>

<style>
  .ic {
    position: relative;
    display: inline-grid;
  }
  .live {
    position: absolute;
    right: -3px;
    top: -3px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 2px var(--surface-1);
  }
</style>
