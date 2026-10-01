<script lang="ts">
  import StatusDot, { type Tone } from './StatusDot.svelte';

  // Tag + dot + label for a run status or autopilot mode.
  let { status, label = '' }: { status: string; label?: string } = $props();

  const map: Record<string, { tone: Tone; cls: string; text: string }> = {
    running: { tone: 'working', cls: 'tag-usage', text: 'running' },
    done: { tone: 'good', cls: '', text: 'done' },
    error: { tone: 'critical', cls: 'tag-critical', text: 'error' },
    killed: { tone: 'off', cls: '', text: 'killed' },
    off: { tone: 'off', cls: '', text: 'off' },
    idle: { tone: 'idle', cls: '', text: 'idle' },
    waiting: { tone: 'waiting', cls: '', text: 'waiting' },
    working: { tone: 'working', cls: 'tag-usage', text: 'working' },
    pausing: { tone: 'pausing', cls: 'tag-warning', text: 'finishing up' },
    paused: { tone: 'warning', cls: 'tag-warning', text: 'paused' },
  };
  const m = $derived(map[status] ?? { tone: 'neutral' as Tone, cls: '', text: status });
</script>

<span class="tag {m.cls}"><StatusDot tone={m.tone} size="sm" />{label || m.text}</span>
