<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
</script>

<h1 id="page-title" class="sr-only" tabindex="-1">Page not found</h1>
<EmptyState icon="brand" title="Page not found" description="That address doesn't match anything in Clauto. It may have moved, or the run or project was removed.">
  {#snippet action()}
    <a class="btn btn-primary" href="#/"><Icon name="home" size={16} /> Back to the dashboard</a>
  {/snippet}
</EmptyState>
