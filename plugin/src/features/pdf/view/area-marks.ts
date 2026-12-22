import { rectToUser, type DisplayBox, type DisplayPoint, type Matrix } from '../core/coords'
import type { PageSlot } from '../core/layout'
import type { PdfSettings } from '../../../settings/settings'
import { hasToBeSeen } from '../core/cut-edges'
import type { DrawnPage } from '../core/drawn-page'
import { drawnPast } from '../core/drawn-past'
import { certain, touches, type Shapes } from '../core/drawn-shapes'
import { holds, mappedRect, pieceAt, pieceMatrix, placedPieces, placeShown, shared, throughPiece, type PieceAnnotation } from '../core/pieces'
import type { Annotation, CoverAnnotation, RedactionAnnotation, UserPoint, UserRect } from '../core/types'
import { coverRects, type PageText } from '../render/page-text'
import { lettersWhole } from '../render/piece-text'
import { redactionsFromMatches } from '../write/redaction-marks'
import { lineQuads, type PdfTextSelection } from './text-selection'

/*
	──────────────────────────────
	   Areas on the pages
	──────────────────────────────
	What *Clear area* and *Redact* make and find (design → Clear an area, Redact): an area dragged across the
	canvas, as a rectangle on the one page it belongs to; the cleared area or redaction mark under a point;
	one moved or resized; and the redaction marks for selected text, in the look new marks get. Pure:
	`clear-area.ts`, `redact.ts` and `highlighter.ts` act on them.

	→ KEY: an area belongs to the page its drag started on (else the one it ended on), and is clipped to that
	  page: a cover or a mark never reaches past its page, where nothing of the PDF is but in parts moved there.
	→ KEY: over a part of a page moved elsewhere (`core/pieces.ts`), what's dragged over is the page the part is from,
	  so that is where an area is made too (`areaOnParts`), also where the part reaches past its page's edge.
*/

/** *Clear area*'s tool id. */
export const clearAreaToolId = 'pdf-clear-area'

/** *Redact*'s tool id. */
export const redactToolId = 'pdf-redact'

/** *Move part of the page*'s tool id (`pieces.ts`). */
export const movePartToolId = 'pdf-move-part'

/** An area on one page: the 1-based page, and the rectangle in its user space. */
export interface PageArea {
	page: number
	rect: UserRect
}

/** Rounds to a hundredth of a point, so stored rectangles stay short. */
const hundredth = (n: number) => Math.round(n * 100) / 100

/**
 * The area between two world points (a drag's start and end), on the page the start is on (else the end),
 * clipped to that page.
 * @param slots - the pages' places in the world (index i = page i + 1)
 * @param matrices - each page's matrix from user space to its display space
 * @returns null when neither point is on a page, or nothing of the area is
 */
export function areaOnPage(from: DisplayPoint, to: DisplayPoint, slots: readonly PageSlot[], matrices: readonly Matrix[]): PageArea | null {
	const holds = (p: DisplayPoint) => (s: PageSlot) => p.x >= s.page.x && p.x <= s.page.x + s.page.w && p.y >= s.page.y && p.y <= s.page.y + s.page.h
	let index = slots.findIndex(holds(from))
	if (index < 0) index = slots.findIndex(holds(to))
	const slot = slots[index]?.page
	const matrix = matrices[index]
	if (!slot || !matrix) return null

	const left = Math.max(Math.min(from.x, to.x), slot.x)
	const top = Math.max(Math.min(from.y, to.y), slot.y)
	const right = Math.min(Math.max(from.x, to.x), slot.x + slot.w)
	const bottom = Math.min(Math.max(from.y, to.y), slot.y + slot.h)
	if (right <= left || bottom <= top) return null

	const rect = rectToUser(matrix, { x: left - slot.x, y: top - slot.y, w: right - left, h: bottom - top })
	return { page: index + 1, rect: rect.map(hundredth) as UserRect }
}

/** An area dragged over a moved part: what it's over of the page the part is from. */
export interface PartArea extends PageArea {
	/** The part. */
	piece: PieceAnnotation
}

/**
 * The parts an area between two world points is over, whether it's on a page or beside one.
 * @param pieces - the moved parts shown
 */
export function areaOnParts(from: DisplayPoint, to: DisplayPoint, slots: readonly PageSlot[], matrices: readonly Matrix[], pieces: readonly PieceAnnotation[]): PartArea[] {
	return pieces.flatMap((piece) => {
		const slot = slots[piece.page - 1]?.page
		const matrix = matrices[piece.page - 1]
		if (!slot || !matrix) return []
		// (In its page's user space, past the page's edge too.)
		const area = rectToUser(matrix, { x: Math.min(from.x, to.x) - slot.x, y: Math.min(from.y, to.y) - slot.y, w: Math.abs(to.x - from.x), h: Math.abs(to.y - from.y) })
		const rect = throughPiece(piece, area)
		return rect ? [{ page: piece.from.page, rect: rect.map(hundredth) as UserRect, piece }] : []
	})
}

/** An area as dragged: on its page (null when it's beside the pages), and on the moved parts it's over. */
export interface DraggedArea {
	page: PageArea | null
	parts: PartArea[]
}

/**
 * The places of the PDF an area is over: of each moved part under it, and of its own page what shows something of its own.
 * (Marked there too, the mark would stay on the blank paper once the part is moved on; and where another part left a gap,
 * that part's words would be marked as well.)
 * @param ownShown - what of an area of a page shows something of the page's own (`PageLayer.ownShown`)
 */
export async function placesUnder({ page, parts }: DraggedArea, ownShown: (page: number, rect: UserRect) => Promise<UserRect[]>): Promise<(PageArea | PartArea)[]> {
	if (!page) return parts
	if (!parts.length) return [page]
	const own = await ownShown(page.page, page.rect).catch((error: unknown) => {
		// (Recovered: the page is taken to have something there, so nothing under the part is missed.)
		console.error(`[Oxidian] PDFs: whether page ${page.page} is blank under a moved part couldn't be read; the area is made on it too`, error)
		return [page.rect]
	})
	return [...own.map((rect) => ({ page: page.page, rect: rect.map(hundredth) as UserRect })), ...parts]
}

/** What's seen of a page around an area of it. */
export interface SeenAround {
	/** The page's own text, its characters placed; null when it can't be read. */
	text: PageText | null
	/**
	 * The page as drawn there, where the letters of its text are, and what it draws besides (user space,
	 * `render/drawn-on-page.ts`); null when it can't be drawn.
	 */
	drawn: { page: DrawnPage; text: UserRect[]; shapes: Shapes } | null
}

/**
 * What's seen of a page drawn around an area.
 * @param text - the page's own text; without it, any letter may be a drawn one
 * @param shapes - what it draws besides its text
 */
export function seenIn(text: PageText | null, page: DrawnPage, shapes: Shapes): SeenAround {
	if (!text) return { text, drawn: { page, text: [], shapes: { letters: [page.box], plain: [] } } }
	// (Words recognised in a picture aren't quite where its letters are.)
	const runs = text.recognised ? [] : text.runs.filter(({ start, end }) => coverRects(text, start, end).some((box) => touches(page.box, box)))
	return { text, drawn: { page, text: runs.flatMap(({ start, end }) => Array.from({ length: end - start }, (_, i) => coverRects(text, start + i, start + i + 1)).flat()), shapes } }
}

/** What a dragged area marks for redaction on one place. */
export interface ToRedact {
	rects: UserRect[]
	/** Why a person has to look at the page the part is from: it was cut through something, or couldn't be drawn. Null when they don't. */
	look: 'cut' | 'not drawn' | null
}

/**
 * What a dragged area marks for redaction on one place it's over: the area, and of a moved part's letters in it what
 * the part was cut through and left where it was, or their tops could still be read beside the mark. A copy looks for
 * these too (`write/cut-through.ts`); marked at once, they're still marked when the part is deleted.
 * @param around - what's seen of the page a part is from
 */
export async function rectsToRedact(place: PageArea | PartArea, around: (place: PartArea) => Promise<SeenAround>): Promise<ToRedact> {
	if (!('piece' in place)) return { rects: [place.rect], look: null }
	const { text, drawn } = await around(place)
	const round = (rect: UserRect) => rect.map(hundredth) as UserRect
	const { rect: part } = place.piece.from
	const cut = text ? lettersWhole(text, place.rect).filter((letters) => !holds(part, letters)) : []
	const rects = [place.rect, ...lineQuads(cut).map(round)]
	if (!drawn) return { rects, look: 'not drawn' }
	const words = certain(drawn.text, (letter) => letter, drawn.shapes.letters)
	const { past, unsure } = drawnPast(drawn.page, words, [place.piece], rects)
	const added = [...rects.slice(1), ...past.flat().map(round)]
	const onPage = { known: [...words, ...drawn.shapes.plain], drawn: drawn.shapes.letters }
	const look = hasToBeSeen(drawn.page, onPage, [part], [place.rect], added) ? 'cut' : null
	// (What goes on too far to tell is left for them to mark: a copy takes a line's height of it.)
	return { rects: unsure ? rects : [place.rect, ...added], look }
}

/** A cleared area or a redaction mark: what the area tools make, and what a click on one selects. */
export type AreaAnnotation = CoverAnnotation | RedactionAnnotation

/** Whether a user-space point is in a rectangle. */
const inRect = (point: UserPoint, [left, bottom, right, top]: UserRect) => point.x >= left && point.x <= right && point.y >= bottom && point.y <= top

/**
 * The cleared area or redaction mark under a user-space point on a page: redaction marks first (they're drawn
 * over everything), then cleared areas, each the last made (topmost) first; null when none.
 */
export function areaAt(annotations: readonly Annotation[], page: number, point: UserPoint): AreaAnnotation | null {
	const placed = annotations.filter((a) => a.page === page && !a.unplaced)
	for (let i = placed.length - 1; i >= 0; i--) {
		const a = placed[i]
		if (a.type === 'redaction' && (a as RedactionAnnotation).rects.some((rect) => inRect(point, rect))) return a as RedactionAnnotation
	}
	return coverAt(placed, page, point)
}

/** A cleared area or redaction mark as seen at a place: on its own page, or on a moved part of that. */
export interface AreaSeen {
	area: AreaAnnotation
	/** Where it's seen on the part it's seen on, in the user space of that part's page; null on its own page. */
	onPart: { page: number; rects: UserRect[] } | null
}

/**
 * The cleared area or redaction mark seen at a user-space point on a page: on a moved part there, one of the page the
 * part is from, else the page's own (`areaAt`); null when none.
 */
export function areaSeenAt(annotations: readonly Annotation[], page: number, point: UserPoint): AreaSeen | null {
	const piece = pieceAt(placedPieces(annotations), page, point)
	const source = piece && placeShown([piece], page, point)
	const through = source && areaAt(annotations, source.page, source.point)
	if (piece && through) {
		const parts = (through.type === 'cover' ? [through.rect] : through.rects).map((rect) => shared(rect, piece.from.rect)).filter((rect) => rect !== null)
		return { area: through, onPart: { page, rects: parts.map((rect) => mappedRect(pieceMatrix(piece), rect)) } }
	}
	const own = areaAt(annotations, page, point)
	return own && { area: own, onPart: null }
}

/** The cleared area under a user-space point on a page (the last made first); null when none. */
export function coverAt(annotations: readonly Annotation[], page: number, point: UserPoint): CoverAnnotation | null {
	for (let i = annotations.length - 1; i >= 0; i--) {
		const a = annotations[i]
		if (a.type === 'cover' && a.page === page && !a.unplaced && inRect(point, (a as CoverAnnotation).rect)) return a as CoverAnnotation
	}
	return null
}

/**
 * A cleared area or redaction mark at a new rectangle; a cleared area with the paper sampled there too (null keeps
 * its own). Any other annotation is returned as it is.
 */
export function movedArea(area: Annotation, rect: UserRect, paper: string | null): Annotation {
	if (area.type === 'cover') return { ...(area as CoverAnnotation), rect, ...(paper ? { paper } : {}) }
	if (area.type === 'redaction') return { ...(area as RedactionAnnotation), rects: [rect] }
	return area
}

/**
 * The cleared areas a marquee (a world box, dragged with Select) touches: anything it touches, not only what is
 * wholly in it, as the editor's marquee selects its elements (`drawings/marquee.ts`).
 * @param worldBox - an area's box in the world (`PdfViewContext.worldBox`); null when its page isn't placed
 * @returns in the companion's order; unplaced ones are left out
 */
export function coversTouched(annotations: readonly Annotation[], box: DisplayBox, worldBox: (page: number, rect: UserRect) => DisplayBox | null): CoverAnnotation[] {
	return annotations.filter((a): a is CoverAnnotation => {
		if (a.type !== 'cover' || a.unplaced) return false
		const area = worldBox(a.page, (a as CoverAnnotation).rect)
		return !!area && area.x <= box.x + box.w && box.x <= area.x + area.w && area.y <= box.y + box.h && box.y <= area.y + area.h
	})
}

/**
 * Redaction marks over selected text, one per page it runs over, and one where the PDF has the words of a part moved
 * there: its lines padded and joined as *Redact every match* marks a match (`write/redaction-marks.ts`), its words
 * kept as `text` for the redacted copy's leak check.
 * @param map - the companion note's current `pageMap` version
 * @param newId - a fresh annotation id each call
 * @param look - the box colour and label the marks get in the redacted copy (`redactionLook`)
 */
export function redactionsFromSelection(selection: PdfTextSelection, map: number, newId: () => string, look: RedactionLook = {}): RedactionAnnotation[] {
	// (The lines reaching the whole type, not a mark's: a mark may leave an accent's top out, a redaction not.)
	const matches = selection.parts.flatMap((part) => part.cover ?? [{ page: part.page, rects: part.quads, text: part.quote.exact }])
	return redactionsFromMatches(matches, { map, newId, ...look })
}

/** How a redaction mark's box looks in the redacted copy: its colour (`#rrggbb`) and its label; each optional. */
export type RedactionLook = Pick<RedactionAnnotation, 'color' | 'label'>

/**
 * The look new redaction marks get (Settings → PDFs → Redaction): the colour always, so a mark keeps the one
 * it was made with when the setting changes; the label when there is one.
 */
export function redactionLook(pdf: Pick<PdfSettings, 'redactColour' | 'redactLabel'>): RedactionLook {
	const label = pdf.redactLabel.trim()
	return { color: pdf.redactColour, ...(label ? { label } : {}) }
}
