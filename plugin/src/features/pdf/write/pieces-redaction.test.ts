import { afterAll, expect, test } from 'bun:test'
import { degrees, PDFDocument, PDFName, PDFNumber, StandardFonts } from '@cantoo/pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { displayMatrix, displaySize, rectToDisplay } from '../core/coords'
import { mappedRect, pieceMatrix, type PieceAnnotation } from '../core/pieces'
import type { Annotation, Companion, PageGeometry, RedactionAnnotation, UserRect } from '../core/types'
import { pageEdges } from '../render/glyph-edges'
import { pageText, placeRuns, selectionOf, type PageEdges, type PageText } from '../render/page-text'
import type { PdfPage, TextContent } from '../render/pdfjs-types'
import { ShownText } from '../render/piece-text'
import { areaOnPage, areaOnParts, placesUnder, rectsToRedact, redactionsFromSelection } from '../view/area-marks'
import { selectionPart } from '../view/text-selection'
import { buildCopy, type CopyDeps } from './copy'
import { allShownText, allStrings } from './file-contents-in-tests'
import { pageText as textOf, readWithPdfjs, testRenderer } from './pdfjs-in-tests'

/*
	SECURITY: a word redacted on a moved part of a page leaves no copy of the PDF, however it was marked and whatever
	happened to the part since: many random cases, each through the view's own way of marking (the words selected where
	they show, or an area dragged over them) and the whole redacted copy.

	What varies: the page's turn, box and `/UserUnit`; how the part cuts through the letters; its size, turn and place,
	over the page's edge too; whether it's then moved on, copied or deleted; whether its original shows; how it's saved.
	The word is redacted in red and printed in black: any dark pixel left where it was is a piece of a letter.
*/

const renderer = testRenderer()
afterAll(() => renderer.close())

const deps: CopyDeps = { colour: (stored) => stored, strokeOutline: () => [], imageBytes: async () => undefined, renderPage: renderer.renderPage, renderArea: renderer.renderArea }

/** Numbers that look random and are the same each run (mulberry32). */
function randomFrom(seed: number) {
	let state = seed
	const next = () => {
		state = (state + 0x6d2b79f5) | 0
		let t = Math.imul(state ^ (state >>> 15), 1 | state)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
	}
	return {
		between: (low: number, high: number) => low + (high - low) * next(),
		one: <T>(...of: T[]): T => of[Math.floor(next() * of.length)]
	}
}
type Random = ReturnType<typeof randomFrom>

/** The type's size, and where its letters reach from their line, the ring over an Å with them. */
const size = 12
const reach = { below: 0.25 * size, above: 0.95 * size }

/** Two pages, the secret in the middle of a line of the first; and where it's printed. */
async function pages(random: Random) {
	const secret = `Å${Array.from({ length: 9 }, () => random.one(...'ABDEFHKLMNPRSTVX2345678')).join('')}`
	const doc = await PDFDocument.create({ updateMetadata: false })
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const [left, bottom] = [random.one(0, -120, 40), random.one(0, 75)]
	const geometry: PageGeometry = { mediaBox: [left, bottom, left + 612, bottom + 792], cropBox: [left, bottom, left + 612, bottom + 792], rotate: random.one(0, 90, 180, 270) }
	const unit = random.one(1, 1, 2)
	const line = bottom + Math.round(random.between(300, 700))
	let place: UserRect = [0, 0, 0, 0]
	for (const number of [1, 2]) {
		const page = doc.addPage([612, 792])
		page.setMediaBox(left, bottom, 612, 792)
		page.setCropBox(left, bottom, 612, 792)
		page.setRotation(degrees(geometry.rotate))
		if (unit !== 1) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(unit))
		const draw = (text: string, y: number) => page.drawText(text, { x: left + 72, y, size, font })
		if (number === 2) draw('The second page', line - 60)
		else {
			draw('The line above this one', line + 30)
			draw(`Account ${secret} of the client`, line)
			draw('The line below this one', line - 30)
			const start = left + 72 + font.widthOfTextAtSize('Account ', size)
			place = [start, line - reach.below, start + font.widthOfTextAtSize(secret, size), line + reach.above]
		}
	}
	return { bytes: await doc.save(), secret, geometry, line, place }
}

/** The pages' text as the view reads it, parts moved on them included. */
async function shownText(bytes: Uint8Array) {
	const file = await readWithPdfjs(bytes)
	const page = (number: number) => file.getPage(number) as unknown as Promise<PdfPage>
	const texts = await Promise.all([1, 2].map(async (number) => (await page(number)).getTextContent() as Promise<TextContent>))
	const edges = await Promise.all([1, 2].map(async (number) => pageEdges(await page(number), texts[number - 1], pdfjs.OPS as unknown as Record<string, number>)))
	return {
		/** A page's text with a part moved, or (without one) as it is. */
		async of(number: number, part: PieceAnnotation | null): Promise<PageText> {
			const shown = new ShownText({ text: async (n) => texts[n - 1], edges: async (n): Promise<PageEdges> => edges[n - 1] })
			shown.set(part ? [part] : [], [])
			const made = await shown.of(number)
			return placeRuns(pageText(made?.content ?? texts[number - 1]), made?.edges ?? edges[number - 1])
		},
		close: () => file.destroy()
	}
}

const stamped = { map: 0, color: '#ff0000' }
let ids = 0
const newId = () => `m${ids++}`

/** Marks the secret where it shows on a page by selecting it. */
function markWords(text: PageText, page: number, secret: string): RedactionAnnotation[] {
	const start = text.text.indexOf(secret)
	const numbers = selectionOf(text, start, start + secret.length)!
	const part = selectionPart(page, text, { run: numbers[0], offset: numbers[1] }, { run: numbers[2], offset: numbers[3] })!
	expect([start >= 0, part.quote.exact]).toEqual([true, secret])
	return redactionsFromSelection({ text: secret, parts: [part] }, 0, newId, { color: stamped.color })
}

/** Marks the secret by dragging *Redact* over it, on the part it's on, as the pages lie in the view. */
async function markArea(part: PieceAnnotation, place: UserRect, geometry: PageGeometry, blank: boolean, own: PageText): Promise<RedactionAnnotation[]> {
	const matrix = displayMatrix(geometry)
	const { w, h } = displaySize(geometry)
	const slots = [0, h + 200].map((y) => ({ page: { x: 0, y, w, h }, extent: { x: 0, y, w, h } }))
	const shown = rectToDisplay(matrix, mappedRect(pieceMatrix(part), place))
	const slot = slots[part.page - 1].page
	const [from, to] = [{ x: slot.x + shown.x - 1, y: slot.y + shown.y - 1 }, { x: slot.x + shown.x + shown.w + 1, y: slot.y + shown.y + shown.h + 1 }]
	const matrices = [matrix, matrix]
	const places = await placesUnder({ page: areaOnPage(from, to, slots, matrices), parts: areaOnParts(from, to, slots, matrices, [part]) }, async () => blank)
	return Promise.all(places.map(async (each) => ({ id: newId(), type: 'redaction' as const, page: each.page, rects: await rectsToRedact(each, async () => own), ...stamped })))
}

/** The darkest any pixel's red is in an area of a page: 0 where a letter is left, 255 on paper and in the red boxes. */
async function darkest(bytes: Uint8Array, page: number, rect: UserRect): Promise<number> {
	const { data } = await renderer.renderArea(bytes, page, rect)
	let least = 255
	for (let i = 0; i < data.length; i += 4) least = Math.min(least, data[i])
	return least
}

const ways = ['words selected on the part', 'an area on the part', 'words before they were moved', 'a mark the part was put under'] as const
const after = ['nothing', 'moved on', 'copied', 'deleted'] as const
// (A mark of the page's own, which the part was put under: moved on, the part is under it no more.)
const cases = ways.flatMap((how) => after.filter((then) => how !== 'a mark the part was put under' || then === 'nothing' || then === 'copied').map((then) => ({ how, then })))

// Each way of marking with each thing done after, twice: with the letters' tops cut off, and cut anyhow.
for (const [index, { how, then }] of [...cases, ...cases].entries()) {
	const seed = index + 1
	test(`#${seed}: marked by ${how}, the part then: ${then}`, async () => {
		const random = randomFrom(seed)
		const { bytes, secret, geometry, line, place } = await pages(random)
		// Any letter whose middle is in it is the part's; it may cut off the rest of it, above or below.
		const from: UserRect = [place[0] - random.between(1, 30), line + random.between(-6, 2), place[2] + random.between(1, 30), line + (seed <= cases.length ? random.between(5, 7) : random.between(5, 14))]
		const placed = (): Partial<PieceAnnotation> => {
			const scale = random.one(1, 0.5, 1.7)
			const [w, h] = [(from[2] - from[0]) * scale, (from[3] - from[1]) * scale]
			// (Its middle anywhere on the page, or just past its edge.)
			const middle = { x: geometry.cropBox[0] + random.one(random.between(60, 550), 612, 640), y: geometry.cropBox[1] + random.between(40, 250) }
			return { page: random.one(1, 2), x: middle.x - w / 2, y: middle.y - h / 2, w, h, angle: random.one(0, 90, 180, 270, random.between(0, 360)) }
		}
		const part = { id: 'p1', type: 'piece', map: 0, from: { page: 1, map: 0, rect: from }, paper: '#ffffff', ...(random.one(true, false) ? { original: true } : {}), ...placed() } as PieceAnnotation

		const text = await shownText(bytes)
		const markBy: Record<typeof how, () => Promise<RedactionAnnotation[]>> = {
			'words selected on the part': async () => markWords(await text.of(part.page, part), part.page, secret),
			'an area on the part': async () => markArea(part, place, geometry, random.one(true, false), await text.of(1, null)),
			'words before they were moved': async () => markWords(await text.of(1, null), 1, secret),
			'a mark the part was put under': async () => [{ id: newId(), type: 'redaction', page: part.page, rects: [mappedRect(pieceMatrix(part), place)], text: secret, ...stamped }]
		}
		const marks = await markBy[how]()
		await text.close()

		// (A copy on the other page: over the first, its own words would be seen where that one's were.)
		const parts = then === 'deleted' ? [] : then === 'moved on' ? [{ ...part, ...placed() }] : then === 'copied' ? [part, { ...part, id: 'p2', ...placed(), page: 3 - part.page }] : [part]
		const companion: Companion = { header: { version: 1, pageMap: 0, remaps: [] }, annotations: [...parts, ...marks] as unknown as Annotation[], unplaced: [], broken: [] }
		const include = { highlights: false, ink: false, shapes: false, text: false, comments: false, bookmarks: false, snippets: false, fields: false, covers: false, pieces: random.one(true, true, false), redactions: true }
		const { bytes: copy, redactionReport } = await buildCopy(bytes, companion, { include, mode: random.one('editable', 'flatten'), outside: random.one('grow', 'leave'), covers: 'paint' }, deps)
		expect(redactionReport?.check.passed).toBe(true)
		expect(redactionReport?.finishProblems).toEqual([])

		// In no stream or string of the file, nor in what a reader finds on its pages.
		const said = [await allShownText(copy!), await allStrings(copy!), await textOf(copy!, 1), await textOf(copy!, 2)].join('\n').replace(/\s/g, '')
		expect(said).not.toContain(secret.slice(1, 6))
		expect(said).not.toContain(secret.slice(-5))
		// Nor any of its ink: where it was, and where the parts show it.
		expect(await darkest(bytes, 1, place)).toBeLessThan(60)
		expect(await darkest(copy!, 1, place)).toBeGreaterThan(200)
		for (const each of include.pieces ? parts : []) {
			const [l, b, r, t] = mappedRect(pieceMatrix(each), place)
			// (Turned askew, the box around it holds the words beside it too.)
			if ((each.angle ?? 0) % 90 === 0) expect(await darkest(copy!, each.page, [l, b, r, t])).toBeGreaterThan(200)
		}
	}, 60_000)
}
