<!--
	A plot in the plane (`Plot.svelte` picks it, or `SpacePlot.svelte` for 3D): draws its curves, fields,
	marks, axes and legend as an SVG of `width` × `height`, with the charts' classes, so it has their look
	and the theme's colours. The root is an `<svg>` with nothing HTML inside, so a drawing can place it
	within its own SVG, as it does a chart.

	→ KEY: this file only draws. The marks, the layout and the pointer's point are `plot-view.svelte.ts`'s;
	  their rules are `marks.ts` and `plot-layout.ts`.
-->
<script lang="ts">
	import { strokeCss } from '../../shared/colors'
	import { tooltipLine, tooltipSwatch } from '../charts/interaction'
	import { legendRow, pad, type TextMark } from '../charts/layout'
	import { svgPoint } from '../charts/svg-point'
	import type { PlotFigure } from './plot-model'
	import { PlotView } from './plot-view.svelte'

	interface Props {
		/** The plot, with every value known (`plotFigure`). */
		figure: PlotFigure
		/** The box, in px. */
		width: number
		height: number
		/**
		 * `interactive` and `hover`: the tooltip follows the pointer (a tap shows it too, when interactive).
		 * `hover` takes no presses, so whatever holds the plot (a drawing) gets them. `picture`: no listeners.
		 */
		mode: 'interactive' | 'hover' | 'picture'
	}

	let { figure, width, height, mode }: Props = $props()

	const uid = $props.id()
	const view = new PlotView(() => ({ figure, width, height }))
	const layout = $derived(view.layout)
	const plot = $derived(layout.plot)
	const name = $derived(figure.title ?? 'Function plot')

	/** A theme colour as CSS, for strokes and fills. */
	const css = (color: string) => strokeCss(color)
	/** A region's see-through shading, in its curve's colour, as a chart's area is tinted. */
	const tint = (color: string) => `color-mix(in srgb, ${css(color)} 22%, transparent)`
	/** The SVG transform that turns a text mark. */
	const turn = (t: TextMark) => (t.rotate ? `rotate(${t.rotate} ${t.x} ${t.y})` : undefined)
	/** A pointer over the plot: the point under it gets the tooltip. */
	const point = (e: PointerEvent) => {
		const { x, y } = svgPoint(e)
		view.move(x, y)
	}
</script>

{#snippet text(t: TextMark, className: string)}
	<text class={className} x={t.x} y={t.y} text-anchor={t.anchor} dominant-baseline="central" transform={turn(t)}>{t.text}</text>
{/snippet}

<svg class={['oxidian-chart', 'oxidian-plot', `is-${mode}`]} {width} {height} viewBox={`0 0 ${width} ${height}`} role="figure" aria-label={name} aria-describedby={`${uid}-desc`} xmlns="http://www.w3.org/2000/svg">
	<!-- (Named by aria-label, not a <title>: browsers show an SVG's title as a tooltip after a long hover.) -->
	<desc id={`${uid}-desc`}>{view.description}</desc>
	<defs>
		<clipPath id={`${uid}-clip`}>
			<rect x={plot.x} y={plot.y} width={Math.max(0, plot.width)} height={Math.max(0, plot.height)} />
		</clipPath>
		{#if layout.colorBar}
			<linearGradient id={`${uid}-ramp`} x1="0" y1="1" x2="0" y2="0">
				{#each layout.colorBar.stops as stop, i (i)}
					<stop offset={i / (layout.colorBar.stops.length - 1)} stop-color={stop} />
				{/each}
			</linearGradient>
		{/if}
	</defs>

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

		<g clip-path={`url(#${uid}-clip)`}>
			<!-- Heat maps, then regions, then fields' strokes, so every line is drawn over every shading. -->
			{#each layout.curves as c (c.index)}
				{#if c.cells.length}
					<g class="oxidian-plot-heat">
						{#each c.cells as cell, i (i)}<rect x={cell.x} y={cell.y} width={cell.width} height={cell.height} fill={cell.color} />{/each}
					</g>
				{/if}
			{/each}
			{#each layout.curves as c (c.index)}
				{#if c.fill}<path class="oxidian-plot-region" d={c.fill} fill={tint(c.color)} />{/if}
			{/each}
			{#each layout.curves as c (c.index)}
				{#if c.strokes}<path class="oxidian-plot-strokes" d={c.strokes} stroke={css(c.color)} fill="none" stroke-width="1.25" stroke-linecap="round" />{/if}
			{/each}
			{#each layout.curves as c (c.index)}
				{#if c.d}<path class={['oxidian-chart-line', { 'is-dashed': c.dashed }]} d={c.d} stroke={css(c.color)} />{/if}
			{/each}
			{#each layout.curves as c (c.index)}
				{#each c.labels as label, i (i)}
					<text class="oxidian-plot-level" x={label.x} y={label.y} text-anchor="middle" dominant-baseline="central" fill={css(c.color)} stroke="var(--background-primary)" stroke-width="3" paint-order="stroke">{label.text}</text>
				{/each}
			{/each}
		</g>
		{#if layout.colorBar}
			{@const bar = layout.colorBar}
			<rect class="oxidian-plot-colorbar" x={bar.x} y={bar.y} width={bar.width} height={bar.height} fill={`url(#${uid}-ramp)`} />
			{#each bar.ticks as t, i (i)}{@render text(t, 'oxidian-chart-tick')}{/each}
		{/if}
		{#each layout.marks as m, i (i)}
			<circle class={['oxidian-plot-mark', `is-${m.kind}`]} cx={m.px} cy={m.py} r="4" stroke={css(m.color)} />
			{#if m.text}{@render text(m.text, 'oxidian-plot-mark-label')}{/if}
		{/each}

		{#if layout.message}
			<text class="oxidian-chart-message" x={plot.x + plot.width / 2} y={plot.y + plot.height / 2} text-anchor="middle" dominant-baseline="central">{layout.message}</text>
		{/if}
		{#if layout.notice}
			<text class="oxidian-chart-message oxidian-plot-notice" x={plot.x + plot.width - 4} y={plot.y + 4} text-anchor="end" dominant-baseline="hanging">{layout.notice}</text>
		{/if}

		{#each layout.legend.items as item (item.key)}
			{@const cy = item.y + legendRow / 2}
			<line class="oxidian-chart-legend-line" x1={item.x} y1={cy} x2={item.x + 10} y2={cy} stroke={css(item.color)} />
			<text class="oxidian-chart-legend-text" x={item.x + 15} y={cy} dominant-baseline="central">{item.text}</text>
		{/each}
		{#if layout.legend.more}{@render text(layout.legend.more, 'oxidian-chart-legend-text')}{/if}
	</g>

	{#if mode !== 'picture'}
		<!-- The pointer's position, for the tooltip. Interactive, a tap shows it too; hover only, presses go on to whatever holds the plot. -->
		<g
			class="oxidian-chart-surface oxidian-plot-surface"
			aria-hidden="true"
			onpointermove={(e) => (mode === 'interactive' || e.pointerType !== 'touch') && point(e)}
			onpointerdown={mode === 'interactive' ? point : undefined}
			onpointerleave={() => view.leave()}
		>
			<!-- (Its own fill: a copy of a drawing as a picture has no stylesheet.) -->
			<rect class="oxidian-chart-hit" x={plot.x} y={plot.y} width={Math.max(0, plot.width)} height={Math.max(0, plot.height)} fill="transparent" />
		</g>

		<g class="oxidian-chart-overlay" aria-hidden="true">
			{#if view.hit}
				<circle class="oxidian-chart-active" cx={view.hit.x} cy={view.hit.y} r="6" />
			{/if}
		</g>

		{#if view.tooltip}
			{@const tip = view.tooltip}
			<g class="oxidian-chart-tooltip" transform={`translate(${tip.at.x} ${tip.at.y})`} aria-hidden="true">
				<rect width={tip.size.width} height={tip.size.height} rx="4" />
				<text class="oxidian-chart-tooltip-title" x={pad} y={pad + tooltipLine / 2 - 3} dominant-baseline="central">{tip.content.title}</text>
				{#each tip.content.rows as row, i (i)}
					{@const cy = pad + (i + 1) * tooltipLine + tooltipLine / 2 - 3}
					<rect x={pad} y={cy - 5} width="10" height="10" rx="2" fill={css(row.color)} />
					<text class={['oxidian-chart-tooltip-row', { 'is-active': row.active }]} x={pad + tooltipSwatch} y={cy} dominant-baseline="central">{row.name}: {row.value}</text>
				{/each}
			</g>
		{/if}
	{/if}
</svg>

<style>
	/* (Smaller than tick text: a level is written on its line, and must not hide it.) */
	.oxidian-plot-level {
		font-size: 10px;
	}
</style>
