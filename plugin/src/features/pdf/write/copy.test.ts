import { afterAll, describe, expect, test } from 'bun:test'
import { encode as encodePng } from '@cantoo/pdf-lib/upng'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Annotation, Companion, RedactionAnnotation, UserRect } from '../core/types'
import { printNotice } from '../save/copy-choices'
import { corpusFile } from '../testing/corpus'
import { buildCopy, type CopyDeps, type CopyInclude, type CopyOptions } from './copy'
import { PasswordChoiceError } from './encrypt'
import { allShownText, imagesIn } from './file-contents-in-tests'
import { readEncryption } from './load'
import { fieldsOf, pageText, readWithPdfjs, testRenderer } from './pdfjs-in-tests'

/*
	The copy round trip on the corpus, read back with PDF.js: what each include flag adds, editable against
	flattened, writing beside a page grown or left out, redactions and cleared areas really removed, and the
	password kept or dropped.
*/

const renderer = testRenderer()
afterAll(() => renderer.close())

/** Liberation Sans, as Obsidian's PDF.js ships it. */
const liberationSans = new Uint8Array(await Bun.file(join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts', 'LiberationSans-Regular.ttf')).arrayBuffer())

/** A 2×2 PNG of one colour. */
const png = (r: number, g: number, b: number) => new Uint8Array(encodePng([new Uint8Array([r, g, b, 255, r, g, b, 255, r, g, b, 255, r, g, b, 255]).buffer], 2, 2, 0))

/** Light-theme values of the named colours the fixtures use. */
const named: Record<string, string> = { default: '#1e1e1e', red: '#e03131', yellow: '#ffd400', blue: '#1971c2' }

/** What the plugin passes: here a box around a stroke's centre line stands in for the ink outline. */
const deps: CopyDeps = {
	colour: (stored) => (stored.startsWith('#') ? stored : (named[stored] ?? '#000000')),
	strokeOutline: (stroke) => {
		const xs = stroke.points.map((p) => p[0])
		const ys = stroke.points.map((p) => p[1])
		const r = stroke.size / 2
		return [
			[
				[Math.min(...xs) - r, Math.min(...ys) - r],
				[Math.max(...xs) + r, Math.min(...ys) - r],
				[Math.max(...xs) + r, Math.max(...ys) + r],
				[Math.min(...xs) - r, Math.max(...ys) + r]
			]
		]
	},
	imageBytes: async (src) => (src === 'missing.png' ? undefined : png(200, 30, 30)),
	font: liberationSans,
	renderPage: renderer.renderPage,
	renderArea: renderer.renderArea
}

/** Every flag off, then the given ones on. */
const only = (...flags: (keyof CopyInclude)[]): CopyInclude => {
	const include: CopyInclude = { highlights: false, ink: false, shapes: false, text: false, comments: false, bookmarks: false, snippets: false, fields: false, covers: false, pieces: false, redactions: false }
	for (const flag of flags) include[flag] = true
	return include
}
const everything = only('highlights', 'ink', 'shapes', 'text', 'comments', 'bookmarks', 'snippets', 'fields', 'covers')

const companion = (annotations: Annotation[], unplaced: Annotation[] = []): Companion => ({ header: { version: 1, pageMap: 0, remaps: [] }, annotations, unplaced, broken: [] })

/** One of every kind on page 1 of the text corpus file (612 × 792; text lines at y 700, 670, 640). */
const annotations = [
	{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 697, 170, 712]], quote: { exact: 'Quarterly report', prefix: '', suffix: '' } },
	{ id: 'k1', type: 'stroke', page: 1, map: 0, x: 300, y: 300, w: 100, h: 10, points: [[0, 5, 0.5], [100, 5, 0.5]], size: 4, stroke: 'red' },
	{ id: 'k2', type: 'stroke', page: 1, map: 0, x: 300, y: 330, w: 100, h: 10, points: [[0, 5, 0.5], [100, 5, 0.5]], size: 12, stroke: 'yellow', highlighter: true, opacity: 0.35 },
	{ id: 's1', type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 100, h: 60, stroke: 'blue', fill: '#ccccff', text: 'Box label' },
	{ id: 's2', type: 'ellipse', page: 1, map: 0, x: 220, y: 100, w: 80, h: 60 },
	{ id: 's3', type: 'diamond', page: 1, map: 0, x: 320, y: 100, w: 80, h: 60, angle: 30 },
	{ id: 'l1', type: 'arrow', page: 1, map: 0, x: 100, y: 400, w: 150, h: 50, points: [[0, 0], [150, 50]] },
	{ id: 'l2', type: 'line', page: 1, map: 0, x: 300, y: 400, w: 100, h: 50, points: [[0, 0], [50, 50], [100, 0]], strokeStyle: 'dashed' },
	{ id: 't1', type: 'text', page: 1, map: 0, x: 100, y: 500, w: 200, h: 40, text: 'A **text** box: æøå', fontSize: 12 },
	{ id: 'p1', type: 'image', page: 1, map: 0, x: 450, y: 300, w: 40, h: 40, src: 'picture.png' },
	{ id: 'n1', type: 'image', page: 1, map: 0, x: 450, y: 200, w: 40, h: 40, src: 'signature.png', snippet: 'Signature' },
	{ id: 'b1', type: 'bookmark', page: 2, map: 0, y: 600, name: 'Second page' },
	{ id: 'v1', type: 'cover', page: 1, map: 0, rect: [60, 630, 460, 656], paper: '#ffffff' }
] as Annotation[]

const comments: CopyOptions['comments'] = [{ id: 'c1', page: 1, at: { x: 500, y: 700 }, text: 'Check this', time: '2026-12-13T10:00:00Z', replies: [{ text: 'Done', time: '2026-12-13T11:00:00Z' }] }]

const options = (include: CopyInclude, rest: Partial<CopyOptions> = {}): CopyOptions => ({ include, mode: 'editable', outside: 'grow', covers: 'paint', comments, ...rest })

/** What a copy holds, as PDF.js and pdf-lib read it: annotation subtypes, outline titles, pictures. */
async function summary(bytes: Uint8Array, password?: string) {
	const pdf = await readWithPdfjs(bytes, password)
	const subtypes: string[] = []
	let withoutAppearance = 0
	for (let n = 1; n <= pdf.numPages; n++) {
		for (const a of (await (await pdf.getPage(n)).getAnnotations()) as { subtype: string; hasAppearance?: boolean }[]) {
			subtypes.push(a.subtype)
			if (a.subtype !== 'Popup' && a.subtype !== 'Link' && a.subtype !== 'Widget' && !a.hasAppearance) withoutAppearance++
		}
	}
	const outline = ((await pdf.getOutline()) ?? []).map((item: { title: string }) => item.title)
	const view = (await pdf.getPage(1)).view as number[]
	await pdf.destroy()
	return { subtypes: subtypes.sort(), outline, images: password ? undefined : (await imagesIn(bytes)).length, withoutAppearance, view }
}

/** The mean colour of an area of page 1 as rendered. */
async function meanColour(bytes: Uint8Array, rect: UserRect): Promise<number[]> {
	const { data } = await renderer.renderArea(bytes, 1, rect)
	const sum = [0, 0, 0]
	for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c]
	return sum.map((s) => Math.round(s / (data.length / 4)))
}

describe('what to include', () => {
	test('each flag adds its own kinds and nothing else; every editable annotation has its appearance', async () => {
		const { bytes } = await corpusFile('text')
		const expected: [keyof CopyInclude, { subtypes: string[]; outline: string[]; images: number }][] = [
			['highlights', { subtypes: ['Highlight'], outline: [], images: 0 }],
			['ink', { subtypes: ['Ink', 'Ink'], outline: [], images: 0 }],
			// The rectangle's label is a text box over it; the picture is drawn into the page.
			['shapes', { subtypes: ['Circle', 'FreeText', 'Line', 'PolyLine', 'Polygon', 'Square'], outline: [], images: 1 }],
			['text', { subtypes: ['FreeText'], outline: [], images: 0 }],
			['comments', { subtypes: ['Popup', 'Text', 'Text'], outline: [], images: 0 }],
			['bookmarks', { subtypes: [], outline: ['Second page'], images: 0 }],
			['snippets', { subtypes: [], outline: [], images: 1 }],
			['covers', { subtypes: [], outline: [], images: 0 }]
		]
		for (const [flag, wanted] of expected) {
			const result = await buildCopy(bytes, companion(annotations), options(only(flag)), deps)
			const got = await summary(result.bytes!)
			expect([flag, { subtypes: got.subtypes, outline: got.outline, images: got.images }]).toEqual([flag, wanted])
			expect([flag, got.withoutAppearance]).toEqual([flag, 0])
		}
		const none = await summary((await buildCopy(bytes, companion(annotations), options(only()), deps)).bytes!)
		expect(none).toMatchObject({ subtypes: [], outline: [], images: 0 })
	}, 120_000)

	test('cleared areas painted over hide the text but leave it in the file, as the dialog says', async () => {
		const { bytes } = await corpusFile('text')
		const result = await buildCopy(bytes, companion(annotations), options(only('covers')), deps)
		expect(await meanColour(result.bytes!, [72, 636, 300, 650])).toEqual([255, 255, 255])
		expect(await pageText(result.bytes!, 1)).toContain('jane@example.com')
	})

	test('form values go into the form', async () => {
		const { bytes } = await corpusFile('acroForm')
		const value = { id: 'f1', type: 'field', page: 2, map: 0, name: 'applicant.name', value: 'Grace Hopper' } as Annotation
		const result = await buildCopy(bytes, companion([value]), options(only('fields')), deps)
		const fields = (await fieldsOf(await readWithPdfjs(result.bytes!)))!
		expect(fields['applicant.name'].find((f) => f.type)?.value).toBe('Grace Hopper')
		const without = await buildCopy(bytes, companion([value]), options(only('highlights')), deps)
		expect((await fieldsOf(await readWithPdfjs(without.bytes!)))!['applicant.name'].find((f) => f.type)?.value).toBe('Ada Lovelace')
	})

	test('what couldn’t be placed is never written, nor anything marked unplaced', async () => {
		const { bytes } = await corpusFile('text')
		const stray = { ...annotations[0], id: 'h2', unplaced: 'not-found' } as Annotation
		const result = await buildCopy(bytes, companion([stray], [{ ...annotations[0], id: 'h3', unplaced: 'page-deleted' } as Annotation]), options(only('highlights')), deps)
		expect((await summary(result.bytes!)).subtypes).toEqual([])
	})

	test('a picture whose file can’t be read is left out, and said', async () => {
		const { bytes } = await corpusFile('text')
		const missing = { ...annotations[9], src: 'missing.png' } as Annotation
		const result = await buildCopy(bytes, companion([missing]), options(only('shapes')), deps)
		expect(result.notes).toEqual(["Page 1: a picture (missing.png) is left out: its file isn't in the vault, or can't be read"])
		// (And printing says so: it picks such notes out by their words.)
		expect(printNotice(result.notes)).toContain('missing.png')
	})
})

describe('editable and flattened', () => {
	test('flattened: no annotations at all, everything drawn into the page', async () => {
		const { bytes } = await corpusFile('text')
		const result = await buildCopy(bytes, companion(annotations), options(everything, { mode: 'flatten' }), deps)
		const got = await summary(result.bytes!)
		expect(got.subtypes).toEqual([])
		expect(got.outline).toEqual(['Second page'])
		expect(got.images).toBe(2)
		// The rectangle's light blue fill, where the original page is white.
		const [r, g, b] = await meanColour(result.bytes!, [120, 110, 180, 125])
		expect([r < 230, g < 230, b > 230]).toEqual([true, true, true])
		expect(await meanColour(bytes, [120, 110, 180, 125])).toEqual([255, 255, 255])
	}, 60_000)

	test('writing beside a page: the page grows to hold it, or it is left out', async () => {
		const { bytes } = await corpusFile('text')
		const beside = { id: 't9', type: 'text', page: 1, map: 0, x: 640, y: 500, w: 120, h: 30, text: 'In the margin', fontSize: 12 } as Annotation
		const grown = await buildCopy(bytes, companion([beside]), options(only('text')), deps)
		const grownSummary = await summary(grown.bytes!)
		expect(grownSummary.subtypes).toEqual(['FreeText'])
		expect(grownSummary.view[2]).toBeGreaterThanOrEqual(760)
		expect(grown.notes).toEqual(['Page 1 grew to hold writing beside it'])
		const left = await buildCopy(bytes, companion([beside]), options(only('text'), { outside: 'leave' }), deps)
		const leftSummary = await summary(left.bytes!)
		expect(leftSummary.subtypes).toEqual([])
		expect(leftSummary.view).toEqual([0, 0, 612, 792])
		expect(left.notes).toEqual(["Page 1: a text box is left out: it lies outside its page, or its page isn't in the PDF"])
		expect(printNotice(left.notes)).toContain(left.notes[0])
		expect(left.leftOut).toEqual(['t9'])
		// How it's written is said only when it is, and of the one that is.
		const turned = await buildCopy(bytes, companion([{ ...beside, angle: 90 } as Annotation, { ...beside, id: 't8', x: 200, angle: 90 } as Annotation]), options(only('text'), { outside: 'leave' }), deps)
		expect(turned.notes).toEqual(['Page 1: a text box is written upright', left.notes[0]])
		const shape = { ...beside, type: 'rectangle', angle: 30, y: 300 }
		const marked = { id: 'r', type: 'redaction', page: 1, map: 0, rects: [[190, 290, 330, 340]] } as unknown as Annotation
		const shapes = await buildCopy(bytes, companion([{ ...shape, x: 200 } as Annotation, { ...shape, id: 't8', x: 400 } as Annotation, marked]), options({ ...only('shapes'), redactions: true }), deps)
		expect(shapes.notes).toEqual(["Page 1: a rectangle's text is written upright", 'Page 1: a shape is left out: it’s under or around a mark for redaction'])
	})
})

describe('redactions and cleared areas', () => {
	/** A redaction over the account number line of the text corpus file, from a selection. */
	const redaction = async (): Promise<RedactionAnnotation> => {
		const mark = (await corpusFile('text')).marks.find((m) => m.text === 'Account number 1234-5678-9012')!
		return { id: 'r1', type: 'redaction', page: 1, map: 0, rects: [mark.rect], text: '1234-5678-9012', label: 'Account' }
	}

	test('a redacted copy passes its check, lacks the phrase, and keeps the other annotations', async () => {
		const { bytes } = await corpusFile('text')
		const leaky = { id: 't2', type: 'text', page: 1, map: 0, x: 100, y: 500, w: 200, h: 40, text: 'It was 1234-5678-9012', fontSize: 12 } as Annotation
		const result = await buildCopy(bytes, companion([...annotations.slice(0, 1), await redaction(), leaky]), options(only('highlights', 'text', 'redactions')), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		expect(result.redactionReport?.finishProblems).toEqual([])
		expect(await pageText(result.bytes!, 1)).not.toContain('1234-5678-9012')
		expect(await allShownText(result.bytes!)).not.toContain('1234-5678-9012')
		// The highlight is still written; the text box that repeats the phrase isn't.
		expect((await summary(result.bytes!)).subtypes).toEqual(['Highlight'])
		expect(result.notes).toEqual(['Page 1: a text box is left out: its words repeat a redacted phrase'])
	}, 60_000)

	test('cleared areas redacted: the text under them is gone from the file', async () => {
		const { bytes } = await corpusFile('text')
		const result = await buildCopy(bytes, companion(annotations), options(only('covers'), { covers: 'redact' }), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		expect(await pageText(result.bytes!, 1)).not.toContain('jane@example.com')
		expect(await allShownText(result.bytes!)).not.toContain('jane@example.com')
	}, 60_000)

	test('a redaction that fails its check writes no copy', async () => {
		const { bytes } = await corpusFile('text')
		const result = await buildCopy(bytes, companion([await redaction()]), options(only('redactions')), { ...deps, engine: async (input) => input })
		expect(result.bytes).toBeUndefined()
		expect(result.redactionReport?.check.passed).toBe(false)
		expect(result.notes).toContain('The redacted copy failed its check, so no copy was written')
	}, 60_000)

	test('form values can’t follow a redaction (the copy has no form), and say so', async () => {
		const { bytes } = await corpusFile('acroForm')
		const value = { id: 'f1', type: 'field', page: 2, map: 0, name: 'applicant.name', value: 'Grace Hopper' } as Annotation
		const mark = { id: 'r2', type: 'redaction', page: 1, map: 0, rects: [[60, 730, 200, 760]] } as Annotation
		const result = await buildCopy(bytes, companion([value, mark]), options(only('fields', 'redactions')), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		expect(result.notes).toEqual(['The form value of "applicant.name" is left out: a redacted copy has no form fields'])
	}, 60_000)

	test('redacting needs a renderer to check with', async () => {
		const { bytes } = await corpusFile('text')
		await expect(buildCopy(bytes, companion([await redaction()]), options(only('redactions')), { ...deps, renderArea: undefined })).rejects.toThrow('needs renderPage and renderArea')
	})
})

describe('passwords', () => {
	test('a protected original: refused without a word, kept when asked, dropped when asked', async () => {
		const file = await corpusFile('encrypted')
		const highlight = companion(annotations.slice(0, 1))
		await expect(buildCopy(file.bytes, highlight, options(only('highlights')), deps)).rejects.toThrow(PasswordChoiceError)
		const kept = await buildCopy(file.bytes, highlight, options(only('highlights'), { password: { keep: file.password! } }), deps)
		expect((await readEncryption(kept.bytes!)).encrypted).toBe(true)
		await expect(readWithPdfjs(kept.bytes!)).rejects.toThrow()
		expect((await summary(kept.bytes!, file.password!.user)).subtypes).toEqual(['Highlight'])
		const dropped = await buildCopy(file.bytes, highlight, options(only('highlights'), { password: { drop: true, open: file.password!.user } }), deps)
		expect((await readEncryption(dropped.bytes!)).encrypted).toBe(false)
		expect((await summary(dropped.bytes!)).subtypes).toEqual(['Highlight'])
	})

	test('a redacted copy of a protected original keeps its password too', async () => {
		const file = await corpusFile('encrypted')
		const mark = (await corpusFile('text')).marks.find((m) => m.text === 'Account number 1234-5678-9012')!
		const redaction = { id: 'r1', type: 'redaction', page: 1, map: 0, rects: [mark.rect], text: '1234-5678-9012' } as Annotation
		const result = await buildCopy(file.bytes, companion([redaction]), options(only('redactions'), { password: { keep: file.password! } }), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		expect((await readEncryption(result.bytes!)).encrypted).toBe(true)
		expect(await pageText(result.bytes!, 1, file.password!.user)).not.toContain('1234-5678-9012')
	}, 60_000)
})
