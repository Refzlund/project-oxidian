/*
	──────────────────────────────
	   Moved parts, written into a copy
	──────────────────────────────
	How *Save a copy* writes a part of a page moved elsewhere (`core/pieces.ts`): the source page's own content, as a
	form XObject clipped to the part and placed where the part is now. So it is what it was: letters that can be
	selected and searched, lines and pictures sharp at any size. Its original is covered as a cleared area is, by an item
	of its own (`pieceItems`).

	→ KEY: the content is read from the page as the copy is made FROM it, before anything is drawn on it. For a
	  redacted copy that is the checked, redacted page (`copy.ts`), so nothing redacted can come out through a part.
	→ KEY: the paper lets what's under it show, as in the view (`render/piece-picture.ts`): the part is a transparency
	  group blended with `Darken`, its light paper made white in it by `ColorDodge` (dividing by the paper's colour).
	  Pictures hide what's under them: white is put under each first, which `Darken` leaves them on. (Drawn a second time
	  over the rest instead, every word of the part would be in the copy twice.)
	→ KEY: where a part was cut through its letters, what it left of them is beside it: words marked for redaction in the
	  part are marked there too, whole (`lettersCutOff`).
	→ NOTE: the PDF's own comments, stamps and links on the part are the page's annotations, not its content: they're
	  moved on their own (`piece-annotations.ts`).
*/

import type { PDFDict, PDFDocument, PDFPage, PDFRef } from '@cantoo/pdf-lib'
import { PDFName, PDFStream } from '@cantoo/pdf-lib'
import type { Matrix } from '../core/coords'
import { isScannedPage } from '../core/paper'
import { coversOriginal, holds, isWhite, mappedRect, pieceMatrix, seeThrough, shared, sourceOf, type Blank, type PieceAnnotation } from '../core/pieces'
import type { Annotation, PageNumber, UserRect } from '../core/types'
import type { ExportItem } from './annotations'
import { pageContentBytes, walkPage } from './content'
import { addXObject, cutContent, readContent, type ReadContent } from './piece-content'
import type { RedactionArea } from './redact'
import { markRects } from './redaction-marks'

/** A moved part as `exportAnnotations` writes it. */
export interface PieceItem {
	kind: 'piece'
	id: string
	/** The page it's on now. */
	page: PageNumber
	opacity?: number
	/** The part of the page it's from, in that page's user space. */
	from: { page: PageNumber; rect: UserRect }
	/** That page's user space to its new page's. */
	matrix: Matrix
	/** `#rrggbb`. */
	paper: string
	/** What's blank in it. */
	blanks: Blank[]
}

/** The id of the item that covers a moved part's original. */
export const coverIdOf = (piece: string) => `${piece}:original`

/**
 * A moved part as export items: it, and the cover over its original (unless that shows too).
 * @param annotations - the companion's that go into the copy: what's cleared in the part, and the other parts
 */
export function pieceItems(piece: PieceAnnotation, annotations: readonly Annotation[]): ExportItem[] {
	const { page, rect } = piece.from
	const { blanks } = sourceOf(piece, annotations)
	const item: PieceItem = { kind: 'piece', id: piece.id, page: piece.page, ...(piece.opacity !== undefined ? { opacity: piece.opacity } : {}), from: { page, rect }, matrix: pieceMatrix(piece), paper: piece.paper, blanks }
	return coversOriginal(piece) ? [{ kind: 'cover', id: coverIdOf(piece.id), page, rect, color: piece.paper, of: piece.id }, item] : [item]
}

const num = (n: number) => String(Math.round(n * 10000) / 10000)
const rectangle = ([l, b, r, t]: UserRect) => `${num(l)} ${num(b)} ${num(r - l)} ${num(t - b)} re`
/** A colour's channels, 0–255. */
const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))
const fill = (rgb: readonly number[]) => `${rgb.map((n) => num(n / 255)).join(' ')} rg`

/** What draws a moved part: operators in its page's user space, naming `/Part`, `/GS0` for it and `/GS1` for the white under its pictures. */
export interface PieceDrawn {
	ops: string
	bounds: UserRect
	/** The part's form. */
	part: PDFRef
	/** How `/GS0` blends it. */
	blend: 'Normal' | 'Darken'
}

/** Whether a point is in a rectangle. */
const isIn = ([l, b, r, t]: UserRect, x: number, y: number) => x >= l && x <= r && y >= b && y <= t

/** A page that parts are taken from, as it was before anything was drawn on it. */
interface SourcePage {
	content: ReadContent
	/** Where its pictures are; none on a scan, whose picture is its paper. */
	pictures: UserRect[]
}

/**
 * What draws the moved parts of a document's pages. Each page is read once, when the first part of it is drawn: ask for
 * them all before anything is drawn on the pages.
 * @param pages - the document's, by number less one
 * @returns makes what draws one part; null when its source page isn't there, or its content can't be read
 */
export function pieceDrawer(doc: PDFDocument, pages: readonly PDFPage[]): (item: PieceItem) => PieceDrawn | null {
	const sources = new Map<PDFPage, SourcePage | null>()
	return (item) => {
		const page = pages[item.from.page - 1]
		if (!page) return null
		let source = sources.get(page)
		if (source === undefined) {
			const contents = pageContentBytes(page)
			source = contents ? { content: readContent(doc, contents, page.node.Resources()), pictures: picturesOn(page) } : null
			sources.set(page, source)
		}
		return source && drawPiece(doc, source, item)
	}
}

/** What draws one part, from the page it's from (see the file's notes). */
function drawPiece(doc: PDFDocument, source: SourcePage, item: PieceItem): PieceDrawn {
	const { rect } = item.from
	const cut = cutContent(doc, source.content, rect, (x, y) => isIn(rect, x, y) && !item.blanks.some((blank) => isIn(blank.rect, x, y)))
	const content = doc.context.register(doc.context.flateStream(cut.contents, { Type: 'XObject', Subtype: 'Form', BBox: rect, Resources: cut.resources }))

	const light = seeThrough(item.paper)
	const pictures = light ? source.pictures.map((box) => shared(box, rect)).filter((box) => box !== null) : []
	const resources = doc.context.obj({}) as PDFDict
	const parts = [
		// (Not see-through: on its own paper. Light paper that isn't white is divided by, so there has to be some everywhere.)
		light && isWhite(item.paper) ? '' : `${fill(light ? [255, 255, 255] : channels(item.paper))} ${rectangle(rect)} f`,
		`/${addXObject(resources, content)} Do`,
		...item.blanks.map((blank) => `${fill(channels(blank.color))} ${rectangle(blank.rect)} f`)
	]
	if (light && !isWhite(item.paper)) {
		resources.set(PDFName.of('ExtGState'), doc.context.obj({ Dodge: { Type: 'ExtGState', BM: 'ColorDodge' } }))
		// (Pictures keep their colours, as in the view: each is cut out of what's divided.)
		const around = pictures.map((box) => `${rectangle(rect)} ${rectangle(box)} W* n`)
		parts.push(...around, `/Dodge gs ${fill(channels(item.paper).map((n) => 255 - n))} ${rectangle(rect)} f`)
	}
	const { a, b, c, d, e, f } = item.matrix
	const matrix = [a, b, c, d, e, f]
	const group = { S: 'Transparency', CS: 'DeviceRGB', I: true }
	const part = doc.context.register(doc.context.flateStream(`q ${parts.filter(Boolean).join('\n')} Q`, { Type: 'XObject', Subtype: 'Form', BBox: rect, Matrix: matrix, Group: group, Resources: resources }))
	const under = pictures.length ? `q /GS1 gs ${matrix.map(num).join(' ')} cm 1 1 1 rg ${pictures.map(rectangle).join(' ')} f Q ` : ''
	return { ops: `q ${under}/GS0 gs /Part Do Q`, bounds: mappedRect(item.matrix, rect), part, blend: light ? 'Darken' : 'Normal' }
}

/** Where a page's pictures are; none on a scan, whose picture is its paper. */
function picturesOn(page: PDFPage): UserRect[] {
	const boxes: UserRect[] = []
	let words = 0
	walkPage(page, (event) => {
		if (event.kind === 'glyph' && !event.invisible && !event.blank) words++
		// (A stencil is ink, painted in a colour, as `render/pictures.ts` has it.)
		if (event.kind === 'image' && !isStencil(event)) boxes.push(event.box)
	})
	const { width, height } = page.getCropBox()
	if (isScannedPage({ textItems: words, images: boxes.map(([l, b, r, t]) => ({ w: r - l, h: t - b })), pageArea: width * height })) return []
	return boxes
}

/** How much a letter's box is grown to hold its whole type, accents too, as a share of it (`page-text.ts` `typeBox`). */
const wholeType = 0.3

/**
 * What the parts moved from a page left behind of letters marked for redaction in them (see the file's notes): marks
 * over each such letter whole. A letter counts by its middle, as everywhere.
 * @param sources - where the parts are from, on this page
 * @param marked - what is marked on this page
 */
export function lettersCutOff(page: PDFPage, sources: readonly UserRect[], marked: readonly RedactionArea[]): RedactionArea[] {
	const letters = new Map<RedactionArea, UserRect[]>()
	walkPage(page, (event) => {
		if (event.kind !== 'glyph' || event.blank) return
		const [left, bottom, right, top] = event.box
		const [x, y] = [(left + right) / 2, (bottom + top) / 2]
		const more = Math.max(right - left, top - bottom) * wholeType
		const whole: UserRect = [left - more, bottom - more, right + more, top + more]
		if (!sources.some((rect) => isIn(rect, x, y) && !holds(rect, whole))) return
		for (const mark of marked) if (isIn(mark.rect, x, y) && !holds(mark.rect, whole)) letters.set(mark, [...(letters.get(mark) ?? []), whole])
	})
	return [...letters].flatMap(([mark, boxes]) => markRects(boxes, 0).map((rect) => ({ page: mark.page, rect, color: mark.color })))
}

/** Whether an image is a mask painted in the fill colour (`/ImageMask true`, `/IM` inline). */
function isStencil({ stream, inline }: { stream?: PDFStream; inline?: { dict: ReadonlyMap<string, unknown> } }): boolean {
	return stream ? String(stream.dict.lookup(PDFName.of('ImageMask'))) === 'true' : inline?.dict.get('ImageMask') === true || inline?.dict.get('IM') === true
}
