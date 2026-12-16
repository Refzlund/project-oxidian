<!--
	One chart floating over a sheet: the chart, in a frame placed at its anchor. Click picks it (the frame
	shows its corners), drag the frame or the chart's title and axes to move it, drag a corner to resize
	it, double-click to edit it; on the plot, the chart's own gestures (values, zoom) and dragging a bar
	or point to change its cell. Right-click for its menu. Read-only (an embed), only the chart's own
	gestures. Draws and wires only: `floating-charts.svelte.ts` holds the state and the actions.
-->
<script lang="ts">
	import { Keymap, type PaneType } from 'obsidian'
	import Chart from '../charts/Chart.svelte'
	import Plot from '../plots/Plot.svelte'
	import { chartDefinitionOf, isSheetPdfPart, isSheetPlot } from './model'
	import { pdfPartPicture } from './pdf-parts'
	import { pdfPartTarget } from '../drawings/pdf-element'
	import { chartMenu } from './menus'
	import type { FloatingCharts } from './floating-charts.svelte'
	import type { SheetChartData } from './model'
	import { uniqueId } from './attachments'

	let { charts, chart }: { charts: FloatingCharts; chart: SheetChartData } = $props()

	/** The frame around the chart, which takes presses to move it. */
	const pad = 6
	/** The chart's own interactive parts: a press there is the chart's, not a move. */
	const chartParts = '.oxidian-chart-surface, .oxidian-chart-legend-item, .oxidian-chart-reset'

	const labelId = uniqueId('chart')
	const box = $derived(charts.box(chart))
	const data = $derived(charts.data(chart))
	/** A function plot's curves, sliders and problems (a plot reads no range: `data` is unused for it). */
	const plotted = $derived(isSheetPlot(chart) ? charts.plot(chart) : null)
	const chartDefinition = $derived(chartDefinitionOf(chart))
	/** A floating PDF part's link (`pdf-parts.ts`): drawn from the PDF, opened rather than edited. */
	const pdfLink = $derived(isSheetPdfPart(chart) ? chart.definition.link : null)
	const selected = $derived(charts.selected === chart.chart)
	const readonly = $derived(charts.view.readonly)
	const highlight = $derived(charts.highlight(chart, data))
	const name = $derived(chart.name?.trim() || chart.definition.title?.trim() || (pdfLink ? 'PDF part' : 'Chart'))

	/** Edits a chart or plot; a PDF part opens its PDF there instead. */
	function editOrOpen(newTab: PaneType | boolean = false) {
		const target = pdfLink ? pdfPartTarget(pdfLink) : null
		if (pdfLink) {
			if (target) charts.session.host.openLink(target, newTab)
		} else charts.edit(chart.chart)
	}
	let frame: HTMLElement | undefined = $state()
	/** The pointer moving or resizing the chart. */
	let dragging: number | null = null

	function onPointerDown(e: PointerEvent) {
		if (readonly) return
		// The grid underneath mustn't select cells.
		e.stopPropagation()
		charts.session.commitEdit(null)
		charts.selected = chart.chart
		if (e.pointerType === 'mouse' && e.button !== 0) return
		const target = e.target as Element | null
		const corner = target?.closest('[data-corner]')?.getAttribute('data-corner') as 'nw' | 'ne' | 'sw' | 'se' | null | undefined
		if (!corner && target?.closest(chartParts)) return
		e.preventDefault()
		frame?.focus({ preventScroll: true })
		charts.beginPlacing(chart, corner ?? 'move', e.clientX, e.clientY)
		dragging = e.pointerId
		frame?.setPointerCapture(e.pointerId)
	}

	function onPointerMove(e: PointerEvent) {
		if (dragging === e.pointerId) charts.place(e.clientX, e.clientY)
	}

	function onPointerUp(e: PointerEvent) {
		if (dragging !== e.pointerId) return
		dragging = null
		charts.endPlacing()
	}

	function onPointerCancel(e: PointerEvent) {
		if (dragging !== e.pointerId) return
		dragging = null
		charts.endPlacing(true)
	}

	function onDoubleClick(e: MouseEvent) {
		if (readonly) return
		e.stopPropagation()
		if ((e.target as Element | null)?.closest('.oxidian-chart-surface.can-zoom, .oxidian-chart-legend-item, .oxidian-chart-reset')) return
		editOrOpen(Keymap.isModEvent(e))
	}

	function onContextMenu(e: MouseEvent) {
		if (readonly) return
		e.preventDefault()
		e.stopPropagation()
		charts.selected = chart.chart
		chartMenu(charts, chart.chart).showAtMouseEvent(e)
	}

	/** Keys on the picked chart: Delete removes it, Enter edits it, Escape gives the keys back to the cells. */
	function onKeyDown(e: KeyboardEvent) {
		// (Nothing here may reach the grid, which would type into a cell or move the selection.)
		e.stopPropagation()
		// (Keys the chart itself took, such as Enter on a point, are done with.)
		if (readonly || e.defaultPrevented || !frame) return
		if (e.key === 'Delete' || e.key === 'Backspace') {
			e.preventDefault()
			charts.remove(chart.chart)
			focusGrid()
		} else if (e.key === 'Enter') {
			e.preventDefault()
			editOrOpen()
		} else if (e.key === 'Escape') {
			e.preventDefault()
			charts.selected = null
			focusGrid()
		} else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
			e.preventDefault()
			const rect = frame.getBoundingClientRect()
			chartMenu(charts, chart.chart).showAtPosition({ x: rect.left + 12, y: rect.top + 12 }, frame.ownerDocument)
		}
	}

	/** Gives the keyboard back to the grid's cells. */
	function focusGrid() {
		;(frame?.closest('.oxidian-sheet-grid') as HTMLElement | null)?.focus({ preventScroll: true })
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (a picked chart takes Delete, Enter and the menu key, and drags, as in Sheets) -->
<div
	bind:this={frame}
	class={['oxidian-sheet-chart', { 'is-selected': selected && !readonly, 'is-readonly': readonly }]}
	role="group"
	aria-labelledby={labelId}
	tabindex={readonly ? undefined : 0}
	style:left={`${box.x}px`}
	style:top={`${box.y}px`}
	style:width={`${box.width}px`}
	style:height={`${box.height}px`}
	style:--oxidian-sheet-chart-pad={`${pad}px`}
	onpointerdown={onPointerDown}
	onpointermove={onPointerMove}
	onpointerup={onPointerUp}
	onpointercancel={onPointerCancel}
	ondblclick={onDoubleClick}
	oncontextmenu={onContextMenu}
	onkeydown={onKeyDown}
>
	{#if pdfLink}
		<!-- Made again when the link changes; resizing draws it again at the new size. -->
		<div class="oxidian-sheet-pdf-part" {@attach pdfPartPicture(pdfLink, charts.session.path ?? '')}></div>
	{:else if plotted}
		<Plot figure={plotted.figure} width={Math.max(40, box.width - 2 * pad)} height={Math.max(40, box.height - 2 * pad)} mode="interactive" />
	{:else if 'error' in data}
		<div class="oxidian-sheet-chart-error" role="alert">{data.error}</div>
	{:else if chartDefinition}
		<Chart
			definition={chartDefinition}
			table={data.table}
			width={Math.max(40, box.width - 2 * pad)}
			height={Math.max(40, box.height - 2 * pad)}
			mode="interactive"
			{highlight}
			onPoint={(info) => charts.pointClicked(chart, info)}
			onValueDrag={readonly ? undefined : (info, value, done) => charts.dragValue(chart, info, value, done)}
			canDrag={(info) => charts.canDrag(chart, info)}
		/>
	{/if}
	{#if selected && !readonly}
		{#each ['nw', 'ne', 'sw', 'se'] as corner (corner)}
			<div class={['oxidian-sheet-chart-corner', `is-${corner}`]} data-corner={corner} aria-hidden="true"></div>
		{/each}
	{/if}
	<span id={labelId} class="oxidian-sheet-sr-only" aria-hidden="true">Chart: {name}</span>
</div>
