<script lang="ts">
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import { dur } from '../lib/motion.svelte.ts';
  import { pct } from '../lib/format.ts';

  // A number that glides to its new value (600ms, tabular). It does not count up on first paint.
  let { value, format = (n: number) => pct(n), duration = 600 }: { value: number | null; format?: (n: number) => string; duration?: number } = $props();

  const t = new Tween(0, { duration: 0, easing: cubicOut });
  let first = true;
  $effect(() => {
    if (value === null || !Number.isFinite(value)) return;
    t.set(value, { duration: first ? 0 : dur(duration) });
    first = false;
  });
</script>

<span class="tabular">{value === null || !Number.isFinite(value) ? '–' : format(t.current)}</span>
