import { hasToBeSeen, whatCrosses } from './cut-edges'
import { farthest, type DrawnPage, type Side } from './drawn-page'
import { drawnPast, type CutFrom } from './drawn-past'
import { grown, touches, withoutBars, type Shapes } from './drawn-shapes'
import { joined, lettersCut, type Letter } from './letters'
import type { UserRect } from './types'

/*
	──────────────────────────────
	  What marks take beside a part
	──────────────────────────────
	A part moved from a page (`pieces.ts`) may be cut through its letters: what it didn't take of them is still where they
	were, beside it. Marked for redaction on the part, words have to go whole, or their tops can be read there. This finds
	what the marks have to take besides. Pure, and one for both: a copy asks as it's written (`write/cut-through.ts`), the
	view as a mark is made (`view/area-marks.ts`), so that what's shown as marked is what goes.

	→ KEY: letters the page has as text are known, and taken by how much of them is marked (`letters.ts`).
	→ KEY: letters may also be pictures or drawn shapes, which only looking at the page finds (`drawn-past.ts`), on every
	  page whether it has text or not. Its text is left out of that, except where something is drawn at it: there it may only
	  stand for letters in a picture, or be what they were written over.
	→ KEY: both can be wrong, so whether a person has to look at the page is found without either (`cut-edges.ts`).
	→ NOTE: only what's at the marks' edges matters, however much there is on the page: a mark may be over all of a map.
*/

/** What's known of a page parts were moved from. */
export interface PageSeen {
	/** The page as drawn, or as much of it as reaches past the marks; null when it can't be. */
	pixels: DrawnPage | null
	letters: readonly Letter[]
	shapes: Shapes
}

/** What marks have to take besides. */
export interface Besides {
	/** The letters of the text each mark has to take whole. */
	letters: UserRect[][]
	/** What's drawn past the edges each mark ends at. */
	drawn: UserRect[][]
	/** Whether that goes on too far to tell what of it is marked: it's taken for a line's height. */
	unsure: boolean
	/** Whether a person has to look at the page (as when it can't be drawn). */
	look: boolean
}

/** What marks on a page have to take besides, where parts were cut through what's marked (see the file's notes). */
export function besideParts({ pixels, letters, shapes }: PageSeen, parts: readonly CutFrom[], marks: readonly UserRect[]): Besides {
	const cuts = parts.map(({ from }) => from.rect)
	const isAtEdge = (box: UserRect) => marks.some((mark) => touches(mark, box, farthest * 2) && !isWithin(mark, box))
	const near = withoutBars({ letters: shapes.letters.filter(isAtEdge), plain: shapes.plain.filter(isAtEdge) })
	const text = letters.filter(({ type }) => isAtEdge(type))
	const sure = new Set(text.filter(({ type, unseen }) => !unseen && !near.letters.some((box) => touches(type, box, 1))))

	const cut = lettersCut(text, cuts, marks, (letter) => sure.has(letter)).map((each) => joined(each.map(({ type }) => type)))
	if (!pixels) return { letters: cut, drawn: marks.map(() => []), unsure: false, look: true }
	const all = [...marks, ...cut.flat()]
	// (Where all that meets an edge is text and a table there's nothing to look for; nor where a table goes on across it.)
	const isPlain = (mark: UserRect, part: UserRect, side: Side) => !near.letters.some((box) => touches(edgeOf(mark, part, side), box)) || whatCrosses(pixels, mark, side) === 'plain'
	const { past, unsure } = drawnPast(
		pixels,
		[...sure].map(({ type }) => type),
		parts,
		all,
		isPlain
	)

	// (What's past a mark's letters is that mark's.)
	const drawn = marks.map((_, i) => past[i])
	let next = marks.length
	for (const [i, boxes] of cut.entries()) for (const _ of boxes) drawn[i].push(...past[next++])
	return { letters: cut, drawn, unsure, look: hasToBeSeen(pixels, cuts, marks) }
}

/** Whether a box is in a mark, away from its edges. */
const isWithin = (mark: UserRect, box: UserRect) => box[0] > mark[0] + 1 && box[1] > mark[1] + 1 && box[2] < mark[2] - 1 && box[3] < mark[3] - 1

/** The strip where a mark ends at a part's edge: from right within the mark to right past both. */
function edgeOf(mark: UserRect, part: UserRect, side: Side): UserRect {
	const strip = grown(mark, 1)
	const outer = side < 2 ? Math.min(mark[side], part[side]) - 2 : Math.max(mark[side], part[side]) + 2
	strip[side] = outer
	strip[(side + 2) % 4] = side < 2 ? mark[side] + 2 : mark[side] - 2
	return strip
}
