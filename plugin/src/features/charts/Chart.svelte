<!--
	The one chart component: draws any chart definition as an SVG of `width` × `height`, in the theme's
	colours, either interactive or as a plain picture. The root is an `<svg>` with nothing HTML inside, so a
	drawing can place it within its own SVG.

	→ KEY: this file only draws. Reading data is `series.ts`, placing things `layout.ts`, the gestures'
	  rules `interaction.ts`, and the passing state `chart-view.svelte.ts`.
	→ NOTE: the root is a `figure`, not an `img`: an `img`'s children are hidden from screen readers, and
	  the hidden data table and the keyboard surface live inside it.
-->
<script lang="ts">
	import { strokeCss } from '../../shared/colors'
	import type { ChartDefinition, ChartTable } from './definition'
	import { ChartView } from './chart-view.svelte'
	import { highlightedPoints, placeTooltip, pointInfo, pointKey, tooltipContent, tooltipLine, tooltipSize, tooltipSwatch, type PointInfo } from './interaction'
	import { fontSize, isZoomable, layoutChart, legendRow, pad, type ChartLayout, type LegendItem, type TextMark } from './layout'
	import { textWidth, wrapText } from './scales'
	import { chartName, dataTable, describeChart, resolveChart } from './series'
	import { draggedValue, grabValue, type ValueGrab } from './value-drag'

	interface Props {
		/** The chart as written down. */
		definition: ChartDefinition
		/** Its data, already resolved from `definition.data` by the place holding the chart. */
		table: ChartTable
		/** The box, in px. */
		width: number
		height: number
		/**
		 * `interactive`: tooltips, legend toggles, zoom and keyboard. `hover`: tooltips and the highlight while
		 * the pointer is over it, and nothing else: no presses, clicks or focus, so whatever holds the chart
		 * (a drawing, where a press selects and drags it) gets them. `picture`: a plain SVG with no listeners.
		 */
		mode: 'interactive' | 'hover' | 'picture'
		/** A point was clicked (or chosen with Enter): the table cell behind it, so a sheet can select it. */
		onPoint?: (info: PointInfo) => void
		/** Table cells to emphasise (cells selected in a sheet); their points stand out and the rest fade. */
		highlight?: { row: number; column: number }[]
		/**
		 * Opt-in (a sheet's charts): a bar's end or a line's point can be dragged to a new value. Called as it
		 * moves (`done` false, to preview) and once more when it's let go (`done` true, to keep).
		 */
		onValueDrag?: (info: PointInfo, value: number, done: boolean) => void
		/** Which points may be dragged (a cell holding a plain number); absent: all of them. */
		canDrag?: (info: PointInfo) => boolean
	}

	let { definition, table, width, height, mode, onPoint, highlight, onValueDrag, canDrag }: Props = $props()

	const uid = $props.id()
	const interactive = $derived(mode === 'interactive')
	/** Tooltips and the highlight follow the pointer (interactive, or hover only). */
	const hoverable = $derived(mode !== 'picture')
	const result = $derived(resolveChart(definition, table))
	const chart = $derived(result.kind === 'chart' ? result : null)
	// (The state reads the layout lazily, so declaring it first is fine.)
	const view: ChartView = new ChartView(() => (chart && layout ? { chart, layout } : null))
	const hidden: ReadonlySet<number> = $derived(chart ? view.hiddenFor(chart.type) : new Set<number>())
	const layout: ChartLayout | null = $derived(chart ? layoutChart(chart, { width, height, hidden, zoom: interactive ? view.zoomFor(chart.type) : null }) : null)

	const name = $derived(chartName(definition))
	const description = $derived(chart ? describeChart(chart) : result.kind === 'error' ? `The chart can't be drawn: ${result.message}` : '')
	const dataCells = $derived(chart ? dataTable(chart) : null)
	const errorLines = $derived(result.kind === 'error' ? wrapText(result.message, Math.max(40, width - 4 * pad), fontSize) : [])

	// (Cells that stand for no point, such as a header, pick out nothing rather than fading everything.)
	const highlighted = $derived.by(() => {
		const keys = chart && highlight?.length ? highlightedPoints(chart, highlight) : null
		return keys?.size ? keys : null
	})
	/** Whether a mark fades because other cells are selected. */
	const faded = (series: number, index: number) => !!highlighted && !highlighted.has(pointKey(series, index))
	/** Whether a mark stands out because its cell is selected. */
	const marked = (series: number, index: number) => !!highlighted?.has(pointKey(series, index))

	const shown = $derived(hoverable && chart && layout ? view.shown : null)
	const tip = $derived.by(() => {
		if (!shown || !chart || !layout) return null
		const content = tooltipContent(chart, layout, shown, hidden)
		if (content.rows.length === 0) return null
		const size = tooltipSize(content)
		return { content, size, at: placeTooltip(shown.anchor, size, { width, height }) }
	})
	const zoomed = $derived(!!chart && interactive && view.zoomFor(chart.type) !== null)
	const resetBox = $derived(layout ? { x: layout.plot.x + layout.plot.width - 52, y: layout.plot.y + 4, width: 48, height: legendRow + 2 } : null)

	/** A pointer event's position in the chart's own pixels, wherever the chart sits (scaled in a drawing too). */
	function local(e: MouseEvent): { x: number; y: number } {
		const svg = (e.currentTarget as SVGElement).ownerSVGElement
		const matrix = svg?.getScreenCTM()
		if (!svg || !matrix) return { x: e.offsetX, y: e.offsetY }
		const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
		return { x: p.x, y: p.y }
	}

	/** A value being dragged (`onValueDrag`): the pointer, the mark and the cell behind it. */
	let dragging: { pointerId: number; grab: ValueGrab; info: PointInfo } | null = $state.raw(null)
	/** The pointer is over a mark that can be dragged: the cursor says so. */
	let canGrab = $state(false)

	/** The draggable mark under a point, with the cell behind it, or null. */
	function grabAt(x: number, y: number): { grab: ValueGrab; info: PointInfo } | null {
		if (!onValueDrag || !chart || !layout) return null
		const grab = grabValue(layout, chart, x, y)
		if (!grab) return null
		const info = pointInfo(chart, grab)
		return canDrag && !canDrag(info) ? null : { grab, info }
	}

	function onPointerDown(e: PointerEvent) {
		if (e.pointerType === 'mouse' && e.button !== 0) return
		const { x, y } = local(e)
		const grabbed = grabAt(x, y)
		if (grabbed) {
			dragging = { pointerId: e.pointerId, ...grabbed }
			;(e.currentTarget as Element).setPointerCapture(e.pointerId)
			return
		}
		if (view.down(e.pointerId, x, y, e.pointerType)) (e.currentTarget as Element).setPointerCapture(e.pointerId)
	}

	function onPointerMove(e: PointerEvent) {
		const { x, y } = local(e)
		if (dragging?.pointerId === e.pointerId) {
			onValueDrag?.(dragging.info, draggedValue(dragging.grab, x, y), false)
			return
		}
		if (onValueDrag && e.pointerType === 'mouse') canGrab = !!grabAt(x, y)
		view.move(e.pointerId, x, y, e.pointerType)
	}

	function onPointerUp(e: PointerEvent) {
		const { x, y } = local(e)
		if (dragging?.pointerId === e.pointerId) {
			const { grab, info } = dragging
			dragging = null
			onValueDrag?.(info, draggedValue(grab, x, y), true)
			return
		}
		const clicked = view.up(e.pointerId, x, y)
		if (clicked && chart) onPoint?.(pointInfo(chart, clicked))
	}

	/** A pointer taken away mid-drag: the value goes back (the holder drops its preview). */
	function onPointerCancel(e: PointerEvent) {
		if (dragging?.pointerId === e.pointerId) {
			const { info } = dragging
			dragging = null
			onValueDrag?.(info, Number.NaN, true)
			return
		}
		view.cancel(e.pointerId)
	}

	function onKeyDown(e: KeyboardEvent) {
		const outcome = view.key(e.key)
		if (!outcome.handled) return
		e.preventDefault()
		e.stopPropagation()
		if (outcome.activate && chart) onPoint?.(pointInfo(chart, outcome.activate))
	}

	/** Enter or Space toggles a legend entry; with Shift, shows only it. */
	function onLegendKey(e: KeyboardEvent, key: number) {
		if (e.key !== 'Enter' && e.key !== ' ') return
		e.preventDefault()
		e.stopPropagation()
		if (e.shiftKey) view.solo(key)
		else view.toggle(key)
	}

	/** A key press on the reset button. */
	function onResetKey(e: KeyboardEvent) {
		if (e.key !== 'Enter' && e.key !== ' ') return
		e.preventDefault()
		e.stopPropagation()
		view.resetZoom()
	}

	/** A theme colour as CSS, for fills and strokes. */
	const css = (color: string) => strokeCss(color)
	/** A tinted fill for areas: lighter when areas don't stack, so the lines over them stay readable. */
	const tint = (color: string, stacked: boolean) => `color-mix(in srgb, ${css(color)} ${stacked ? 55 : 22}%, transparent)`
	/** The SVG transform that turns a text mark. */
	const turn = (t: TextMark) => (t.rotate ? `rotate(${t.rotate} ${t.x} ${t.y})` : undefined)
</script>

{#snippet text(t: TextMark, className: string)}
	<text class={className} x={t.x} y={t.y} text-anchor={t.anchor} dominant-baseline="central" transform={turn(t)}>{t.text}</text>
{/snippet}

{#snippet legendSwatch(item: LegendItem)}
	{@const cy = item.y + legendRow / 2}
	{#if item.marker}
		<line class="oxidian-chart-legend-line" x1={item.x} y1={cy} x2={item.x + 10} y2={cy} stroke={css(item.color)} />
		<path d={item.marker} transform={`translate(${item.x + 5} ${cy})`} fill={item.hidden ? 'none' : css(item.color)} stroke={css(item.color)} />
	{:else}
		<rect x={item.x} y={cy - 5} width="10" height="10" rx="2" fill={item.hidden ? 'none' : css(item.color)} stroke={css(item.color)} />
	{/if}
	<text class="oxidian-chart-legend-text" x={item.x + 15} y={cy} dominant-baseline="central">{item.text}</text>
{/snippet}

<svg
	class={['oxidian-chart', `is-${mode}`, { 'is-brushing': !!view.brush, 'can-drag-value': canGrab || !!dragging, 'is-horizontal': layout?.valueAxis?.horizontal }]}
	{width}
	{height}
	viewBox={`0 0 ${width} ${height}`}
	role="figure"
	aria-label={name}
	aria-describedby={`${uid}-desc`}
	xmlns="http://www.w3.org/2000/svg"
>
	<!-- (Named by aria-label, not a <title>: browsers show an SVG's title as a tooltip after a long hover.) -->
	<desc id={`${uid}-desc`}>{description}</desc>

	{#if result.kind === 'error'}
		<g aria-hidden="true">
			<rect class="oxidian-chart-error-box" x="0.5" y="0.5" width={Math.max(0, width - 1)} height={Math.max(0, height - 1)} rx="4" />
			{#each errorLines as line, i (i)}
				<text class="oxidian-chart-error" x={width / 2} y={height / 2 + (i - (errorLines.length - 1) / 2) * (fontSize + 4)} text-anchor="middle" dominant-baseline="central">{line}</text>
			{/each}
		</g>
	{:else if chart && layout}
		{@const plot = layout.plot}
		{#if zoomed}
			<!-- Only a zoomed view draws lines past the plot's sides (to the next point out of view). -->
			<defs>
				<clipPath id={`${uid}-clip`}>
					<rect x={plot.x} y={plot.y - 2} width={plot.width} height={plot.height + 4} />
				</clipPath>
			</defs>
		{/if}

		<g class="oxidian-chart-drawing" aria-hidden="true">
			{#if layout.title}{@render text(layout.title, 'oxidian-chart-title')}{/if}

			{#each layout.grid as g, i (i)}
				<line class="oxidian-chart-grid" x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} />
			{/each}
			{#each layout.axisLines as a, i (i)}
				<line class="oxidian-chart-axis" x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2} />
			{/each}
			{#each layout.xTicks as t, i (i)}{@render text(t, 'oxidian-chart-tick')}{/each}
			{#each layout.yTicks as t, i (i)}{@render text(t, 'oxidian-chart-tick')}{/each}
			{#if layout.xTitle}{@render text(layout.xTitle, 'oxidian-chart-axis-title')}{/if}
			{#if layout.yTitle}{@render text(layout.yTitle, 'oxidian-chart-axis-title')}{/if}

			{#each layout.bars as bar (pointKey(bar.series, bar.index))}
				<rect
					class={['oxidian-chart-bar', { 'is-faded': faded(bar.series, bar.index), 'is-marked': marked(bar.series, bar.index) }]}
					x={bar.x}
					y={bar.y}
					width={bar.width}
					height={bar.height}
					fill={css(bar.color)}
				/>
			{/each}

			<g clip-path={zoomed ? `url(#${uid}-clip)` : undefined}>
				{#each layout.areas as a (a.series)}
					<path class="oxidian-chart-area" d={a.d} fill={tint(a.color, chart.stacked)} />
				{/each}
				{#each layout.lines as l (l.series)}
					<path class="oxidian-chart-line" d={l.d} stroke={css(l.color)} />
				{/each}
			</g>
			{#each layout.points as p (pointKey(p.series, p.index))}
				{#if p.shown || marked(p.series, p.index)}
					<path
						class={['oxidian-chart-point', { 'is-faded': faded(p.series, p.index), 'is-marked': marked(p.series, p.index) }]}
						d={p.marker}
						transform={`translate(${p.x} ${p.y})${marked(p.series, p.index) ? ' scale(1.6)' : ''}`}
						fill={css(p.color)}
					/>
				{/if}
			{/each}

			{#if layout.pie}
				<g transform={`translate(${layout.pie.cx} ${layout.pie.cy})`}>
					{#each layout.pie.slices as s (s.index)}
						<path class={['oxidian-chart-slice', { 'is-faded': faded(0, s.index), 'is-marked': marked(0, s.index) }]} d={s.d} fill={css(s.color)} />
					{/each}
				</g>
			{/if}

			{#each layout.dataLabels as t, i (i)}{@render text(t, 'oxidian-chart-data-label')}{/each}

			{#if layout.message}
				<text class="oxidian-chart-message" x={plot.x + plot.width / 2} y={plot.y + plot.height / 2} text-anchor="middle" dominant-baseline="central">{layout.message}</text>
			{/if}

			{#if !interactive}
				{#each layout.legend.items as item (item.key)}
					<g class={['oxidian-chart-legend-item', { 'is-hidden': item.hidden }]}>{@render legendSwatch(item)}</g>
				{/each}
			{/if}
			{#if layout.legend.more}{@render text(layout.legend.more, 'oxidian-chart-legend-text')}{/if}
		</g>

		{#if hoverable && !interactive}
			<!-- Hover only: the pointer's position, for the tooltip; presses go on to whatever holds the chart. -->
			<g
				class="oxidian-chart-surface is-hover"
				aria-hidden="true"
				onpointermove={(e) => (e.pointerType === 'mouse' || e.pointerType === 'pen') && view.move(e.pointerId, local(e).x, local(e).y, e.pointerType)}
				onpointerleave={() => view.leave()}
			>
				<!-- (Its own fill: a copy of the drawing as a picture has no stylesheet.) -->
				<rect class="oxidian-chart-hit" x={plot.x} y={plot.y} width={Math.max(0, plot.width)} height={Math.max(0, plot.height)} fill="transparent" />
			</g>
		{/if}

		{#if hoverable}
		{#if interactive}
			<!-- The plot: pointer gestures and arrow-key reading. `application` is the role for a focusable
			     surface that takes its own arrow keys (as charting libraries use it); Svelte counts it as
			     non-interactive only because ARIA files it under "structure". -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
			<g
				class={['oxidian-chart-surface', { 'can-zoom': isZoomable(chart) }]}
				role="application"
				tabindex="0"
				aria-label={`${name}, interactive`}
				aria-roledescription="chart"
				onpointerdown={onPointerDown}
				onpointermove={onPointerMove}
				onpointerup={onPointerUp}
				onpointercancel={onPointerCancel}
				onpointerleave={() => ((canGrab = false), view.leave())}
				ondblclick={() => view.resetZoom()}
				onkeydown={onKeyDown}
				onblur={() => view.blur()}
			>
				<desc>Arrow keys move between points and read them out. {isZoomable(chart) ? 'Plus and minus zoom, Escape shows everything.' : ''}</desc>
				<rect class="oxidian-chart-hit" x={plot.x} y={plot.y} width={Math.max(0, plot.width)} height={Math.max(0, plot.height)} />
				<rect class="oxidian-chart-focus-ring" x={plot.x - 2} y={plot.y - 2} width={Math.max(0, plot.width + 4)} height={Math.max(0, plot.height + 4)} rx="3" />
			</g>
		{/if}

			<g class="oxidian-chart-overlay" aria-hidden="true">
				{#if shown?.crosshair != null}
					<line class="oxidian-chart-crosshair" x1={shown.crosshair} y1={plot.y} x2={shown.crosshair} y2={plot.y + plot.height} />
				{/if}
				{#if shown}
					{@const bar = layout.bars.find((b) => b.series === shown.series && b.index === shown.index)}
					{@const slice = layout.pie?.slices.find((s) => s.index === shown.index)}
					{#if bar}
						<rect class="oxidian-chart-active" x={bar.x} y={bar.y} width={bar.width} height={bar.height} />
					{:else if slice && layout.pie}
						<path class="oxidian-chart-active" d={slice.d} transform={`translate(${layout.pie.cx} ${layout.pie.cy})`} />
					{:else}
						<circle class="oxidian-chart-active" cx={shown.anchor.x} cy={shown.anchor.y} r="6" />
					{/if}
				{/if}
				{#if view.brush}
					<rect class="oxidian-chart-brush" x={Math.max(plot.x, Math.min(view.brush.from, view.brush.to))} y={plot.y} width={Math.min(plot.x + plot.width, Math.max(view.brush.from, view.brush.to)) - Math.max(plot.x, Math.min(view.brush.from, view.brush.to))} height={plot.height} />
				{/if}
			</g>

			<!-- (Hover only, the legend stays the picture's, drawn above: toggling it is the entered chart's.) -->
			{#each interactive ? layout.legend.items : [] as item (item.key)}
				<g
					class={['oxidian-chart-legend-item', 'is-interactive', { 'is-hidden': item.hidden }]}
					role="checkbox"
					tabindex="0"
					aria-checked={!item.hidden}
					aria-label={item.label}
					onclick={() => view.toggle(item.key)}
					ondblclick={() => view.solo(item.key)}
					onkeydown={(e) => onLegendKey(e, item.key)}
				>
					<rect class="oxidian-chart-hit" x={item.x - 3} y={item.y} width={item.width + 6} height={legendRow} rx="3" />
					{@render legendSwatch(item)}
				</g>
			{/each}

			{#if zoomed && resetBox}
				<g class="oxidian-chart-reset" role="button" tabindex="0" aria-label="Reset zoom" onclick={() => view.resetZoom()} onkeydown={onResetKey}>
					<rect x={resetBox.x} y={resetBox.y} width={resetBox.width} height={resetBox.height} rx="4" />
					<text x={resetBox.x + resetBox.width / 2} y={resetBox.y + resetBox.height / 2} text-anchor="middle" dominant-baseline="central">Reset</text>
				</g>
			{/if}

			{#if tip}
				<g class="oxidian-chart-tooltip" transform={`translate(${tip.at.x} ${tip.at.y})`} aria-hidden="true">
					<rect width={tip.size.width} height={tip.size.height} rx="4" />
					<text class="oxidian-chart-tooltip-title" x={pad} y={pad + tooltipLine / 2 - 3} dominant-baseline="central">{tip.content.title}</text>
					{#each tip.content.rows as row, i (i)}
						{@const cy = pad + (i + 1) * tooltipLine + tooltipLine / 2 - 3}
						{#if row.marker}
							<path d={row.marker} transform={`translate(${pad + 5} ${cy})`} fill={css(row.color)} />
						{:else}
							<rect x={pad} y={cy - 5} width="10" height="10" rx="2" fill={css(row.color)} />
						{/if}
						<text class={['oxidian-chart-tooltip-row', { 'is-active': row.active }]} x={pad + tooltipSwatch} y={cy} dominant-baseline="central">{row.name}: {row.value}</text>
					{/each}
				</g>
			{/if}

			{#if interactive}<text class="oxidian-chart-sr-only" role="status" aria-live="polite">{view.message}</text>{/if}
		{/if}

		<!-- The data as a table, for screen readers. -->
		{#if dataCells}
			<g class="oxidian-chart-sr-only" role="table" aria-label={`${name}: data`}>
				<g role="row">
					{#each dataCells.headers as h, i (i)}<text role="columnheader">{h}</text>{/each}
				</g>
				{#each dataCells.rows as row, r (r)}
					<g role="row">
						{#each row as cell, c (c)}<text role={c === 0 ? 'rowheader' : 'cell'}>{cell}</text>{/each}
					</g>
				{/each}
			</g>
		{/if}
	{/if}
</svg>

<style>
	.oxidian-chart {
		display: block;
		overflow: visible;
		font-family: var(--font-interface);
		user-select: none;
		-webkit-user-select: none;
	}
	.oxidian-chart text {
		font-size: 12px;
		fill: var(--text-muted);
	}
	.oxidian-chart .oxidian-chart-title {
		font-size: 14px;
		font-weight: var(--font-semibold);
		fill: var(--text-normal);
	}
	.oxidian-chart-grid {
		stroke: var(--background-modifier-border);
		stroke-width: 1;
		shape-rendering: crispEdges;
	}
	.oxidian-chart-axis {
		stroke: var(--text-faint);
		stroke-width: 1;
		shape-rendering: crispEdges;
	}
	.oxidian-chart .oxidian-chart-axis-title,
	.oxidian-chart .oxidian-chart-legend-text,
	.oxidian-chart .oxidian-chart-message {
		fill: var(--text-muted);
	}
	.oxidian-chart .oxidian-chart-data-label {
		fill: var(--text-normal);
		font-size: 11px;
	}
	.oxidian-chart-line {
		fill: none;
		stroke-width: 2;
		stroke-linejoin: round;
		stroke-linecap: round;
	}
	.oxidian-chart-point {
		stroke: var(--background-primary);
		stroke-width: 1;
	}
	.oxidian-chart-slice {
		stroke: var(--background-primary);
		stroke-width: 1.5;
	}
	.oxidian-chart-bar,
	.oxidian-chart-point,
	.oxidian-chart-slice {
		transition: opacity 120ms ease;
	}
	.is-faded {
		opacity: 0.35;
	}
	.oxidian-chart-bar.is-marked,
	.oxidian-chart-slice.is-marked,
	.oxidian-chart-point.is-marked {
		stroke: var(--text-normal);
		stroke-width: 2;
	}
	.oxidian-chart-legend-line {
		stroke-width: 2;
	}
	.oxidian-chart-legend-item.is-hidden .oxidian-chart-legend-text {
		fill: var(--text-faint);
		text-decoration: line-through;
	}
	.oxidian-chart-error-box {
		fill: none;
		stroke: var(--text-error);
		stroke-dasharray: 4 3;
	}
	.oxidian-chart .oxidian-chart-error {
		fill: var(--text-error);
	}

	/* Interactive parts. */
	.oxidian-chart-hit {
		fill: transparent;
	}
	.oxidian-chart-surface {
		outline: none;
		touch-action: pan-y;
	}
	/*
		Obsidian shows an `aria-label` as a tooltip on hover, and its tooltip code calls `isShown()`, which
		only HTML elements have: on these SVG groups it threw on every hover. `--no-tooltip` is Obsidian's
		own opt-out; the chart has its own tooltip anyway.
	*/
	.oxidian-chart,
	.oxidian-chart-surface,
	.oxidian-chart-legend-item,
	.oxidian-chart-reset {
		--no-tooltip: true;
	}
	.oxidian-chart-surface.can-zoom {
		cursor: crosshair;
	}
	.oxidian-chart-focus-ring {
		fill: none;
		stroke: none;
		pointer-events: none;
	}
	.oxidian-chart-surface:focus-visible .oxidian-chart-focus-ring {
		stroke: var(--background-modifier-border-focus, var(--interactive-accent));
		stroke-width: 2;
	}
	.oxidian-chart-overlay {
		pointer-events: none;
	}
	.oxidian-chart-crosshair {
		stroke: var(--text-faint);
		stroke-width: 1;
		stroke-dasharray: 3 3;
	}
	.oxidian-chart-active {
		fill: none;
		stroke: var(--text-normal);
		stroke-width: 2;
	}
	.oxidian-chart-brush {
		fill: color-mix(in srgb, var(--interactive-accent) 15%, transparent);
		stroke: var(--interactive-accent);
		stroke-width: 1;
	}
	.oxidian-chart-legend-item.is-interactive {
		cursor: pointer;
		outline: none;
	}
	.oxidian-chart-legend-item.is-interactive:hover .oxidian-chart-hit,
	.oxidian-chart-reset:hover rect {
		fill: var(--background-modifier-hover);
	}
	.oxidian-chart-legend-item.is-interactive:focus-visible .oxidian-chart-hit,
	.oxidian-chart-reset:focus-visible rect {
		stroke: var(--background-modifier-border-focus, var(--interactive-accent));
		stroke-width: 2;
	}
	.oxidian-chart-reset {
		cursor: pointer;
		outline: none;
	}
	.oxidian-chart-reset rect {
		fill: var(--interactive-normal);
		stroke: var(--background-modifier-border);
	}
	.oxidian-chart .oxidian-chart-reset text {
		fill: var(--text-normal);
	}
	.oxidian-chart-tooltip {
		pointer-events: none;
	}
	.oxidian-chart-tooltip rect:first-child {
		fill: var(--background-primary);
		stroke: var(--background-modifier-border);
		filter: drop-shadow(0 1px 3px rgb(0 0 0 / 0.15));
	}
	.oxidian-chart .oxidian-chart-tooltip-title,
	.oxidian-chart .oxidian-chart-tooltip-row.is-active {
		fill: var(--text-normal);
		font-weight: var(--font-semibold);
	}
	.oxidian-chart .oxidian-chart-sr-only {
		opacity: 0;
		pointer-events: none;
	}
	.is-brushing {
		cursor: col-resize;
	}
	.can-drag-value .oxidian-chart-surface {
		cursor: ns-resize;
	}
	.can-drag-value.is-horizontal .oxidian-chart-surface {
		cursor: ew-resize;
	}

	@media (prefers-reduced-motion: reduce) {
		.oxidian-chart-bar,
		.oxidian-chart-point,
		.oxidian-chart-slice {
			transition: none;
		}
	}
</style>
