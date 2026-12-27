import { describe, expect, test } from 'bun:test'
import { PDFDocument, PDFName, PDFString, type PDFContext, type PDFRef } from '@cantoo/pdf-lib'
import type { UserRect } from '../core/types'
import { appendContent } from '../testing/corpus'
import { besideMarks } from './beside-marks'

/** A font of the PDF: its dictionary, or what makes it. */
type Font = object | ((context: PDFContext) => object)
/** A text of a page: what it says (as a PDF string's inside), and where. */
type Text = [text: string, x: number, y: number]

/** Courier: at 10 points, each letter is 6 wide. */
const courier: Font = { Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier' }

const hex = (text: string) => [...Array(text.length)].map((_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('')

/** A font whose codes from A on (or `from`) say each of `glyphs`. */
const saying = (glyphs: string[], from = 0x41): Font => {
	const map = glyphs.map((glyph, i) => `<${(from + i).toString(16)}> <${hex(glyph)}>`).join(' ')
	return (context: PDFContext) => ({ ...courier, ToUnicode: context.register(context.flateStream(`1 begincodespacerange <00> <ff> endcodespacerange ${glyphs.length} beginbfchar ${map} endbfchar`)) })
}

/** What is told of a PDF of a page of these texts (and `more` of its content), with the marks and phrases given. */
async function beside(texts: Text[], marks: UserRect[], phrases: string[], { font = courier, more = '', crop, pattern }: { font?: Font; more?: string; crop?: [number, number, number, number]; pattern?: (context: PDFContext) => PDFRef } = {}) {
	const doc = await PDFDocument.create()
	const page = doc.addPage([612, 792])
	if (crop) page.setCropBox(...crop)
	page.node.set(PDFName.of('Resources'), doc.context.obj({ ...(pattern && { Pattern: { P: pattern(doc.context) } }), Font: { F9: doc.context.register(doc.context.obj((typeof font === 'function' ? font(doc.context) : font) as never)) } }))
	appendContent(page, `${texts.map(([text, x, y]) => `BT /F9 10 Tf ${x} ${y} Td (${text}) Tj ET`).join(' ')} ${more}`)
	return besideMarks(await doc.save(), marks.map((rect) => ({ page: 1, rect })), phrases)
}

/** Whether the words are told of. */
const isAsked = async (...given: Parameters<typeof beside>) => (await beside(...given)).elsewhere.length > 0

const first: UserRect = [72, 697, 120, 709]

describe('the marked words in another place', () => {
	test('are found, however they are spaced and written', async () => {
		for (const other of ['Jane Doe', 'JANE  DOE', 'by Jane-Doe today', 'J a n e D o e', 'Janet Jane Doern']) expect([other, await isAsked([['Jane Doe', 72, 700], [other, 72, 600]], [first], ['Jane Doe'])]).toEqual([other, true])
		// (Over two lines, right behind the mark, and spaced apart right after a line's end.)
		expect(await isAsked([['Jane Doe', 72, 700], ['Jane', 72, 600], ['Doe', 72, 588]], [first], ['Jane Doe'])).toBe(true)
		expect(await isAsked([['Jane DoeJane Doe', 72, 700]], [first], ['Jane Doe'])).toBe(true)
		expect(await isAsked([['Jane Doe', 72, 700], ['Dear', 72, 600], ['J a n e', 72, 588], ['D o e', 72, 576], ['is', 72, 564]], [first], ['Jane Doe'])).toBe(true)
	})

	test('aren’t where each place is marked, or none has the whole', async () => {
		const marked = async (texts: Text[], marks: UserRect[], phrase: string) => expect([phrase, await beside(texts, marks, [phrase])]).toMatchObject([phrase, { elsewhere: [], unread: [], pictured: [] }])
		await marked([['Jane Doe', 72, 700]], [first], 'Jane Doe')
		await marked([['Jane Doe', 72, 700], ['Jane Doe', 72, 600]], [first, [72, 597, 120, 609]], 'Jane Doe')
		await marked([['Jane Doe', 72, 700], ['Ask Jane', 72, 600]], [first], 'Jane Doe')
		// (Of three alike beside each other, the first two are the words: the last says less than they do.)
		await marked([['12-12-12', 72, 700]], [[72, 697, 102, 709]], '12-12')
		await marked([['JaJane Doene Doe', 72, 700]], [[84, 697, 132, 709]], 'Jane Doe')
		await marked([['Al Al', 72, 700]], [[72, 697, 84, 709]], 'Al')
	})

	test('are more than letters across the borders of other words', async () => {
		for (const [phrase, text] of [['Eli', 'Sign on the line'], ['Lee', 'a simple example'], ['Ann', 'he can not']]) expect([phrase, await isAsked([[text, 72, 600]], [first], [phrase])]).toEqual([phrase, false])
		// (Nor where the PDF draws no spaces, over a line's end, or in two cells.)
		for (const texts of [[['the', 72, 600], ['line', 96, 600]], [['the', 72, 600], ['line', 72, 588]]] as Text[][]) expect(await isAsked(texts, [first], ['Eli'])).toBe(false)
		expect(await isAsked([['51', 72, 600], ['234', 100, 600]], [first], ['1234'])).toBe(false)
	})

	test('are read as they stand on their line, whatever order they are drawn in, and each letter once', async () => {
		expect(await isAsked([['Doe', 102, 600], ['Jane', 72, 600]], [first], ['Jane Doe'])).toBe(true)
		const bold: Text[] = [...'Jane Doe'].flatMap((letter, i): Text[] => [[letter, 72 + i * 6, 600], [letter, 72.3 + i * 6, 600]])
		expect((await beside(bold, [first], ['Jane Doe'])).elsewhere).toHaveLength(1)
		expect(await isAsked(bold, [[70, 597, 122, 609]], ['Jane Doe'])).toBe(false)
		// (Nor is a high letter across lines a letter of them.)
		expect(await isAsked([['fEe', 72, 600], ['ale', 72, 588], ['fie', 72, 576]], [first], ['Eli'], { more: 'BT /F9 90 Tf 72 560 Td (x) Tj ET' })).toBe(false)
		// (Two columns are no line.)
		expect(await isAsked([['Doe', 300, 600], ['Jane', 72, 600]], [first], ['Jane Doe'])).toBe(false)
	})

	test('are there where a line ends within them, or a small gap is left', async () => {
		const isOver = async (one: string, other: string, phrase: string) => {
			const letters = [...new Set([...one, ...other])]
			const codes = (text: string) => [...text].map((letter) => String.fromCharCode(0x61 + letters.indexOf(letter))).join('')
			return isAsked([[codes(one), 72, 600], [codes(other), 72, 588]], [first], [phrase], { font: saying(letters, 0x61) })
		}
		// (Scripts without spaces have no borders there, nor do other words among them.)
		for (const [one, other, phrase] of [['负责人是欧阳', '小明先生', '欧阳小明'], ['คุณวุฒิ', 'ชัยครับ', 'วุฒิชัย'], ['邮箱wang.wei@exam', 'ple.com或电话', 'wang.wei@example.com'], ['김Ander-', 'sen은', 'Andersen']]) expect([phrase, await isOver(one, other, phrase)]).toEqual([phrase, true])
		for (const [one, other, phrase] of [['Ander-', 'sens', 'Andersen'], ['Kol-', 'dingvej', 'Kolding'], ['0012345', '67899', '1234567899']]) expect([phrase, await isAsked([[one, 72, 600], [other, 72, 588]], [first], [phrase])]).toEqual([phrase, true])
		expect(await isAsked([['An', 72, 600], ['dersens', 87, 600]], [first], ['Andersen'])).toBe(true)
	})

	test('are read along a line that’s turned as well, and not across lines', async () => {
		const turned = (...texts: Text[]) => ({ more: texts.map(([text, x, y]) => `BT /F9 10 Tf 0 1 -1 0 ${x} ${y} Tm (${text}) Tj ET`).join(' ') })
		const isThere = async (phrase: string, ...texts: Text[]) => isAsked([['x', 72, 700]], [first], [phrase], turned(...texts))
		expect(await isThere('Jane Doe', ['Doe', 300, 130], ['Jane', 300, 100])).toBe(true)
		expect(await isThere('Eli', ['the line', 300, 100])).toBe(false)
		expect(await isThere('Eli', ['the', 300, 100], ['line', 300, 124])).toBe(false)
		expect(await isThere('Eli', ['aEa', 300, 100], ['ala', 312, 100], ['aia', 324, 100])).toBe(false)
	})

	test('are numbers in groups right behind letters too', async () => {
		for (const text of ['DK12 34 56 78', 'Tel12 34 56 78', 'x 1234 5678', 'DK12345678']) expect([text, await isAsked([[text, 72, 600]], [first], ['12345678'])]).toEqual([text, true])
	})

	test('are cut by the page’s edge: what shows of them counts', async () => {
		const crop: [number, number, number, number] = [0, 0, 110, 792]
		expect(await isAsked([['Jane Doe', 72, 600]], [first], ['Jane Doe'], { crop })).toBe(true)
		expect(await isAsked([['Jane Doe', 72, 600]], [[70, 597, 111, 609]], ['Jane Doe'], { crop })).toBe(false)
	})

	test('are read past letters outside the page that are drawn between their lines', async () => {
		expect(await isAsked([['paid by Jane', 72, 600], ['12', 500, 588], ['Doe of Kolding', 72, 588]], [first], ['Jane Doe'], { crop: [0, 0, 400, 792] })).toBe(true)
		// (Nor do they keep words apart one of whose letters nobody can tell.)
		const font = saying([...'JaneDo12\ufffd'], 0x61)
		expect(await beside([['abcd', 72, 600], ['gh', 500, 588], ['ifd', 72, 588]], [first], ['Jane Doe'], { font, crop: [0, 0, 400, 792] })).toMatchObject({ elsewhere: [], unread: [1] })
	})

	test('are there where marks cover a part of them only, half a letter among it', async () => {
		const across = async (...marks: UserRect[]) => (await beside([['by Jane Doe', 72, 600]], marks, ['Jane Doe'])).elsewhere.map(({ page, text, rects }) => [page, text, rects.map(([l, , r]) => [l, r])])
		// (All of them, with the space between.)
		const all = [[1, 'Jane Doe', [[90, 138]]]]
		expect(await across([60, 597, 114, 609])).toEqual(all)
		expect(await across([60, 597, 135, 609])).toEqual(all)
		expect(await across([60, 602, 140, 609])).toEqual(all)
		expect(await across([88, 597, 138, 609])).toEqual([])
		// (Two marks beside each other cover them as one does.)
		expect(await across([60, 597, 105, 609], [105, 597, 140, 609])).toEqual([])
	})

	test('are read whole where a letter is drawn in parts, or in another form than the phrase has', async () => {
		for (const [phrase, glyphs] of [
			['José', ['J', 'o', 's', 'e', '\u0301']],
			['José', ['J', 'o', 's', '\u00b4', 'e']],
			['José', [...'Jose']],
			['Díaz', ['D', '\u00b4', 'ı', 'a', 'z']],
			['김철수', [...'\u1100\u1175\u11b7\u110e\u1165\u11af\u1109\u116e']],
			['ΠΑΠΑΔΟΠΟΥΛΟΣ', [...'ΠΑΠΑΔΟΠΟΥΛΟΣ']]
		] as [string, string[]][]) {
			const codes = glyphs.map((_, i) => String.fromCharCode(0x41 + i)).join('')
			expect([phrase, glyphs, await isAsked([[codes, 72, 600]], [first], [phrase], { font: saying(glyphs) })]).toEqual([phrase, glyphs, true])
			expect([phrase, glyphs, await isAsked([[codes, 72, 600]], [[70, 597, 72 + 6 * glyphs.length, 609]], [phrase], { font: saying(glyphs) })]).toEqual([phrase, glyphs, false])
		}
	})

	test('aren’t in the copy where they are outside the visible page', async () => {
		const texts: Text[] = [['Jane Doe', 72, 700], ['Jane Doe', 72, 20]]
		expect(await isAsked(texts, [first], ['Jane Doe'], { crop: [0, 50, 612, 742] })).toBe(false)
		expect(await isAsked(texts, [first], ['Jane Doe'])).toBe(true)
	})

	test('are found on a page without marks, and within a pattern', async () => {
		const doc = await PDFDocument.create()
		for (let i = 0; i < 2; i++) {
			const page = doc.addPage([612, 792])
			const font = doc.context.register(doc.context.obj(courier as never))
			const tile = doc.context.register(doc.context.stream('BT /F9 10 Tf 0 0 Td (Jane Doe) Tj ET', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 60, 20], XStep: 60, YStep: 20, Resources: { Font: { F9: font } } }))
			page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F9: font }, ...(i ? { Pattern: { P: tile } } : {}) }))
			appendContent(page, i ? '/Pattern cs /P scn 100 100 200 200 re f' : 'BT /F9 10 Tf 72 600 Td (Jane Doe) Tj ET')
		}
		expect((await besideMarks(await doc.save(), [], ['Jane Doe'])).elsewhere).toMatchObject([{ page: 1, text: 'Jane Doe', rects: [[72, expect.any(Number), 120, expect.any(Number)]] }, { page: 2, rects: [] }])
	})
})

describe('pages the person has to read', () => {
	test('those with letters whose font doesn’t say what they are', async () => {
		const font = { ...courier, BaseFont: 'ABCDEF+Own', Encoding: { Type: 'Encoding', Differences: [65, PDFName.of('g1'), PDFName.of('g2'), PDFName.of('g3')] } }
		expect(await beside([['ABCABC', 72, 600]], [first], ['Jane'], { font })).toMatchObject({ elsewhere: [], unread: [1] })
	})

	test('those with the words in a font that doesn’t say how wide its letters are: nobody can tell whether a mark covers them', async () => {
		const map = `1 begincodespacerange <0000> <ffff> endcodespacerange 8 beginbfchar ${[...'Jane Doe'].map((letter, i) => `<${(0x4141 + i).toString(16)}> <${hex(letter)}>`).join(' ')} endbfchar`
		const font: Font = (context) => ({
			Type: 'Font', Subtype: 'Type0', BaseFont: 'ABCDEF+Own', Encoding: 'UniGB-UCS2-H', ToUnicode: context.register(context.stream(map)),
			DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'ABCDEF+Own', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 0 } }]
		})
		const codes = [...'Jane Doe'].map((_, i) => `A${String.fromCharCode(0x41 + i)}`).join('')
		expect(await beside([[codes, 72, 700]], [first], ['Jane Doe'], { font })).toMatchObject({ elsewhere: [], unread: [1] })
	})

	test('those with the words behind letters nobody can tell the width of', async () => {
		const cmap = '1 begincodespacerange <00> <ff> endcodespacerange 1 begincidrange <00> <ff> 0 endcidrange'
		const says = `1 begincodespacerange <00> <ff> endcodespacerange 8 beginbfchar ${[...'Jane Doe'].map((letter, i) => `<${(0x41 + i).toString(16)}> <${hex(letter)}>`).join(' ')} endbfchar`
		const font: Font = (context) => ({
			Type: 'Font', Subtype: 'Type0', BaseFont: 'ABCDEF+Own', Encoding: context.register(context.stream(cmap, { Type: 'CMap', CMapName: 'Own' })), ToUnicode: context.register(context.stream(says)),
			DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'ABCDEF+Own', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 } }]
		})
		expect(await beside([['ABCDEFGH', 72, 700]], [first], ['Jane Doe'], { font })).toMatchObject({ elsewhere: [], unread: [1] })
	})

	test('those with something that can’t be read', async () => {
		expect(await beside([['Words', 72, 700]], [first], ['Jane Doe'], { more: '/Missing Do' })).toMatchObject({ unread: [1] })
	})

	test('those with much picture, and those without words where something is drawn', async () => {
		const picture = (w: number, h: number, x = 50) => `q ${w} 0 0 ${h} ${x} 50 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q`
		const shape = '100 100 m 120 140 l 140 100 l h f'
		const pictured = async (texts: Text[], more: string, marks: UserRect[] = [first]) => (await beside(texts, marks, ['Jane Doe'], { more })).pictured
		const words: Text[] = [['Some words', 72, 700]]
		expect(await pictured(words, picture(300, 300))).toEqual([1])
		// (A scan may be stored in strips.)
		expect(await pictured(words, [50, 150, 250, 350].map((x) => picture(100, 150, x)).join(' '))).toEqual([1])
		expect(await pictured(words, picture(60, 60))).toEqual([])
		expect(await pictured(words, shape)).toEqual([])
		expect(await pictured(words, '50 50 500 600 re f')).toEqual([])
		expect(await pictured([], picture(60, 60))).toEqual([1])
		expect(await pictured([], shape)).toEqual([1])
		expect(await pictured([], '')).toEqual([])
		// (Words outside the visible page aren't words of it.)
		expect((await beside([['Jane Doe', 72, 20]], [first], ['Jane Doe'], { more: shape, crop: [0, 50, 612, 742] })).pictured).toEqual([1])
		// (Nothing of a picture that is marked whole is left to read.)
		expect(await pictured(words, picture(300, 300), [[40, 40, 360, 360]])).toEqual([])
	})

	test('those a pattern of tiles fills much of, not a gradient', async () => {
		const tiles = (context: PDFContext) => context.register(context.stream('0 0 5 5 re f', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: {} } as never))
		const gradient = (context: PDFContext) => context.register(context.obj({ Type: 'Pattern', PatternType: 2, Shading: { ShadingType: 2, ColorSpace: 'DeviceGray', Coords: [0, 0, 612, 0], Function: { FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 1 } } } as never))
		const pictured = async (pattern: typeof tiles, more: string) => (await beside([['Some words', 72, 700]], [first], ['Jane Doe'], { pattern, more: `q ${more} Q` })).pictured
		const filled = '/Pattern cs /P scn 0 0 612 600 re f'
		expect(await pictured(tiles, filled)).toEqual([1])
		expect(await pictured(tiles, `50 50 20 20 re W n ${filled}`)).toEqual([])
		expect(await pictured(gradient, filled)).toEqual([])
	})

	test('none, where no words are marked, or too few letters to look for', async () => {
		for (const phrases of [[], ['Al']]) expect(await beside([['Al', 72, 600]], [first], phrases, { more: '/Missing Do' })).toMatchObject({ elsewhere: [], unread: [], pictured: [] })
	})
})

test('whether words are drawn at a place', async () => {
	const { isDrawn } = await beside([['Quarterly figures', 72, 600]], [first], ['Jane Doe'])
	const at = (text: string, rect: UserRect = [70, 597, 180, 609]) => isDrawn({ page: 1, rects: [rect], text })
	expect([at('figures'), at('Jane Doe'), at('figures', [70, 97, 180, 109]), isDrawn({ page: 2, rects: [first], text: 'figures' })]).toEqual([true, false, false, false])
})
