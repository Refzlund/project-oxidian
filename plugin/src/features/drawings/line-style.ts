import { isArc } from './ellipse-arc'
import { isPath, isStroke, type DrawingElement, type HeadType, type StrokeEdges, type StrokeStyle } from './model'

/** Line patterns, in the order the picker shows them. */
export const strokeStyles: readonly { value: StrokeStyle; label: string }[] = [
	{ value: 'solid', label: 'Solid' },
	{ value: 'dashed', label: 'Dashed' },
	{ value: 'dashed-short', label: 'Short dashes' },
	{ value: 'dashed-long', label: 'Long dashes' },
	{ value: 'dashed-wide', label: 'Dashes, wide gaps' },
	{ value: 'dash-dot', label: 'Dash and dot' },
	{ value: 'dotted', label: 'Dotted' },
	{ value: 'dotted-wide', label: 'Dots, wide gaps' }
]

/** How long a dot is as a dash: next to nothing, so its round ends make the dot. */
export const dotLength = 0.1

/**
 * A pattern's dashes and gaps for a line `width` thick, or null for a solid line.
 *
 * → KEY: the lengths are for round ends, which reach half a width past each dash. With square edges nothing does, so
 *   that width goes from the gaps to the dashes: the pattern keeps its rhythm and its look, and a dot (`dotLength`,
 *   which flat ends would draw as nothing) becomes a square dot. The pattern's length, which its motion runs over
 *   (`flowCss`), stays the same.
 */
export function dashArray(style: StrokeStyle | string | undefined, width: number, edges?: StrokeEdges): number[] | null {
	const pattern = roundDashes(style, width)
	if (!pattern || edges !== 'square') return pattern
	return pattern.map((length, i) => (i % 2 ? length - width : length + width))
}

/**
 * @description A pattern's dashes and gaps for a pen stroke. A pen under 1 unit was drawn zoomed in, where it's as
 *   thick on screen as any: its pattern is a 1-unit pen's, scaled down, rather than held at the least a thin line gets.
 * @param size - the stroke's pen size, in drawing units
 */
export function strokeDashes(style: StrokeStyle | string | undefined, size: number): number[] | null {
	const scale = Math.min(1, size)
	return dashArray(style, Math.max(1, size))?.map((length) => length * scale) ?? null
}

/** A pattern's dashes and gaps, drawn with round ends. */
function roundDashes(style: StrokeStyle | string | undefined, width: number): number[] | null {
	const w = Math.max(1, width)
	// (Dots of a line thinner than 1 come closer together with it, or they'd be too far apart to read as a line.)
	const apart = Math.max(0.5, width)
	switch (style) {
		case 'dashed':
			return [w * 4, w * 3]
		case 'dashed-short':
			return [w * 2, w * 2]
		case 'dashed-long':
			return [w * 8, w * 3]
		case 'dashed-wide':
			return [w * 4, w * 6]
		case 'dash-dot':
			return [w * 5, w * 2.5, dotLength, w * 2.5]
		case 'dotted':
			return [dotLength, apart * 2.5]
		case 'dotted-wide':
			return [dotLength, apart * 5]
		default:
			return null
	}
}

/** How an element's line meets its ends and its corners, as SVG and canvas name it (`strokeEdges`). */
export interface EdgeLook {
	cap: 'round' | 'butt'
	join: 'round' | 'miter'
}

/**
 * The ends and corners an element's line is drawn with, everywhere it's drawn (the editor, a PDF's embeds, its
 * thumbnails and its saved copy). Square ends are cut at the line's end points rather than half a width past them:
 * a line drawn over a form's ruled line is as long as it was drawn.
 */
export const edgeLook = (el: Pick<DrawingElement, 'strokeEdges'>): EdgeLook => (el.strokeEdges === 'square' ? { cap: 'butt', join: 'miter' } : { cap: 'round', join: 'round' })

/**
 * Whether an element's line has ends or corners `strokeEdges` changes: lines, polygons, diamonds and slices, and any
 * dashed line (each dash has ends). Not pen strokes, whose ends are the ink's, nor a solid rectangle, whose corners
 * are its `radius`, or a whole solid ellipse, which has none.
 */
export function hasEdges(el: DrawingElement): boolean {
	if (isStroke(el)) return false
	if (isPath(el) || el.type === 'diamond' || (el.type === 'ellipse' && isArc(el))) return true
	return (el.type === 'rectangle' || el.type === 'ellipse') && !!dashArray(el.strokeStyle, el.strokeWidth ?? 2)
}

/** How fast dashes move along a line (`flow`, 1–3; negative runs backwards), in drawing units a second. */
export const flowSpeeds: readonly { value: number; label: string; unitsPerSecond: number }[] = [
	{ value: 0, label: 'Still', unitsPerSecond: 0 },
	{ value: 1, label: 'Slow', unitsPerSecond: 16 },
	{ value: 2, label: 'Medium', unitsPerSecond: 40 },
	{ value: 3, label: 'Fast', unitsPerSecond: 90 }
]

/** The CSS that moves a dashed line's dashes, or undefined when it's still (or solid). */
export function flowCss(style: StrokeStyle | string | undefined, width: number, flow: number | undefined): string | undefined {
	const dashes = dashArray(style, width)
	const speed = flowSpeeds.find((s) => s.value === Math.abs(flow ?? 0))
	if (!dashes || !speed?.unitsPerSecond) return undefined
	const period = dashes.reduce((a, b) => a + b, 0)
	return `--oxidian-dash-period: ${period}px; animation-duration: ${(period / speed.unitsPerSecond).toFixed(3)}s; animation-direction: ${flow! < 0 ? 'reverse' : 'normal'}`
}

/** Ends of lines, in the order the picker shows them. */
export const headTypes: readonly { value: HeadType; label: string }[] = [
	{ value: 'none', label: 'None' },
	{ value: 'arrow', label: 'Arrow' },
	{ value: 'triangle', label: 'Filled triangle' },
	{ value: 'triangle-open', label: 'Open triangle' },
	{ value: 'circle', label: 'Filled circle' },
	{ value: 'circle-open', label: 'Open circle' },
	{ value: 'diamond', label: 'Filled diamond' },
	{ value: 'diamond-open', label: 'Open diamond' },
	{ value: 'bar', label: 'Bar' },
	{ value: 'one', label: 'One (and only one)' },
	{ value: 'many', label: 'Many' },
	{ value: 'one-many', label: 'One or many' },
	{ value: 'zero-one', label: 'Zero or one' },
	{ value: 'zero-many', label: 'Zero or many' }
]

/** A piece of a line end: its path, and whether it's filled with the line's colour, the page's, or not. */
export interface HeadPart {
	d: string
	fill: 'none' | 'ink' | 'paper'
}

/** How big a line end is for a line `width` thick. */
export const headSize = (width: number) => 10 + width * 2.5

/** A line end's pieces, with its tip at (0, 0) and the line coming in from the left (−x). */
export function headParts(type: HeadType | string | undefined, size: number): HeadPart[] {
	const s = size
	const f = (n: number) => Math.round(n * 100) / 100
	const bar = (x: number): HeadPart => ({ d: `M${f(x)},${f(-0.45 * s)} L${f(x)},${f(0.45 * s)}`, fill: 'none' })
	const circle = (cx: number, r: number, fill: HeadPart['fill']): HeadPart => ({ d: `M${f(cx - r)},0 a${f(r)},${f(r)} 0 1,0 ${f(2 * r)},0 a${f(r)},${f(r)} 0 1,0 ${f(-2 * r)},0 Z`, fill })
	const crow = (): HeadPart => ({ d: `M${f(-s)},0 L0,${f(-0.5 * s)} M${f(-s)},0 L0,0 M${f(-s)},0 L0,${f(0.5 * s)}`, fill: 'none' })
	const triangle = (fill: HeadPart['fill']): HeadPart => ({ d: `M0,0 L${f(-s)},${f(-0.5 * s)} L${f(-s)},${f(0.5 * s)} Z`, fill })
	const diamond = (fill: HeadPart['fill']): HeadPart => ({ d: `M0,0 L${f(-0.6 * s)},${f(-0.36 * s)} L${f(-1.2 * s)},0 L${f(-0.6 * s)},${f(0.36 * s)} Z`, fill })
	switch (type) {
		case 'arrow':
			return [{ d: `M${f(-0.9 * s)},${f(-0.43 * s)} L0,0 L${f(-0.9 * s)},${f(0.43 * s)}`, fill: 'none' }]
		case 'triangle':
			return [triangle('ink')]
		case 'triangle-open':
			return [triangle('paper')]
		case 'circle':
			return [circle(-0.35 * s, 0.35 * s, 'ink')]
		case 'circle-open':
			return [circle(-0.35 * s, 0.35 * s, 'paper')]
		case 'diamond':
			return [diamond('ink')]
		case 'diamond-open':
			return [diamond('paper')]
		case 'bar':
			return [bar(-0.15 * s)]
		case 'one':
			return [bar(-0.5 * s), bar(-0.85 * s)]
		case 'many':
			return [crow()]
		case 'one-many':
			return [crow(), bar(-1.25 * s)]
		case 'zero-one':
			return [bar(-0.5 * s), circle(-1.15 * s, 0.3 * s, 'paper')]
		case 'zero-many':
			return [crow(), circle(-1.35 * s, 0.3 * s, 'paper')]
		default:
			return []
	}
}
