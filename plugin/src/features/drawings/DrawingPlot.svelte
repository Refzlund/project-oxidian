<!--
	A `plot` element on the canvas: the shared plot component's SVG placed in the element's box, inside the
	drawing's own SVG (a group transform, not a `foreignObject`), so it is sharp at any zoom and drawn in
	pictures of the drawing too, as a chart element is.

	→ KEY: the gesture rule is a chart's (see `plot-element.ts`): until ENTERED it only answers hover and
	  every press reaches the canvas; entered, it keeps its presses (a tap shows a point's values).
	→ NOTE: the curves are worked out again when the text, the place it reads from, `version` or the
	  sliders change, never on a move (which keeps the same `plot` text).
-->
<script lang="ts">
	import Plot from '../plots/Plot.svelte'
	import type { DataContext } from '../charts/resolve-data'
	import { chartFit } from './chart-element'
	import { drawingPlot } from './plot-element'
	import { figureKey } from '../plots/plot-model'
	import type { PlotElement } from './model'

	interface Props {
		element: PlotElement
		/** Where its note values are read (`DrawingSession.chartContext`); null before the host knows the note. */
		context: DataContext | null
		/** Goes up when values may have changed: they are read again. */
		version: number
		/** The sliders that have moved, by variable name. */
		overrides: Readonly<Record<string, number>>
		/** Entered in the open editor: taps show values, and the canvas doesn't get its presses. */
		interactive: boolean
		/** The element's turn (the drawing's `rotate(...)` about its centre), if any. */
		transform?: string
	}

	let { element, context, version, overrides, interactive, transform }: Props = $props()

	// (By value: a move gives a new element with the same text, which mustn't work the curves out again.)
	const source = $derived(element.plot)
	/** The last parts handed to the plot, and what they were worked out from, so equal inputs keep the same figure. */
	let last: { key: string; parts: ReturnType<typeof drawingPlot> } | null = null
	const parts = $derived.by(() => {
		void version
		const next = drawingPlot(source, context, overrides)
		// Every edit elsewhere in the drawing gives a new context; when what the plot draws is as it was
		// (its lines, values and references: `figureKey`), keeping the figure spares sampling every curve
		// again on each keystroke.
		const key = figureKey(next.figure)
		if (last && last.key === key) return last.parts
		last = { key, parts: next }
		return next
	})
	const fit = $derived(chartFit(element.w, element.h))

	/** Keeps an entered plot's presses and clicks to itself. */
	const keep = (e: Event) => e.stopPropagation()
</script>

<!-- (Handlers only while entered: a picture's presses must reach the canvas.) -->
<g
	class={['oxidian-drawing-chart', 'oxidian-drawing-plot', { 'is-entered': interactive }]}
	{transform}
	data-chart-entered={interactive ? '' : undefined}
	role="presentation"
	onpointerdown={interactive ? keep : undefined}
	onpointermove={interactive ? keep : undefined}
	onpointerup={interactive ? keep : undefined}
	onclick={interactive ? keep : undefined}
	ondblclick={interactive ? keep : undefined}
>
	<g transform={`translate(${element.x} ${element.y}) scale(${fit.scale})`}>
		{#if interactive}
			<rect class="oxidian-drawing-chart-backdrop" width={fit.width} height={fit.height} fill="transparent" />
		{/if}
		<Plot figure={parts.figure} width={fit.width} height={fit.height} mode={interactive ? 'interactive' : 'hover'} />
	</g>
</g>
