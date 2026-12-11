<!--
	A `chart` element on the canvas: the shared chart component's SVG placed in the element's box, inside
	the drawing's own SVG (a group transform, not a `foreignObject`), so it is as sharp as the rest of the
	drawing at any zoom and is drawn in pictures of the drawing too.

	→ KEY: the gesture rule (see `chart-element.ts`): until the chart is ENTERED (double-clicked) it only
	  answers hover (tooltips, the highlight) and every press reaches the canvas, so a click selects it and
	  a drag moves it. Entered, it's fully interactive, and only then does it keep pointer presses and
	  clicks from reaching the canvas: the chart component doesn't stop them itself.
	→ NOTE: the data is worked out again only when the chart's definition (by identity), the place it
	  reads from or `version` change, never on a move (which keeps the same `chart` object).
-->
<script lang="ts">
	import Chart from '../charts/Chart.svelte'
	import { fontSize } from '../charts/layout'
	import { wrapText } from '../charts/scales'
	import type { DataContext } from '../charts/resolve-data'
	import { chartData, chartFit } from './chart-element'
	import type { ChartElement } from './model'

	interface Props {
		element: ChartElement
		/** Where its data is read (`DrawingSession.chartContext`); null before the host knows the note. */
		context: DataContext | null
		/** Goes up when values may have changed: the data is read again. */
		version: number
		/** Entered in the open editor: tooltips, legend and zoom, and the canvas doesn't get its presses. */
		interactive: boolean
		/** The element's turn (the drawing's `rotate(...)` about its centre), if any. */
		transform?: string
	}

	let { element, context, version, interactive, transform }: Props = $props()

	const definition = $derived(element.chart)
	/** The last data handed to the chart, and its text, so equal data keeps the same object. */
	let last: { key: string; data: ReturnType<typeof chartData> } | null = null
	const data = $derived.by(() => {
		void version
		const next = chartData(definition, context)
		// Every edit elsewhere in the drawing gives a new context; handing the chart an equal but new
		// table would lay every chart on the canvas out again on each keystroke.
		const key = JSON.stringify(next)
		if (last && last.key === key) return last.data
		last = { key, data: next }
		return next
	})
	const fit = $derived(chartFit(element.w, element.h))
	const errorLines = $derived('error' in data ? wrapText(data.error, Math.max(40, fit.width - 24), fontSize) : [])

	/** Keeps an entered chart's presses and clicks to itself (see the KEY note above). */
	const keep = (e: Event) => e.stopPropagation()
</script>

<!-- (Handlers only while entered: a picture's presses must reach the canvas.) -->
<g
	class={['oxidian-drawing-chart', { 'is-entered': interactive }]}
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
			<!-- Entered, the whole box is the chart's: a press on its blank margins mustn't reach the canvas and leave it. -->
			<rect class="oxidian-drawing-chart-backdrop" width={fit.width} height={fit.height} fill="transparent" />
		{/if}
		{#if 'table' in data}
			<!-- Not entered, it still answers hover (tooltips, the highlight) while presses select and drag it. -->
			<Chart {definition} table={data.table} width={fit.width} height={fit.height} mode={interactive ? 'interactive' : 'hover'} />
		{:else}
			<!-- The data can't be read: where the chart is, and why (the same words the editor shows). -->
			<rect class="oxidian-drawing-chart-error-box" x="0.5" y="0.5" width={Math.max(0, fit.width - 1)} height={Math.max(0, fit.height - 1)} rx="4" />
			{#each errorLines as line, i (i)}
				<text class="oxidian-drawing-chart-error" x={fit.width / 2} y={fit.height / 2 + (i - (errorLines.length - 1) / 2) * (fontSize + 4)} text-anchor="middle" dominant-baseline="central">{line}</text>
			{/each}
		{/if}
	</g>
</g>
