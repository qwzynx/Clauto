<script lang="ts">
  // The app icon as a component: a C that is also a usage gauge (blue arc = used, orange dot = limit).
  let { size = 32, animate = false, label = '' }: { size?: number; animate?: boolean; label?: string } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 64 64"
  class="brand"
  class:animate
  role={label ? 'img' : undefined}
  aria-label={label || undefined}
  aria-hidden={label ? undefined : 'true'}
>
  <rect width="64" height="64" rx="15" fill="#111110" />
  <path class="track" d="M44.7 19.3A18 18 0 1 0 44.7 44.7" fill="none" stroke="#ffffff" stroke-width="6" stroke-linecap="round" pathLength="1" />
  <path class="arc" d="M44.7 19.3A18 18 0 0 0 16.4 23" fill="none" stroke="#3987e5" stroke-width="6" stroke-linecap="round" pathLength="1" />
  <circle class="dot" cx="44.7" cy="44.7" r="4.5" fill="#eb6834" />
</svg>

<style>
  .brand {
    flex-shrink: 0;
    border-radius: 23.4%;
  }
  .animate .track,
  .animate .arc {
    stroke-dasharray: 1 1;
    animation: draw var(--dur-draw) var(--ease-out) backwards;
  }
  .animate .arc {
    animation-delay: 250ms;
  }
  .animate .dot {
    transform-origin: 44.7px 44.7px;
    animation: pop var(--dur-3) var(--ease-spring) 700ms backwards;
  }
  @media (forced-colors: active) {
    .brand rect {
      fill: Canvas;
    }
  }
</style>
