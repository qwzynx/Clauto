<script lang="ts">
  // A loading block. Sizes take numbers (px) or CSS lengths.
  let { w = '100%', h = 14, r = undefined, class: cls = '' }: { w?: number | string; h?: number | string; r?: number | string; class?: string } = $props();
  const css = (v: number | string | undefined) => (typeof v === 'number' ? `${v}px` : v);
</script>

<span class="skeleton {cls}" style="width: {css(w)}; height: {css(h)};{r !== undefined ? ` border-radius: ${css(r)}` : ''}" aria-hidden="true"></span>
