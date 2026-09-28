<script lang="ts">
  import { app, connect } from '../lib/store.svelte.ts';
  import Icon from '../components/Icon.svelte';

  let digits = $state(['', '', '', '', '', '']);
  let error = $state('');
  let busy = $state(false);
  let inputs: HTMLInputElement[] = [];

  async function submit() {
    const pin = digits.join('');
    if (pin.length < 4) return;
    busy = true;
    error = '';
    const res = await fetch('/api/auth/pin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) });
    busy = false;
    if (res.ok) {
      app.auth = { needed: false, pinSet: true };
      connect();
    } else {
      error = (await res.json().catch(() => ({}))).error ?? 'Wrong PIN';
      digits = ['', '', '', '', '', ''];
      inputs[0]?.focus();
    }
  }

  function onInput(i: number, e: Event) {
    const v = (e.target as HTMLInputElement).value.replace(/\D/g, '');
    if (v.length > 1) {
      // pasted a whole PIN
      v.slice(0, 6)
        .split('')
        .forEach((d, j) => (digits[j] = d));
      inputs[Math.min(5, v.length)]?.focus();
    } else {
      digits[i] = v;
      if (v && i < 5) inputs[i + 1]?.focus();
    }
    if (digits.every(Boolean)) submit();
  }

  function onKey(i: number, e: KeyboardEvent) {
    if (e.key === 'Backspace' && !digits[i] && i > 0) inputs[i - 1]?.focus();
    if (e.key === 'Enter') submit();
  }
</script>

<div class="flex min-h-dvh items-center justify-center p-4">
  <div class="card w-full max-w-sm p-7 text-center">
    <img src="/icon.svg" alt="" class="mx-auto h-11 w-11" />
    <h1 class="mt-4 text-lg font-semibold">Clauto</h1>
    {#if app.auth.pinSet}
      <p class="mt-1 text-sm text-ink-2">Enter the PIN you set on your computer.</p>
      <form
        class="mt-6 flex justify-center gap-2"
        onsubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {#each digits as d, i}
          <input
            bind:this={inputs[i]}
            value={d}
            oninput={(e) => onInput(i, e)}
            onkeydown={(e) => onKey(i, e)}
            inputmode="numeric"
            autocomplete={i === 0 ? 'one-time-code' : 'off'}
            maxlength={6}
            aria-label="PIN digit {i + 1}"
            class="input tabular h-12 w-11 p-0 text-center text-lg font-semibold"
          />
        {/each}
      </form>
      <button class="btn btn-primary mt-5 w-full" onclick={submit} disabled={busy || digits.filter(Boolean).length < 4}>
        <Icon name="lock" size={16} /> Unlock
      </button>
      <p class="mt-3 text-xs text-ink-3">4-digit PIN? Press Unlock after the 4th digit.</p>
      {#if error}<p class="mt-3 text-sm text-critical">{error}</p>{/if}
    {:else}
      <p class="mt-2 text-sm text-ink-2">No PIN is set yet. On the computer running Clauto, open Settings → Access and set one, or run:</p>
      <code class="mt-3 block rounded-lg bg-surface-2 px-3 py-2 font-mono text-sm">clauto set-pin</code>
    {/if}
  </div>
</div>
