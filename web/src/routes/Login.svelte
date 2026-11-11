<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { app, connect } from '../lib/store.svelte.ts';
  import Icon from '../components/Icon.svelte';
  import BrandMark from '../ui/BrandMark.svelte';
  import CopyButton from '../ui/CopyButton.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import PinInput from '../shell/PinInput.svelte';

  let digits = $state(['', '', '', '', '', '']);
  let error = $state('');
  let busy = $state(false);
  let shaking = $state(false);
  let pin: PinInput | undefined = $state();
  const filled = $derived(digits.filter(Boolean).length);

  function shake() {
    shaking = false;
    requestAnimationFrame(() => {
      shaking = true;
      setTimeout(() => (shaking = false), 350);
    });
  }

  async function submit() {
    const code = digits.join('');
    if (code.length < 6 || busy) return;
    busy = true;
    error = '';
    try {
      const res = await fetch('/api/auth/pin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: code }) });
      if (res.ok) {
        app.auth = { needed: false, pinSet: true };
        connect();
        return;
      }
      error = res.status === 429 ? 'Too many attempts. Wait a minute.' : ((await res.json().catch(() => ({}))).error ?? 'Wrong PIN');
    } catch {
      error = "Can't reach Clauto. Check the connection and try again.";
    } finally {
      busy = false;
    }
    digits = ['', '', '', '', '', ''];
    shake();
    // The cells are still disabled until Svelte applies busy = false; focusing one now would be ignored.
    await tick();
    pin?.focusFirst();
  }

  onMount(() => pin?.focusFirst());
</script>

<div class="backdrop" aria-hidden="true"></div>
<main class="wrap">
  <div class="panel card-login">
    <div class="mark"><BrandMark size={56} animate /></div>
    <h1 class="t-title">Clauto</h1>
    {#if app.auth.pinSet}
      <p class="lead">Enter the PIN you set on your computer.</p>
      <form
        onsubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <PinInput bind:this={pin} bind:digits invalid={!!error} disabled={busy} {shaking} onsubmit={submit} />
        <div class="msg" aria-live="polite">
          {#if error}<p class="err" role="alert">{error}</p>{/if}
        </div>
        <button class="btn btn-primary btn-lg btn-block" type="submit" disabled={busy || filled < 6} aria-busy={busy}>
          {#if busy}<Spinner size={16} />{:else}<Icon name="lock" size={16} />{/if} Unlock
        </button>
      </form>
      <p class="hint">A PIN is 6 to 12 digits. Press Unlock when you have typed it.</p>
    {:else}
      <p class="lead">No PIN is set yet. On the computer running Clauto, open Settings → Access and set one, or run:</p>
      <div class="cmd well">
        <code class="t-mono">clauto set-pin</code>
        <CopyButton text="clauto set-pin" label="Copy command" />
      </div>
    {/if}
    <p class="legal"><a href="#/privacy">Privacy policy</a> · Your data stays on the computer running Clauto</p>
  </div>
</main>

<style>
  .wrap {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100dvh;
    padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  }
  .card-login {
    width: 100%;
    max-width: 360px;
    padding: 32px 28px 24px;
    border: 1px solid var(--line);
    border-radius: var(--r-2xl);
    background: linear-gradient(180deg, var(--surface-1-top), var(--surface-1) 80px);
    box-shadow: var(--e2);
    text-align: center;
    animation: rise var(--dur-4) var(--ease-out);
  }
  .mark {
    display: flex;
    justify-content: center;
    margin-bottom: 14px;
  }
  .lead {
    margin: 6px auto 22px;
    max-width: 28ch;
    color: var(--ink-2);
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
  }
  .msg {
    min-height: 40px;
    padding: 10px 0 8px;
  }
  .err {
    color: var(--critical-ink);
    font-size: calc(13.5px * var(--fs, 1));
    font-weight: 550;
  }
  .hint {
    margin-top: 14px;
    color: var(--ink-3);
    font-size: calc(12.5px * var(--fs, 1));
  }
  .legal {
    margin-top: 18px;
    padding-top: 14px;
    border-top: 1px solid var(--line-subtle);
    color: var(--ink-3);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
  }
  .legal a {
    display: inline-block;
    border-radius: 3px;
    color: var(--ink-2);
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 2px;
  }
  .legal a:hover {
    color: var(--ink-1);
  }
  @media (pointer: coarse) {
    .legal a {
      padding-block: 12px;
      margin-block: -12px;
    }
  }
  .cmd {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 8px 8px 14px;
    text-align: left;
  }
  @media (max-width: 420px) {
    .card-login {
      padding: 28px 18px 20px;
    }
  }
</style>
