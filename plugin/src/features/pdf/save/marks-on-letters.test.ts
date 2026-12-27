import { afterAll, describe, expect, test } from 'bun:test'
import { PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib'
import { appendContent } from '../testing/corpus'
import { PageTexts } from '../render/page-text'
import { selectionPart, type PdfTextSelection } from '../view/text-selection'
import { redactionsFromSelection } from '../view/area-marks'
import { pageText, pageTextsOf, testRenderer } from '../write/pdfjs-in-tests'
import { pictureEngine, saveRedactedCopy } from '../write/redact'
import { marksFor, searchPages } from './redact-search'

/*
	Marks made from a search, and from selected text, are where their words are drawn, whatever the type is like: seen in
	the outcome. The words alone are drawn once more, in the same place, and every dot of them has to be in a mark's
	colour in the redacted copy, whose text is read back too.
*/

const renderer = testRenderer()
afterAll(() => renderer.close())

/** A font of the PDF: one of the standard ones, or one whose glyphs say what a test wants. */
type Font = string | { says: string[]; vertical?: boolean }

/** One text of a page: what stands before, in and after the words marked, as the PDF's own string operands. */
interface Line {
	/** Operators that set the type, its place first. */
	set: string
	/** What it's all scaled by, when it is. */
	scaled?: string
	parts: [before: string, words: string, after: string]
	font?: Font
}

const hex = (text: string) => [...Array(text.length)].map((_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('')

/** A page of lines; with `isAlone`, only the words of each are drawn, where they stand. */
async function pdfOf(lines: Line[], isAlone = false, inForm = false): Promise<Uint8Array> {
	const pdf = await PDFDocument.create()
	const { context } = pdf
	const page = pdf.addPage([612, 792])
	const fonts: Record<string, unknown> = {}
	const content = lines.map(({ set, scaled, parts, font = 'Times-Roman' }, i) => {
		if (typeof font === 'string') fonts[`F${i}`] = context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: font, Encoding: 'WinAnsiEncoding' })
		else if (font.vertical) {
			const map = `1 begincodespacerange <0000> <ffff> endcodespacerange ${font.says.length} beginbfchar ${font.says.map((text, code) => `<${(code + 1).toString(16).padStart(4, '0')}> <${hex(text)}>`).join(' ')} endbfchar`
			const own = context.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Helvetica', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 }, DW: 1000, FontDescriptor: { Type: 'FontDescriptor', FontName: 'Helvetica', Flags: 4, FontBBox: [0, -200, 1000, 900], Ascent: 900, Descent: -200, ItalicAngle: 0, CapHeight: 700, StemV: 80 } } as never)
			fonts[`F${i}`] = context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'Helvetica', Encoding: 'Identity-V', DescendantFonts: [own], ToUnicode: context.register(context.stream(map)) } as never)
		} else {
			const map = `1 begincodespacerange <00> <ff> endcodespacerange ${font.says.length} beginbfchar ${font.says.map((text, code) => `<${(0x41 + code).toString(16)}> <${hex(text)}>`).join(' ')} endbfchar`
			fonts[`F${i}`] = context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', ToUnicode: context.register(context.stream(map)) })
		}
		const [before, words, after] = parts
		return `q ${scaled ? `${scaled} cm` : ''} BT /F${i} 12 Tf ${set} ${isAlone ? `3 Tr ${before} TJ 0 Tr ${words} TJ` : `${before} TJ ${words} TJ ${after} TJ`} ET Q`
	}).join('\n')
	const resources = context.obj({ Font: fonts } as never)
	if (inForm) {
		const form = context.register(context.stream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Resources: resources }))
		page.node.set(PDFName.of('Resources'), context.obj({ XObject: { Fm: form } }))
		appendContent(page, '/Fm Do')
	} else {
		page.node.set(PDFName.of('Resources'), resources)
		appendContent(page, content)
	}
	return pdf.save()
}

/** What marks leave of the words, and of the rest: dots of the words in another colour than the marks', and the text. */
async function outcome(lines: Line[], query: string, by: 'search' | 'selection' = 'search', { inForm = false, isPlaced = true, isAsked = false } = {}) {
	const bytes = await pdfOf(lines, false, inForm)
	const read = await pageTextsOf(bytes)
	const texts = isPlaced ? read : new PageTexts(1, (page) => read.text(page))
	const pages = await texts.pages()
	const { matches } = searchPages(pages.map((page) => page.text), { query, mode: 'words', ignoreCase: true })
	const options = { map: 0, newId: () => 'r', color: '#ff0000' }
	const placed = await texts.placed(1)
	const selected = (start: number, end: number): PdfTextSelection => {
		const at = (offset: number) => {
			const run = placed.runs.findLastIndex((run) => run.start <= offset && run.end > run.start)
			return { run, offset: offset - placed.runs[run].start }
		}
		return { parts: [selectionPart(1, placed, at(start), { ...at(end - 1), offset: at(end - 1).offset + 1 })!], text: '' }
	}
	const marks = by === 'search' ? (await marksFor(matches, pages, texts, options)).map(({ mark }) => mark) : matches.flatMap(({ start, end }) => redactionsFromSelection(selected(start, end), 0, () => 'r', { color: '#ff0000' }))
	const areas = marks.flatMap(({ page, rects }) => rects.map((rect) => ({ page, rect, color: '#ff0000' })))
	const save = () => saveRedactedCopy(bytes, { areas, phrases: marks.flatMap(({ text }) => (text ? [text] : [])), engine: pictureEngine(renderer.renderPage), renderArea: renderer.renderArea })
	let copy = await save()
	if (isAsked) {
		// (As the dialog does when it's answered: they're marked where they're drawn.)
		expect(copy.beside!.elsewhere.length).toBeGreaterThan(0)
		areas.push(...copy.beside!.elsewhere.flatMap(({ page, rects }) => rects.map((rect) => ({ page, rect, color: '#ff0000' }))))
		copy = await save()
	}
	expect(copy.beside!.elsewhere).toEqual([])

	const dpi = 144
	const [alone, after] = [await renderer.renderPage(await pdfOf(lines, true, inForm), 1, dpi), await renderer.renderPage(copy.bytes!, 1, dpi)]
	let [ink, left] = [0, 0]
	for (let i = 0; i < alone.data.length; i += 4) {
		if (alone.data[i] > 200) continue
		ink++
		if (!(after.data[i] > 200 && after.data[i + 1] < 60 && after.data[i + 2] < 60)) left++
	}
	return { found: matches.length, ink, left, text: (await pageText(copy.bytes!, 1)).trim(), rects: marks.flatMap(({ rects }) => rects), across: marks.flatMap(({ rects }) => rects.map(([l, , r]) => r - l)) }
}

const ended = { left: 0, text: '' }
const at = (x: number, y: number) => `1 0 0 1 ${x} ${y} Tm`

describe('marks on the letters of their words', () => {
	const cases: [string, Line[], string, more?: { inForm?: boolean }][] = [
		['narrow letters before wide ones', [{ set: at(40, 700), parts: ['[(illicit little fillies till it is still, ill, i.e. in a jiffy: )]', '[(WWW MMM)]', '[( and more)]'] }], 'www mmm'],
		['wide letters before narrow ones', [{ set: at(40, 700), parts: ['[(MINUTES OF THE MEETING OF THE WWW COMMITTEE, )]', '[(Jill Little)]', '[( and Bill)]'] }], 'jill little'],
		['a type of one width', [{ set: at(40, 700), font: 'Courier', parts: ['[(The witnesses heard on Monday: )]', '[(Jane Doe)]', '[(, Bill Hill)]'] }], 'jane doe'],
		['a slanted type', [{ set: at(40, 700), font: 'Times-BoldItalic', parts: ['[(The witnesses were heard on Monday: )]', '[(jeff)]', '[( and Bill)]'] }], 'jeff'],
		['letters and words apart', [{ set: `0.6 Tc 6 Tw ${at(40, 700)}`, parts: ['[(The witnesses heard on Monday: )]', '[(Jane Doe)]', '[(, Bill)]'] }], 'jane doe'],
		['a type made wider', [{ set: `140 Tz ${at(40, 700)}`, parts: ['[(The witnesses heard on Monday: )]', '[(Jane Doe)]', '[(, Bill)]'] }], 'jane doe'],
		['letters moved nearer and further', [{ set: at(40, 700), parts: ['[(The w) 80 (itnesses ) -120 (heard: )]', '[(Ja) 70 (ne ) -200 (Do) -40 (e)]', '[(, ) 60 (Bill)]'] }], 'jane doe'],
		['one glyph of several letters', [{ set: at(40, 700), font: { says: ['fi', 'ffi', 'o', 'c', 'e', ' ', 'i', 's', 'n'] }, parts: ['[(IHFDFIHAFDDF)]', '[(CBDE)]', '[(FIGH)]'] }], 'office'],
		['a line up the page', [{ set: '0 1 -1 0 300 100 Tm', parts: ['[(The witnesses were heard on Monday: )]', '[(Jill Little)]', '[(, Bill)]'] }], 'jill little'],
		['a line at an angle', [{ set: '0.866 0.5 -0.5 0.866 80 200 Tm', parts: ['[(The witnesses were heard on Monday: )]', '[(Jill Little)]', '[(, Bill)]'] }], 'jill little'],
		['a line upside down', [{ set: '-1 0 0 -1 500 400 Tm', parts: ['[(The witnesses were heard on Monday: )]', '[(Jill Little)]', '[(, Bill)]'] }], 'jill little'],
		['words over two lines', [{ set: at(300, 700), parts: ['[(They heard on that Monday )]', '[(Jill)]', '[]'] }, { set: at(40, 684), parts: ['[]', '[(Little)]', '[(, and Bill Hill after that, as it is written)]'] }], 'jill little'],
		['a word broken at a line’s end', [{ set: at(300, 700), parts: ['[(They heard on that Monday )]', '[(Wilhel-)]', '[]'] }, { set: at(40, 684), parts: ['[]', '[(mina)]', '[(, and Bill Hill after that, as it is written)]'] }], 'wilhelmina'],
		// (Drawn from the left, as every line is: the words read from the right.)
		['right to left', [{ set: at(40, 700), font: { says: [...'אבגדהוזיל '] }, parts: ['[(ABCJDEFJ)]', '[(HGIJAED)]', '[(JCBAJFED)]'] }], 'דהא לזי'],
		['right to left, with a number', [{ set: at(40, 700), font: { says: [...'אבגדהוזיל 1234'] }, parts: ['[(ABCJDEFJ)]', '[(KLMN)]', '[(JCBAJFED)]'] }], '1234'],
		['a number like the one before it, right to left', [{ set: at(40, 700), font: { says: [...'אבגדabc01'] }, parts: ['[(F) -300 (H) -300]', '[(HIHH)]', '[(AAAB)]'] }], '0100'],
		['top to bottom', [{ set: at(300, 700), font: { says: [...'東京都港区山田花子様'], vertical: true }, parts: ['[<00010002000300040005>]', '[<0006000700080009>]', '[<000a>]'] }], '山田花子'],
		['text in a form', [{ set: at(40, 700), parts: ['[(MINUTES OF THE MEETING OF THE WWW COMMITTEE, )]', '[(Jill Little)]', '[( and Bill)]'] }], 'jill little', { inForm: true }]
	]
	for (const [what, lines, query, more] of cases) {
		test(`${what}: none of them is in the copy`, async () => {
			for (const by of ['search', 'selection'] as const) {
				const result = await outcome(lines, query, by, more)
				if (process.env.SHOW) console.log(what, by, JSON.stringify(result))
				expect([by, result.found]).toEqual([by, 1])
				expect(result.ink).toBeGreaterThan(20)
				expect(result).toMatchObject(ended)
			}
		}, 30_000)
	}

	test('where nobody can tell the places of its letters, all of a line is in the mark', async () => {
		for (const [what, lines, query] of cases) {
			const result = await outcome(lines, query, 'search', { isPlaced: false })
			expect([what, result.found]).toEqual([what, 1])
			expect([what, result.left, result.text]).toEqual([what, 0, ''])
		}
	}, 60_000)

	test('and no more than that of what stands beside a long line at an angle, or from top to bottom', async () => {
		/** How much of the page is in the marks of a line. */
		const share = async (line: Line, query: string) => {
			const { rects, left } = await outcome([line], query, 'search', { isPlaced: false })
			expect(left).toBe(0)
			return rects.reduce((sum, [l, b, r, t]) => sum + (r - l) * (t - b), 0) / (612 * 792)
		}
		const long: Line['parts'] = ['[(The witnesses who were heard on that Monday morning were these: )]', '[(Jill Little)]', '[(, Bill Hill and Jane Doe)]']
		expect(await share({ set: '0.7071 0.7071 -0.7071 0.7071 80 200 Tm', parts: long }, 'jill little')).toBeLessThan(0.08)
		const down = { says: [...'東京都港区山田花子様'], vertical: true }
		expect(await share({ set: at(300, 760), font: down, parts: [`[<${'00010002000300040005'.repeat(9)}>]`, '[<0006000700080009>]', '[<000a>]'] }, '山田花子')).toBeLessThan(0.04)
	}, 30_000)

	describe('that PDF.js places elsewhere than they are drawn: the copy asks about them, and marks what is left', () => {
		// (Its text counts a glyph that says an accent as well, or a soft hyphen, as nothing wide.)
		const accents = { says: ['J', 'a', 'n', 'e', ' ', 'D', 'o', 'e\u0301', 'Z', 'r', 'i', 's'] }
		for (const [what, line, query] of [
			['after letters with their accents', { set: at(40, 700), font: accents, parts: ['[(DHJKJHDEIFGHEEJHCHDEEEIGHEE)]', '[(ABCDEFGD)]', '[(EBCF)]'] }, 'jane doe'],
			['with accents of their own', { set: at(40, 700), font: { says: ['J', 'o', 's', 'e\u0301', ' ', 'G', 'a', 'r', 'c', 'i\u0301'] }, parts: ['[]', '[(ABCDEFGHIJG)]', '[]'] }, 'jose\u0301 garci\u0301a'],
			['with hyphens that say they are soft', { set: at(40, 700), font: { says: [...'01234\u00ad56789'] }, parts: ['[]', '[(GGGFBCDEFHIJK)]', '[]'] }, '55512346789'],
			['up a page scaled more one way', { set: '0 1 -1 0 0 0 Tm', scaled: '1 0 0 2 300 100', parts: ['[(The clerk: )]', '[(Jill Little)]', '[]'] }, 'jill little']
		] as [string, Line, string][]) {
			test(what, async () => {
				const result = await outcome([line], query, 'search', { isAsked: true })
				expect(result.ink).toBeGreaterThan(20)
				expect(result).toMatchObject(ended)
			}, 30_000)
		}
	})
})
