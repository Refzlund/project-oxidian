/*
	──────────────────────────────
	    A plot's on-screen state
	──────────────────────────────
	What one drawn plot works out and remembers: its marks, its layout at its size, and the point under
	the pointer with the tooltip about it. Nothing here is saved. `Plot.svelte` draws from this; the pure
	rules are `marks.ts` and `plot-layout.ts`.

	→ NOTE: marks are found over the range the curves are drawn on, which depends only on the figure,
	  so resizing the plot doesn't look for them again.
	→ NOTE: the marks and the curves each get `drawingMs` (`work-limit.ts`); a plot slower than that is
	  drawn coarser and says so.
*/

import { placeTooltip, tooltipSize } from '../charts/interaction'
import { plotMarks, type Mark } from './marks'
import type { PlotFigure } from './plot-model'
import { describePlot, layoutPlot, nearestPlotHit, plotTooltip, plotView, type PlotHit, type PlotLayout } from './plot-layout'
import { WorkLimit } from './work-limit'

/**
 * How long finding a plot's marks, and then laying out its curves, may each take. Ordinary curves take a
 * few to a hundred ms (a wavy implicit curve on the finest grid); a curve reading a chain of spreadsheet
 * formulas can take far longer.
 */
const drawingMs = 300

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

	/** The marks the block asked for, on its `y = …` curves, and whether some were left out for time. */
	readonly #found = $derived.by((): { marks: Mark[]; leftOut: boolean } => {
		const figure = this.#figure
		if (figure.marks.length === 0) return { marks: [], leftOut: false }
		const limit = new WorkLimit(drawingMs)
		const marks = plotMarks(figure.curves.map((c) => c.y), figure.marks, plotView(figure).x, limit)
		return { marks, leftOut: limit.marksLeftOut }
	})

	/** Everything placed. */
	readonly layout: PlotLayout = $derived.by(() => {
		const { width, height } = this.#input()
		const limit = new WorkLimit(drawingMs)
		limit.marksLeftOut = this.#found.leftOut
		return layoutPlot(this.#figure, { width, height, marks: this.#found.marks, limit })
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
