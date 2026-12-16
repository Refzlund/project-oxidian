import { describe, expect, test } from 'bun:test'
import { PDFDocument, PDFName, StandardFonts } from '@cantoo/pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { appendContent, corpusFile, corpusNames } from '../testing/corpus'
import { readWithPdfjs, testRenderer } from '../write/pdfjs-in-tests'
import { charsEdges, fontNames, loadedFonts, pageEdges, placedGlyphs, runBox, runEdges, usualBox, withoutChars, type PlacedGlyph } from './glyph-edges'
import { matchRects, pageText, PageTexts, placeRuns } from './page-text'
import { isTextItem, type PdfPage, type TextContent, type TextItem } from './pdfjs-types'

/** PDF.js's operator numbers, as the view gets them from Obsidian's PDF.js. */
const OPS = pdfjs.OPS as unknown as Record<string, number>

/** A page read as the view reads it: its runs, their styles, and their edges from its glyphs (`pageEdges`). */
async function placedPage(bytes: Uint8Array, pageNumber = 1) {
	const pdf = await readWithPdfjs(bytes)
	const page = await pdf.getPage(pageNumber)
	const content = (await page.getTextContent()) as unknown as TextContent
	const edges = await pageEdges(page as unknown as PdfPage, content, OPS)
	const items = content.items.filter(isTextItem)
	await pdf.destroy()
	return { items, styles: content.styles, edges, content }
}

/** The run whose text is `str`, and its edges. */
function runOf(page: Awaited<ReturnType<typeof placedPage>>, str: string) {
	const index = page.items.findIndex((item) => item.str === str)
	expect(index).toBeGreaterThanOrEqual(0)
	return { item: page.items[index], edges: page.edges[index] }
}

/*
	A PDF whose font's widths are nothing like any stand-in's: Helvetica named, but with its own `/Widths`
	(an `i` 0.9 em wide, an `M` 1.2 em, a space 0.25 em), which PDF.js draws by. Each line exercises one
	part of the text state; the expected edges below are worked out from these numbers by hand.
*/
const wide = { i: 900, M: 1200, ' ': 250 }

async function oddWidths(): Promise<Uint8Array> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const page = doc.addPage([612, 792])
	const { context } = doc
	const widths = Array.from({ length: 126 - 32 + 1 }, (_, i) => wide[String.fromCharCode(32 + i) as keyof typeof wide] ?? 600)
	const descriptor = context.register(context.obj({ Type: 'FontDescriptor', FontName: 'Helvetica', Flags: 32, FontBBox: [-166, -225, 1000, 931], ItalicAngle: 0, Ascent: 718, Descent: -207, CapHeight: 718, StemV: 88 }))
	const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', FirstChar: 32, LastChar: 126, Widths: widths, Encoding: 'WinAnsiEncoding', FontDescriptor: descriptor }))
	const form = context.register(context.flateStream('BT /F1 10 Tf 1 0 0 1 0 0 Tm (Mi) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, -5, 100, 20], Matrix: [1, 0, 0, 1, 100, 100], Resources: { Font: { F1: font } } }))
	page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font }, XObject: { X1: form } }))
	appendContent(
		page,
		[
			'BT /F1 10 Tf 1 0 0 1 50 700 Tm (iMi Mi) Tj ET',
			// Character spacing, small enough that PDF.js puts no space between the letters.
			'BT /F1 10 Tf 0.5 Tc 1 0 0 1 50 650 Tm (iMi) Tj 0 Tc ET',
			'BT /F1 10 Tf 50 Tz 1 0 0 1 50 600 Tm (MiM) Tj 100 Tz ET',
			// A kern of half an em: PDF.js puts a space in the gap.
			'BT /F1 10 Tf 1 0 0 1 50 550 Tm [(Mi) -500 (iM)] TJ ET',
			// Turned a quarter, through the graphics state.
			'q 0 1 -1 0 300 300 cm BT /F1 10 Tf 1 0 0 1 0 0 Tm (iMi) Tj ET Q',
			// In a form, placed by its matrix.
			'/X1 Do'
		].join('\n')
	)
	return doc.save({ useObjectStreams: false })
}

describe("characters placed on the PDF's own glyphs", () => {
	test('each line of a font with odd widths: plain, spaced, squeezed, kerned, turned, in a form', async () => {
		const page = await placedPage(await oddWidths())
		const close = (str: string, expected: number[]) => {
			const { edges } = runOf(page, str)
			expect(edges).not.toBeNull()
			expect(edges!.length).toBe(expected.length)
			edges!.forEach((edge, i) => expect(edge).toBeCloseTo(expected[i], 3))
		}
		// 10 pt: i 9, M 12, the space glyph 2.5 (PDF.js's own space takes its gap).
		close('iMi Mi', [0, 9, 21, 30, 32.5, 44.5, 53.5])
		close('iMi', [0, 9.5, 22, 31])
		close('MiM', [0, 6, 10.5, 16.5])
		close('Mi iM', [0, 12, 21, 26, 35, 47])
		close('Mi', [0, 12, 21])
		// The turned line is the second `iMi`.
		const turned = page.items.findIndex((item, i) => item.str === 'iMi' && page.items.findIndex((other) => other.str === 'iMi') !== i)
		page.edges[turned]!.forEach((edge, i) => expect(edge).toBeCloseTo([0, 9, 21, 30][i], 3))
	})

	test("a mark's rectangle covers exactly the glyphs selected, from the font's descent to its ascent", async () => {
		const page = await placedPage(await oddWidths())
		const text = placeRuns(pageText(page.content as never), page.edges)
		// The font's own ascent and descent, as PDF.js reads them (about 0.72 and -0.21 em).
		const { ascent, descent } = runBox(page.styles[page.items[0].fontName])
		expect(ascent).toBeGreaterThan(0.7)
		expect(descent).toBeLessThan(-0.2)
		const start = text.text.indexOf('iMi Mi')
		// The first `M`: 9 to 21 points along.
		const [m] = matchRects(text, start + 1, start + 2)
		expect(m[0]).toBeCloseTo(59, 3)
		expect(m[2]).toBeCloseTo(71, 3)
		expect(m[1]).toBeCloseTo(700 + descent * 10, 3)
		expect(m[3]).toBeCloseTo(700 + ascent * 10, 3)
		// The turned line runs up the page: its middle `M` covers 9 to 21 points above 300, its top to the left.
		const turned = text.runs.filter((run) => run.item.str === 'iMi')[1].start
		const [up] = matchRects(text, turned + 1, turned + 2)
		expect(up[1]).toBeCloseTo(309, 3)
		expect(up[3]).toBeCloseTo(321, 3)
		expect(up[0]).toBeCloseTo(300 - ascent * 10, 3)
		expect(up[2]).toBeCloseTo(300 - descent * 10, 3)
	})

	test("a real PDF's lines: each character starts where its font's widths put it (pdf-lib's own metrics, unkerned as drawn)", async () => {
		const file = await corpusFile('text')
		const page = await placedPage(file.bytes)
		const helvetica = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica)
		for (const line of ['Quarterly report', 'Account number 1234-5678-9012', 'Contact: Jane Doe, jane@example.com']) {
			const { item, edges } = runOf(page, line)
			expect(edges).not.toBeNull()
			let x = 0
			for (let k = 0; k < line.length; k++) {
				expect(edges![k]).toBeCloseTo(x, 2)
				// (Letter by letter: pdf-lib's width of a string kerns it, and `drawText` doesn't.)
				x += helvetica.widthOfTextAtSize(line[k], 12)
			}
			expect(edges![line.length]).toBeCloseTo(item.width, 2)
		}
	})

	test('the glyphs are where PDF.js draws them, at every zoom: ink in each letter’s box, none in its spaces', async () => {
		const bytes = await oddWidths()
		const page = await placedPage(bytes)
		const { renderPage, close } = testRenderer()
		const { item, edges } = runOf(page, 'Mi iM')
		const evenly = Array.from({ length: item.str.length + 1 }, (_, k) => (k / item.str.length) * item.width)
		try {
			for (const scale of [0.5, 1, 1.37, 3]) {
				const pixels = await renderPage(bytes, 1, 72 * scale)
				// Dark pixels in a stretch along the line (user space), over the letters' height: all of the pixels it
				// touches for a letter, only those wholly inside it (and a pixel in) for a space.
				const ink = (from: number, to: number, strict: boolean) => {
					let count = 0
					const [x0, x1] = strict ? [Math.ceil((50 + from) * scale) + 1, Math.floor((50 + to) * scale) - 1] : [Math.floor((50 + from) * scale), Math.ceil((50 + to) * scale) - 1]
					for (let y = Math.round((792 - 550 - 7) * scale); y <= Math.round((792 - 550) * scale); y++)
						for (let x = x0; x <= x1; x++) if (pixels.data[(y * pixels.width + x) * 4] < 230) count++
					return count
				}
				const letters = (cuts: number[]) => [...item.str].map((ch, k) => (ch === ' ' ? ink(cuts[k], cuts[k + 1], true) === 0 : ink(cuts[k], cuts[k + 1], false) > 0))
				expect(letters(edges!)).toEqual([true, true, true, true, true])
				// (Spread evenly, the space's box takes part of a letter: the check can tell.)
				expect(letters(evenly)).not.toEqual([true, true, true, true, true])
			}
		} finally {
			await close()
		}
	})

	test('a drawing still in use (a task reading it) is left with PDF.js', async () => {
		const operators = { fnArray: [], argsArray: [] }
		const busy = { operatorList: operators, renderTasks: new Set([{}]) }
		const page = {
			_intentStates: new Map([['k', busy]]),
			getOperatorList: async () => operators,
			commonObjs: { get: () => undefined }
		}
		await pageEdges(page as unknown as PdfPage, { items: [{ str: 'a', dir: 'ltr', transform: [10, 0, 0, 10, 0, 0], width: 5, height: 10, fontName: 'f', hasEOL: false }], styles: {} }, OPS)
		expect(page._intentStates.get('k')).toBe(busy)
		busy.renderTasks.clear()
		await pageEdges(page as unknown as PdfPage, { items: [{ str: 'a', dir: 'ltr', transform: [10, 0, 0, 10, 0, 0], width: 5, height: 10, fontName: 'f', hasEOL: false }], styles: {} }, OPS)
		expect(page._intentStates.has('k')).toBe(false)
	})

	test("the drawing read for a page's glyphs isn't kept: PDF.js lets it go, and can read it again", async () => {
		const pdf = await readWithPdfjs((await corpusFile('text')).bytes)
		const page = await pdf.getPage(1)
		await pageEdges(page as unknown as PdfPage, (await page.getTextContent()) as unknown as TextContent, OPS)
		const states = (page as unknown as { _intentStates: Map<unknown, { operatorList?: unknown }> })._intentStates
		expect([...states.values()].filter((state) => state.operatorList)).toEqual([])
		expect((await page.getOperatorList()).fnArray.length).toBeGreaterThan(0)
		await pdf.destroy()
	})

	test("every corpus page's text runs are placed: invisible text, forms, turned pages and marked content included", async () => {
		const missed: string[] = []
		for (const name of corpusNames) {
			const file = await corpusFile(name)
			if (file.password || name === 'xfa') continue
			const pages = Math.min(file.pages, 3)
			for (let p = 1; p <= pages; p++) {
				const page = await placedPage(file.bytes, p)
				page.items.forEach((item, i) => {
					if (item.str.trim() && !page.edges[i]) missed.push(`${name} p${p}: ${item.str}`)
				})
			}
		}
		expect(missed).toEqual([])
		// (Every corpus file is read: well past the usual five seconds when the suite runs side by side.)
	}, 30_000)
})

describe("PDF.js's drawing replayed: each glyph's place", () => {
	/** A glyph as the operator list carries it: its text, its width in glyph units (1000 an em). */
	const g = (unicode: string, width = 500, isSpace = false) => ({ unicode, width, isSpace })
	/** An operator list from [operator name, arguments] pairs. */
	const list = (...ops: [string, unknown[]][]) => ({ fnArray: ops.map(([name]) => OPS[name]), argsArray: ops.map(([, args]) => args) })
	const plain = { fontMatrix: [0.001, 0, 0, 0.001, 0, 0] }
	const starts = (glyphs: PlacedGlyph[]) => glyphs.map((glyph) => [glyph.text, +glyph.x0.toFixed(3), +glyph.y0.toFixed(3)])

	test("a font set through a graphics state (`gs` with /Font) sizes what follows", () => {
		const ops = list(['beginText', []], ['setGState', [[['Font', ['F1', 20]]]]], ['setTextMatrix', [[1, 0, 0, 1, 10, 10]]], ['showText', [[g('a'), g('b')]]], ['endText', []])
		expect(starts(placedGlyphs(ops, OPS, () => plain))).toEqual([
			['a', 10, 10],
			['b', 20, 10]
		])
	})

	test('a group keeps what changes inside it inside it, as a saved state does', () => {
		const ops = list(
			['beginGroup', [{}]],
			['transform', [1, 0, 0, 1, 100, 0]],
			['endGroup', [{}]],
			['beginText', []],
			['setFont', ['F1', 10]],
			['showText', [[g('a')]]],
			['endText', []]
		)
		expect(starts(placedGlyphs(ops, OPS, () => plain))).toEqual([['a', 0, 0]])
	})

	test("an annotation's appearance draws no glyphs of the page's text, and the page's own still come", () => {
		const ops = list(['beginAnnotation', ['a1', [0, 0, 10, 10], [1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0], false]], ['beginText', []], ['setFont', ['F1', 10]], ['showText', [[g('x')]]], ['endText', []], ['endAnnotation', []], ['beginText', []], ['setFont', ['F1', 10]], ['showText', [[g('y')]]], ['endText', []])
		expect(starts(placedGlyphs(ops, OPS, () => plain)).map(([text]) => text)).toEqual(['y'])
	})

	test("a Type 3 font's widths go through its whole matrix; its spacing isn't turned by a negative size; invisible, it doesn't move", () => {
		const type3 = { isType3Font: true, fontMatrix: [0.01, 0, 0, 0.01, 0.5, 0] }
		// Width 100 in a 0.01 matrix, plus its 0.5 offset: 1.5 em, 15 points at size 10; 1 point of character spacing.
		const ops = list(['beginText', []], ['setFont', ['T3', 10]], ['setCharSpacing', [1]], ['showText', [[g('a', 100), g('b', 100)]]], ['endText', []])
		expect(starts(placedGlyphs(ops, OPS, () => type3))).toEqual([
			['a', 0, 0],
			['b', 16, 0]
		])
		const mirrored = list(['beginText', []], ['setFont', ['T3', -10]], ['setCharSpacing', [1]], ['showText', [[g('a', 100), g('b', 100)]]], ['endText', []])
		// Drawn leftwards (the size's sign turns the line), the spacing still adds to the advance.
		expect(starts(placedGlyphs(mirrored, OPS, () => type3))).toEqual([
			['a', 0, 0],
			['b', -16, 0]
		])
		const invisible = list(['beginText', []], ['setFont', ['T3', 10]], ['setTextRenderingMode', [3]], ['showText', [[g('a', 100)]]], ['setTextRenderingMode', [0]], ['showText', [[g('b', 100)]]], ['endText', []])
		expect(starts(placedGlyphs(invisible, OPS, () => type3))).toEqual([['b', 0, 0]])
	})

	test('PDF.js 4.x gives a text matrix as six numbers, 5.x as one array: both place the same', () => {
		const show = [['setFont', ['F1', 10]], ['showText', [[g('a')]]], ['endText', []]] as [string, unknown[]][]
		const five = list(['beginText', []], ['setTextMatrix', [new Float32Array([1, 0, 0, 1, 30, 40])]], ...show)
		const four = list(['beginText', []], ['setTextMatrix', [1, 0, 0, 1, 30, 40]], ...show)
		expect(starts(placedGlyphs(five, OPS, () => plain))).toEqual([['a', 30, 40]])
		expect(starts(placedGlyphs(four, OPS, () => plain))).toEqual([['a', 30, 40]])
	})
})

describe('runs onto glyphs, by their order and place', () => {
	/** Glyphs along y = 0 from x, one per letter, each `w` wide. */
	const along = (text: string, x: number, w: number, y = 0): PlacedGlyph[] => [...text].map((ch, i) => ({ text: ch, x0: x + i * w, y0: y, x1: x + (i + 1) * w, y1: y }))
	const item = (str: string, x: number, width: number, dir = 'ltr', y = 0): TextItem => ({ str, dir, transform: [10, 0, 0, 10, x, y], width, height: 10, fontName: 'f', hasEOL: false })

	test('a right-to-left run is matched in drawing order, its edges left to right', () => {
		// "אבג" in reading order, drawn left to right as "גבא".
		const [edges] = runEdges([item('אבג', 0, 30, 'rtl')], {}, along('גבא', 0, 10))
		expect(edges).toEqual([0, 10, 20, 30])
	})

	test('a ligature glyph shares its advance among its letters; NFKC forms match', () => {
		const glyphs: PlacedGlyph[] = [{ text: 'ﬁ', x0: 0, y0: 0, x1: 12, y1: 0 }, ...along('x', 12, 6)]
		expect(runEdges([item('fix', 0, 18)], {}, glyphs)).toEqual([[0, 6, 12, 18]])
	})

	test('a run passes over a few glyphs not in its text (drawn twice, or off the page), not over many', () => {
		const stray = (n: number): PlacedGlyph[] => Array.from({ length: n }, (_, i) => ({ text: '*', x0: 10 + i * 0.1, y0: 0, x1: 10 + i * 0.1, y1: 0 }))
		const glyphs = (n: number) => [...along('a', 0, 10), ...stray(n), ...along('bc', 10, 10)]
		expect(runEdges([item('abc', 0, 30)], {}, glyphs(3))).toEqual([[0, 10, 20, 30]])
		expect(runEdges([item('abc', 0, 30)], {}, glyphs(4))).toEqual([null])
	})

	test('runs are matched from where the last one ended, so repeated words go to their own glyphs', () => {
		const glyphs = [...along('ab', 0, 5), ...along('ab', 100, 5)]
		const [first, second] = runEdges([item('ab', 0, 10), item('ab', 100, 10)], {}, glyphs)
		expect(first).toEqual([0, 5, 10])
		expect(second).toEqual([0, 5, 10])
	})

	test("runs that can't be placed get none: letters not drawn, another line, vertical writing, a width far off", () => {
		expect(runEdges([item('abc', 0, 30)], {}, along('xyz', 0, 10))).toEqual([null])
		expect(runEdges([item('abc', 0, 30)], {}, along('abc', 0, 10, 50))).toEqual([null])
		expect(runEdges([{ ...item('abc', 0, 30), fontName: 'v' }], { v: { vertical: true } }, along('abc', 0, 10))).toEqual([null])
		expect(runEdges([item('abc', 0, 60)], {}, along('abc', 0, 10))).toEqual([null])
		// (Whitespace alone needs no glyphs: spread evenly, which is all it can be.)
		expect(runEdges([item('  ', 0, 6)], {}, [])).toEqual([null])
	})

	test("a font's box comes from its ascent and descent, numbers beyond belief falling back on their own", () => {
		expect(runBox({ ascent: 0.718, descent: -0.207 })).toEqual({ ascent: 0.718, descent: -0.207 })
		expect(runBox({ ascent: 0, descent: -0.3 })).toEqual({ ascent: usualBox.ascent, descent: -0.3 })
		expect(runBox({ ascent: 0.9, descent: 0 })).toEqual({ ascent: 0.9, descent: usualBox.descent })
		expect(runBox(undefined)).toEqual(usualBox)
	})
})

describe('pages placed for marks', () => {
	const item = (str: string): TextItem => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, 0, 0], width: 30, height: 10, fontName: 'f', hasEOL: false })

	test('placedIfKnown places a page only where its edges are known already, reading nothing', async () => {
		let known: number[][] | null = null
		const texts = new PageTexts(
			1,
			async () => pageText({ items: [item('abc')], styles: {} }),
			async () => {
				throw new Error('read nothing')
			},
			() => known
		)
		const text = await texts.text(1)
		expect(texts.placedIfKnown(1, text)).toBe(text)
		known = [[0, 20, 25, 30]]
		const placed = texts.placedIfKnown(1, text)
		expect(placed.runs[0].edges).toEqual([0, 20, 25, 30])
		expect(texts.placedIfKnown(1, text)).toBe(placed)
		expect(text.runs[0].edges).toBeUndefined()
	})

	test('placed gives the text with its runs placed, once; the text read before never changes; failures are reported and tried again', async () => {
		let reads = 0
		let fail = true
		const errors: unknown[] = []
		const original = console.error
		console.error = (...args: unknown[]) => void errors.push(args)
		try {
			const texts = new PageTexts(
				1,
				async () => pageText({ items: [item('abc')], styles: {} }),
				async () => {
					reads++
					if (fail) throw new Error('worker gone')
					return [[0, 20, 25, 30]]
				}
			)
			const unplaced = await texts.placed(1)
			expect(unplaced.runs[0].edges).toBeUndefined()
			expect(errors).toHaveLength(1)
			fail = false
			const placed = await texts.placed(1)
			expect(placed.runs[0].edges).toEqual([0, 20, 25, 30])
			expect(placed.text).toBe(unplaced.text)
			// (Whoever holds the text read before keeps it as it was: boxes cached from it stay true.)
			expect(unplaced.runs[0].edges).toBeUndefined()
			expect(await texts.placed(1)).toBe(placed)
			expect(reads).toBe(2)
			// "b" now covers its glyph, 20 to 25 points, where spread evenly it was 10 to 20.
			const [b] = matchRects(placed, 1, 2)
			expect([b[0], b[2]]).toEqual([20, 25])
		} finally {
			console.error = original
		}
	})
})

describe("the glyph boxes Obsidian's PDF.js gives with the text (includeChars)", () => {
	/**
	 * The text content as Obsidian's PDF.js gives it with `includeChars`, made from the drawing's glyphs as its
	 * evaluator's `pushChar` makes it: each glyph's advance across its run's descent (-0.25) and ascent (0.75), as
	 * an upright box; each glyph given to the run it lies on; whitespace glyphs boxed for none.
	 *
	 * → NOTE: the tests' PDF.js (`pdfjs-dist`) hasn't the option, so real boxes can't be compared here (see the
	 *   premise below). This builds them by `pushChar`'s arithmetic, which grades the reading of a box, not
	 *   PDF.js's making of it.
	 */
	function withChars(content: TextContent, glyphs: readonly PlacedGlyph[]): TextContent {
		const items = content.items.filter(isTextItem).map((item) => ({ ...item, chars: [] as { c: string; r: number[] }[] }))
		let last = 0
		for (const g of glyphs) {
			if (!g.text.trim()) continue
			const fits = (item: TextItem) => {
				const [a, b, c, d, e, f] = item.transform
				const length = Math.hypot(a, b)
				const height = Math.hypot(c, d)
				const along = ((g.x0 - e) * a + (g.y0 - f) * b) / length
				const off = Math.abs(((g.y0 - f) * a - (g.x0 - e) * b) / length)
				return off <= height * 0.3 && along >= -height * 0.5 && along <= item.width + height * 0.5 && item.str.normalize('NFKC').includes(g.text.normalize('NFKC'))
			}
			let at = items.findIndex((item, i) => i >= last && fits(item))
			if (at < 0) at = items.findIndex(fits)
			if (at < 0) continue
			last = at
			const [, , c, d] = items[at].transform
			const corners = [g.x0, g.y0, g.x1, g.y1].flatMap((_, i, all) => (i % 2 ? [] : [-0.25, 0.75].map((share) => [all[i] + c * share, all[i + 1] + d * share])))
			const xs = corners.map(([x]) => x)
			const ys = corners.map(([, y]) => y)
			items[at].chars.push({ c: g.text, r: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] })
		}
		return { items, styles: content.styles }
	}

	/** A page's text content, its glyphs boxed (`withChars`), and its edges from the drawing (`pageEdges`). */
	async function bothWays(bytes: Uint8Array, pageNumber = 1) {
		const pdf = await readWithPdfjs(bytes)
		const page = await pdf.getPage(pageNumber)
		const content = (await page.getTextContent()) as unknown as TextContent
		const operators = await page.getOperatorList()
		const fonts = await loadedFonts(page as unknown as PdfPage, fontNames(operators, OPS))
		const glyphs = placedGlyphs(operators, OPS, (name) => fonts.get(name))
		const drawn = await pageEdges(page as unknown as PdfPage, content, OPS)
		await pdf.destroy()
		return { content, boxed: withChars(content, glyphs), drawn }
	}

	/** Two runs' edges the same to a thousandth of a point. */
	const same = (a: readonly number[] | null, b: readonly number[] | null) => !!a && !!b && a.length === b.length && a.every((edge, i) => Math.abs(edge - b[i]) < 1e-3)

	test("the premise: the tests' PDF.js gives no glyph boxes, so it reads the drawing", async () => {
		const pdf = await readWithPdfjs((await corpusFile('text')).bytes)
		const content = (await (await pdf.getPage(1)).getTextContent({ includeChars: true } as never)) as unknown as TextContent
		await pdf.destroy()
		expect(content.items.filter(isTextItem).some((item) => 'chars' in item)).toBe(false)
		expect(charsEdges(content)).toBeNull()
	})

	test('a page whose text carries its glyph boxes is placed from them: its drawing is never read', async () => {
		const { boxed, drawn } = await bothWays(await oddWidths())
		const page = {
			getOperatorList: async () => {
				throw new Error('the drawing was read')
			},
			commonObjs: { get: () => undefined }
		}
		expect(await pageEdges(page as unknown as PdfPage, boxed, OPS)).toEqual(charsEdges(boxed)!)
		// Plain, spaced, squeezed, kerned, turned a quarter and in a form: the same edges as the drawing gives.
		const items = boxed.items.filter(isTextItem)
		items.forEach((item, i) => {
			if (drawn[i]) expect([item.str, same(charsEdges(boxed)![i], drawn[i])]).toEqual([item.str, true])
		})
		expect(drawn.filter(Boolean).length).toBe(6)
	})

	test('a slanted line (a shear in its matrix): the lean of its boxes is taken off', async () => {
		const doc = await PDFDocument.create({ updateMetadata: false })
		const page = doc.addPage([612, 792])
		const font = await doc.embedFont(StandardFonts.Helvetica)
		page.drawText('Slanted words', { x: 50, y: 700, size: 12, font })
		const name = (page.node.Resources()!.lookup(PDFName.of('Font')) as never as { keys(): PDFName[] }).keys()[0].asString()
		appendContent(page, `BT ${name} 12 Tf 1 0 0.4 1 50 650 Tm (Slanted words) Tj ET`)
		const { boxed, drawn } = await bothWays(await doc.save({ useObjectStreams: false }))
		const items = boxed.items.filter(isTextItem)
		const slanted = items.findIndex((item) => item.str === 'Slanted words' && item.transform[2] !== 0)
		expect(slanted).toBeGreaterThanOrEqual(0)
		expect(drawn[slanted]).not.toBeNull()
		expect(same(charsEdges(boxed)![slanted], drawn[slanted])).toBe(true)
		// (Read without taking the lean off, the boxes reach further: the run's last edge is past its width.)
		const leaning = boxed.items.filter(isTextItem)[slanted].chars!.at(-1)!.r[2] - items[slanted].transform[4]
		expect(leaning).toBeGreaterThan(items[slanted].width + 1)
	})

	test('every corpus page: the glyph boxes give the drawing’s edges wherever the drawing places a run', async () => {
		const differ: string[] = []
		let compared = 0
		for (const name of corpusNames) {
			const file = await corpusFile(name)
			if (file.password || name === 'xfa') continue
			for (let p = 1; p <= Math.min(file.pages, 3); p++) {
				const { boxed, drawn } = await bothWays(file.bytes, p)
				const fromBoxes = charsEdges(boxed)
				boxed.items.filter(isTextItem).forEach((item, i) => {
					if (!drawn[i]) return
					compared++
					if (!same(fromBoxes?.[i] ?? null, drawn[i])) differ.push(`${name} p${p}: ${item.str}`)
				})
			}
		}
		expect(differ).toEqual([])
		// (43 runs when this was written: the corpus places that many in its first three pages.)
		expect(compared).toBeGreaterThan(40)
	}, 30_000)

	test('its glyph boxes are dropped from the text once read: only the edges are kept', () => {
		const content: TextContent = { items: [{ str: 'ab', dir: 'ltr', transform: [10, 0, 0, 10, 0, 0], width: 10, height: 10, fontName: 'f', hasEOL: false, chars: [{ c: 'a', r: [0, -2.5, 5, 7.5] }, { c: 'b', r: [5, -2.5, 10, 7.5] }] }, { type: 'beginMarkedContent' }], styles: {} }
		expect(charsEdges(content)).toEqual([[0, 5, 10]])
		expect(withoutChars(content)).toBe(content)
		expect(content.items.some((item) => 'chars' in item)).toBe(false)
		expect(charsEdges(content)).toBeNull()
	})

	test("a page with a run of letters and no boxes (Obsidian's PDF.js gives none to text in a form) is placed from its drawing", async () => {
		const { content, boxed, drawn } = await bothWays(await oddWidths())
		const items = boxed.items.filter(isTextItem)
		// The run drawn in the form: the last `Mi`. Without its boxes, as Obsidian's PDF.js gives it, the page's drawing is read.
		const inForm = items.findLastIndex((item) => item.str === 'Mi')
		items[inForm].chars = []
		expect(charsEdges(boxed)).toBeNull()
		let read = 0
		const pdf = await readWithPdfjs(await oddWidths())
		const page = await pdf.getPage(1)
		const counted = { getOperatorList: () => (read++, page.getOperatorList()), commonObjs: page.commonObjs }
		expect(await pageEdges(counted as unknown as PdfPage, boxed, OPS)).toEqual(drawn)
		expect(read).toBe(1)
		await pdf.destroy()
		expect(content.items.length).toBe(boxed.items.length)
	})

	test('a run turned at an angle, or with no boxes, is left to be spread evenly', () => {
		const turned: TextItem = { str: 'ab', dir: 'ltr', transform: [7, 7, -7, 7, 0, 0], width: 10, height: 10, fontName: 'f', hasEOL: false, chars: [{ c: 'a', r: [0, 0, 5, 9] }, { c: 'b', r: [4, 4, 9, 13] }] }
		const bare: TextItem = { str: ' ', dir: 'ltr', transform: [10, 0, 0, 10, 0, 0], width: 3, height: 10, fontName: 'f', hasEOL: false }
		expect(charsEdges({ items: [turned, bare], styles: {} })).toEqual([null, null])
	})
})
