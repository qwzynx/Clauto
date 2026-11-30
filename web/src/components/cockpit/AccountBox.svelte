<script lang="ts">
  import type { AppState, Provider } from '../../../../shared/types.ts';
  import AccountPod from './AccountPod.svelte';

  // One account's dials as a box of their own: the pod from the usage cluster, filling the box.
  let { s, provider }: { s: AppState; provider: Provider } = $props();
</script>

<section class="acct panel panel-flush" aria-label="Usage">
  <AccountPod {s} {provider} />
</section>

<style>
  .acct {
    height: 100%;
    box-sizing: border-box;
    display: flex;
    overflow: auto;
  }
  .acct > :global(.pod) {
    flex: 1 1 auto;
    border-right: 0;
  }
</style>
