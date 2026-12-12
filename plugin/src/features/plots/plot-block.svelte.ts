/*
	──────────────────────────────
	   A plot block's passing state
	──────────────────────────────
	What one `oxidian-plot` block in a note shows: the block read, the note's values at its place, the
	sliders' values and the width it's given. `PlotBlockView.svelte` draws from this; `plot-block.ts`
	feeds it from Obsidian.

	→ KEY: the sliders' values live here and nowhere else: they change the plot, never the note, and are
	  forgotten when the block is drawn again (the note is reopened, or the block's text changes).
	→ NOTE: the note's values are read again when the note's text, the block's place or `version` change
	  (any note's metadata), but the plot is drawn again only when what it draws changed (`figureKey`);
	  moving a slider only works the curves out again.
*/

import type { Resolver } from '../variables/expression'
import { chartBlockSize } from '../charts/block-source'
import { compilePlot, figureKey, plotFigure, plotSliders, type PlotFigure, type PlotSlider } from './plot-model'
import type { VolatilePlaces } from '../variables/volatile'
import { parsePlotSource, type PlotProblem } from './plot-source'

/** Builds the note's values as seen at the block's place; null where there are none (Variables off). */
export type ResolverFor = (noteText: string, position: number) => Resolver | null

/** What RAND and NOW read in a block at a place in its note, by place in the plot (`compilePlot`). */
export type VolatileFor = (position: number) => VolatilePlaces

/** One plot block's state; see the section note. */
export class PlotBlockState {
	/** The block's text. */
	source = $state('')
	/** The note's text (the open editor's when there is one), for its values. */
	noteText = $state('')
	/** Where the block starts in `noteText`. */
	position = $state(0)
	/** Bumped when values elsewhere may have changed (any note's metadata), so they're read again. */
	version = $state(0)
	/** The width the note gives the block, in px (0 until measured). */
	width = $state(0)
	/** Drawn as a plain picture (printing and PDF export): no tooltips. */
	picture = $state(false)
	/** Slider values that have moved, by variable name. */
	overrides = $state.raw<Record<string, number>>({})

	#resolverFor: ResolverFor
	#volatileFor: VolatileFor

	/**
	 * @param resolverFor - the note's values at a place in it (see `noteDataContext`)
	 * @param volatileFor - what RAND and NOW read there: the note's (`VariablesService.volatileAt`), also with
	 *   Variables off, or each answer's redraw would ask a new job for ever
	 */
	constructor(resolverFor: ResolverFor, volatileFor: VolatileFor) {
		this.#resolverFor = resolverFor
		this.#volatileFor = volatileFor
	}

	/** The block, read. */
	readonly spec = $derived(parsePlotSource(this.source))

	/** The block, parsed, with the note's values at its place. */
	readonly compiled = $derived.by(() => {
		void this.version
		return compilePlot(this.spec, this.#resolverFor(this.noteText, this.position), this.#volatileFor(this.position))
	})

	/** The figure handed to the plot last, and its key (see `figure`). */
	#last: { key: string; figure: PlotFigure } | null = null

	/**
	 * The plot with the sliders' values. Any note's metadata changing reads the note again, but the plot
	 * keeps the figure it has (and isn't sampled again) unless what it draws changed: its lines, its
	 * variables' values or its references' (`figureKey`).
	 */
	readonly figure: PlotFigure = $derived.by(() => {
		const next = plotFigure(this.compiled, this.overrides)
		const key = figureKey(next)
		// (Not one whose samples met an answer still being worked out: it may have arrived.)
		if (this.#last?.key === key && !this.#last.figure.jobs.first) return this.#last.figure
		this.#last = { key, figure: next }
		return next
	})

	/** One slider per note variable the plot uses. */
	readonly sliders: PlotSlider[] = $derived(plotSliders(this.compiled, this.overrides))

	/** Every line of the block that couldn't be read or worked out, in order. */
	readonly problems: PlotProblem[] = $derived([...this.compiled.problems, ...this.figure.problems].sort((a, b) => a.line - b.line))

	/** The plot's box: as wide as the note, as tall as the block says (shorter when narrow), as a chart's. */
	readonly size = $derived(chartBlockSize({ height: this.spec.height ?? undefined }, this.width > 0 ? this.width : 600))

	/** Moves a slider. */
	setSlider(name: string, value: number) {
		this.overrides = { ...this.overrides, [name]: value }
	}

	/** Puts a slider back to where it started (the note's value). */
	resetSlider(name: string) {
		const { [name]: _, ...rest } = this.overrides
		this.overrides = rest
	}
}
