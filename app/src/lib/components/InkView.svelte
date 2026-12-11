<!--
	@component
	A day's handwriting, scaled evenly to fit its box (contain): never stretched, never cut.
	The viewBox is the day's recorded shape, so `preserveAspectRatio="xMidYMid meet"` IS the contain fit.
-->
<script lang="ts">
	import type { InkDay } from '@oxidian/drawing'
	import { strokeCss, strokeOutline } from '../ink/stroke'

	interface Props {
		ink: InkDay
		/** Accessible description; decorative when omitted. */
		label?: string
	}

	let { ink, label }: Props = $props()
	const paths = $derived(ink.strokes.map((s) => ({ id: s.id, d: strokeOutline(s), x: s.x, y: s.y, fill: strokeCss(s.stroke), opacity: s.opacity ?? (s.highlighter ? 0.35 : 1) })))
</script>

<svg class="ink" viewBox="0 0 {ink.day[0]} {ink.day[1]}" preserveAspectRatio="xMidYMid meet" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'}>
	{#each paths as p (p.id)}
		<path d={p.d} transform="translate({p.x} {p.y})" fill={p.fill} opacity={p.opacity} />
	{/each}
</svg>

<style>
	.ink {
		display: block;
		width: 100%;
		height: 100%;
		overflow: hidden;
		pointer-events: none;
	}
</style>
