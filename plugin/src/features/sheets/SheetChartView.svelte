<!--
	A spreadsheet's chart embedded in a note (`![[Budget#Spending]]`): the chart, drawn from the sheet's
	live values, as wide as the note with the shape it has on the sheet (or the height `|400` gives). A
	clicked point opens the sheet with its cell selected (a tapped one only shows its values); the arrow
	opens the sheet on the chart. Draws and wires only.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import Chart from '../charts/Chart.svelte'
	import Plot from '../plots/Plot.svelte'
	import { chartDefinitionOf, isSheetPlot } from './model'
	import { sheetPlotParts } from './sheet-plots'
	import { chartNamed } from './embed-target'
	import { chartData } from './floating-charts.svelte'
	import { tableCell } from './sheet-charts'
	import type { SheetSession } from './session.svelte'

	interface Props {
		session: SheetSession
		/** The embed's `#Name`. */
		subpath: string
		/** The height `![[Budget#Spending|400]]` asks for, in px. */
		height?: number
		/** A point was clicked: the sheet opens with its cell selected. */
		onCell: (sheetId: string, row: number, col: number, newTab: boolean) => void
		/** The arrow: the sheet opens on the chart. */
		onOpen: (newTab: boolean) => void
	}

	let { session, subpath, height, onCell, onOpen }: Props = $props()

	const chart = $derived(chartNamed(session.spreadsheet, subpath.replace(/^#/, '')))
	const data = $derived(chart ? chartData(session, chart) : null)
	const chartDefinition = $derived(chart ? chartDefinitionOf(chart) : null)
	/** A function plot's curves, from the sheet's live values (read again when they change). */
	const plotted = $derived.by(() => {
		void session.version
		return chart && isSheetPlot(chart) ? sheetPlotParts(session, chart) : null
	})
	let width = $state(0)
	/** As wide as the note (never wider than the chart is on the sheet's twice), with its shape kept. */
	const size = $derived.by(() => {
		if (!chart) return { width: 0, height: 0 }
		const w = Math.max(160, Math.min(width || chart.anchor.width, chart.anchor.width * 2))
		return { width: w, height: height ?? Math.max(140, Math.round((w * chart.anchor.height) / Math.max(1, chart.anchor.width))) }
	})
	/** How the last press on the chart was made: a touch only shows values (as charts in notes do); Ctrl/Cmd asks for a new tab. */
	let press = { touch: false, newTab: false }

	/** An Obsidian icon drawn into a button. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (only notes how the chart's own press was made) -->
<div
	class="oxidian-sheet-chart-embed-body"
	bind:clientWidth={width}
	onpointerdowncapture={(e) => (press = { touch: e.pointerType === 'touch', newTab: e.ctrlKey || e.metaKey })}
	onkeydowncapture={(e) => (press = { touch: false, newTab: e.ctrlKey || e.metaKey })}
>
	{#if !chart}
		<div class="oxidian-sheet-missing">This chart can’t be found in the spreadsheet.</div>
	{:else if plotted && size.width > 0}
		<Plot figure={plotted.figure} width={size.width} height={size.height} mode="interactive" />
		<div class="oxidian-sheet-inline-actions">
			<button type="button" class="clickable-icon" aria-label="Open this plot in its spreadsheet" onclick={(e) => onOpen(e.ctrlKey || e.metaKey)} {@attach icon('lucide-arrow-right')}></button>
		</div>
	{:else if data && 'error' in data}
		<div class="oxidian-sheet-missing" role="alert">{data.error}</div>
	{:else if data && chartDefinition && size.width > 0}
		<Chart
			definition={chartDefinition}
			table={data.table}
			width={size.width}
			height={size.height}
			mode="interactive"
			onPoint={(info) => {
				if (press.touch) return
				const at = tableCell(data.area, data.rows[info.row] ?? info.row, info.column)
				onCell(data.area.sheetId, at.row, at.col, press.newTab)
			}}
		/>
		<div class="oxidian-sheet-inline-actions">
			<button type="button" class="clickable-icon" aria-label="Open this chart in its spreadsheet" onclick={(e) => onOpen(e.ctrlKey || e.metaKey)} {@attach icon('lucide-arrow-right')}></button>
		</div>
	{/if}
</div>
