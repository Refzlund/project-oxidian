import { endsAt, sides } from './drawn-page'
import { holds, shared } from './pieces'
import type { UserPoint, UserRect } from './types'

/*
	──────────────────────────────
	   The letters of a page's text
	──────────────────────────────
	Where the ink of a letter is, as far as its font's size tells, and which letters a part moved from the page was cut
	through (`pieces.ts`). Two readers of a PDF bring them here, `write/cut-through.ts` for a copy and `render/page-text.ts`
	for the view, so that both take the same ones whole.

	→ KEY: a letter counts as marked by how much of its own ink band a mark has, not by its middle: the upper half of a
	  figure can be read on a part, and then its lower half can beside the part's old place.
*/

/** The band a letter's ink fills, along its line and up from it, whichever way it's turned: a corner, and the two sides from there. */
interface InkBand {
	origin: UserPoint
	across: UserPoint
	up: UserPoint
}

/** A letter of a page's text. */
export interface Letter {
	/** The box its whole type fills: what hides all of it. */
	type: UserRect
	/** The box its ink may reach in, an accent and a tail with it: when a mark has all of that, nothing of it is left. */
	reach: UserRect
	band: InkBand
	/** Whether it's in the file, but isn't drawn (words recognised in a scan). */
	unseen?: boolean
}

/** How far from the line ink goes, in shares of the type's size: a capital's top and a tail's end. */
const ink = { top: 0.72, tail: -0.22 }

/** The same, at the most: of plain letters, and of those with an accent or a tail (or that nobody knows). */
const farthestInk = { top: 0.8, accent: 1, foot: -0.03, tail: -0.25 }

/** The plain letters and signs with a tail under the line. */
const tailed = /[gjpqyQ,;()[\]{}|/\\_$@]/

/** The accents that go under a letter (combining: a cedilla, a dot below). */
const underneath = /[\u0316-\u0333]/

/** Letters without accents, figures and common signs. */
const plain = /^[\x21-\x7e]$/

/**
 * A letter as its ink lies on the page.
 * @param char - the letter; '' when nobody knows which it is
 * @param place - where a point of its type is: how far along the letter (0 where it begins, 1 where it ends), and how far
 *   up from its line, in shares of the type's size
 */
export function letterAt(char: string, type: UserRect, place: (along: number, up: number) => UserPoint): Letter {
	const [base, ...marks] = char.normalize('NFD')
	const isPlain = plain.test(char)
	const hasTail = !plain.test(base ?? '') || tailed.test(base) || marks.some((mark) => underneath.test(mark))
	const [low, high] = [hasTail ? ink.tail : 0, ink.top]
	const [origin, right, top] = [place(0, low), place(1, low), place(0, high)]
	const [foot, head] = [isPlain && !hasTail ? farthestInk.foot : farthestInk.tail, isPlain ? farthestInk.top : farthestInk.accent]
	const corners = [place(0, foot), place(1, foot), place(0, head), place(1, head)]
	const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)]
	return {
		type,
		reach: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
		band: { origin, across: { x: right.x - origin.x, y: right.y - origin.y }, up: { x: top.x - origin.x, y: top.y - origin.y } }
	}
}

/**
 * How much of a letter's ink band a rectangle has, 0 to 1: the lesser of its share along the letter and up from its
 * line, whichever way the letter is turned.
 */
export function shareIn({ origin, across, up }: InkBand, [l, b, r, t]: UserRect): number {
	const area = across.x * up.y - across.y * up.x
	if (Math.abs(area) < 1e-9) return 0
	/** The rectangle's corners as the band has them: 0 to 1 in it, both ways. */
	let corners = [
		[l, b],
		[r, b],
		[r, t],
		[l, t]
	].map(([x, y]) => [((x - origin.x) * up.y - (y - origin.y) * up.x) / area, ((y - origin.y) * across.x - (x - origin.x) * across.y) / area])
	// (What's left of it, cut off along each side of the band in turn.)
	for (const [way, end] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
		const isIn = (corner: number[]) => (end ? corner[way] <= 1 : corner[way] >= 0)
		corners = corners.flatMap((corner, i) => {
			const before = corners.at(i - 1)!
			if (isIn(corner) === isIn(before)) return isIn(corner) ? [corner] : []
			const share = (end - before[way]) / (corner[way] - before[way])
			const crossing = [0, 1].map((k) => before[k] + share * (corner[k] - before[k]))
			return isIn(corner) ? [crossing, corner] : [crossing]
		})
		if (!corners.length) return 0
	}
	const extent = (way: 0 | 1) => Math.max(...corners.map((corner) => corner[way])) - Math.min(...corners.map((corner) => corner[way]))
	return Math.min(extent(0), extent(1))
}

/**
 * How much of a letter's band a mark has to have for the letter to be marked: with less, it may be another line's that a
 * hand's drag touched. More where the text may only stand for something drawn at it (words recognised in a scan are up to a
 * few points off): that's looked for by itself (`drawn-past.ts`).
 */
const marked = { surely: 0.25, about: 0.5 }

/**
 * Which letters each mark has to take whole: those it marks that a part was cut through, or that the mark ends in at a
 * part's edge.
 * @param isSure - whether a letter is certainly what's seen at its place
 */
export function lettersCut(letters: readonly Letter[], parts: readonly UserRect[], marks: readonly UserRect[], isSure: (letter: Letter) => boolean = () => true): Letter[][] {
	return marks.map((mark) => {
		const near = parts.filter((part) => shared(part, mark))
		return letters.filter((letter) => {
			const { reach, band } = letter
			if (!shared(mark, reach) || holds(mark, reach)) return false
			const share = shareIn(band, mark)
			if (share < marked.surely || (share < marked.about && !isSure(letter))) return false
			return near.some((part) => (shared(part, reach) && !holds(part, reach)) || sides.some((side) => endsAt(mark, part, side) !== null && (side < 2 ? reach[side] < mark[side] : reach[side] > mark[side])))
		})
	})
}

/** Whether the middle of each of these is under one of the others. */
export const areUnder = (rects: readonly UserRect[], others: readonly UserRect[]): boolean =>
	rects.every(([l, b, r, t]) => {
		const [x, y] = [(l + r) / 2, (b + t) / 2]
		return others.some((rect) => rect[0] <= x && x <= rect[2] && rect[1] <= y && y <= rect[3])
	})

/** Boxes of letters, those on one line that touch joined into one. */
export function joined(boxes: readonly UserRect[]): UserRect[] {
	const lines: UserRect[] = []
	for (const box of boxes) {
		const line = lines.find((other) => isOneLine(other, box))
		if (!line) lines.push([...box])
		else for (const side of sides) line[side] = side < 2 ? Math.min(line[side], box[side]) : Math.max(line[side], box[side])
	}
	return lines
}

/** Whether two boxes are on one line (overlap by half the lower one's height) and touch. */
function isOneLine(a: UserRect, b: UserRect): boolean {
	const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
	return Math.max(a[0], b[0]) <= Math.min(a[2], b[2]) && overlap >= Math.min(a[3] - a[1], b[3] - b[1]) / 2
}
