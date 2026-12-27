/*
	──────────────────────────────
	  What a redacted copy adds, by place
	──────────────────────────────
	A copy's own annotations are written after its pages were redacted and checked (`copy.ts`). Here is where each of them
	is on its page, so what lies under a mark is left out, and the finished copy is looked over once more: nothing written
	since is in a marked place.

	→ KEY: an item goes whole when any of it is under a mark, by the box around it: rather too much than too little. Its
	  place is both where the view shows it (a text box turned, its lines further apart) and where the copy writes it.
	→ KEY: decided before anything is embedded in the copy: a picture made of a text box's words would stay in the file,
	  used by nothing.
	→ KEY: the look at the finished copy reads the file, not the items. What it looks for is never more than what
	  `itemsUnder` leaves out, or a sound copy would be refused.
*/

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFStream, type PDFFont, type PDFImage, type PDFPage } from '@cantoo/pdf-lib'
import { grown } from '../core/drawn-shapes'
import { mappedRect, pieceMatrix, placedPieces, redactedInSource } from '../core/pieces'
import type { Annotation, PageNumber, RedactionAnnotation, UserRect } from '../core/types'
import { appearanceOf, canShow, commentSize, commentWords, drawsPart, grownTo, loadFont, tallerFor, tallestPicture, turned, viewLineHeight, wordsIn, wrapText, type DrawContext, type ExportItem } from './annotations'
import { boxOf, contains, identity, pageContentBytes, safeDecode, walkContent, type ContentEvent } from './content'
import { labelId } from './drawing-items'
import { meets } from './redact-check'

/** A place on a page. */
export interface Place {
	page: PageNumber
	rect: UserRect
}

/**
 * Where the marks for redaction are seen: on their own pages, and on the parts moved from there. (Cleared areas aren't among
 * them, redacted or not: they're made to be written on.)
 */
export function markedPlaces(annotations: readonly Annotation[]): Place[] {
	const own = annotations.filter((a): a is RedactionAnnotation => a.type === 'redaction' && !a.unplaced)
	const onParts = placedPieces(annotations).flatMap((piece) => redactedInSource(piece, annotations).map(({ rect }) => ({ page: piece.page, rect: mappedRect(pieceMatrix(piece), rect) })))
	return [...own.flatMap(({ page, rects }) => rects.map((rect) => ({ page, rect }))), ...onParts]
}

/*
	──────────────────────────────
	     Where each item reaches
	──────────────────────────────
*/

/** How far lines and fills may reach into a mark and only be beside it (points): the next line's highlight does. */
const beside = 3

/** Whether a line or a fill is in a mark, by more than what's marked beside it reaches over. */
function crosses(a: UserRect, b: UserRect): boolean {
	return [0, 1].every((side) => {
		const overlap = Math.min(a[side + 2], b[side + 2]) - Math.max(a[side], b[side])
		const smaller = Math.min(a[side + 2] - a[side], b[side + 2] - b[side])
		return overlap > Math.min(beside, smaller / 4)
	})
}

/** Where each outline of a path drawn is, its line with it. */
const outlineBoxes = (event: ContentEvent & { kind: 'path' }): UserRect[] => event.outlines.filter(({ points }) => points.length > 1).map(({ points }) => grown(boxOf(points), event.line / 2))

/** How much further lines go than they're measured: Helvetica's measure sets some letters closer together than they're drawn. */
const looseness = (font: PDFFont, lines: string[], size: number) => Math.max(0, ...lines.map((line) => [...line].reduce((sum, letter) => sum + font.widthOfTextAtSize(letter, size), 0) - font.widthOfTextAtSize(line, size)))

/**
 * Where a text's words may be, upright: its box, and as far past it as its lines go, in the copy or in the view, which sets
 * them in another font.
 */
function textReach(item: ExportItem & { kind: 'text' }, font: PDFFont): UserRect {
	const { fontSize: size, rect } = item
	const [l, b, r, t] = rect
	// (Its first line's type is a little taller than the room it's given.)
	const over = Math.max(0, size / 4 - 2)
	// (Another font's letters are a little wider or narrower.)
	const room = (r - l - 4) * 0.9
	const words = wordsIn(font, item.text)
	const known = canShow(font, words)
	const width = (line: string) => (known ? font.widthOfTextAtSize(line, size) : [...line].length * size)
	const widest = (lines: string[]) => Math.max(...lines.map(width))
	const heightOf = (count: number) => Math.max(count * size * viewLineHeight, font.heightAtSize(size) + (count - 1) * size * 1.2 + 4)
	if (item.unwrapped) {
		const written = (known ? words : item.text).split(/\r?\n/)
		const [left, bottom, right] = grownTo(rect, widest(written) * 1.1 + 4, heightOf(written.length))
		return [left, bottom, right + (known ? looseness(font, written, size) : 0), t + over]
	}
	const height = known ? heightOf(wrapText(words, font, size, room).length) : tallestPicture(item, (r - l) * 0.9)
	const lines = known ? wrapText(words, font, size, r - l - 4) : []
	// (A letter wider than its box goes past it: on the right, the left or both, as it's aligned.)
	const past = known ? Math.max(0, widest(lines) + 4 - (r - l)) + looseness(font, lines, size) : 0
	const [, bottom, , top] = tallerFor(item, rect, Math.max(t - b, height))
	return [l - past, bottom, r + past, top + over]
}

/** What draws an item only to see where it's drawn: nothing of it is embedded anywhere. */
const drawnNowhere = (font: PDFFont): DrawContext => ({ font, images: async () => ({}) as PDFImage, picture: async () => undefined, piece: () => null, onText: () => {} })

/** Where an item is, in the view and in the copy: boxes with anything of it in them, and those of its lines and fills. */
async function reachOf(item: Exclude<ExportItem, { kind: 'field' | 'bookmark' }>, font: PDFFont, flatten: boolean): Promise<{ boxes: UserRect[]; painted: UserRect[] }> {
	/**
	 * The box, and where it is turned as the item is seen: around its own middle. The view grows a box to the right and
	 * down as the page is shown, which is any of four ways here, where the page's own turn isn't known.
	 */
	const seen = (box: UserRect): UserRect[] => {
		const angle = 'seenTurned' in item ? item.seenTurned : undefined
		if (!angle || !('rect' in item)) return [box]
		const [l, b, r, t] = box
		const middle = { x: (item.rect[0] + item.rect[2]) / 2, y: (item.rect[1] + item.rect[3]) / 2 }
		const [dx, dy] = [(l + r) / 2 - middle.x, (b + t) / 2 - middle.y]
		const ways = [[dx, dy], [-dy, dx], [-dx, -dy], [dy, -dx]].map(([x, y]): UserRect => [middle.x + x - (r - l) / 2, middle.y + y - (t - b) / 2, middle.x + x + (r - l) / 2, middle.y + y + (t - b) / 2])
		return [box, ...ways.map((way) => boxOf(turned(way, angle)))]
	}
	if (item.kind === 'text') return { boxes: seen(textReach(item, font)), painted: [] }
	if (item.kind === 'image') return { boxes: seen(item.rect), painted: [] }

	const appearance = await appearanceOf(item, drawnNowhere(font))
	const painted: UserRect[] = []
	if (appearance) walkContent(font.doc, new TextEncoder().encode(appearance.ops), undefined, identity, (event) => event.kind === 'path' && painted.push(...outlineBoxes(event)))
	// (A highlight's lines each by themselves: the box around them has words in it that aren't highlighted.)
	if (item.kind === 'markup') return { boxes: [], painted: [...painted, ...item.quads] }
	const boxes = appearance ? [appearance.bounds] : []
	if (item.kind === 'comment') {
		const { x, y } = item.at
		// (The view's pin stands on the point, the copy's hangs from it.)
		boxes.push([x, y - 18, x + 18, y + 18])
		if (flatten) {
			const { box: [left, bottom, right, top], lines } = commentWords(item, font)
			boxes.push([left, bottom, right + looseness(font, lines, commentSize), top])
		}
	}
	return { boxes, painted }
}

/** What finding the items under marks needs besides them. */
interface UnderOptions {
	/** The font the copy's text is in (`ExportOptions.font`). */
	font?: Uint8Array
	mode: 'editable' | 'flatten'
}

/**
 * The items any of which lies under a mark, by id: what a redacted copy leaves out. A shape and its label go together, and a
 * bookmark goes by the height it's at. (A cleared area is plain colour, and a moved part is made from pages redacted
 * already; form values have no place here.)
 */
export async function itemsUnder(items: readonly ExportItem[], places: readonly Place[], { font: file, mode }: UnderOptions): Promise<Set<string>> {
	const under = new Set<string>()
	if (!places.length) return under
	const font = await loadFont(await PDFDocument.create({ updateMetadata: false }), file)
	const shapeOf = new Map(items.flatMap((item) => (item.kind === 'shape' ? [[labelId(item.id), item.id] as const] : [])))
	for (const item of items) {
		if (item.kind === 'field' || item.kind === 'cover' || item.kind === 'piece') continue
		const marks = places.filter((place) => place.page === item.page).map(({ rect }) => rect)
		if (!marks.length) continue
		if (item.kind === 'bookmark') {
			if (marks.some(([, bottom, , top]) => item.y >= bottom && item.y <= top)) under.add(item.id)
			continue
		}
		const shape = shapeOf.get(item.id)
		const { boxes, painted } = await reachOf(item, font, mode === 'flatten')
		if (!marks.some((mark) => boxes.some((box) => meets(box, mark)) || painted.some((box) => crosses(box, mark)))) continue
		under.add(shape ?? item.id)
	}
	for (const [label, shape] of shapeOf) if (under.has(shape)) under.add(label)
	return under
}

/*
	──────────────────────────────
	       The finished copy
	──────────────────────────────
*/

/** How far words and pictures may reach into a mark and be taken for rounding (points): more than `itemsUnder` lets pass, or a sound copy would be refused. */
const rounding = 0.5

/** Whether something drawn is in a mark. */
function isIn(event: ContentEvent, mark: UserRect): boolean {
	const inner = grown(mark, -rounding)
	if (event.kind === 'glyph') return !event.blank && meets(event.box, inner)
	if (event.kind === 'image') return meets(event.box, inner)
	if (event.kind === 'path') return outlineBoxes(event).some((box) => crosses(box, mark))
	return event.kind === 'shading' && (!event.box || meets(event.box, inner))
}

/** What tells two things drawn apart. */
const signature = (event: ContentEvent): string => {
	if (event.kind === 'problem') return `problem:${event.message}`
	const box = 'box' in event ? (event.box?.map((n) => n.toFixed(2)).join() ?? 'page') : ''
	return `${event.kind}:${box}${event.kind === 'glyph' ? `:${event.code}` : ''}`
}

/** What a page draws, but for the moved parts on it. */
function drawnOn(page: PDFPage): ContentEvent[] {
	const events: ContentEvent[] = []
	const contents = pageContentBytes(page, (stream) => !drawsPart(stream))
	if (!contents) return [{ kind: 'problem', message: "a content stream of the page can't be decoded" }]
	walkContent(page.doc, contents, page.node.Resources(), identity, (event) => events.push(event))
	return events
}

/** What a page draws that it didn't before. */
function addedTo(before: PDFPage, after: PDFPage): ContentEvent[] {
	const had = new Map<string, number>()
	for (const event of drawnOn(before)) had.set(signature(event), (had.get(signature(event)) ?? 0) + 1)
	return drawnOn(after).filter((event) => {
		const left = had.get(signature(event)) ?? 0
		if (left) had.set(signature(event), left - 1)
		return !left
	})
}

const numbersOf = (dict: PDFDict, key: string): number[] => dict.lookupMaybe(PDFName.of(key), PDFArray)?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : 0)) ?? []

/** Whether an annotation is in a mark: its place, or what's drawn for it, cut off by its box or not. */
function annotationIsIn(annotation: PDFDict, doc: PDFDocument, mark: UserRect): boolean {
	const quads = numbersOf(annotation, 'QuadPoints')
	const lines = Array.from({ length: Math.floor(quads.length / 8) }, (_, i) => boxOf([0, 2, 4, 6].map((at) => ({ x: quads[i * 8 + at], y: quads[i * 8 + at + 1] }))))
	const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = numbersOf(annotation, 'Rect')
	if (lines.length ? lines.some((line) => crosses(line, mark)) : meets(boxOf([{ x: x0, y: y0 }, { x: x1, y: y1 }]), grown(mark, -rounding))) return true

	const drawing = annotation.lookupMaybe(PDFName.of('AP'), PDFDict)?.lookup(PDFName.of('N'))
	if (!(drawing instanceof PDFStream)) return false
	const contents = safeDecode(drawing)
	if (!contents) return true
	let found = false
	// (Drawn in user space, its box the annotation's: `exportAnnotations`.)
	walkContent(doc, contents, drawing.dict.lookupMaybe(PDFName.of('Resources'), PDFDict), identity, (event) => (found ||= event.kind === 'problem' || isIn(event, mark)))
	return found
}

/**
 * Looks at the marked places of a finished copy: nothing written into it since its pages were checked may be there, but for
 * cleared areas (plain colour) and moved parts (made from those pages).
 *
 * @param checked - the redacted pages, checked, with their boxes and labels
 * @param finished - the copy made of them, open
 * @param covers - the cleared areas painted in it
 * @returns what's wrong, in words; empty when nothing is
 */
export async function addedUnder(checked: Uint8Array, finished: Uint8Array, places: readonly Place[], covers: readonly Place[]): Promise<string[]> {
	if (!places.length) return []
	const before = await PDFDocument.load(checked, { updateMetadata: false })
	const after = await PDFDocument.load(finished, { updateMetadata: false })
	const problems: string[] = []
	for (const number of new Set(places.map(({ page }) => page))) {
		if (number > after.getPageCount()) continue
		const page = after.getPage(number - 1)
		const marks = places.filter((place) => place.page === number).map(({ rect }) => rect)
		const cleared = covers.filter((cover) => cover.page === number).map(({ rect }) => rect)
		const isCover = (event: ContentEvent) => event.kind === 'path' && !event.pattern && !!event.rectangle && cleared.some((rect) => contains(rect, event.rectangle!, 0.01) && contains(event.rectangle!, rect, 0.01))
		const added = addedTo(before.getPage(number - 1), page)
		const annotations = page.node.Annots()?.asArray().map((item) => after.context.lookupMaybe(item, PDFDict)) ?? []
		// (A pop-up holds no words: they're its comment's.)
		const own = annotations.filter((each) => each !== undefined && each.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() !== 'Popup') as PDFDict[]

		if (added.some((event) => event.kind === 'problem')) problems.push(`Page ${number}: what was written into the copy can’t be read, to check the marked places`)
		else if (marks.some((mark) => added.some((event) => !isCover(event) && isIn(event, mark)) || own.some((each) => annotationIsIn(each, after, mark)))) problems.push(`Page ${number}: something of yours is still in a marked place`)
	}
	return problems
}
