<!--
	The panel a plot element is edited in, over the canvas as the chart editor is: its `oxidian-plot` text,
	its sliders and the lines that couldn't be read. Each change to the text is drawn and saved at once.

	→ KEY: this file only draws; the plot's parts are `plot-element.ts`'s and the changes `Drawing.svelte`'s.
-->
<script lang="ts">
	import PlotSliders from '../plots/PlotSliders.svelte'
	import type { DrawingPlotParts } from './plot-element'
	import { perFrame } from '../plots/per-frame'

	interface Props {
		/** The panel's heading id, for the region's name. */
		labelId: string
		/** The plot's text. */
		source: string
		parts: DrawingPlotParts
		/** The text changed. */
		onSource: (text: string) => void
		onSlider: (name: string, value: number) => void
		onReset: (name: string) => void
		onDone: () => void
		/** Keys in the panel (Escape closes it). */
		onKey: (e: KeyboardEvent) => void
	}

	let { labelId, source, parts, onSource, onSlider, onReset, onDone, onKey }: Props = $props()
	/** Typing fast: the plot is drawn (and saved) again once a frame at most, with the latest text. */
	const edit = perFrame((_: 'text', text: string) => onSource(text))
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="oxidian-drawing-chart-panel oxidian-drawing-plot-panel" role="region" aria-labelledby={labelId} onkeydown={onKey}>
	<div class="oxidian-drawing-chart-panel-head">
		<span class="oxidian-drawing-chart-panel-title" id={labelId}>Plot</span>
		<button type="button" class="mod-cta" onclick={onDone}>Done</button>
	</div>
	<textarea class="oxidian-drawing-plot-source" spellcheck="false" rows="6" aria-label="Plot lines" value={source} oninput={(e) => edit('text', e.currentTarget.value)}></textarea>
	<div class="oxidian-chart-editor-hint">One line each: y = …, x = … with y = … ($t), r = … ($θ), $x from -5 to 5, y from … to …, mark zeros, extremes, intersections.</div>
	<PlotSliders sliders={parts.sliders} onChange={onSlider} {onReset} />
	{#if parts.problems.length}
		<ul class="oxidian-chart-block-problems oxidian-plot-problems">
			{#each parts.problems as p, i (i)}
				<li><strong>Line {p.line + 1}:</strong> {p.message}</li>
			{/each}
		</ul>
	{/if}
</div>
