import type { HeadType, StrokeStyle } from './model'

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

/** A pattern's dashes and gaps for a line `width` thick, or null for a solid line. (Dots are dashes of 0.1 with round caps.) */
export function dashArray(style: StrokeStyle | string | undefined, width: number): number[] | null {
	const w = Math.max(1, width)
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
			return [w * 5, w * 2.5, 0.1, w * 2.5]
		case 'dotted':
			return [0.1, w * 2.5]
		case 'dotted-wide':
			return [0.1, w * 5]
		default:
			return null
	}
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
