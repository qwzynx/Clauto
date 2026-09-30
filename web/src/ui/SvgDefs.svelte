<script lang="ts">
  // No props: mount once.
</script>

<!-- Shared SVG paint servers. Mount once (the shell does). 0×0 but not display:none, so the defs resolve. -->
<svg class="svgdefs" width="0" height="0" aria-hidden="true" focusable="false">
  <defs>
    <!-- estimate / uncertainty -->
    <pattern id="clauto-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="2" height="5" style="fill: var(--usage)" />
    </pattern>
    <!-- the usage arc: highlight → usage -->
    <linearGradient id="clauto-usage-grad" x1="1" y1="0" x2="0" y2="1">
      <stop offset="0%" style="stop-color: var(--usage-hi)" />
      <stop offset="100%" style="stop-color: var(--usage)" />
    </linearGradient>
  </defs>
</svg>

<style>
  .svgdefs {
    position: absolute;
    width: 0;
    height: 0;
    overflow: hidden;
    pointer-events: none;
  }
</style>
