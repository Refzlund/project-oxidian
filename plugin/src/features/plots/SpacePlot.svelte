<!--
	A 3D plot (`Plot.svelte` picks it for a figure with a surface or a 3D curve): its box, surfaces and
	curves as plain SVG, far to near, with the charts' classes and the theme's colours. Interactive, a drag
	(or a finger) turns it, the arrow keys turn it when it has focus, Home or a double-click puts it back,
	and the point under the pointer gets a tooltip.

	→ KEY: this file only draws. The angle, the samples, the layout and the pointer's point are
	  `space-view.svelte.ts`'s; their rules are `space.ts`.
	→ NOTE: interactive, the plot's area takes every touch (`touch-action: none`), or a finger turning it
	  would scroll the note instead; a note scrolls from outside the plot.
-->
<script lang="ts">
	import { strokeCss } from '../../shared/colors'
	import { tooltipLine, tooltipSwatch } from '../charts/interaction'
	import { legendRow, pad, type TextMark } from '../charts/layout'
	import { svgPoint } from '../charts/svg-point'
	import type { PlotFigure } from './plot-model'
	import { SpaceView } from './space-view.svelte'

	interface Props {
		/** The plot, with every value known (`plotFigure`), drawn in space. */
		figure: PlotFigure
		/** The box, in px. */
		width: number
		height: number
		/** As `Plot.svelte`'s: only `interactive` turns. */
		mode: 'interactive' | 'hover' | 'picture'
	}

	let { figure, width, height, mode }: Props = $props()

	const uid = $props.id()
	const view = new SpaceView(() => ({ figure, width, height, turnable: mode === 'interactive' }))
	const layout = $derived(view.layout)
	const plot = $derived(layout.plot)
	const name = $derived(figure.title ?? '3D plot')

	/** A theme colour as CSS, for strokes and fills. */
	const css = (color: string) => strokeCss(color)
	/** A quad's fill: its curve's colour, darker the less it is lit (in steps of 5 %, so few colours are made). */
	const shade = (color: string, light: number) => `color-mix(in srgb, ${css(color)} ${Math.round(light * 20) * 5}%, black)`
	/** The SVG transform that turns a text mark. */
	const turn = (t: TextMark) => (t.rotate ? `rotate(${t.rotate} ${t.x} ${t.y})` : undefined)
	/** A press on an interactive plot: the pointer is kept for the drag. */
	const press = (e: PointerEvent) => {
		;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
		const { x, y } = svgPoint(e)
		view.press(x, y)
	}
	/** The pointer moved: a drag turns the plot; a mouse or pen over it shows the point under it. */
	const move = (e: PointerEvent) => {
		const { x, y } = svgPoint(e)
		view.move(x, y, e.pointerType !== 'touch')
	}
	/** The press ended: a tap shows the point. */
	const release = (e: PointerEvent) => {
		const { x, y } = svgPoint(e)
		view.release(x, y)
	}
	/** A key on the focused plot: the arrows turn it, Home puts it back; those keys go no further (a drawing would move the plot). */
	const key = (e: KeyboardEvent) => {
		if (!view.key(e.key)) return
		e.preventDefault()
		e.stopPropagation()
	}
</script>

{#snippet text(t: TextMark, className: string)}
	<text class={className} x={t.x} y={t.y} text-anchor={t.anchor} dominant-baseline="central" transform={turn(t)}>{t.text}</text>
{/snippet}

<svg
	class={['oxidian-chart', 'oxidian-plot', 'oxidian-plot-space', `is-${mode}`]}
	{width}
	{height}
	viewBox={`0 0 ${width} ${height}`}
	role="figure"
	aria-label={name}
	aria-describedby={`${uid}-desc`}
	xmlns="http://www.w3.org/2000/svg"
>
	<desc id={`${uid}-desc`}>{view.description}</desc>

	<g class="oxidian-chart-drawing" aria-hidden="true">
		{#if layout.title}{@render text(layout.title, 'oxidian-chart-title')}{/if}
		{#each layout.lines as l, i (i)}
			<line class={l.edge ? 'oxidian-chart-axis' : 'oxidian-chart-grid'} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
		{/each}
		{#each layout.items as item, i (i)}
			{#if item.kind === 'face'}
				<polygon points={item.points} fill={shade(layout.colors[item.curve], item.light)} stroke={shade(layout.colors[item.curve], item.light * 0.85)} stroke-width="0.4" stroke-linejoin="round" />
			{:else}
				<line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2} stroke={css(layout.colors[item.curve])} stroke-width="2" stroke-linecap="round" />
			{/if}
		{/each}
		{#each layout.ticks as t, i (i)}{@render text(t, 'oxidian-chart-tick')}{/each}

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
		<!-- The pointer: interactive, a drag turns the plot and a tap shows a point; hover only, presses go on to whatever holds it.
		     Interactive, it is also the focusable surface that takes the arrow keys (`application`, as a chart's
		     is; a drawing focuses it when the plot is entered). `can-zoom`, as a zoomable chart's: on a sheet, a
		     double-click here puts the plot back rather than opening the editor. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
		<g
			class={['oxidian-chart-surface', 'oxidian-plot-surface', { 'can-zoom': mode === 'interactive' }]}
			role={mode === 'interactive' ? 'application' : undefined}
			tabindex={mode === 'interactive' ? 0 : undefined}
			aria-label={mode === 'interactive' ? `${name}, interactive` : undefined}
			aria-roledescription={mode === 'interactive' ? '3D plot' : undefined}
			aria-hidden={mode === 'interactive' ? undefined : 'true'}
			onkeydown={mode === 'interactive' ? key : undefined}
			onpointerdown={mode === 'interactive' ? press : undefined}
			onpointermove={move}
			onpointerup={mode === 'interactive' ? release : undefined}
			onpointercancel={mode === 'interactive' ? release : undefined}
			onpointerleave={() => view.leave()}
			ondblclick={mode === 'interactive' ? () => view.reset() : undefined}
		>
			<!-- (Its own fill: a copy of a drawing as a picture has no stylesheet.) -->
			<rect
				class="oxidian-chart-hit"
				x={plot.x}
				y={plot.y}
				width={Math.max(0, plot.width)}
				height={Math.max(0, plot.height)}
				fill="transparent"
				style={mode === 'interactive' ? 'touch-action: none; cursor: grab' : undefined}
			/>
		</g>

		<g class="oxidian-chart-overlay" aria-hidden="true">
			{#if view.hit}
				<circle class="oxidian-chart-active" cx={view.hit.x} cy={view.hit.y} r="5" />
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
