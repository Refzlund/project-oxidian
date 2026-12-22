import { shared } from './pieces'
import type { UserRect } from './types'

/*
	A page as drawn, and the edges of the parts moved from it (`pieces.ts`) that marks for redaction end at: what both looks
	at such an edge stand on. `drawn-past.ts` finds what a part was cut through there, `cut-edges.ts` whether a person has to
	look at the page. It's told once here which edges those are, and nothing else that both go by.
*/

/** A page, or a piece of one, as drawn: RGBA rows from the top, the page unturned. */
export interface DrawnPage {
	width: number
	height: number
	data: Uint8Array | Uint8ClampedArray
	/** What of the page the pixels cover, in its user space. */
	box: UserRect
}

/** The resolution to look at a page in: the redaction engine's own (`write/redact.ts` `pictureEngine`), so what's blank here is blank in a copy. */
export const lookDpi = 200

/** The furthest past a part's edge that anything counts as cut off by it (points): a line's height. */
export const farthest = 24

/** How many pixels a page has a point. */
export const scaleOf = ({ width, box }: DrawnPage): number => width / (box[2] - box[0])

/** Whole pixels of a page as drawn: from its left and top, to before its right and bottom. */
export interface PixelRect {
	left: number
	top: number
	right: number
	bottom: number
}

/** The pixels a rectangle on a page touches, and `more` around it. */
export function pixelsOf(pixels: DrawnPage, [l, b, r, t]: UserRect, more: number): PixelRect {
	const { box, width, height } = pixels
	const scale = scaleOf(pixels)
	return {
		left: Math.max(0, Math.floor((l - box[0]) * scale) - more),
		top: Math.max(0, Math.floor((box[3] - t) * scale) - more),
		right: Math.min(width, Math.ceil((r - box[0]) * scale) + more),
		bottom: Math.min(height, Math.ceil((box[3] - b) * scale) + more)
	}
}

/** An edge of a rectangle, by its place in one: 0 left, 1 bottom, 2 right, 3 top. */
export type Side = 0 | 1 | 2 | 3
export const sides = [0, 1, 2, 3] as const

/** How far a mark may stop short of a part's edge and still end at it (points): a hand's drag does a little. */
export const near = 3

/** How far past an edge a mark ends at it all the same (points): words marked before they were moved have a mark around them. */
const beyondIt = 6

/**
 * How far past a part's edge a mark ends there, in points (short of it: less than 0); null when it doesn't end at that
 * edge. One that's more beside the part than in it is a mark on the page, which ends where it was meant to.
 * @param short - how far short of the edge it may stop
 */
export function endsAt(mark: UserRect, part: UserRect, side: Side, short = near): number | null {
	const outwards = side < 2 ? -1 : 1
	const beyond = (mark[side] - part[side]) * outwards
	const inside = (part[side] - mark[(side + 2) % 4]) * outwards
	if (!shared(mark, part) || inside < 1 || beyond < -short || beyond > Math.max(beyondIt, inside) || beyond >= farthest) return null
	return beyond
}

/** The pixels past a mark's edge as rows along it, the nearest first; the mark's own are the rows before 0. */
export interface Strip {
	/** Rows past the edge. */
	rows: number
	/** Rows of the mark's own that are looked at too. */
	inner: number
	/** Pixels in a row. */
	length: number
	/** Whether the page ends where the strip does. */
	toPageEdge: boolean
	/** Where a pixel of it is on the page as drawn. */
	place(row: number, along: number): { x: number; y: number }
}

/** The strip past a mark's edge, `depth` pixels deep or up to the page's edge. (The mark has a pixel more on every side, as the redaction engine paints it.) */
export function stripPast(pixels: DrawnPage, mark: UserRect, side: Side, depth: number): Strip {
	const { width, height } = pixels
	const { left, top, right, bottom } = pixelsOf(pixels, mark, 1)
	const upright = side % 2 === 1
	const room = [left, height - bottom, width - right, top][side]
	const place = (row: number, along: number) => {
		if (side === 0) return { x: left - 1 - row, y: top + along }
		if (side === 1) return { x: left + along, y: bottom + row }
		if (side === 2) return { x: right + row, y: top + along }
		return { x: left + along, y: top - 1 - row }
	}
	const [length, across] = upright ? [right - left, bottom - top] : [bottom - top, right - left]
	return { rows: Math.min(depth, room), inner: Math.min(depth, across), length, toPageEdge: room <= depth, place }
}

/** Red, green and blue, by their place in a pixel. */
export const channels = [0, 1, 2] as const

/** The middle one of some values (which this puts in order). */
export const middle = (values: Uint8Array): number => values.sort()[values.length >> 1] ?? 0
