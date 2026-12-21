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
	→ NOTE: the PDF's own comments and form fields on the part stay where they are: they're the page's annotations, not
	  its content.
*/

import type { PDFDict, PDFDocument, PDFPage, PDFRef } from '@cantoo/pdf-lib'
import { PDFName, PDFStream } from '@cantoo/pdf-lib'
import type { Matrix } from '../core/coords'
import { isScannedPage } from '../core/paper'
import { coversOriginal, isWhite, mappedRect, pieceMatrix, seeThrough, shared, sourceOf, type Blank, type PieceAnnotation } from '../core/pieces'
import type { Annotation, PageNumber, UserRect } from '../core/types'
import type { ExportItem } from './annotations'
import { pageContentBytes, walkPage } from './content'
import { addXObject, cutContent } from './piece-content'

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

/**
 * Makes what draws a moved part, from its source page as it is now (see the file's notes).
 * @param source - the page the part is from
 * @returns null when the page's content can't be read
 */
export function drawPiece(doc: PDFDocument, source: PDFPage, item: PieceItem): PieceDrawn | null {
	const contents = pageContentBytes(source)
	if (!contents) return null
	const { rect } = item.from
	const isIn = ([l, b, r, t]: UserRect, x: number, y: number) => x >= l && x <= r && y >= b && y <= t
	const cut = cutContent(doc, contents, source.node.Resources(), (x, y) => isIn(rect, x, y) && !item.blanks.some((blank) => isIn(blank.rect, x, y)))
	const content = doc.context.register(doc.context.flateStream(cut.contents, { Type: 'XObject', Subtype: 'Form', BBox: rect, Resources: cut.resources }))

	const light = seeThrough(item.paper)
	const pictures = light ? picturesIn(source, rect) : []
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

/** Where a page's pictures are within a part of it; none on a scan, whose picture is its paper. */
function picturesIn(page: PDFPage, rect: UserRect): UserRect[] {
	const boxes: UserRect[] = []
	let words = 0
	walkPage(page, (event) => {
		if (event.kind === 'glyph' && !event.invisible && !event.blank) words++
		// (A stencil is ink, painted in a colour, as `render/pictures.ts` has it.)
		if (event.kind === 'image' && !isStencil(event)) boxes.push(event.box)
	})
	const { width, height } = page.getCropBox()
	if (isScannedPage({ textItems: words, images: boxes.map(([l, b, r, t]) => ({ w: r - l, h: t - b })), pageArea: width * height })) return []
	return boxes.map((box) => shared(box, rect)).filter((box) => box !== null)
}

/** Whether an image is a mask painted in the fill colour (`/ImageMask true`, `/IM` inline). */
function isStencil({ stream, inline }: { stream?: PDFStream; inline?: { dict: ReadonlyMap<string, unknown> } }): boolean {
	return stream ? String(stream.dict.lookup(PDFName.of('ImageMask'))) === 'true' : inline?.dict.get('ImageMask') === true || inline?.dict.get('IM') === true
}
