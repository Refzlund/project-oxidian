import type { UserPoint, UserRect } from './types'

/*
	──────────────────────────────
	   What may be a drawn letter
	──────────────────────────────
	Of what a page draws besides its text, where letters may be: pictures, and shapes that aren't plainly a line or a cell
	of a table. Text under or over any of it says nothing certain about what's seen there: figures drawn over typed
	underscores, say, or a signature across a line. Pure; two readers of a page's content bring its paths here, so that
	what's marked in the view and what a copy removes are told by one rule: `write/content.ts` and `render/drawn-on-page.ts`.
*/

/** One outline of a path, in user space: from where it begins, up to where the next does. */
export interface Outline {
	/** Its points, a curve's control points too. */
	points: UserPoint[]
	/** Whether any of it is a curve. */
	curved: boolean
}

/** How wide and high a block is that no letter has in one piece (points): a stroke of the largest titles is thinner. */
const block = 12

/** How long a bar is that no letter has (points), however thick. */
export const longestBar = 72

/** Whether something straight is too long, and for that too thin, to be a stroke of a letter (sizes in points). */
export const isLine = (length: number, thick: number): boolean => length >= 24 && length >= thick * 40

/** Whether a solid upright rectangle is a line, a bar or a block of colour, not a letter or a stroke of one. */
function isPlain([l, b, r, t]: UserRect): boolean {
	const [thick, length] = [Math.min(r - l, t - b), Math.max(r - l, t - b)]
	return thick >= block || length >= longestBar || isLine(length, thick)
}

/** Where a page draws something besides its text, in user space. */
export interface Shapes {
	/** What may be letters. */
	letters: UserRect[]
	/** What plainly is a line, a bar or a block of colour (a table's). */
	plain: UserRect[]
}

/** How a path is painted. */
export interface Painted {
	/** Whether it's filled: a rectangle that isn't is only its four sides. */
	fill: boolean
	/** How thick its line is, in user space; 0 when it has none. */
	line: number
	/** Whether it's filled with a pattern, which may be of letters whatever its shape. */
	pattern: boolean
}

/** Adds where a painted path is to what its page draws, each of its outlines by itself. */
export function addPath(to: Shapes, outlines: readonly Outline[], { fill, line, pattern }: Painted): void {
	for (const { points, curved } of outlines) {
		// (Only gone to, a point paints nothing.)
		if (points.length < 2) continue
		const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)]
		const [l, b, r, t] = [lowest(xs), lowest(ys), highest(xs), highest(ys)]
		if (pattern || curved || !isUpright(points, [l, b, r, t])) {
			// (As far as its line reaches, at a sharp corner too.)
			to.letters.push(grown([l, b, r, t], line))
			continue
		}
		const sides: UserRect[] = fill || r - l < 0.01 || t - b < 0.01 ? [[l, b, r, t]] : [[l, b, l, t], [r, b, r, t], [l, b, r, b], [l, t, r, t]]
		for (const side of sides.map((each) => grown(each, line / 2))) (isPlain(side) ? to.plain : to.letters).push(side)
	}
}

/** Whether an outline is an upright rectangle or a straight line along or up the page: every point a corner of its box, each beside the next. */
function isUpright(points: readonly UserPoint[], [l, b, r, t]: UserRect): boolean {
	const same = (a: number, b: number) => Math.abs(a - b) < 0.01
	return points.every((point, i) => {
		const next = points[(i + 1) % points.length]
		return (same(point.x, l) || same(point.x, r)) && (same(point.y, b) || same(point.y, t)) && (same(point.x, next.x) || same(point.y, next.y))
	})
}

/** A rectangle with room around it on every side. */
export const grown = ([l, b, r, t]: UserRect, room: number): UserRect => [l - room, b - room, r + room, t + room]

/** (Of any number of values: `Math.min(...values)` takes only so many.) */
const lowest = (values: readonly number[]) => values.reduce((least, value) => Math.min(least, value), Infinity)
const highest = (values: readonly number[]) => values.reduce((most, value) => Math.max(most, value), -Infinity)

/** Whether two rectangles are over or right beside each other, `room` points between them at most. */
export const touches = (a: UserRect, b: UserRect, room = 0): boolean => a[0] <= b[2] + room && b[0] <= a[2] + room && a[1] <= b[3] + room && b[1] <= a[3] + room

/** Those of a page's letters (or words) whose text is certainly what's seen there: nothing drawn is at them, or a point from them. */
export const certain = <T>(letters: readonly T[], boxOf: (letter: T) => UserRect, drawn: readonly UserRect[]): T[] => letters.filter((letter) => !drawn.some((box) => touches(boxOf(letter), box, 1)))
