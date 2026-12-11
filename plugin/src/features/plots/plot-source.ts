/*
	──────────────────────────────
	     The `oxidian-plot` block
	──────────────────────────────
	How a function plot sits in a note: an `oxidian-plot` code block, one statement per line, written as
	maths rather than JSON so a note read without the plugin still says what is plotted:

	| Line                              | Means                                                        |
	| --------------------------------- | ------------------------------------------------------------ |
	| `y = SIN($x) * $a`                | a curve over `$x`                                            |
	| `x = COS($t)` then `y = SIN($t)`  | a parametric curve over `$t` (the two lines belong together) |
	| `r = 1 + COS($θ)`                 | a polar curve over `$θ` (`$theta` also works)                |
	| `$x^2 + $y^2 = 4`                 | an implicit curve: where the two sides are equal             |
	| `y < SIN($x)` · `$x^2 + $y^2 <= 4` | a shaded region: where the comparison holds (`< <= > >=`)   |
	| `$x in A2`                        | on a spreadsheet: `$x` is put in A2 while the curves are worked out |
	| `$x from -5 to 5`                 | the range of `$x`, `$t` or `$θ`; for any other `$name`, its slider's range |
	| `x from …` / `y from … to …`      | the part of the plane shown                                  |
	| `mark zeros, extremes, intersections` (or `mark all`) | marks on the `y =` curves        |
	| `title: …` · `height: 300`        | a title above the plot; its height at full width, in px      |
	| `# …`                             | a comment                                                    |

	This file only reads the text; nothing is evaluated (`plot-model.ts` does that), so a range's ends
	stay expressions (`2*PI()`, `-$a`).

	→ KEY: a line that can't be read is listed in `problems` with its line number and the rest of the
	  block still plots, as a chart's unreadable cells do.
*/

import { variableNameSource } from '../variables/reference'

/** The code block language of a function plot. */
export const plotLanguage = 'oxidian-plot'

/** The variable a kind of curve runs over. */
export const curveParameter = { explicit: 'x', parametric: 't', polar: 'θ' } as const

/** The spellings of the polar angle: `$θ`, and `$theta` for keyboards without θ. */
export const angleNames = ['θ', 'theta'] as const

/** One curve as written. `line` is its (first) line in the block, from 0. */
export type CurveSpec =
	/** `y = f($x)`. */
	| { kind: 'explicit'; y: string; line: number; label: string }
	/** `x = f($t)` with `y = g($t)` on the next line. */
	| { kind: 'parametric'; x: string; y: string; line: number; label: string }
	/** `r = f($θ)`. */
	| { kind: 'polar'; r: string; line: number; label: string }
	/** `f($x, $y) = g($x, $y)`: the points where the two sides are equal. */
	| { kind: 'implicit'; left: string; right: string; line: number; label: string }
	/** A comparison of `$x` and `$y` (`y < SIN($x)`): the points where it holds, shaded. Parsed whole later. */
	| { kind: 'region'; expression: string; line: number; label: string }

/** A `… from A to B` line: both ends are expressions, worked out later. */
export interface RangeSpec {
	from: string
	to: string
	line: number
}

/** What marks a plot asks for. */
export const markKinds = ['zeros', 'extremes', 'intersections'] as const
export type MarkKind = (typeof markKinds)[number]

/** A line that couldn't be read, and why. */
export interface PlotProblem {
	/** Its line in the block, from 0. */
	line: number
	message: string
}

/** A plot block, read. */
export interface PlotSpec {
	title: string | null
	/** Its height at full width, in px (80–2000), or null for the default. */
	height: number | null
	curves: CurveSpec[]
	/**
	 * `$name from … to …` lines, by the name without `$`. For `x`, `t` and `θ` (or `theta`) the curves'
	 * range; for any other name, the range of that variable's slider. A name given twice keeps the last.
	 */
	ranges: Record<string, RangeSpec>
	/** The part of the plane shown, where the block fixes it (`x from …`, `y from …`). */
	view: { x: RangeSpec | null; y: RangeSpec | null }
	/**
	 * `$x in A2` lines, by the variable's name without `$`: on a spreadsheet, the cell its value is put in
	 * while the curve is worked out, so `{{B2}}` reads B2's formula calculated with A2 = `$x`.
	 */
	inputs: Record<string, { cell: string; line: number }>
	marks: MarkKind[]
	problems: PlotProblem[]
}

const curveLine = /^([xyr])\s*=\s*(.+)$/i
const inputLine = new RegExp(`^\\\\?\\$(${variableNameSource})\\s+in\\s+(.+)$`, 'iu')
const rangeLine = new RegExp(`^(\\\\?\\$)?(${variableNameSource})\\s+from\\s+(.+?)\\s+to\\s+(.+)$`, 'iu')
const markLine = /^marks?\s*:?\s+(.+)$/i
const titleLine = /^title\s*:\s*(.*)$/i
const heightLine = /^height\s*:\s*(.+)$/i

/** The words `mark` understands, to the marks they ask for. */
const markWords: Record<string, MarkKind[]> = {
	zeros: ['zeros'],
	zero: ['zeros'],
	roots: ['zeros'],
	extremes: ['extremes'],
	extrema: ['extremes'],
	extreme: ['extremes'],
	intersections: ['intersections'],
	intersection: ['intersections'],
	all: [...markKinds]
}

/**
 * Reads a plot block's text.
 * @param source - the text between the fences
 * @returns what it plots, with every line that couldn't be read in `problems`
 * @example parsePlotSource('y = $x^2\n$x from -2 to 2').curves[0] // { kind: 'explicit', y: '$x^2', line: 0, label: 'y = $x^2' }
 */
export function parsePlotSource(source: string): PlotSpec {
	const spec: PlotSpec = { title: null, height: null, curves: [], ranges: {}, view: { x: null, y: null }, inputs: {}, marks: [], problems: [] }
	const marks = new Set<MarkKind>()
	// An `x = …` waiting for the `y = …` that makes it a parametric curve.
	let pendingX: { x: string; line: number; text: string } | null = null
	const lines = source.split('\n')

	const dropPendingX = () => {
		if (!pendingX) return
		spec.problems.push({ line: pendingX.line, message: '`x = …` needs a `y = …` on the next line: together they draw a curve over $t.' })
		pendingX = null
	}

	lines.forEach((raw, index) => {
		const text = raw.trim()
		if (text === '' || text.startsWith('#') || text.startsWith('//')) return

		const curve = curveLine.exec(text)
		if (curve) {
			const name = curve[1].toLowerCase()
			const expression = curve[2].trim()
			if (name === 'y' && pendingX) {
				spec.curves.push({ kind: 'parametric', x: pendingX.x, y: expression, line: pendingX.line, label: `${pendingX.text}, ${text}` })
				pendingX = null
				return
			}
			dropPendingX()
			if (name === 'x') pendingX = { x: expression, line: index, text }
			else if (name === 'y') spec.curves.push({ kind: 'explicit', y: expression, line: index, label: text })
			else spec.curves.push({ kind: 'polar', r: expression, line: index, label: text })
			return
		}
		dropPendingX()

		const input = inputLine.exec(text)
		if (input) {
			spec.inputs[angleNames.includes(input[1] as never) ? 'θ' : input[1]] = { cell: input[2].trim(), line: index }
			return
		}

		const range = rangeLine.exec(text)
		if (range) {
			const isVariable = !!range[1]
			const name = range[2]
			const value: RangeSpec = { from: range[3].trim(), to: range[4].trim(), line: index }
			if (isVariable) spec.ranges[angleNames.includes(name as never) ? 'θ' : name] = value
			else if (name.toLowerCase() === 'x') spec.view.x = value
			else if (name.toLowerCase() === 'y') spec.view.y = value
			else spec.problems.push({ line: index, message: `Only x and y can be given a range to show. For a variable, write $${name} from … to ….` })
			return
		}

		const mark = markLine.exec(text)
		if (mark) {
			for (const word of mark[1].toLowerCase().split(/[\s,]+/).filter((w) => w && w !== 'and')) {
				const kinds = markWords[word]
				if (kinds) for (const kind of kinds) marks.add(kind)
				else spec.problems.push({ line: index, message: `Unknown mark "${word}". Use zeros, extremes, intersections or all.` })
			}
			return
		}

		const title = titleLine.exec(text)
		if (title) {
			spec.title = title[1].trim() || null
			return
		}

		const height = heightLine.exec(text)
		if (height) {
			const value = Number(height[1].trim().replace(/px$/i, ''))
			if (Number.isFinite(value) && value >= 80 && value <= 2000) spec.height = value
			else spec.problems.push({ line: index, message: 'The height is in px, from 80 to 2000.' })
			return
		}

		const relation = relationCurve(text, index)
		if (relation) {
			spec.curves.push(relation)
			return
		}

		spec.problems.push({ line: index, message: `Can't read "${text}". A plot line is y = …, x = … with y = …, r = …, a range ($x from -5 to 5) or mark ….` })
	})
	dropPendingX()

	spec.marks = markKinds.filter((kind) => marks.has(kind))
	return spec
}

/** A leading bare `x` or `y` before a comparison or `=`: `y < SIN($x)` means `$y < SIN($x)`. */
const bareStart = /^([xy])(\s*(?:<=|>=|<|>|=))/i

/**
 * An implicit curve or a region, from a line that isn't a `y =`, `x =` or `r =` curve: one `=` (not part
 * of `<=` or `>=`) makes an implicit curve; a comparison makes a region. Whether its two sides are maths
 * is `plot-model.ts`'s question.
 * @returns the curve, or null when the line has neither
 */
function relationCurve(text: string, line: number): CurveSpec | null {
	// (A function replacement: a replacement string would read `$1` as a group.)
	const written = text.replace(bareStart, (_, name: string, rest: string) => '$' + name.toLowerCase() + rest)
	const equals = [...written.matchAll(/=/g)].map((m) => m.index!).filter((at) => written[at - 1] !== '<' && written[at - 1] !== '>')
	if (equals.length === 1) {
		const at = equals[0]
		return { kind: 'implicit', left: written.slice(0, at).trim(), right: written.slice(at + 1).trim(), line, label: text }
	}
	if (equals.length === 0 && /[<>]/.test(written)) return { kind: 'region', expression: written, line, label: text }
	return null
}

/**
 * A whole fenced block for a plot, ready to put into a note. Its fence is longer than any run of backticks
 * in the text (a plot's title may hold some), so nothing inside can close it early.
 * @param body - the block's lines
 */
export function plotBlock(body: string): string {
	const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((run) => run[0].length))
	const fence = '`'.repeat(Math.max(3, longest + 1))
	return `${fence}${plotLanguage}\n${body}\n${fence}`
}

/** What **Insert plot** writes: a curve and its range, ready to change. */
export const defaultPlotSource = 'y = SIN($x)\n$x from -2*PI() to 2*PI()\nmark zeros, extremes'
