<!--
	A day's handwriting, scaled EVENLY to fit the box it is given (contain) and never cut off: the
	picture's box is the day grown to take in every stroke, even one that ran past the day's edge.
	Drawn behind a month day, as a small picture in the week view's all-day row and in the schedule.
-->
<script lang="ts">
	import type { TFile } from 'obsidian'
	import type { InkStore } from './model.svelte'

	interface Props {
		ink: InkStore
		file: TFile
		/** Accessible description; the picture is decorative when empty. */
		label?: string
	}

	let { ink, file, label = '' }: Props = $props()

	const picture = $derived(ink.get(file))
</script>

{#if picture && picture.paths.length}
	{#if label}<span class="oxc-sr-only">{label}</span>{/if}
	<svg
		class="oxc-ink"
		viewBox="{picture.x ?? 0} {picture.y ?? 0} {picture.width} {Math.max(1, picture.height)}"
		preserveAspectRatio="xMidYMid meet"
		aria-hidden="true"
	>
		{#each picture.paths as path, i (i)}
			<path d={path.d} fill={path.color} fill-opacity={path.opacity} />
		{/each}
	</svg>
{/if}

<style>
	.oxc-ink {
		display: block;
		width: 100%;
		height: 100%;
		/* Nothing is cut: the box shown already takes in strokes past the day's edge (ink/preview.ts),
		   and visible keeps a rounding sliver at the box's edge too. */
		overflow: visible;
		pointer-events: none;
	}
</style>
