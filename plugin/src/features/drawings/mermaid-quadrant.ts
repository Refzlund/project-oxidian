/*
	──────────────────────────────
	   Mermaid quadrant charts
	──────────────────────────────
	Reads a Mermaid `quadrantChart` into shapes: a square of four rectangles labelled with their
	quadrants' text, the axes' labels along its bottom and left edges, the title above, and each point
	a small circle at its place with its name below it.

	→ KEY: quadrants are numbered as Mermaid numbers them: 1 top right, 2 top left, 3 bottom left,
	  4 bottom right. A point at [x, y] (each 0 to 1) sits x along from the left edge and y up from
	  the bottom edge.
	→ NOTE: as in Mermaid, with points on the chart the quadrants' text sits at their tops and the axis
	  labels at the start of their halves; without points both are centred.
	→ NOTE: a point and its name are grouped, so they move together; the y-axis labels are text turned
	  a quarter turn, reading upwards as in Mermaid.
*/

import { coloursOf, labelText, MermaidError, plainLabel, quoteOf, settingValue, Shapes, statementsOf, type MeasureLabel, type MermaidResult } from './mermaid-common'
import type { Point } from './geometry'

/** The side of the square of quadrants (Mermaid's chart is 500 across, axes and title included). */
const side = 400
/** Mermaid's sizes: point radius, title, axis and quadrant text, point names. */
const sizes = { radius: 5, title: 20, label: 16, point: 12 }
/** Room between the square and the text around it. */
const gap = 8
/** Quadrant fills: tints of the accent colour, strongest in quadrant 1, as Mermaid shades them from its main colour. */
const quadrantFills = ['accent', 'accent/70', 'accent/50', 'accent/30']

/** How a point is drawn, from its own styles or its class's (Mermaid's `color`, `radius`, `stroke-color`, `stroke-width`). */
interface PointStyle {
	/** Its fill, `#rrggbb`. */
	fill?: string
	/** Its radius. */
	radius?: number
	/** Its outline's colour, `#rrggbb`. */
	stroke?: string
	/** Its outline's width. */
	strokeWidth?: number
}

/** A point as read. */
interface QuadrantPoint {
	/** Its name (Markdown), drawn below it. */
	name: string
	/** Its place: 0 at the left (bottom) edge, 1 at the right (top). */
	x: number
	y: number
	/** Its own styles. */
	style: PointStyle
	/** Its class's name (`:::name`), when it has one. */
	className?: string
}

/** Everything a quadrant chart's code says. */
interface QuadrantChart {
	/** Drawn centred above the square (Markdown). */
	title?: string
	/** The x-axis's left and right labels, the y-axis's bottom and top ones; empty when not given. */
	axes: { left: string; right: string; bottom: string; top: string }
	/** Each quadrant's text, quadrant 1 first. */
	quadrants: string[]
	/** The points, in the order written (later ones drawn above earlier ones). */
	points: QuadrantPoint[]
	/** Point classes by name (`classDef`). */
	classes: Map<string, PointStyle>
}

/**
 * Text as the chart shows it: a quoted label without its quotes, read as Mermaid reads labels; plain
 * text with Markdown's special characters escaped so it shows as written. A Markdown string stays Markdown.
 */
function shownText(raw: string): string {
	const trimmed = raw.trim()
	const markdown = /^"`[\s\S]*`"$/.test(trimmed)
	const text = labelText(trimmed)
	return markdown ? text : plainLabel(text)
}

/**
 * Reads point styles (`radius: 12, color: #ff3300, stroke-color: #10f0f0, stroke-width: 5px`).
 * @param warnings - Gets a sentence for a style the canvas leaves out.
 */
function readStyle(list: string, warnings: Set<string>): PointStyle {
	const style: PointStyle = {}
	for (const part of list.split(',')) {
		if (!part.trim()) continue
		const [key, ...rest] = part.split(':')
		const value = rest.join(':').trim()
		const name = key.trim().toLowerCase()
		const size = Number(value.replace(/px$/i, ''))
		// (`coloursOf` reads and normalises a fill; a point's colours are plain fills.)
		const colour = coloursOf(`fill:${value}`).colours.fill
		if (name === 'radius' && size > 0) style.radius = size
		else if (name === 'stroke-width' && size >= 0) style.strokeWidth = size
		else if (name === 'color' && colour) style.fill = colour
		else if (name === 'stroke-color' && colour) style.stroke = colour
		else warnings.add('Point styles other than color, radius, stroke-color and stroke-width (with colours as #rgb or #rrggbb) were left out.')
	}
	return style
}

/**
 * Reads the code into a chart.
 * @param warnings - Gets a sentence for each kind of thing left out.
 * @throws MermaidError when the code isn't a quadrant chart.
 */
function readChart(source: string, warnings: Set<string>): QuadrantChart {
	const statements = statementsOf(source)
	const header = statements.length ? /^quadrantChart(?![\w-])/i.exec(statements[0]) : null
	if (!header) throw new MermaidError('This doesn’t look like a Mermaid quadrant chart: it should start with “quadrantChart”.')
	const body = [statements[0].slice(header[0].length).trim(), ...statements.slice(1)].filter(Boolean)
	const chart: QuadrantChart = { axes: { left: '', right: '', bottom: '', top: '' }, quadrants: ['', '', '', ''], points: [], classes: new Map() }

	for (let i = 0; i < body.length; i++) {
		const statement = body[i]
		const titled = /^title\b\s*(.*)$/is.exec(statement)
		const axis = /^([xy])-axis\b\s*(.*?)(?:\s*--+>\s*(.*))?$/is.exec(statement)
		const quadrant = /^quadrant-([1-4])\b\s*(.*)$/is.exec(statement)
		const classDef = /^classDef\s+(\S+)\s+(.+)$/is.exec(statement)
		const point = /^(.+?)(?::::(\w+))?\s*:\s*\[\s*([^,\]]+?)\s*,\s*([^\]]+?)\s*\]\s*(.*)$/s.exec(statement)
		if (/^acc(Title|Descr)\s*:/i.test(statement)) continue
		if (/^accDescr\s*\{/i.test(statement)) {
			// A description in braces runs over lines (each a statement here) to its closing brace.
			while (!body[i].includes('}') && i + 1 < body.length) i++
			continue
		}
		if (titled) chart.title = shownText(titled[1]) || undefined
		else if (axis && axis[1].toLowerCase() === 'x') chart.axes = { ...chart.axes, left: shownText(axis[2]), right: shownText(axis[3] ?? '') }
		else if (axis) chart.axes = { ...chart.axes, bottom: shownText(axis[2]), top: shownText(axis[3] ?? '') }
		else if (quadrant) chart.quadrants[Number(quadrant[1]) - 1] = shownText(quadrant[2])
		else if (classDef) chart.classes.set(classDef[1], readStyle(classDef[2], warnings))
		else if (point && inUnitRange(point[3]) && inUnitRange(point[4])) {
			chart.points.push({
				name: shownText(point[1]),
				x: Number(point[3]),
				y: Number(point[4]),
				style: readStyle(point[5], warnings),
				...(point[2] ? { className: point[2] } : {})
			})
		} else warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
	}
	return chart
}

/** Whether text is a number from 0 to 1, as a point's place must be. */
function inUnitRange(text: string): boolean {
	const value = Number(text)
	return text.trim() !== '' && value >= 0 && value <= 1
}

/**
 * The canvas's shapes for Mermaid `quadrantChart` code: four rectangles with their quadrants' text, the
 * axis labels beside them, the title above, and each point a circle with its name below.
 * @throws MermaidError when the code isn't a quadrant chart or says nothing at all.
 */
export function quadrantToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const shapes = new Shapes(random)
	const chart = readChart(source, shapes.warnings)
	chart.title ??= settingValue(source, 'title')
	const said = [chart.title, ...Object.values(chart.axes), ...chart.quadrants].some(Boolean) || chart.points.length > 0
	if (!said) throw new MermaidError('This quadrant chart is empty: it has no title, labels or points to draw.')

	const half = side / 2
	const pointed = chart.points.length > 0
	const labelHeight = measure('Ag', sizes.label).h
	const titleSize = chart.title ? measure(chart.title, sizes.title) : { w: 0, h: 0 }
	// The square sits right of the turned y-axis labels and below the title.
	const left = chart.axes.bottom || chart.axes.top ? labelHeight + gap : 0
	const top = chart.title ? titleSize.h + 2 * gap : 0

	if (chart.title) shapes.text({ x: left + half - titleSize.w / 2, y: 0, ...titleSize }, chart.title, { fontSize: sizes.title })

	// Quadrant 1 is the top right, then counter-clockwise: 2 top left, 3 bottom left, 4 bottom right.
	const corners = [
		{ x: left + half, y: top },
		{ x: left, y: top },
		{ x: left, y: top + half },
		{ x: left + half, y: top + half }
	]
	corners.forEach((corner, i) => {
		shapes.box('rectangle', { ...corner, w: half, h: half }, chart.quadrants[i], { fill: quadrantFills[i], valign: pointed ? 'top' : 'middle' })
	})

	// The x-axis labels under each half: from its start with points on the chart, else centred.
	const xLabel = (text: string, halfStart: number) => {
		if (!text) return
		const size = measure(text, sizes.label)
		const x = pointed ? halfStart + gap / 2 : halfStart + half / 2 - size.w / 2
		shapes.text({ x, y: top + side + gap / 2, ...size }, text, { fontSize: sizes.label })
	}
	xLabel(chart.axes.left, left)
	xLabel(chart.axes.right, left + half)
	// The y-axis labels beside each half, turned to read upwards: from its bottom with points, else centred.
	const yLabel = (text: string, halfBottom: number) => {
		if (!text) return
		const size = measure(text, sizes.label)
		const middle = pointed ? halfBottom - gap / 2 - size.w / 2 : halfBottom - half / 2
		// (A turned box keeps its unturned size, turned about its centre.)
		shapes.text({ x: left - gap / 2 - size.h / 2 - size.w / 2, y: middle - size.h / 2, ...size }, text, { fontSize: sizes.label, angle: -90 })
	}
	yLabel(chart.axes.bottom, top + side)
	yLabel(chart.axes.top, top + half)

	for (const point of chart.points) {
		const classStyle = point.className ? chart.classes.get(point.className) : undefined
		if (point.className && !classStyle) shapes.warnings.add('A point’s class that was never defined (classDef) was left out.')
		// As in Mermaid, a point's own styles come before its class's.
		const style = { ...classStyle, ...point.style }
		const radius = style.radius ?? sizes.radius
		const centre = { x: left + point.x * side, y: top + (1 - point.y) * side }
		const group = shapes.freshId()
		shapes.box('ellipse', { x: centre.x - radius, y: centre.y - radius, w: 2 * radius, h: 2 * radius }, '', {
			fill: style.fill ?? 'accent',
			stroke: style.stroke ?? (style.fill ? style.fill : 'accent'),
			strokeWidth: style.strokeWidth ?? 2,
			groups: [group]
		})
		const name = measure(point.name, sizes.point)
		shapes.text({ x: centre.x - name.w / 2, y: centre.y + radius + gap / 2, ...name }, point.name, { fontSize: sizes.point, groups: [group] })
	}
	return shapes.result(at, 'This quadrant chart is empty: it has no title, labels or points to draw.')
}
