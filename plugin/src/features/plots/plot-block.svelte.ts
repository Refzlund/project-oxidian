/*
	──────────────────────────────
	   A plot block's passing state
	──────────────────────────────
	What one `oxidian-plot` block in a note shows: the block read, the note's values at its place, the
	sliders' values and the width it's given. `PlotBlockView.svelte` draws from this; `plot-block.ts`
	feeds it from Obsidian.

	→ KEY: the sliders' values live here and nowhere else: they change the plot, never the note, and are
	  forgotten when the block is drawn again (the note is reopened, or the block's text changes).
	→ NOTE: the note's values are read again only when the note's text, the block's place or `version`
	  change; moving a slider only works the curves out again.
*/

import type { Resolver } from '../variables/expression'
import { chartBlockSize } from '../charts/block-source'
import { compilePlot, plotFigure, plotSliders, type PlotSlider } from './plot-model'
import { parsePlotSource, type PlotProblem } from './plot-source'

/** Builds the note's values as seen at the block's place; null where there are none (Variables off). */
export type ResolverFor = (noteText: string, position: number) => Resolver | null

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

	/** @param resolverFor - the note's values at a place in it (see `noteDataContext`) */
	constructor(resolverFor: ResolverFor) {
		this.#resolverFor = resolverFor
	}

	/** The block, read. */
	readonly spec = $derived(parsePlotSource(this.source))

	/** The block, parsed, with the note's values at its place. */
	readonly compiled = $derived.by(() => {
		void this.version
		return compilePlot(this.spec, this.#resolverFor(this.noteText, this.position))
	})

	/** The plot with the sliders' values. */
	readonly figure = $derived(plotFigure(this.compiled, this.overrides))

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
