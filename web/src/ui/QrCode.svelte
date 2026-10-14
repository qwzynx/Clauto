<script lang="ts">
  import { encode } from 'uqr';

  // A QR code for `text`, drawn as one SVG path. Always dark on white, in either theme: phone cameras read that best.
  let { text, size = 168, label }: { text: string; size?: number; label: string } = $props();

  // The 4-module quiet zone scanners expect is part of the code, so the white box needs no padding.
  const qr = $derived(encode(text, { ecc: 'M', border: 4 }));
  // One square per dark module, in module units.
  const path = $derived(
    qr.data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join(''),
  );
</script>

<div class="qr" style:--qr-size="{size}px">
  <svg viewBox="0 0 {qr.size} {qr.size}" role="img" aria-label={label} shape-rendering="crispEdges">
    <path d={path} fill="#000" />
  </svg>
</div>

<style>
  .qr {
    flex: none;
    width: var(--qr-size);
    height: var(--qr-size);
    border-radius: var(--r-md);
    background: #fff;
    box-shadow: inset 0 0 0 1px var(--line-subtle);
  }
  svg {
    display: block;
    width: 100%;
    height: 100%;
  }
</style>
