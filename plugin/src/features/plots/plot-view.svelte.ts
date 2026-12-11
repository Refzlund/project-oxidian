/*
	──────────────────────────────
	    A plot's on-screen state
	──────────────────────────────
	What one drawn plot works out and remembers: its marks, its layout at its size, and the point under
	the pointer with the tooltip about it. Nothing here is saved. `Plot.svelte` draws from this; the pure
	rules are `marks.ts` and `plot-layout.ts`.

	→ NOTE: marks are found over the range the curves are drawn on, which depends only on the figure,
	  so resizing the plot doesn't look for them again.
*/

import { placeTooltip, tooltipSize } from '../charts/interaction'
import { plotMarks, type Mark } from './marks'
import type { PlotFigure } from './plot-model'
import { describePlot, layoutPlot, nearestPlotHit, plotTooltip, plotView, type PlotHit, type PlotLayout } from './plot-layout'

/** What the state reads from the component, as it is now. */
export interface PlotInput {
	figure: PlotFigure
	/** The box, in px. */
	width: number
	height: number
}

/** One drawn plot's state; see the section note. */
export class PlotView {
	/** The mark or curve point under the pointer. */
	hit = $state.raw<PlotHit | null>(null)

	#input: () => PlotInput

	/** @param input - reads the figure and box as they are now */
	constructor(input: () => PlotInput) {
		this.#input = input
	}

	/** The figure, by identity, so a resize alone doesn't find the marks again. */
	readonly #figure = $derived.by(() => this.#input().figure)

	/** The marks the block asked for, on its `y = …` curves. */
	readonly marks: Mark[] = $derived.by(() => {
		const figure = this.#figure
		if (figure.marks.length === 0) return []
		return plotMarks(figure.curves.map((c) => c.y), figure.marks, plotView(figure).x)
	})

	/** Everything placed. */
	readonly layout: PlotLayout = $derived.by(() => {
		const { width, height } = this.#input()
		return layoutPlot(this.#figure, { width, height, marks: this.marks })
	})

	/** The plot in words, for screen readers. */
	readonly description = $derived(describePlot(this.layout))

	/** The tooltip for the point under the pointer: what it says, its size and where it goes. */
	readonly tooltip = $derived.by(() => {
		if (!this.hit) return null
		const content = plotTooltip(this.layout, this.hit)
		const size = tooltipSize(content)
		return { content, size, at: placeTooltip(this.hit, size, { width: this.layout.width, height: this.layout.height }) }
	})

	/** The pointer moved over the plot, at a point in its own px. */
	move(x: number, y: number) {
		this.hit = nearestPlotHit(this.layout, x, y)
	}

	/** The pointer left the plot. */
	leave() {
		this.hit = null
	}
}
