/*
	──────────────────────────────
	  Mermaid pie and XY charts
	──────────────────────────────
	Reads a Mermaid `pie` or `xychart` (`xychart-beta`) into ONE canvas chart element: the drawing's
	own chart, whose rows can be edited like any chart drawn on the canvas, rather than shapes that
	only look like one.

	→ KEY: each chart is a `chart` box holding a `ChartDefinition` with its rows written into it
	  (`{ rows }`, a header row first). A pie is a `pie` (a `doughnut` with Mermaid's `donutHole`); an
	  XY chart is a `column` chart, a `bar` chart when `horizontal`, a `line` chart, or a `combo` with
	  each series drawn `as` it was written when it mixes bars and lines.
	→ NOTE: the chart draws its own axes, so a y-axis range is left to it (with a warning), and points
	  along a numeric x-axis range become rows labelled with their x value, spaced as Mermaid spaces them.
	→ NOTE: `frontMatterOf` reads Mermaid's settings block, which `unwrappedLines` drops. It is shared
	  with the quadrant and packet converters; its true home is `mermaid-common.ts`.
	→ GOTCHA: in a pie `;` doesn't end a statement, but `statementsOf` splits there outside quotes;
	  only a `title` holding `;` is read differently, and that is rare enough to accept.
*/

import type { ChartDefinition, SeriesDefinition } from '../charts/definition'
import type { Point } from './geometry'
import { coloursOf, labelText, MermaidError, quoteOf, settingValue, Shapes, statementsOf, type MeasureLabel, type MermaidResult, type Size } from './mermaid-common'

/*
	──────────────────────────────
	       Reading the code
	──────────────────────────────
*/

/** A number as Mermaid writes one in charts: an optional sign, digits with an optional fraction, or `.5`. */
const numberPattern = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)'

/**
 * Text as an XY chart writes it: in double quotes as it is, else its words with one space between.
 * Character codes and `<br>` are read as everywhere in Mermaid, a line break becoming a space (a
 * chart's labels are one line).
 */
function chartText(raw: string): string {
	const trimmed = raw.trim()
	const quoted = /^"([^"]*)"$/.exec(trimmed)
	const text = quoted ? quoted[1] : trimmed.replace(/\s+/g, ' ')
	return labelText(text).replace(/\s*\n\s*/g, ' ')
}

/** The items of a bracketed list (`a, "b, c", d`), split at commas outside double quotes, each trimmed. */
function listItems(inner: string): string[] {
	const items: string[] = []
	let current = ''
	let quoted = false
	for (const c of inner) {
		if (c === '"') quoted = !quoted
		if (c === ',' && !quoted) {
			items.push(current.trim())
			current = ''
			continue
		}
		current += c
	}
	items.push(current.trim())
	return items
}

/**
 * The accessible description of a chart from its `accDescr` statements (`accDescr: …` or `accDescr { … }`
 * over several lines), else its `accTitle`, and which statements those took.
 * @param statements - The chart's statements, header excluded.
 * @returns The description (none when neither is given), and the indexes of the statements it used.
 */
function accessibility(statements: string[]): { description?: string; used: Set<number> } {
	const used = new Set<number>()
	let title: string | undefined
	let description: string | undefined
	for (let i = 0; i < statements.length; i++) {
		const statement = statements[i]
		const single = /^acc(Title|Descr)\s*:\s*(.*)$/s.exec(statement)
		if (single) {
			used.add(i)
			if (single[1] === 'Title') title = single[2].trim()
			else description = single[2].trim()
			continue
		}
		const block = /^accDescr\s*\{(.*)$/s.exec(statement)
		if (!block) continue
		// A description in braces runs over lines (each a statement here) to its closing brace.
		const parts = [block[1]]
		used.add(i)
		while (!parts[parts.length - 1].includes('}') && i + 1 < statements.length) {
			i++
			used.add(i)
			parts.push(statements[i])
		}
		description = parts.join(' ').replace(/\}.*$/s, '').replace(/\s+/g, ' ').trim()
	}
	const chosen = description || title
	return { ...(chosen ? { description: chosen } : {}), used }
}

/**
 * The code's statements after its header line, the header's own remainder (`pie title Pets`) first.
 * @param header - Matches the header at the start of the first statement.
 * @param notThis - The sentence for code that doesn't start with this header.
 * @returns The statements, and what the header matched.
 * @throws MermaidError with `notThis` when the code doesn't start with the header.
 */
function bodyOf(source: string, header: RegExp, notThis: string): { statements: string[]; header: RegExpExecArray } {
	const statements = statementsOf(source)
	const match = statements.length ? header.exec(statements[0]) : null
	if (!match) throw new MermaidError(notThis)
	const rest = statements[0].slice(match[0].length).trim()
	return { statements: [...(rest ? [rest] : []), ...statements.slice(1)], header: match }
}

/** A chart element's size, never under the canvas's own new chart's (360 × 240). */
function chartSize(wanted: Size): Size {
	return { w: Math.round(Math.max(360, wanted.w)), h: Math.round(Math.max(240, wanted.h)) }
}

/**
 * The result for one chart: a chart element at the diagram's top-left.
 * @param warnings - The sentences gathered while reading the code.
 */
function chartResult(chart: ChartDefinition, size: Size, at: Point, random: () => number, warnings: Set<string>): MermaidResult {
	const shapes = new Shapes(random)
	shapes.box('chart', { x: 0, y: 0, ...size }, '', { chart })
	return shapes.result(at, 'There is no chart to draw.', warnings)
}

/*
	──────────────────────────────
	          Pie charts
	──────────────────────────────
*/

/** One slice of a pie as read. */
interface Slice {
	/** Its label, shown in the legend. */
	label: string
	/** Its size, never negative. */
	value: number
}

/** The legend places Mermaid's `legendPosition` names that a canvas chart also has. */
const legendPlaces: Record<string, ChartDefinition['legend']> = { top: 'top', bottom: 'bottom', right: 'right' }

/**
 * The canvas's chart for Mermaid `pie` code: a pie (a doughnut with `donutHole` set) of the slices in
 * the order written, its title above, each value written by its slice with `showData`.
 * @throws MermaidError when the code has no slices or a slice's value is negative (as Mermaid refuses it).
 */
export function pieToElements(source: string, at: Point, _measure: MeasureLabel, random: () => number): MermaidResult {
	const { statements, header } = bodyOf(source, /^pie(\s+showData)?(?=\s|$)/, 'This doesn’t look like a Mermaid pie chart: it should start with “pie”.')
	const warnings = new Set<string>()
	const { description, used } = accessibility(statements)
	const slices: Slice[] = []
	let title: string | undefined

	for (const [i, statement] of statements.entries()) {
		if (used.has(i)) continue
		const titled = /^title(?:\s+(.*))?$/s.exec(statement)
		if (titled) {
			title = titled[1]?.trim() || undefined
			continue
		}
		const slice = new RegExp(`^("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')\\s*:\\s*(${numberPattern})$`, 's').exec(statement)
		if (!slice) {
			warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
			continue
		}
		const label = labelText(slice[1].slice(1, -1).replace(/\\(.)/g, '$1')).replace(/\s*\n\s*/g, ' ')
		const value = Number(slice[2])
		if (value < 0) throw new MermaidError(`A pie slice can’t be negative, and “${label}” is ${slice[2]}.`)
		// As in Mermaid, a label given twice keeps its first value.
		if (slices.some((existing) => existing.label === label)) {
			warnings.add('A pie slice named twice kept its first value, as in Mermaid.')
			continue
		}
		slices.push({ label, value })
	}
	if (!slices.length) throw new MermaidError('This pie chart has no slices to draw.')

	title ??= settingValue(source, 'title')
	const hole = Number(settingValue(source, 'donutHole') ?? 0)
	const place = settingValue(source, 'legendPosition')
	if (place && !legendPlaces[place]) warnings.add(`The legend was put on the right: a canvas chart can’t put it ${place === 'center' ? 'in the centre' : `on the ${place}`}.`)
	const chart: ChartDefinition = {
		type: hole > 0 ? 'doughnut' : 'pie',
		...(title ? { title } : {}),
		...(description ? { description } : {}),
		data: { rows: [['Label', 'Value'], ...slices.map((slice) => [slice.label, slice.value])] },
		// Mermaid's pie keeps its legend on the right unless told otherwise.
		legend: (place && legendPlaces[place]) || 'right',
		...(header[1] ? { labels: true } : {})
	}
	// The legend on the right lists every slice, so a long list needs a taller chart.
	return chartResult(chart, chartSize({ w: 420, h: 80 + slices.length * 24 }), at, random, warnings)
}

/*
	──────────────────────────────
	           XY charts
	──────────────────────────────
*/

/** One `bar` or `line` series of an XY chart. */
interface Plot {
	/** How it's drawn. */
	kind: 'bar' | 'line'
	/** Its name in the legend; none for a plot Mermaid leaves out of the legend. */
	name?: string
	/** Its values, in order along the x-axis. */
	values: number[]
}

/** What the x-axis of an XY chart holds. */
interface XAxis {
	/** Its title. */
	title?: string
	/** The names along it (`[jan, feb]`); none for a numeric axis. */
	categories?: string[]
	/** The numeric range its values spread over (`0 --> 100`); none for a named axis or no data. */
	range?: { min: number; max: number }
}

/** The rows of an XY chart's data: one label and one cell per series each. */
interface XyRows {
	/** Each row's label along the x-axis. */
	labels: string[]
	/** Per plot, its value in each row; `null` where it has none. */
	columns: (number | null)[][]
}

/** A number as a row's label: as short as it can be written, without the float noise of the steps between. */
const numberLabel = (value: number) => String(Number(value.toPrecision(12)))

/**
 * The rows the plots' values fall in. Named categories are the rows (values past the last category are
 * left out, as Mermaid does); a numeric range spreads each plot's values evenly from its start to its
 * end (as Mermaid does), one row per distinct x; with neither, the rows are the points' numbers, 1 to n.
 * @param warnings - Gets a sentence when values are left out.
 */
function xyRows(plots: Plot[], axis: XAxis, warnings: Set<string>): XyRows {
	if (axis.categories) {
		const count = axis.categories.length
		if (plots.some((plot) => plot.values.length > count)) warnings.add('Values beyond the last x-axis category were left out, as in Mermaid.')
		return { labels: axis.categories, columns: plots.map((plot) => axis.categories!.map((_, i) => plot.values[i] ?? null)) }
	}
	const longest = Math.max(...plots.map((plot) => plot.values.length))
	const { min, max } = axis.range ?? { min: 1, max: longest }
	const xsOf = (plot: Plot) => plot.values.map((_, i) => (plot.values.length === 1 ? min : min + (i * (max - min)) / (plot.values.length - 1)))
	const keys = [...new Set(plots.flatMap((plot) => xsOf(plot).map(numberLabel)))].sort((a, b) => (Number(a) - Number(b)) * (max < min ? -1 : 1))
	const row = new Map(keys.map((key, i) => [key, i]))
	const columns = plots.map((plot) => {
		const cells: (number | null)[] = keys.map(() => null)
		xsOf(plot).forEach((x, i) => (cells[row.get(numberLabel(x))!] = plot.values[i]))
		return cells
	})
	return { labels: keys, columns }
}

/**
 * Reads an `x-axis` or `y-axis` statement's text: a title, then a bracketed list (x only) or a range.
 * @param rest - The statement after its keyword.
 * @returns The axis, or null when the text can't be read.
 */
function readAxis(rest: string): XAxis | null {
	const listed = /^(.*?)\s*\[(.*)\]$/s.exec(rest)
	const ranged = new RegExp(`^(.*?)\\s*(${numberPattern})\\s*-->\\s*(${numberPattern})$`, 's').exec(rest)
	const titleOf = (raw: string) => {
		const title = chartText(raw)
		return title ? { title } : {}
	}
	if (listed) return { ...titleOf(listed[1]), categories: listItems(listed[2]).map(chartText) }
	if (ranged) return { ...titleOf(ranged[1]), range: { min: Number(ranged[2]), max: Number(ranged[3]) } }
	// (A title alone; a stray bracket or arrow means the line is something else.)
	return /[[\]]|-->/.test(rest) ? null : titleOf(rest)
}

/**
 * Reads a `bar` or `line` statement: an optional name, then its values in brackets.
 * @param warnings - Gets a sentence when point labels (`[5 "peak", 6]`) are left out.
 * @returns The plot, or null when the text can't be read.
 */
function readPlot(statement: string, warnings: Set<string>): Plot | null {
	const match = /^(bar|line)\b\s*(.*?)\s*\[(.*)\]$/is.exec(statement)
	if (!match) return null
	const values: number[] = []
	for (const item of listItems(match[3])) {
		const point = new RegExp(`^(${numberPattern})(\\s*"[^"]*")?$`).exec(item)
		if (!point) return null
		if (point[2]) warnings.add('Labels on single points of a line were left out.')
		values.push(Number(point[1]))
	}
	const name = chartText(match[2])
	return { kind: match[1].toLowerCase() as Plot['kind'], ...(name ? { name } : {}), values }
}

/**
 * A colour from Mermaid's `plotColorPalette` as the canvas writes one (`#rrggbb`), or none when it
 * isn't a `#rgb` / `#rrggbb` code.
 */
function paletteColour(value: string): string | undefined {
	// (`coloursOf` reads and normalises a fill; the palette's colours are plain fills.)
	return coloursOf(`fill:${value.trim()}`).colours.fill
}

/**
 * The canvas's chart for Mermaid `xychart` (or `xychart-beta`) code: its `bar` and `line` series over
 * the x-axis's categories (or its numeric range, or the points' numbers), the axis titles and the
 * chart title kept, named series in a legend.
 * @throws MermaidError when the code has no series with values.
 */
export function xychartToElements(source: string, at: Point, _measure: MeasureLabel, random: () => number): MermaidResult {
	const { statements, header } = bodyOf(source, /^xychart(?:-beta)?(?![\w-])(?:\s+(vertical|horizontal)\b)?/i, 'This doesn’t look like a Mermaid XY chart: it should start with “xychart”.')
	const warnings = new Set<string>()
	const horizontal = header[1]?.toLowerCase() === 'horizontal'
	const { description, used } = accessibility(statements)
	const plots: Plot[] = []
	let title: string | undefined
	let xAxis: XAxis = {}
	let yTitle: string | undefined

	for (const [i, statement] of statements.entries()) {
		if (used.has(i)) continue
		const skip = () => warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
		const keyword = /^(title|x-axis|y-axis)\b\s*(.*)$/is.exec(statement)
		const word = keyword?.[1].toLowerCase()
		if (keyword && word === 'title') {
			title = chartText(keyword[2]) || undefined
			continue
		}
		if (keyword) {
			const axis = readAxis(keyword[2])
			// (The y-axis holds numbers only: named categories there make no sense.)
			if (!axis || (word === 'y-axis' && axis.categories)) skip()
			else if (word === 'x-axis') xAxis = axis
			else {
				yTitle = axis.title
				if (axis.range) warnings.add(`The y-axis range (${axis.range.min} to ${axis.range.max}) was left to the chart, which fits its axis to the values.`)
			}
			continue
		}
		const plot = readPlot(statement, warnings)
		if (plot) plots.push(plot)
		else skip()
	}
	if (!plots.some((plot) => plot.values.length)) throw new MermaidError('This XY chart has no bars or lines to draw.')

	const rows = xyRows(plots, xAxis, warnings)
	const kinds = new Set(plots.map((plot) => plot.kind))
	const mixed = kinds.size > 1
	const type = mixed ? 'combo' : kinds.has('line') ? 'line' : horizontal ? 'bar' : 'column'
	if (horizontal && kinds.has('line')) warnings.add('A horizontal XY chart with lines was drawn upright: only the canvas’s bar charts lie on their side.')

	const palette = (settingValue(source, 'plotColorPalette') ?? '').split(',').map(paletteColour)
	const counts = { bar: 0, line: 0 }
	const series: SeriesDefinition[] = plots.map((plot, i) => {
		const color = palette[i]
		return {
			column: i + 1,
			// (An unnamed plot still needs a column name; Mermaid leaves it out of the legend.)
			name: plot.name ?? `${plot.kind === 'bar' ? 'Bar' : 'Line'} ${++counts[plot.kind]}`,
			...(color ? { color } : {}),
			...(mixed ? { as: plot.kind === 'bar' ? 'column' : 'line' } : {})
		}
	})
	title ??= settingValue(source, 'title')
	const axes = { ...(xAxis.title ? { x: xAxis.title } : {}), ...(yTitle ? { y: yTitle } : {}) }
	const chart: ChartDefinition = {
		type,
		...(title ? { title } : {}),
		...(description ? { description } : {}),
		data: { rows: [[xAxis.title ?? '', ...series.map((s) => s.name!)], ...rows.labels.map((label, r) => [label, ...rows.columns.map((column) => column[r])])] },
		series,
		legend: plots.some((plot) => plot.name) ? 'bottom' : 'none',
		...(Object.keys(axes).length ? { axes } : {}),
		...(settingValue(source, 'showDataLabel') === 'true' ? { labels: true } : {})
	}
	// Room for each point along the category axis, so labels don't crowd (Mermaid's own chart is 700 × 500).
	const points = rows.labels.length
	const size = horizontal && !kinds.has('line') ? { w: 480, h: Math.min(800, 100 + points * 32) } : { w: Math.min(960, 100 + points * 48), h: 300 }
	return chartResult(chart, chartSize(size), at, random, warnings)
}
