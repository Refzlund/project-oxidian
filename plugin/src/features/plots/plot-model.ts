/*
	──────────────────────────────
	    From a plot block to curves
	──────────────────────────────
	Works a read plot block (`plot-source.ts`) out into curves that can be sampled: each expression parsed
	once by the note maths parser, and evaluated by the note maths evaluator for every sample, with the
	curve's own variable (`$x`, `$t`, `$θ`) set to the sample's value. Every other `$name` is a NOTE
	variable: its value is the one the note gives it above the block, unless its slider has moved.

	→ KEY: sliders never write the note. Their values arrive here as `overrides`, live only in the view
	  showing the plot, and are dropped when it closes.
	→ KEY: an implicit curve or a region (`$x^2 + $y^2 = 4`, `y < SIN($x)`) is a FIELD: the difference of its two
	  sides at a point of the plane, with `$x` and `$y` its own; `implicit.ts` draws where it is 0 or shades
	  where the comparison holds.
	→ KEY: a curve's own variable shadows a note variable of the same name: a note's `$x = 3` above the
	  block doesn't stop `y = $x^2` plotting over every `$x`.
	→ NOTE: a variable the note doesn't give a number (unassigned, or text) still gets a slider, starting
	  at 1 (or the middle of its `$a from … to …` range), so a plot can be explored before the note says
	  anything; the slider says the note has no value for it.
	→ KEY: a figure's samples run in one job watch (`math/jobs.ts`), and stop at the first answer still
	  being worked out, as solving an equation does: every later sample is a gap. So a plot of a maths
	  job asks for one new answer per drawing, not hundreds at once, and is drawn again when it arrives
	  (`values-arrived`); one needing more answers than the cache keeps gets gaps past that, and ends.
	→ KEY: a plot is 2D or 3D, by its first curve: a surface (`z = …`) or a 3D curve makes it 3D, and a
	  line of the other kind is a problem (`space.ts` draws 3D). Contour plots, heat maps, vector and slope
	  fields are 2D, over `$x` and `$y` like implicit curves.
	→ KEY: a `y = …` line that doesn't use `$x` and whose value is a TABLE (an ODE's answer, a row of names
	  over rows of numbers) is drawn as that table: x from its first column, y from each other one
	  (`tableLines`). It is worked out once per figure, not per sample.
	→ KEY: each evaluation reads RAND and NOW from its place's source (`volatileAt`: the curve, the
	  expression and the sample), so drawing again asks for the same jobs. With the real ones, every
	  drawing would ask a new job, and each answer would cause another drawing, for ever.
*/

import { childNodes, type Node } from '../sheets/engine/parse'
import { callsUnknownFunction, evaluate, freeVariablesOf, hasComparison, parseStrict, toNumber, type Resolver, type Result } from '../variables/expression'
import { readMaths } from '../variables/note-syntax/notations'
import { readsTrees } from '../variables/spreadsheet-functions'
import { withVolatile, type VolatilePlaces } from '../variables/volatile'
import { angleNames, curveParameter, parsePlotSource, type CurveSpec, type MarkKind, type PlotProblem, type PlotSpec, type RangeSpec } from './plot-source'
import type { CurveFunction } from './sampling'
import type { RealFunction } from './marks'
import { palette } from '../charts/series'
import type { BraceTarget } from '../variables/brace'
import type { PlaneFunction, Relation } from './implicit'
import { jobWatch, watching, type JobWatch } from '../math/jobs'
import type { PlanePoint } from './sampling'

/**
 * The names a curve's own variables can have, by kind of curve. (A 3D `space` curve's are `$t`, or `$u` and
 * `$v` when it is a surface; `spaceParameters`.)
 */
const parameterNames: Record<CurveSpec['kind'], readonly string[]> = {
	explicit: [curveParameter.explicit],
	parametric: [curveParameter.parametric],
	polar: angleNames,
	implicit: ['x', 'y'],
	region: ['x', 'y'],
	contour: ['x', 'y'],
	heatmap: ['x', 'y'],
	vectors: ['x', 'y'],
	slopes: ['x', 'y'],
	surface: ['x', 'y'],
	space: ['t']
}

/**
 * The own variables of three `x = …`, `y = …`, `z = …` lines: `$t` (a curve) when they use it; else `$u` and
 * `$v` (a surface) when they use either, or the block puts either in a cell (`$u in A1`: on a sheet the lines
 * may name only cells); else `$t`. So a note's own `$v` beside `$t` stays a note variable with a slider.
 * @param inputs - the names the block's `… in A1` lines give, without `$`
 */
function spaceParameters(nodes: readonly Node[], inputs: readonly string[]): readonly string[] {
	const used = new Set<string>()
	for (const node of nodes) freeVariablesOf(node, () => false, used)
	if (used.has('t')) return ['t']
	return ['u', 'v'].some((name) => used.has(name) || inputs.includes(name)) ? ['u', 'v'] : ['t']
}

/** The kinds of line a 3D plot draws. */
const spaceKinds = new Set<CurveSpec['kind']>(['surface', 'space'])

/** A point in space. */
export interface SpacePoint {
	x: number
	y: number
	z: number
}

/** The comparisons a region can be shaded by (`<>` would shade all but a curve: nothing to see). */
const regionRelations = new Set<string>(['<', '<=', '>', '>='])

/** The range a curve's variable runs over when the block gives none. */
export const defaultRanges = { x: [-10, 10], y: [-10, 10], t: [0, 2 * Math.PI], θ: [0, 2 * Math.PI], u: [0, 2 * Math.PI], v: [0, Math.PI] } as const satisfies Record<string, readonly [number, number]>

/** One curve, parsed and ready to evaluate. */
export interface CompiledCurve {
	spec: CurveSpec
	/** Its colour: a theme colour name, from the charts' palette in order. */
	color: string
	/**
	 * Its expressions, parsed: `[y]`, `[x, y]` or `[r]`; an implicit curve's or region's two sides; a field's
	 * `[f]` (contour, heat map, slope field) or `[P, Q]` (vector field); `[z]` or a 3D curve's `[x, y, z]`.
	 */
	nodes: Node[]
	/** Its own variables (`x`; `t`; `θ`, `theta`; `x`, `y`; a 3D curve's `t` or a surface's `u`, `v`). */
	parameters: readonly string[]
	/** For an implicit curve (`=`) or a region (a comparison): how its two sides are compared. */
	relation: Relation | null
}

/** A note variable the plot uses, with what its slider needs. */
export interface PlotVariable {
	name: string
	/** The value the note gives it above the block; null when it gives no number. */
	noteValue: number | null
	/** The block's `$name from … to …` line, if any. */
	range: RangeSpec | null
}

/** A plot block, worked out as far as it can be without the sliders' values. */
export interface CompiledPlot {
	spec: PlotSpec
	curves: CompiledCurve[]
	/** The note variables the curves and ranges use, in the order first used. */
	variables: PlotVariable[]
	/** The block's unreadable lines and expressions. */
	problems: PlotProblem[]
	/** Whether it draws in space (a surface or a 3D curve) rather than in the plane. */
	space: boolean
	/** The note's values as seen at the block (references, and variables with no slider). */
	resolver: PlotResolver | null
	/** What RAND and NOW read, by place in the plot (see the header); null: the real ones. */
	volatileAt: VolatilePlaces | null
}

/**
 * What a plot reads its outside values from: the note's (or a spreadsheet's) values at the plot's place,
 * and, on a spreadsheet, a way to put a value into a cell for the curves (`$x in A2`).
 */
export interface PlotResolver extends Resolver {
	/**
	 * Puts each value into the cell named with it (`A2`, `'Sheet 2'!A2`) of a COPY of the spreadsheet the
	 * plot reads, so its `{{…}}` read cells calculated with them, and puts every cell an earlier call stood
	 * in and this one doesn't name back to its own input. So whatever came before (another curve, an earlier
	 * figure, a line that was changed back), the copy is the spreadsheet plus exactly these values. Called
	 * before every evaluation, with nothing when none of the curve's variables is in a cell. Never writes
	 * the spreadsheet itself.
	 * @param values - cell text and value, for the curve's variables that have a `$x in` line
	 */
	standIn?(values: readonly (readonly [string, number])[]): void
	/** Why a cell can't take a value (null when it can: one cell of this spreadsheet). Writes nothing. */
	checkStandIn?(cell: string): string | null
	/**
	 * Why a `{{…}}` can never give a curve a number, whatever the values (several cells, no such sheet), so
	 * the block shows a problem rather than an empty curve; null when it can. Absent: every `{{…}}` can.
	 */
	checkReference?(target: BraceTarget): string | null
}

/** A resolver for a block that has no note around it (a pasted plot, a note with Variables off). */
const noNote: Resolver = {
	variable: (name) => ({ error: `$${name} has no value here` }),
	reference: () => ({ error: 'References can only be read in a note' })
}

/**
 * Parses a plot's expressions and finds the note variables it uses.
 * @param resolver - the note's values as seen at the block's place; null where there are none
 * @param volatileAt - what RAND and NOW read, by place in the plot (the note's, `VariablesService.volatileAt`);
 *   absent: the real ones, and drawing again asks for new jobs
 */
export function compilePlot(spec: PlotSpec, resolver: PlotResolver | null, volatileAt?: VolatilePlaces): CompiledPlot {
	const problems: PlotProblem[] = [...spec.problems]
	const curves: CompiledCurve[] = []
	const used = new Set<string>()
	const parameters = new Set<string>()

	/** Parses one expression of the block, noting a problem (and returning null) when it isn't maths. */
	const parse = (text: string, line: number): Node | null => {
		const node = parseStrict(text)
		if (!node) {
			// Where the grammar knows why (`1,000`: write 1000; `10 % 3`: write MOD), that is the message.
			const reading = readMaths(text, { readsTrees })
			const why = reading.node === null ? reading.why : undefined
			problems.push({ line, message: why ? `"${text}": ${why}` : `"${text}" isn't maths Oxidian can read.` })
			return null
		}
		if (callsUnknownFunction(node)) {
			problems.push({ line, message: `"${text}" uses a function Oxidian doesn't know.` })
			return null
		}
		return node
	}

	for (const spec_ of spec.curves) {
		let relation: Relation | null = null
		let nodes: (Node | null)[]
		if (spec_.kind === 'region') {
			// One comparison of two sides, at the top: `$y < SIN($x)`, not `IF($x < 0, 1, 2) + $y`.
			const whole = parse(spec_.expression, spec_.line)
			if (!whole) continue
			if (whole.type !== 'binary' || !regionRelations.has(whole.op) || hasComparison(whole.left) || hasComparison(whole.right)) {
				problems.push({ line: spec_.line, message: 'A region compares two sides with <, <=, > or >=, such as y < SIN($x).' })
				continue
			}
			relation = whole.op as Relation
			nodes = [whole.left, whole.right]
		} else if (spec_.kind === 'implicit') {
			relation = '='
			nodes = [parse(spec_.left, spec_.line), parse(spec_.right, spec_.line)]
		} else {
			nodes = expressionsOf(spec_).map((text) => parse(text, spec_.line))
		}
		if (nodes.some((n) => n === null)) continue
		const own = spec_.kind === 'space' ? spaceParameters(nodes as Node[], Object.keys(spec.inputs)) : parameterNames[spec_.kind]
		// (A plot is 2D or 3D, by its first curve: see the header.)
		const first = curves[0]
		if (first && spaceKinds.has(first.spec.kind) !== spaceKinds.has(spec_.kind)) {
			const message = spaceKinds.has(spec_.kind)
				? `This plot is drawn in the plane (line ${first.spec.line + 1}), so it can't hold a 3D line: put it in a plot of its own.`
				: `This plot is 3D (line ${first.spec.line + 1}), so it can't hold a line drawn in the plane: put it in a plot of its own.`
			problems.push({ line: spec_.line, message })
			continue
		}
		for (const name of own) parameters.add(name)
		// (After its variables are known: `$x in A2` for this curve is still checked as its own.)
		const wrong = (nodes as Node[]).flatMap((n) => bracesOf(n)).map((brace) => (brace.type === 'external' && brace.target ? resolver?.checkReference?.(brace.target) : null)).find((p) => p)
		if (wrong) {
			problems.push({ line: spec_.line, message: wrong })
			continue
		}
		for (const node of nodes as Node[]) for (const name of freeVariablesOf(node, () => false)) if (!own.includes(name)) used.add(name)
		curves.push({ spec: spec_, color: palette[curves.length % palette.length], nodes: nodes as Node[], parameters: own, relation })
	}
	// A contour plot's levels and a slope field's starting points may use note variables too.
	for (const curve of curves) {
		const spec_ = curve.spec
		const texts = spec_.kind === 'contour' ? (spec_.levels ?? []).map((text) => ({ text, line: spec_.line })) : spec_.kind === 'slopes' ? spec_.through.flatMap((p) => [p.x, p.y].map((text) => ({ text, line: p.line }))) : []
		for (const { text, line } of texts) {
			const node = parse(text, line)
			if (node) for (const v of freeVariablesOf(node, () => false)) used.add(v)
		}
	}

	// The ranges' ends may use note variables too (`$x from -$a to $a`).
	for (const [name, range] of Object.entries(spec.ranges)) {
		for (const text of [range.from, range.to]) {
			const node = parse(text, range.line)
			if (node) for (const v of freeVariablesOf(node, () => false)) used.add(v)
		}
		if (!parameters.has(name) && !Object.keys(defaultRanges).includes(name)) used.add(name)
	}
	const space = curves.length > 0 && spaceKinds.has(curves[0].spec.kind)
	if (spec.view.z && !space) problems.push({ line: spec.view.z.line, message: 'z from … to … is for a 3D plot: one with a z = … line.' })
	for (const range of [spec.view.x, spec.view.y, space ? spec.view.z : null]) {
		for (const text of range ? [range.from, range.to] : []) {
			const node = parse(text, range!.line)
			if (node) for (const v of freeVariablesOf(node, () => false)) used.add(v)
		}
	}
	// (`$x`, `$t` and `$θ` are curves' own wherever a curve of that kind exists.)
	for (const name of parameters) used.delete(name)

	// `$x in A2`: only a curve's own variable can stand in a cell, and only where there are cells.
	for (const [name, input] of Object.entries(spec.inputs)) {
		if (!parameters.has(name)) problems.push({ line: input.line, message: `Only a curve's own variable can be put in a cell ($x, $t or $θ; $x and $y over the plane; $u and $v in a 3D surface), not $${name}.` })
		else if (!resolver?.standIn || !resolver.checkStandIn) problems.push({ line: input.line, message: `$${name} in ${input.cell} works in a plot on a spreadsheet, whose cells it reads.` })
		else {
			const problem = resolver.checkStandIn(input.cell)
			if (problem) problems.push({ line: input.line, message: problem })
		}
	}

	const variables = [...used].map((name) => ({ name, noteValue: noteNumber(resolver, name), range: spec.ranges[name] ?? null }))
	return { spec, curves, variables, problems, space, resolver, volatileAt: volatileAt ?? null }
}

/** A curve line's expressions as written, in the order `CompiledCurve.nodes` holds them (not implicit curves' or regions'). */
function expressionsOf(spec: Exclude<CurveSpec, { kind: 'implicit' | 'region' }>): string[] {
	switch (spec.kind) {
		case 'explicit':
			return [spec.y]
		case 'parametric':
			return [spec.x, spec.y]
		case 'polar':
			return [spec.r]
		case 'contour':
		case 'heatmap':
			return [spec.expression]
		case 'vectors':
			return [spec.x, spec.y]
		case 'slopes':
			return [spec.slope]
		case 'surface':
			return [spec.z]
		case 'space':
			return [spec.x, spec.y, spec.z]
	}
}

/** A variable's value in the note as a number, or null. */
function noteNumber(resolver: Resolver | null, name: string): number | null {
	if (!resolver) return null
	const result = resolver.variable(name)
	return 'error' in result ? null : toNumber(result.value)
}

/** A slider's range and step. */
export interface SliderRange {
	min: number
	max: number
	step: number
}

/**
 * The range a slider offers when the block gives none: symmetric about 0, reaching past twice the value,
 * rounded to 1, 2 or 5 times a power of ten (1 → ±2, 3 → ±10, -50 → ±100, 0 → ±1).
 * @param value - the value it starts at
 */
export function defaultSliderRange(value: number): SliderRange {
	const reach = Math.max(1, Math.abs(value) * 2)
	const power = 10 ** Math.floor(Math.log10(reach))
	const nice = [1, 2, 5, 10].map((m) => m * power).find((v) => v >= reach * (1 - 1e-12)) ?? 10 * power
	return { min: -nice, max: nice, step: nice / 100 }
}

/** A curve ready to sample: its function, the range its variable runs over, and what to call it. */
export interface PlotCurve {
	kind: CurveSpec['kind']
	label: string
	color: string
	/** Its point at a value of its variable. */
	point: CurveFunction
	/** For a `y = …` curve, `y` as a function of `x` (for marks); null for the others. */
	y: RealFunction | null
	/** The range its variable runs over (`[0, 0]` for implicit curves and regions, which have none). */
	range: [number, number]
	/**
	 * For an implicit curve or a region: the difference of its two sides at a point of the plane, which
	 * `implicit.ts` draws where it is 0 or shades where `relation` holds; null for the others.
	 */
	field: PlaneFunction | null
	relation: Relation | null
	/** For a contour plot: the levels the block gives, as numbers; null: chosen when drawn. */
	levels: number[] | null
	/** For a vector field: the arrow at a point of the plane; null for the others. */
	vector: ((x: number, y: number) => PlanePoint | null) | null
	/** For a slope field: the points its solution curves go through (empty for the others). */
	through: PlanePoint[]
	/**
	 * For a `y = …` line whose value is a table (see the header): its lines through the table's points, x
	 * from the first column and y from each other one, broken where a value is missing; null for the others.
	 */
	table: PlanePoint[][] | null
	/** For a 3D curve: its point at a value of `$t` (over `range`); null for the others. */
	point3: ((t: number) => SpacePoint | null) | null
	/**
	 * For a surface: its point at `(u, v)` (for `z = …`, u and v are x and y), over `domain`; null for the
	 * others.
	 */
	surface: ((u: number, v: number) => SpacePoint | null) | null
	/** A surface's ranges of u and v. */
	domain: { u: [number, number]; v: [number, number] } | null
}

/** A plot with every value known: what layout draws. */
export interface PlotFigure {
	title: string | null
	curves: PlotCurve[]
	/** Whether it is drawn in space (`space.ts`) rather than in the plane. */
	space: boolean
	/** The x, y and z range the block fixes; null for auto (z is for 3D plots only). */
	view: { x: [number, number] | null; y: [number, number] | null; z: [number, number] | null }
	marks: MarkKind[]
	/** Ranges that couldn't be worked out, as problems (the default is used instead). */
	problems: PlotProblem[]
	/** The note variables' values it was worked out with, by name. */
	values: Record<string, number>
	/** Each `{{…}}` the curves use, by its target as JSON: its value (or error), read once for the whole figure. */
	references: Record<string, Result>
	/**
	 * What its samples asked of the maths jobs (see the header). One that met an answer still being worked
	 * out (`jobs.first`) is never kept for drawing again: the answer may have arrived since.
	 */
	jobs: JobWatch
}

/**
 * A figure's identity as text: equal for two figures that draw the same, so a holder can keep the one it
 * has (and spare sampling every curve again) when the note changed somewhere the plot doesn't read.
 */
export function figureKey(figure: PlotFigure): string {
	const { title, view, marks, problems, values, references, space } = figure
	const curves = figure.curves.map((c) => [c.kind, c.label, c.color, c.range, c.levels, c.through, c.domain])
	return JSON.stringify({ title, space, curves, view, marks, problems, values, references })
}

/** The `{{…}}` an expression uses, each once. */
function bracesOf(node: Node, into: Node[] = []): Node[] {
	if (node.type === 'external') into.push(node)
	else for (const child of childNodes(node)) bracesOf(child, into)
	return into
}

/** One slider beside a plot. */
export interface PlotSlider extends SliderRange {
	name: string
	/** Its value now. */
	value: number
	/** Where it starts, and goes back to: the note's value, else the middle of its range (or 1). */
	start: number
	/** Whether the note gives the variable a number (else the slider is all there is). */
	fromNote: boolean
	/** Whether it has been moved away from `start`. */
	moved: boolean
}

/**
 * The sliders for a plot's note variables: a block's `$a from … to …` gives a slider's range (its ends
 * worked out with the note's values); otherwise `defaultSliderRange` about its start. A range that can't
 * be worked out falls back to the default. The range always takes in the value.
 * @param overrides - slider values by variable name
 */
export function plotSliders(plot: CompiledPlot, overrides: Readonly<Record<string, number>> = {}): PlotSlider[] {
	const noteValues = plot.resolver ?? noNote
	// (On a spreadsheet: the cells as they are, with no curve's value stood in.)
	plot.resolver?.standIn?.([])
	return plot.variables.map((v) => {
		const ends = v.range
			? [v.range.from, v.range.to].map((text, end) => {
					const node = parseStrict(text)
					return node ? numberOf(withVolatile(plot.volatileAt?.(`slider ${v.name} ${end}`), () => evaluate(node, noteValues))) : null
				})
			: null
		const given = ends && ends[0] !== null && ends[1] !== null && ends[0] !== ends[1] ? [Math.min(ends[0], ends[1]), Math.max(ends[0], ends[1])] : null
		const start = v.noteValue ?? (given ? (given[0] + given[1]) / 2 : 1)
		const range = given ? { min: given[0], max: given[1], step: (given[1] - given[0]) / 100 } : defaultSliderRange(start)
		const value = overrides[v.name] ?? start
		return {
			name: v.name,
			value,
			start,
			fromNote: v.noteValue !== null,
			moved: overrides[v.name] !== undefined && overrides[v.name] !== start,
			min: Math.min(range.min, value),
			max: Math.max(range.max, value),
			step: range.step
		}
	})
}

/**
 * The values a plot's note variables have now: each slider's (`plotSliders`).
 * @param overrides - slider values by variable name
 */
export function variableValues(plot: CompiledPlot, overrides: Readonly<Record<string, number>>): Map<string, number> {
	return new Map(plotSliders(plot, overrides).map((s) => [s.name, s.value]))
}

/**
 * Works a compiled plot out with its variables' values: each curve as a function, each range as numbers.
 * @param overrides - slider values by variable name; the rest come from the note
 */
export function plotFigure(plot: CompiledPlot, overrides: Readonly<Record<string, number>> = {}): PlotFigure {
	const values = variableValues(plot, overrides)
	const base: PlotResolver = plot.resolver ?? noNote
	const problems: PlotProblem[] = []
	const jobs = jobWatch()
	/**
	 * An expression's value, or the first pending answer once the figure met one; RAND and NOW from the
	 * source for `place` (see the header).
	 */
	const evaluated = (node: Node, resolver: Resolver, place: string): Result => {
		if (jobs.first) return { error: jobs.first.message, job: jobs.first.job }
		return withVolatile(plot.volatileAt?.(place), () => watching(jobs, () => evaluate(node, resolver)))
	}

	// `{{…}}` are read once for the whole figure, not once per sample: a reference reads another note or a
	// sheet, and its value can't change between two samples of one drawing.
	// Unless a curve's variable is put in a cell (`$x in A2`): then a cell's value changes from sample to sample.
	const standIns = base.standIn ? Object.entries(plot.spec.inputs) : []
	const braces: Record<string, Result> = {}
	const once = (target: BraceTarget, read: () => Result): Result => (standIns.length ? read() : (braces[JSON.stringify(target)] ??= read()))
	/** Puts each of the curve's own variables that has a `$x in A2` line into its cell. */
	const standIn = (own: (name: string) => number | undefined) => {
		if (!base.standIn) return
		const values: [string, number][] = []
		for (const [name, input] of standIns) {
			const value = own(name)
			if (value !== undefined) values.push([input.cell, value])
		}
		base.standIn(values)
	}

	/** A resolver with the plot's values; `own` answers the curve's own variables (undefined for the rest). */
	const resolverWith = (own: (name: string) => number | undefined): Resolver => ({
		variable: (name) => {
			const mine = own(name)
			return mine !== undefined ? { value: mine } : values.has(name) ? { value: values.get(name) } : base.variable(name)
		},
		reference: (target) => once(target, () => base.reference(target)),
		calculation: base.calculation ? (target) => once(target, () => base.calculation!(target)) : undefined
	})
	const fixed = resolverWith(() => undefined)
	// (Read up front, so `references` — part of the figure's key — is complete before any sampling.)
	if (!standIns.length) for (const curve of plot.curves) for (const node of curve.nodes) for (const brace of bracesOf(node)) evaluated(brace, fixed, 'reference')

	/** A range line's ends as numbers, or `fallback` (with a problem) when they can't be worked out. */
	const rangeOf = (range: RangeSpec | null, fallback: readonly [number, number] | null): [number, number] | null => {
		if (!range) return fallback ? [fallback[0], fallback[1]] : null
		standIn(() => undefined)
		const ends = [range.from, range.to].map((text) => {
			const node = parseStrict(text)
			return node ? numberOf(evaluated(node, fixed, `range ${range.line} ${text}`)) : null
		})
		const [from, to] = ends
		if (from === null || to === null || from === to || !Number.isFinite(to - from)) {
			const message =
				from === null || to === null ? `The range "${range.from} to ${range.to}" can't be worked out.` : from === to ? 'A range needs two different ends.' : 'The range is too wide to draw.'
			problems.push({ line: range.line, message })
			return fallback ? [fallback[0], fallback[1]] : null
		}
		return from < to ? [from, to] : [to, from]
	}

	const viewX = rangeOf(plot.spec.view.x, null)
	const viewY = rangeOf(plot.spec.view.y, null)
	const curves = plot.curves.map((curve, index): PlotCurve => {
		const kind = curve.spec.kind
		const names = curve.parameters
		const base = {
			kind,
			label: curve.spec.label,
			color: curve.color,
			y: null,
			range: [0, 0] as [number, number],
			point: () => null,
			field: null,
			relation: null,
			levels: null,
			vector: null,
			through: [],
			table: null,
			point3: null,
			surface: null,
			domain: null
		} satisfies PlotCurve
		/** The curve's own variables' values now, by name, for its resolver. */
		const own = new Map<string, number>()
		const resolver = resolverWith((name) => (names.includes(name) ? own.get(name) : undefined))
		/** One of the curve's expressions at these values of its own variables (`at`: its names' values, in order). */
		const valueOf = (node: Node, ...at: number[]) => {
			names.forEach((name, i) => own.set(name, at[Math.min(i, at.length - 1)]))
			standIn((name) => (names.includes(name) ? own.get(name) : undefined))
			return numberOf(evaluated(node, resolver, `curve ${index} ${curve.nodes.indexOf(node)} at ${at.join(' ')}`))
		}
		/**
		 * The number a piece of the block's text (a level, a point's coordinate) gives, with a problem on its
		 * `line` when none.
		 */
		const constant = (text: string, what: string, line: number): number | null => {
			const node = parseStrict(text)
			// (Text that isn't maths was listed when the plot was compiled: one problem, not two.)
			if (!node) return null
			const value = numberOf(evaluated(node, fixed, `curve ${index} ${what} ${text}`))
			if (value === null) problems.push({ line, message: `${what[0].toUpperCase()}${what.slice(1)} "${text}" can't be worked out.` })
			return value
		}

		if (curve.relation) {
			const [left, right] = curve.nodes
			const field: PlaneFunction = (x, y) => {
				const a = valueOf(left, x, y)
				const b = a === null ? null : valueOf(right, x, y)
				return a === null || b === null ? null : a - b
			}
			return { ...base, field, relation: curve.relation }
		}
		if (kind === 'contour' || kind === 'heatmap' || kind === 'slopes') {
			const [node] = curve.nodes
			const field: PlaneFunction = (x, y) => valueOf(node, x, y)
			const spec = curve.spec
			const levels = spec.kind === 'contour' && spec.levels ? spec.levels.map((text) => constant(text, 'the level', spec.line)).filter((v): v is number => v !== null) : null
			const through =
				spec.kind === 'slopes'
					? spec.through.flatMap((p) => {
							const x = constant(p.x, "the point's x", p.line)
							const y = constant(p.y, "the point's y", p.line)
							return x === null || y === null ? [] : [{ x, y }]
						})
					: []
			return { ...base, field, levels, through }
		}
		if (kind === 'vectors') {
			const [p, q] = curve.nodes
			return { ...base, vector: (x, y) => {
				const u = valueOf(p, x, y)
				const v = u === null ? null : valueOf(q, x, y)
				return u === null || v === null ? null : { x: u, y: v }
			} }
		}
		if (kind === 'surface') {
			const [node] = curve.nodes
			const domain = { u: rangeOf(plot.spec.ranges.x ?? null, viewX ?? defaultRanges.x)!, v: rangeOf(plot.spec.ranges.y ?? null, viewY ?? defaultRanges.y)! }
			return { ...base, domain, surface: (x, y) => {
				const z = valueOf(node, x, y)
				return z === null ? null : { x, y, z }
			} }
		}
		if (kind === 'space') {
			const [xNode, yNode, zNode] = curve.nodes
			/** The point at these values of the curve's own variables. */
			const at = (...values: number[]): SpacePoint | null => {
				const x = valueOf(xNode, ...values)
				const y = x === null ? null : valueOf(yNode, ...values)
				const z = y === null ? null : valueOf(zNode, ...values)
				return x === null || y === null || z === null ? null : { x, y, z }
			}
			if (names.length === 2) {
				const domain = { u: rangeOf(plot.spec.ranges.u ?? null, defaultRanges.u)!, v: rangeOf(plot.spec.ranges.v ?? null, defaultRanges.v)! }
				return { ...base, domain, surface: (u, v) => at(u, v) }
			}
			return { ...base, range: rangeOf(plot.spec.ranges.t ?? null, defaultRanges.t)!, point3: (t) => at(t) }
		}
		if (kind === 'explicit') {
			const [node] = curve.nodes
			if (!freeVariablesOf(node, () => false).has('x')) {
				const result = evaluated(node, fixed, `curve ${index} table`)
				const table = 'error' in result ? null : tableLines(result.value)
				if (table) {
					const xs = table.flat().map((p) => p.x)
					const range: [number, number] = [xs.reduce((m, v) => Math.min(m, v)), xs.reduce((m, v) => Math.max(m, v))]
					return { ...base, table, range }
				}
			}
			const y: RealFunction = (x) => valueOf(node, x)
			// (`x from …` without `$x from …` sets the curves' range too.)
			const range = rangeOf(plot.spec.ranges.x ?? null, viewX ?? defaultRanges.x)!
			return { ...base, y, range, point: (x) => {
				const value = y(x)
				return value === null ? null : { x, y: value }
			} }
		}
		if (kind === 'parametric') {
			const [xNode, yNode] = curve.nodes
			const range = rangeOf(plot.spec.ranges.t ?? null, defaultRanges.t)!
			return { ...base, range, point: (t) => {
				const x = valueOf(xNode, t)
				const y = x === null ? null : valueOf(yNode, t)
				return x === null || y === null ? null : { x, y }
			} }
		}
		const [rNode] = curve.nodes
		const range = rangeOf(plot.spec.ranges.θ ?? null, defaultRanges.θ)!
		return { ...base, range, point: (θ) => {
			const r = valueOf(rNode, θ)
			return r === null ? null : { x: r * Math.cos(θ), y: r * Math.sin(θ) }
		} }
	})

	const view = { x: viewX, y: viewY, z: plot.space ? rangeOf(plot.spec.view.z, null) : null }
	// (Each range is worked out once per curve above; its problem is reported once.)
	const seen = new Set<string>()
	const unique = problems.filter((p) => {
		const key = `${p.line}:${p.message}`
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
	return { title: plot.spec.title, curves, space: plot.space, view, marks: plot.spec.marks, problems: unique, values: Object.fromEntries(values), references: braces, jobs }
}

/**
 * @description A table's lines (see the header): rows whose first cell is a number (a header row of names is
 * skipped), x from that cell and y from each later column, a line broken where a value isn't a number.
 * @returns at least one line of two points, or null when the value isn't such a table
 */
export function tableLines(value: unknown): PlanePoint[][] | null {
	if (!Array.isArray(value) || !value.every(Array.isArray)) return null
	const rows = (value as unknown[][]).filter((row) => typeof row[0] === 'number' && Number.isFinite(row[0]))
	const columns = Math.min(...rows.map((row) => row.length))
	if (rows.length < 2 || !(columns >= 2)) return null
	const lines: PlanePoint[][] = []
	for (let k = 1; k < columns; k++) {
		let line: PlanePoint[] = []
		for (const row of rows) {
			const y = row[k]
			if (typeof y === 'number' && Number.isFinite(y)) line.push({ x: row[0] as number, y })
			else {
				if (line.length > 1) lines.push(line)
				line = []
			}
		}
		if (line.length > 1) lines.push(line)
	}
	return lines.length ? lines : null
}

/** A result as a finite number, or null. */
function numberOf(result: Result): number | null {
	return 'error' in result ? null : toNumber(result.value)
}

/** A plot worked out in one go: what to draw, its sliders and the lines of its text that failed. */
export interface PlotParts {
	figure: PlotFigure
	sliders: PlotSlider[]
	problems: PlotProblem[]
}

/**
 * Reads a plot's text and works it out, for a place that holds the text alone (a drawing's plot, a
 * sheet's): compiled, with the sliders' values, every problem in line order.
 * @param source - the plot's lines (anything else, from a newer version, plots nothing)
 * @param resolver - the values it reads; null where there are none
 * @param overrides - the sliders that have moved, by variable name
 * @param volatileAt - what RAND and NOW read, by place in the plot; absent: the real ones
 */
export function plotParts(source: unknown, resolver: PlotResolver | null, overrides: Readonly<Record<string, number>> = {}, volatileAt?: VolatilePlaces): PlotParts {
	const compiled = compilePlot(parsePlotSource(typeof source === 'string' ? source : ''), resolver, volatileAt)
	const figure = plotFigure(compiled, overrides)
	return { figure, sliders: plotSliders(compiled, overrides), problems: [...compiled.problems, ...figure.problems].sort((a, b) => a.line - b.line) }
}
