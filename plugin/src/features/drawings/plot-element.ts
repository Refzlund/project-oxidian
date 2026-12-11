/*
	──────────────────────────────
	      Plots on the canvas
	──────────────────────────────
	The pure parts of a `plot` element: a function plot whose `plot` field is the text of an
	`oxidian-plot` block, worked out with the note's values at the drawing's place (as its charts' data
	is) and the sliders' values. `DrawingPlot.svelte` draws it; its text and sliders are edited in the
	drawing's plot panel.

	→ KEY: like a chart, it answers hover (tooltips) but its presses are the canvas's until it is
	  double-clicked (ENTERED, which also opens its panel); its sizing is a chart's (`chartFit`).
	→ NOTE: the sliders' values belong to the open drawing, by element id, and are never saved: moving
	  one changes the plot only, as in a note.
*/

import type { DataContext } from '../charts/resolve-data'
import { compilePlot, plotFigure, plotSliders, type PlotFigure, type PlotSlider } from '../plots/plot-model'
import { parsePlotSource, type PlotProblem } from '../plots/plot-source'

/** A plot element, worked out: what to draw, its sliders and the lines of its text that failed. */
export interface DrawingPlotParts {
	figure: PlotFigure
	sliders: PlotSlider[]
	problems: PlotProblem[]
}

/**
 * Works a plot element's text out at the drawing's place.
 * @param source - the element's `plot` (not yet known to be text: an element from a newer version may differ)
 * @param context - the drawing's place in its note (`DrawingSession.chartContext`); null where there is
 *   none, when the plot has no note values (its sliders start at 1)
 * @param overrides - the sliders that have moved, by variable name
 */
export function drawingPlot(source: unknown, context: DataContext | null, overrides: Readonly<Record<string, number>> = {}): DrawingPlotParts {
	const resolver = context?.resolverAt?.(context.position) ?? null
	const compiled = compilePlot(parsePlotSource(typeof source === 'string' ? source : ''), resolver)
	const figure = plotFigure(compiled, overrides)
	return { figure, sliders: plotSliders(compiled, overrides), problems: [...compiled.problems, ...figure.problems].sort((a, b) => a.line - b.line) }
}
