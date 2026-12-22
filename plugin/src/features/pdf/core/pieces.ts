import { isPiece, type PieceElement } from '@oxidian/drawing/model'
import { applyMatrix, invertMatrix, type Matrix } from './coords'
import { luminance } from './paper'
import type { Annotation, CoverAnnotation, PageNumber, RedactionAnnotation, UserPoint, UserRect } from './types'

/*
	──────────────────────────────
	   Moved parts of the pages
	──────────────────────────────
	A `piece` (`@oxidian/drawing` `PieceElement`) shows a part of a page somewhere else, on the same page or another.
	It stores where it came from (`from`), never what it looks like: each reader draws it from the PDF. Pure: what a
	piece covers, what is blank in it, where its points go, and which parts of it are marked for redaction.

	→ KEY: a piece is a drawing element, in its own page's user space like any (`core/coords.ts`). Its box is its
	  source as it lies in the SOURCE page's user space, upright: on a page with a `/Rotate` its `angle` is none in the
	  note and the page's turn on the canvas. So one matrix (`pieceMatrix`) takes the source's user space to the
	  piece's, and everything (pixels, text, the PDF copy) goes through it.
	→ KEY: it shows the PDF's own page only, as the page shows it: a cleared area in its source stays cleared in it.
	  Highlights, ink and other pieces lying over the source stay where they are.
	→ KEY: two pieces whose sources overlap: the later one was dragged over a part that was already gone, so that part
	  is blank in it (`gaps`), for as long as another piece still has it. Else it would show slivers of letters nobody
	  saw when they dragged.
	→ KEY: what is marked for redaction never gets out through a piece: a mark over its source counts for it, and a
	  mark over the piece itself counts for its source (`redactedInSource`), as they are the same words. A mark made on
	  a piece is therefore stored on its source at once (`view/area-marks.ts`): it follows the piece wherever that
	  goes, and stays when the piece is deleted. One lying over a piece on the piece's own page was there before it.
*/

/** A moved part of a page as the companion note holds it. */
export type PieceAnnotation = PieceElement & { page: PageNumber; map: number }

/** The moved parts placed on pages, in the note's order. */
export const placedPieces = (annotations: readonly Annotation[]): PieceAnnotation[] => annotations.filter((a): a is Annotation & PieceAnnotation => isPiece(a) && !a.unplaced)

/** Whether a piece covers its original (unless it's set to show too). */
export const coversOriginal = (piece: Pick<PieceElement, 'original'>): boolean => !piece.original

/** What two rectangles share; null when that's nothing (touching edges are nothing). */
export function shared(a: UserRect, b: UserRect): UserRect | null {
	const rect: UserRect = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
	return rect[2] > rect[0] && rect[3] > rect[1] ? rect : null
}

/** What of a rectangle is outside others: as few rectangles as cutting them off one by one leaves, whole rows first. */
export function outside(rect: UserRect, others: readonly UserRect[]): UserRect[] {
	return others.reduce<UserRect[]>(
		(left, other) =>
			left.flatMap((each): UserRect[] => {
				const cut = shared(each, other)
				if (!cut) return [each]
				const around: UserRect[] = [
					[each[0], cut[3], each[2], each[3]],
					[each[0], each[1], each[2], cut[1]],
					[each[0], cut[1], cut[0], cut[3]],
					[cut[2], cut[1], each[2], cut[3]]
				]
				return around.filter(([l, b, r, t]) => r > l && t > b)
			}),
		[rect]
	)
}

/** The box around a rectangle taken through a matrix. */
export function mappedRect(matrix: Matrix, [left, bottom, right, top]: UserRect): UserRect {
	const corners = [
		{ x: left, y: bottom },
		{ x: right, y: bottom },
		{ x: right, y: top },
		{ x: left, y: top }
	].map((p) => applyMatrix(matrix, p))
	const xs = corners.map((p) => p.x)
	const ys = corners.map((p) => p.y)
	return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

/**
 * Where a piece puts its source: the matrix from the source page's user space to the user space of the page the piece
 * is on (sized to its box, turned clockwise by its `angle` about its middle, as every element is).
 * @param piece - as the note stores it (x, y its unturned box's bottom left, y up)
 */
export function pieceMatrix(piece: Pick<PieceElement, 'x' | 'y' | 'w' | 'h' | 'angle' | 'from'>): Matrix {
	const [left, bottom, right, top] = piece.from.rect
	const across = piece.w / (right - left)
	const up = piece.h / (top - bottom)
	const turn = ((piece.angle ?? 0) * Math.PI) / 180
	const cos = Math.cos(turn)
	const sin = Math.sin(turn)
	// (From the piece's middle: the source's own middle lands there.)
	const middle = { x: piece.x + piece.w / 2, y: piece.y + piece.h / 2 }
	const from = { x: (left + right) / 2, y: (bottom + top) / 2 }
	const m = { a: cos * across, b: -sin * across, c: sin * up, d: cos * up }
	return { ...m, e: middle.x - m.a * from.x - m.c * from.y, f: middle.y - m.b * from.x - m.d * from.y }
}

/** The parts of a page whose content a piece has taken away (covered there), one per piece. */
export const takenFrom = (pieces: readonly PieceAnnotation[], page: PageNumber): UserRect[] => pieces.filter((piece) => piece.from.page === page && coversOriginal(piece)).map((piece) => piece.from.rect)

/** Whether a point is in a rectangle. */
const within = (p: UserPoint, [left, bottom, right, top]: UserRect) => p.x >= left && p.x <= right && p.y >= bottom && p.y <= top

/**
 * Which place of the PDF shows at a point on a page: the point's own, the source's under a piece (the last in the
 * note, which is on top), or null where the original is covered.
 */
export function placeShown(pieces: readonly PieceAnnotation[], page: PageNumber, point: UserPoint): { page: PageNumber; point: UserPoint } | null {
	const piece = pieceAt(pieces, page, point)
	if (piece) return { page: piece.from.page, point: applyMatrix(invertMatrix(pieceMatrix(piece)), point) }
	return takenFrom(pieces, page).some((rect) => within(point, rect)) ? null : { page, point }
}

/** The piece under a point on a page (the last in the note, which is on top); null when none. */
export const pieceAt = (pieces: readonly PieceAnnotation[], page: PageNumber, point: UserPoint): PieceAnnotation | null =>
	[...pieces].reverse().find((piece) => piece.page === page && within(applyMatrix(invertMatrix(pieceMatrix(piece)), point), piece.from.rect)) ?? null

/** The piece whose covered original is under a point on a page; null when none. */
export const originalAt = (pieces: readonly PieceAnnotation[], page: PageNumber, point: UserPoint): PieceAnnotation | null =>
	[...pieces].reverse().find((piece) => piece.from.page === page && coversOriginal(piece) && within(point, piece.from.rect)) ?? null

/** How far a rectangle may stick out of another and still count as in it (points): rounding. */
const slack = 0.5

/** Whether `outer` holds `inner`, but for rounding. */
export const holds = (outer: UserRect, inner: UserRect) => outer[0] <= inner[0] + slack && outer[1] <= inner[1] + slack && outer[2] >= inner[2] - slack && outer[3] >= inner[3] - slack

/** A part of a piece's source that is blank in it, and the colour it's painted. */
export interface Blank {
	/** In the source page's user space, within the piece's source. */
	rect: UserRect
	/** `#rrggbb`. */
	color: string
}

/**
 * What is blank in a piece (see the file's notes): the cleared areas over its source, in their own paper's colour, and
 * its `gaps` that another piece still covers, in the piece's.
 * @param annotations - the companion's, every kind
 */
export function blanksIn(piece: PieceAnnotation, annotations: readonly Annotation[]): Blank[] {
	const { page, rect } = piece.from
	const blanks: Blank[] = []
	for (const a of annotations) {
		if (a.type !== 'cover' || a.unplaced || a.page !== page) continue
		const cover = a as CoverAnnotation
		const part = shared(cover.rect, rect)
		if (part) blanks.push({ rect: part, color: cover.paper })
	}
	if (!piece.gaps?.length) return blanks
	const others = takenFrom(
		placedPieces(annotations).filter((other) => other.id !== piece.id),
		page
	)
	for (const gap of piece.gaps) {
		const part = shared(gap, rect)
		if (part && others.some((other) => holds(other, part))) blanks.push({ rect: part, color: piece.paper })
	}
	return blanks
}

/**
 * The part of a piece's source that shows in an area of the page the piece is on.
 * @param area - in that page's user space (it may reach past the page's edge, as a piece may)
 * @returns in the source page's user space; null when the area misses the piece
 */
export function throughPiece(piece: PieceAnnotation, area: UserRect): UserRect | null {
	const matrix = pieceMatrix(piece)
	// (Of two boxes turned against each other, each has to overlap the box around the other: one alone also takes an
	// area past a turned piece's corner.)
	return shared(mappedRect(matrix, piece.from.rect), area) && shared(mappedRect(invertMatrix(matrix), area), piece.from.rect)
}

/** Whether an area of the page a piece is on lies wholly on it, but for rounding. */
export const liesOn = (piece: PieceAnnotation, area: UserRect): boolean => holds(piece.from.rect, mappedRect(invertMatrix(pieceMatrix(piece)), area))

/** The parts of an area about to be moved that other pieces have taken already: the new piece's `gaps`. */
export function gapsIn(rect: UserRect, page: PageNumber, pieces: readonly PieceAnnotation[]): UserRect[] {
	return takenFrom(pieces, page)
		.map((taken) => shared(taken, rect))
		.filter((part) => part !== null)
}

/** A part of a page marked for redaction, and the mark that says so. */
export interface MarkedPart {
	/** In that page's user space. */
	rect: UserRect
	mark: RedactionAnnotation
}

/** The marks for redaction on a page, each rectangle with its mark. */
const markedOn = (annotations: readonly Annotation[], page: PageNumber): MarkedPart[] =>
	annotations.filter((a): a is RedactionAnnotation => a.type === 'redaction' && !a.unplaced && a.page === page).flatMap((mark) => mark.rects.map((rect) => ({ rect, mark })))

/**
 * The parts of a piece's source marked for redaction by marks over the piece where it is now: what's marked there are
 * the source's words, so the source is where they have to be removed.
 * @returns rectangles in the source page's user space, within the piece's source (a copy covers what the piece cut off
 *   its letters too: `write/cut-through.ts`)
 */
export function markedThroughPiece(piece: PieceAnnotation, annotations: readonly Annotation[]): MarkedPart[] {
	return markedOn(annotations, piece.page).flatMap(({ rect, mark }) => {
		const part = throughPiece(piece, rect)
		return part ? [{ rect: part, mark }] : []
	})
}

/**
 * The parts of a piece's source marked for redaction: by marks over the source on its page, and by marks over the
 * piece where it is now (`markedThroughPiece`).
 * @returns rectangles in the source page's user space, within the piece's source; one for each mark's rectangle
 */
export function redactedInSource(piece: PieceAnnotation, annotations: readonly Annotation[]): MarkedPart[] {
	const over = markedOn(annotations, piece.from.page).flatMap(({ rect, mark }) => {
		const part = shared(rect, piece.from.rect)
		return part ? [{ rect: part, mark }] : []
	})
	return [...over, ...markedThroughPiece(piece, annotations)]
}

/**
 * Whether a piece's paper can be made see-through: only light paper. On any other (white words on a blue band), the
 * words may be lighter than the paper, and taking the paper away would take them with it on a white page.
 * @param paper - `#rrggbb`
 */
export const seeThrough = (paper: string): boolean => luminance(paper) >= lightPaper

/** The luminance (WCAG) from which paper counts as light: anything lighter than it is no ink (under 1.4 : 1). */
const lightPaper = 0.7

/** Whether a paper colour is as good as white: nothing to divide it by. */
export const isWhite = (paper: string): boolean => /^#f[c-f]f[c-f]f[c-f]$/i.test(paper)

/** What a piece shows, for whoever draws it from the PDF (`render/piece-picture.ts`, `write/pieces.ts`). */
export interface PieceSource {
	page: PageNumber
	/** In that page's user space. */
	rect: UserRect
	/** `#rrggbb`. */
	paper: string
	blanks: Blank[]
	/** Parts marked for redaction, hatched over it. */
	redacted: UserRect[]
}

/** What a piece shows now, given everything on the pages. */
export const sourceOf = (piece: PieceAnnotation, annotations: readonly Annotation[]): PieceSource => ({
	page: piece.from.page,
	rect: piece.from.rect,
	paper: piece.paper,
	blanks: blanksIn(piece, annotations),
	redacted: redactedInSource(piece, annotations).map(({ rect }) => rect)
})

/**
 * The pieces that show or hide one original together: those made from exactly the same place (a copy of a piece is
 * made from it too). Whether the original shows is one choice for all of them.
 */
export function sameSource(piece: Pick<PieceElement, 'from'>, pieces: readonly PieceAnnotation[]): PieceAnnotation[] {
	return pieces.filter((other) => other.from.page === piece.from.page && other.from.rect.every((n, i) => Math.abs(n - piece.from.rect[i]) < 0.01))
}
