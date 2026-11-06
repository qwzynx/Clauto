<script lang="ts">
  import type { Project } from '../../../../shared/types.ts';
  import { api } from '../../lib/api.ts';
  import { toast } from '../../lib/store.svelte.ts';
  import Icon from '../Icon.svelte';
  import Spinner from '../../ui/Spinner.svelte';

  let { project, small = true, label = 'Open terminal' }: { project: Project; small?: boolean; label?: string } = $props();
  let opening = $state(false);

  async function open() {
    if (opening) return;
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
  aria-label="Open terminal for {project.name}"
  title="Open a terminal in {project.dir} on the computer running Clauto" onclick={open}>
  {#if opening}<Spinner size={16} />{:else}<Icon name="terminal" size={16} />{/if}
  {label}
</button>
