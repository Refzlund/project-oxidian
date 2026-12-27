import { describe, expect, test } from 'bun:test'
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from '@cantoo/pdf-lib'
import { encode as encodePng } from '@cantoo/pdf-lib/upng'
import { corpusFile } from '../testing/corpus'
import type { UserRect } from '../core/types'
import { walkPage } from './content'
import { PasswordChoiceError } from './encrypt'
import { allShownText, allStrings, imagesIn, pageObjectsIn } from './file-contents-in-tests'
import { chunk, exifData, exifSegment, quarters, quartersPng, segment, withSegments } from './jpeg-in-tests'
import { readEncryption } from './load'
import { addPageNumbers, addWatermark, choosePages, cropPages, displayFrame, mergePdfs, organisePages, planOrganise, organiseMap, planSplit, restoreCrops, roman, splitPdf } from './pages'
import { fieldsOf, readWithPdfjs, testRenderer } from './pdfjs-in-tests'
import { latin1 } from './streams'

type Pdf = Awaited<ReturnType<typeof readWithPdfjs>>

/** Each page's text, as PDF.js reads it. */
async function texts(pdf: Pdf): Promise<string[]> {
	const out: string[] = []
	for (let i = 1; i <= pdf.numPages; i++) out.push((await (await pdf.getPage(i)).getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join(' '))
	return out
}

/** Every page a PDF.js page's internal links lead to (1-based), in order. */
async function linkTargets(pdf: Pdf, page: number): Promise<number[]> {
	const out: number[] = []
	for (const annotation of await (await pdf.getPage(page)).getAnnotations()) {
		if (annotation.subtype !== 'Link' || !annotation.dest) continue
		const dest = typeof annotation.dest === 'string' ? await pdf.getDestination(annotation.dest) : annotation.dest
		out.push((await pdf.getPageIndex(dest![0])) + 1)
	}
	return out
}

/** The outline as PDF.js reads it: titles with their page (1-based), nested. */
async function outlineOf(pdf: Pdf): Promise<unknown[]> {
	const walk = async (items: { title: string; dest: unknown; items: unknown[] }[] | null): Promise<unknown[]> =>
		Promise.all(
			(items ?? []).map(async (item) => {
				const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : (item.dest as unknown[] | null)
				const page = dest ? (await pdf.getPageIndex(dest[0] as never)) + 1 : null
				const children = await walk(item.items as never)
				return children.length ? [item.title, page, children] : [item.title, page]
			})
		)
	return walk((await pdf.getOutline()) as never)
}

describe('planOrganise', () => {
	const map = (count: number, ...steps: Parameters<typeof planOrganise>[1]) => organiseMap(count, planOrganise(count, steps))
	test('delete, move, duplicate and insert each renumber the old pages', () => {
		expect(map(5, { kind: 'delete', pages: [2] })).toEqual([1, null, 2, 3, 4])
		expect(map(5, { kind: 'move', pages: [5], before: 1 })).toEqual([2, 3, 4, 5, 1])
		expect(map(5, { kind: 'move', pages: [1, 2], before: null })).toEqual([4, 5, 1, 2, 3])
		expect(map(3, { kind: 'duplicate', pages: [2] })).toEqual([1, 2, 4])
		expect(map(3, { kind: 'insertBlank', before: 1, count: 2 })).toEqual([3, 4, 5])
		expect(map(3, { kind: 'rotate', pages: [1], by: 90 })).toEqual([1, 2, 3])
	})

	test('each step counts pages as the steps before it left them', () => {
		expect(map(4, { kind: 'delete', pages: [1] }, { kind: 'delete', pages: [1] })).toEqual([null, null, 1, 2])
	})

	test('a page that is not there is refused', () => {
		expect(() => planOrganise(3, [{ kind: 'delete', pages: [4] }])).toThrow('Page 4')
	})

	test('pages from another file land where asked', () => {
		const slots = planOrganise(2, [{ kind: 'insertFrom', before: 2, source: new Uint8Array(), pages: [3, 1] }], { 0: 5 })
		expect(slots.map((s) => s.kind + ('index' in s ? s.index : ''))).toEqual(['original0', 'inserted2', 'inserted0', 'original1'])
	})
})

describe('organisePages', () => {
	test('deleting a page: its links, outline entry and content go; links to later pages follow them', async () => {
		const { bytes } = await corpusFile('outline')
		const result = await organisePages(bytes, [{ kind: 'delete', pages: [4] }])
		expect(result.map).toEqual([1, 2, 3, null, 4, 5])
		const pdf = await readWithPdfjs(result.bytes)
		expect(await texts(pdf)).toEqual(['Outline page 1', 'Outline page 2', 'Outline page 3', 'Outline page 5', 'Outline page 6'])
		// Page 1 linked to pages 4, 5 and the "appendix" (5): the first goes, the others follow page 5.
		expect(await linkTargets(pdf, 1)).toEqual([4, 4])
		// Chapter 2 pointed at page 4 and had no children: it goes.
		expect(await outlineOf(pdf)).toEqual([['Chapter 1', 1, [['Section 1.1', 2]]]])
		// The search can see shown text (the kept pages'), and page 4's is gone with it.
		expect(await allShownText(result.bytes)).toContain('Outline page 5')
		expect(await allShownText(result.bytes)).not.toContain('Outline page 4')
	})

	test('moving pages keeps links pointing at the same pages', async () => {
		const { bytes } = await corpusFile('outline')
		const result = await organisePages(bytes, [{ kind: 'move', pages: [5], before: 1 }])
		const pdf = await readWithPdfjs(result.bytes)
		expect((await texts(pdf))[0]).toBe('Outline page 5')
		// Old page 1 is now page 2; its links to old pages 4 and 5 (twice) follow them.
		expect(await linkTargets(pdf, 2)).toEqual([5, 1, 1])
		expect(await outlineOf(pdf)).toEqual([['Chapter 1', 2, [['Section 1.1', 3]]], ['Chapter 2', 5]])
	})

	test('form fields on the pages that stay keep working after a page delete (spike)', async () => {
		const { bytes } = await corpusFile('acroForm')
		const deleteFirst = await readWithPdfjs((await organisePages(bytes, [{ kind: 'delete', pages: [1] }])).bytes)
		const fields = (await fieldsOf(deleteFirst))!
		expect(Object.keys(fields).sort()).toEqual(['agree', 'applicant', 'applicant.name', 'country', 'size'])
		expect(fields['applicant.name'].find((f) => f.value)?.value).toBe('Ada Lovelace')
		expect(fields.country.find((f) => f.value)?.value).toBe('Sweden')
		// The radio group's chosen option, as PDF.js reads it in the original.
		const original = (await fieldsOf((await readWithPdfjs(bytes))))!
		expect(fields.size.find((f) => f.value)?.value).toBe(original.size.find((f) => f.value)!.value)
		// The fields' widgets are on the pages they were on (now one earlier).
		expect((await (await deleteFirst.getPage(1)).getAnnotations()).filter((a) => a.subtype === 'Widget')).toHaveLength(3)

		// Deleting the page that holds three fields removes those fields, and only those.
		const deleteSecond = await organisePages(bytes, [{ kind: 'delete', pages: [2] }])
		const form = (await PDFDocument.load(deleteSecond.bytes)).getForm()
		expect(form.getFields().map((f) => f.getName())).toEqual(['size'])
	})

	test('a duplicated page shows its form values without making a second field of the same name', async () => {
		const { bytes } = await corpusFile('acroForm')
		const result = await organisePages(bytes, [{ kind: 'duplicate', pages: [2] }])
		expect(result.map).toEqual([1, 2, 4])
		const pdf = await readWithPdfjs(result.bytes)
		expect(pdf.numPages).toBe(4)
		expect(Object.keys((await fieldsOf(pdf))!).sort()).toEqual(['agree', 'applicant', 'applicant.name', 'country', 'size'])
		expect((await texts(pdf))[2]).toContain('Ada Lovelace')
	})

	test('rotating adds to the page turn; a blank page takes its neighbour size', async () => {
		const { bytes } = await corpusFile('rotated')
		const result = await organisePages(bytes, [{ kind: 'rotate', pages: [2, 4], by: 90 }, { kind: 'insertBlank', before: 1 }])
		const pdf = await readWithPdfjs(result.bytes)
		const turns = await Promise.all([1, 2, 3, 4, 5].map(async (n) => (await pdf.getPage(n)).rotate))
		expect(turns).toEqual([0, 0, 180, 180, 0])
		expect((await pdf.getPage(1)).view).toEqual([0, 0, 612, 792])
	})

	test('pages from another PDF come with their links between them', async () => {
		const text = await corpusFile('text')
		const outline = await corpusFile('outline')
		const result = await organisePages(text.bytes, [{ kind: 'insertFrom', before: 1, source: outline.bytes, pages: [1, 4] }])
		expect(result.map).toEqual([3, 4, 5])
		const pdf = await readWithPdfjs(result.bytes)
		const pageTexts = await texts(pdf)
		expect(pageTexts.slice(0, 2)).toEqual(['Outline page 1', 'Outline page 4'])
		expect(pageTexts[2]).toStartWith('Quarterly report')
		// Outline page 1 linked to its pages 4 (came along: now page 2) and 5 (didn't: link gone).
		expect(await linkTargets(pdf, 1)).toEqual([2])
	})

	test('a protected file stays protected when asked to', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		const result = await organisePages(bytes, [{ kind: 'delete', pages: [3] }], { password: password!.user, keepPassword: password })
		expect((await readEncryption(result.bytes)).encrypted).toBe(true)
		expect((await readWithPdfjs(result.bytes, password!.user)).numPages).toBe(2)
	})

	test('a tagged PDF: a deleted page leaves the structure tree too, and the kept page keeps its part', async () => {
		// Review, 2026-12-12: the structure tree's /Pg kept a deleted page, and its words, in the file.
		const file = await corpusFile('tagged')
		const result = await organisePages(file.bytes, [{ kind: 'delete', pages: [2] }])
		expect(result.map).toEqual([1, null])
		const shown = await allShownText(result.bytes)
		expect(shown).toContain('Public page one')
		expect(shown).not.toContain('Confidential page two')
		expect(await allStrings(result.bytes)).not.toContain('Alt text of page two')
		const doc = await PDFDocument.load(result.bytes)
		const onPages = [...doc.context.enumerateIndirectObjects()].flatMap(([, object]) =>
			object instanceof PDFDict && object.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText() === 'StructElem' && object.get(PDFName.of('Pg')) ? [object.get(PDFName.of('Pg'))] : []
		)
		expect(onPages).toEqual([doc.getPage(0).ref])
	})

	test('a page keeps only what it draws: not a deleted page’s photo from shared resources, nor the page it names', async () => {
		// Review, 2026-12-12: a kept page dragged along everything it REFERS to (shared /Resources, /SeparationInfo).
		const shared = await corpusFile('sharedResources')
		const organised = await organisePages(shared.bytes, [{ kind: 'delete', pages: [1] }])
		expect(await imagesIn(organised.bytes)).toEqual([])
		expect(await allShownText(organised.bytes)).not.toContain('Salary')
		const [first, second] = await splitPdf(shared.bytes, { kind: 'every', size: 1 })
		expect(await imagesIn(first.bytes)).toEqual([[32, 32]])
		expect(await imagesIn(second.bytes)).toEqual([])
		expect(await allShownText(second.bytes)).not.toContain('Salary')
		const named = await corpusFile('separationInfo')
		const left = await organisePages(named.bytes, [{ kind: 'delete', pages: [1] }])
		expect(await allShownText(left.bytes)).not.toContain('Salary')
		expect(await pageObjectsIn(left.bytes)).toBe(1)
		// Review, 2026-12-13: split and merge copied page 2 with its /SeparationInfo, and page 1 came along.
		const [, alone] = await splitPdf(named.bytes, { kind: 'every', size: 1 })
		const merged = await mergePdfs([{ bytes: named.bytes, title: 'N', pages: [2] }])
		for (const output of [alone.bytes, merged.bytes]) {
			expect(await allShownText(output)).not.toContain('Salary')
			expect(await pageObjectsIn(output)).toBe(1)
		}
	})

	test('a kept page whose content can’t be read keeps its resources, and the result says so', async () => {
		// Review, 2026-12-13: the unpruned resources (and a deleted page's photo in them) stayed silently.
		const doc = await PDFDocument.load((await corpusFile('sharedResources')).bytes)
		const broken = doc.context.register(doc.context.stream(new Uint8Array([1, 2, 3, 4]), { Filter: 'FlateDecode' }))
		doc.getPage(1).node.set(PDFName.of('Contents'), broken)
		const bytes = await doc.save()
		const result = await organisePages(bytes, [{ kind: 'delete', pages: [1] }])
		expect(await imagesIn(result.bytes)).toEqual([[32, 32]])
		expect(result.notes).toHaveLength(1)
		expect(result.notes[0]).toContain('Page 1')
		expect(result.notes[0]).toContain('a picture or font only a removed page used may still be in the file')
		// Nothing removed, nothing to say.
		expect((await organisePages(bytes, [{ kind: 'rotate', pages: [1], by: 90 }])).notes).toEqual([])
	})

	test('an /OpenAction to a deleted page goes, rather than pointing at null; one to a kept page stays', async () => {
		// Review, 2026-12-13: cutting the deleted page left `[null /XYZ …]`.
		const { bytes } = await corpusFile('outline')
		const withOpenAction = async (page: number, asAction: boolean) => {
			const doc = await PDFDocument.load(bytes)
			const dest = doc.context.obj([doc.getPage(page - 1).ref, 'XYZ', 0, 700, 0])
			doc.catalog.set(PDFName.of('OpenAction'), asAction ? doc.context.obj({ S: 'GoTo', D: dest }) : dest)
			const result = await organisePages(await doc.save(), [{ kind: 'delete', pages: [4] }])
			return PDFDocument.load(result.bytes)
		}
		for (const asAction of [false, true]) expect((await withOpenAction(4, asAction)).catalog.get(PDFName.of('OpenAction'))).toBeUndefined()
		const kept = await withOpenAction(2, false)
		expect(kept.catalog.lookup(PDFName.of('OpenAction'), PDFArray).get(0)).toBe(kept.getPage(1).ref)
	})

	test('a thousand pages: deleting one is quick', async () => {
		const { bytes } = await corpusFile('thousand')
		const started = performance.now()
		const result = await organisePages(bytes, [{ kind: 'delete', pages: [500] }])
		expect(performance.now() - started).toBeLessThan(15_000)
		expect(result.map[499]).toBeNull()
		expect(result.map[999]).toBe(999)
		expect((await readWithPdfjs(result.bytes)).numPages).toBe(999)
	}, 30_000)
})

describe('mergePdfs', () => {
	test('one outline entry per file holding its outline; links between a file’s pages re-pointed', async () => {
		const text = await corpusFile('text')
		const outline = await corpusFile('outline')
		const result = await mergePdfs([
			{ bytes: text.bytes, title: 'Report' },
			{ bytes: outline.bytes, title: 'Book', pages: [1, 2, 4, 5] }
		])
		expect(result.maps).toEqual([[1, 2, 3], [4, 5, null, 6, 7, null]])
		const pdf = await readWithPdfjs(result.bytes)
		expect(pdf.numPages).toBe(7)
		expect(await outlineOf(pdf)).toEqual([
			['Report', 1],
			['Book', 4, [['Chapter 1', 4, [['Section 1.1', 5]]], ['Chapter 2', 6]]]
		])
		// Book page 1 linked to its pages 4, 5 and the named "appendix" (5).
		expect(await linkTargets(pdf, 4)).toEqual([6, 7, 7])
		expect(await allShownText(result.bytes)).not.toContain('Outline page 3')
	})

	test('form fields from two files keep working, the second renamed where names clash', async () => {
		const form = await corpusFile('acroForm')
		const result = await mergePdfs([
			{ bytes: form.bytes, title: 'A' },
			{ bytes: form.bytes, title: 'B' }
		])
		const fields = (await fieldsOf((await readWithPdfjs(result.bytes))))!
		expect(fields['applicant.name'].find((f) => f.value)?.value).toBe('Ada Lovelace')
		expect(fields['applicant (2).name'].find((f) => f.value)?.value).toBe('Ada Lovelace')
		// Each widget is on the page it was copied with (PDF.js reads /P).
		expect(fields['applicant (2).name'].find((f) => f.value)?.page).toBe(4)
		expect(Object.keys(fields)).toContain('size (2)')
	})

	test('the form’s shared settings (/DR) point at the copied fonts, not at whatever took their old numbers', async () => {
		// Review, 2026-12-12: /DR was cloned with the source file's object numbers.
		const result = await mergePdfs([
			{ bytes: (await corpusFile('text')).bytes, title: 'T' },
			{ bytes: (await corpusFile('acroForm')).bytes, title: 'F' }
		])
		const doc = await PDFDocument.load(result.bytes)
		const fonts = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
		// Each name leads to the font the source file gave that name (the corpus font carries it as /Name).
		const named = fonts.entries().map(([key, value]) => {
			const font = value instanceof PDFRef ? doc.context.lookup(value) : value
			return [key.decodeText(), font instanceof PDFDict ? font.lookupMaybe(PDFName.of('Name'), PDFName)?.decodeText() : String(font)]
		})
		expect(named).toEqual([['Helv', 'Helv']])
	})

	test('a protected input: refused without a choice, open when the person drops it, protected when asked', async () => {
		const enc = await corpusFile('encrypted')
		const inputs = [{ bytes: enc.bytes, password: enc.password!.user, title: 'Locked' }]
		await expect(mergePdfs(inputs)).rejects.toThrow(PasswordChoiceError)
		const open = await mergePdfs(inputs, { dropPasswords: true })
		expect((await readWithPdfjs(open.bytes)).numPages).toBe(3)
		const locked = await mergePdfs(inputs, { protect: { userPassword: 'merged' } })
		await expect(readWithPdfjs(locked.bytes)).rejects.toThrow()
		expect((await readWithPdfjs(locked.bytes, 'merged')).numPages).toBe(3)
	})
})

describe('splitPdf', () => {
	test('planning: ranges, every N, at outline headings', () => {
		expect(planSplit(5, { kind: 'every', size: 2 }).map((p) => p.pages)).toEqual([[1, 2], [3, 4], [5]])
		expect(planSplit(5, { kind: 'ranges', ranges: [[1, 3], [9], [4, 5]] }).map((p) => p.pages)).toEqual([[1, 3], [4, 5]])
		expect(planSplit(6, { kind: 'outline' }, [{ title: 'B', page: 4 }, { title: 'A', page: 2 }])).toEqual([{ pages: [1] }, { pages: [2, 3], title: 'A' }, { pages: [4, 5, 6], title: 'B' }])
	})

	test('at outline headings: each part takes its pages and its part of the outline', async () => {
		const { bytes } = await corpusFile('outline')
		const parts = await splitPdf(bytes, { kind: 'outline' })
		expect(parts.map((p) => [p.title, p.pages])).toEqual([
			['Chapter 1', [1, 2, 3]],
			['Chapter 2', [4, 5, 6]]
		])
		expect(parts[1].map).toEqual([null, null, null, 1, 2, 3])
		const first = await readWithPdfjs(parts[0].bytes)
		expect(await outlineOf(first)).toEqual([['Chapter 1', 1, [['Section 1.1', 2]]]])
		// Its links to pages 4 and 5 (and the appendix) lead out of the part, so they go.
		expect(await linkTargets(first, 1)).toEqual([])
		expect(await outlineOf(await readWithPdfjs(parts[1].bytes))).toEqual([['Chapter 2', 1]])
	})

	test('a range keeps the links inside it', async () => {
		const { bytes } = await corpusFile('outline')
		const [part] = await splitPdf(bytes, { kind: 'ranges', ranges: [[1, 4]] })
		expect(await linkTargets(await readWithPdfjs(part.bytes), 1)).toEqual([2])
		expect(await allShownText(part.bytes)).not.toContain('Outline page 5')
	})
})

describe('cropPages', () => {
	test('sets the crop box, returns the old one, and restoring puts it back', async () => {
		const { bytes } = await corpusFile('text')
		const cropped = await cropPages(bytes, [1], [50, 60, 400, 700])
		expect(cropped.previous).toEqual({ 1: [0, 0, 612, 792] })
		const pdf = await readWithPdfjs(cropped.bytes)
		expect((await pdf.getPage(1)).view).toEqual([50, 60, 400, 700])
		expect((await pdf.getPage(2)).view).toEqual([0, 0, 612, 792])
		const restored = await readWithPdfjs((await restoreCrops(cropped.bytes, cropped.previous)).bytes)
		expect((await restored.getPage(1)).view).toEqual([0, 0, 612, 792])
	})

	test('a crop is kept inside the media box; one that misses the page is refused', async () => {
		const { bytes } = await corpusFile('offsetBoxes')
		const cropped = await cropPages(bytes, 'all', [-100, 0, 300, 2000])
		expect((await (await readWithPdfjs(cropped.bytes)).getPage(1)).view).toEqual([-20, 30, 300, 822])
		await expect(cropPages(bytes, 'all', [2000, 2000, 3000, 3000])).rejects.toThrow('misses')
	})

	test('odd and even pages', () => {
		expect(choosePages('odd', 5)).toEqual([1, 3, 5])
		expect(choosePages('even', 5)).toEqual([2, 4])
		expect(choosePages([0, 2, 9], 5)).toEqual([2])
	})
})

describe('display space', () => {
	test.each([0, 90, 180, 270])('a point given as displayed lands where PDF.js displays it (turn %i)', async (turn) => {
		const doc = await PDFDocument.create()
		const page = doc.addPage([612, 792])
		page.setMediaBox(-20, 30, 632, 792)
		page.setCropBox(10, 50, 480, 700)
		page.setRotation({ type: 'degrees', angle: turn } as never)
		const pdfPage = await (await readWithPdfjs(await doc.save())).getPage(1)
		const viewport = pdfPage.getViewport({ scale: 1 })
		const frame = displayFrame([10, 50, 490, 750], turn)
		expect([frame.width, frame.height]).toEqual([viewport.width, viewport.height])
		for (const [dx, dy] of [
			[0, 0],
			[100, 20],
			[frame.width, frame.height]
		]) {
			const user = frame.toUser(dx, dy)
			const [vx, vy] = viewport.convertToViewportPoint(user.x, user.y)
			// Viewport y runs down from the top; display y runs up from the bottom.
			expect([vx, viewport.height - vy].map((n) => Math.round(n * 1000) / 1000)).toEqual([dx, dy])
		}
	})
})

describe('page numbers', () => {
	test('"Page n of N" from a chosen page and number, upright and inside the visible box on turned pages', async () => {
		const { bytes } = await corpusFile('rotated')
		const result = await addPageNumbers(bytes, { format: 'page-of', from: 2, firstNumber: 1, position: 'bottom-center' })
		const pdf = await readWithPdfjs(result.bytes)
		expect((await texts(pdf))[0]).not.toContain('Page')
		for (const [index, label] of [[2, 'Page 1 of 3'], [3, 'Page 2 of 3'], [4, 'Page 3 of 3']] as const) {
			const page = await pdf.getPage(index)
			const viewport = page.getViewport({ scale: 1 })
			const item = (await page.getTextContent()).items.find((i) => 'str' in i && i.str === label) as { transform: number[] } | undefined
			expect(item).toBeDefined()
			// In viewport space (y down) upright text has a positive x scale and no skew.
			const [a, b, , , e, f] = multiplyPdfjs(viewport.transform, item!.transform)
			expect(a).toBeGreaterThan(0)
			expect(Math.abs(b)).toBeLessThan(1e-6)
			// Near the bottom edge as displayed, around the middle.
			expect(f).toBeGreaterThan(viewport.height - 40)
			expect(Math.abs(e - viewport.width / 2)).toBeLessThan(60)
		}
	})

	test('roman numerals', () => {
		expect([1, 4, 9, 14, 40, 1994].map(roman)).toEqual(['i', 'iv', 'ix', 'xiv', 'xl', 'mcmxciv'])
	})
})

/** PDF.js's `Util.transform`: `m1 × m2` with the second applied first. */
const multiplyPdfjs = (m1: number[], m2: number[]) => [
	m1[0] * m2[0] + m1[2] * m2[1],
	m1[1] * m2[0] + m1[3] * m2[1],
	m1[0] * m2[2] + m1[2] * m2[3],
	m1[1] * m2[2] + m1[3] * m2[3],
	m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
	m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
]

describe('watermarks', () => {
	test('tiled text over the page, at an opacity', async () => {
		const { bytes } = await corpusFile('text')
		const result = await addWatermark(bytes, { text: 'DRAFT', layout: 'tiled', angle: 45, opacity: 0.2, pages: [1] })
		const pdf = await readWithPdfjs(result.bytes)
		const [first, second] = await texts(pdf)
		expect(first.match(/DRAFT/g)!.length).toBeGreaterThan(4)
		expect(second).not.toContain('DRAFT')
		expect(latin1(result.bytes)).toMatch(/\/ca 0\.2/)
	})

	test('under the content: drawn before the page’s own text', async () => {
		const { bytes } = await corpusFile('text')
		const result = await addWatermark(bytes, { text: 'UNDER', layer: 'under' })
		const doc = await PDFDocument.load(result.bytes)
		const shown: string[] = []
		walkPage(doc.getPage(0), (event) => event.kind === 'text' && shown.push(event.text))
		expect(shown[0]).toBe('UNDER')
		expect(shown.slice(1)).toContain('Quarterly report')
	})

	test('a picture, centred and turned', async () => {
		const pixels = new Uint8Array(4 * 4 * 4).fill(200)
		const png = new Uint8Array(encodePng([pixels.buffer], 4, 4, 0))
		const { bytes } = await corpusFile('rotated')
		const result = await addWatermark(bytes, { image: { bytes: png, width: 100 }, angle: 30 })
		const doc = await PDFDocument.load(result.bytes)
		for (const page of doc.getPages()) {
			const images: UserRect[] = []
			walkPage(page, (event) => event.kind === 'image' && images.push(event.box))
			expect(images).toHaveLength(1)
			// Its middle is the page's middle, whatever the page's turn.
			const [l, b, r, t] = images[0]
			expect([Math.round((l + r) / 2), Math.round((b + t) / 2)]).toEqual([306, 396])
		}
	})

	test('a photo is turned as it says it is, and is its picture alone', async () => {
		const names = { red: [255, 0, 0], green: [0, 200, 0], blue: [0, 0, 255], yellow: [255, 255, 0], white: [255, 255, 255] }
		// (As a browser draws each, 16 × 8 pixels or 8 × 16.)
		const seen = ['red green blue yellow', 'green red yellow blue', 'yellow blue green red', 'blue yellow red green', 'red blue green yellow', 'blue red yellow green', 'yellow green blue red', 'green yellow red blue']
		const renderer = testRenderer()
		for (const turn of [0, 90]) {
			const blank = await PDFDocument.create()
			blank.addPage([100, 100]).setRotation(degrees(turn))
			const empty = await blank.save()
			for (const [i, expected] of seen.entries()) {
				const photo = withSegments(quarters, exifSegment(i + 1), segment(0xfe, 'A comment'))
				const [w, h] = i < 4 ? [40, 20] : [40, 80]
				const { bytes } = await addWatermark(empty, { image: { bytes: photo, width: w }, opacity: 1, layer: i % 2 ? 'under' : 'over' })
				const { width, data } = await renderer.renderPage(bytes, 1, 72)
				/** The colour at a point of the page as it's displayed (the renderer draws it unturned). */
				const at = (x: number, y: number) => {
					const [px, py] = turn ? [y, 99 - x] : [x, y]
					const from = (py * width + px) * (data.length / (width * 100))
					return Object.entries(names).find(([, colour]) => colour.every((v, c) => Math.abs(v - data[from + c]) < 30))?.[0]
				}
				const [l, r, t, b] = [50 - w / 2, 49 + w / 2, 50 - h / 2, 49 + h / 2]
				expect({ turn, orientation: i + 1, seen: [at(l + 3, t + 3), at(r - 3, t + 3), at(l + 3, b - 3), at(r - 3, b - 3)].join(' ') }).toEqual({ turn, orientation: i + 1, seen: expected })
				expect([at(l - 3, 50), at(r + 3, 50), at(50, t - 3), at(50, b + 3)]).toEqual(['white', 'white', 'white', 'white'])
				const pictures = (await PDFDocument.load(bytes)).context.enumerateIndirectObjects().flatMap(([, object]) => (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image') ? [new Uint8Array(object.contents)] : []))
				expect(pictures).toEqual([quarters])
			}
		}
		await renderer.close()
	})

	test('a photo that is cut short, or a PNG, is turned as it says it is too', async () => {
		const blank = await PDFDocument.create()
		blank.addPage([100, 100])
		const empty = await blank.save()
		const renderer = testRenderer()
		const jpeg = withSegments(quarters, exifSegment(6), segment(0xeb, 'JP'), segment(0xfe, 'A comment')).slice(0, -2)
		for (const photo of [jpeg, quartersPng(chunk('eXIf', exifData([6])))]) {
			const { bytes } = await addWatermark(empty, { image: { bytes: photo, width: 40 }, opacity: 1 })
			const { width, data } = await renderer.renderPage(bytes, 1, 72)
			const at = (x: number, y: number) => [0, 1, 2].map((c) => Math.round(data[(y * width + x) * (data.length / (width * 100)) + c] / 64) * 64)
			// (40 × 80: blue and red above, yellow and green below.)
			expect([at(35, 15), at(64, 15), at(35, 84), at(64, 84)]).toEqual([
				[0, 0, 256],
				[256, 0, 0],
				[256, 256, 0],
				[0, 192, 0]
			])
			const pictures = (await PDFDocument.load(bytes)).context.enumerateIndirectObjects().flatMap(([, object]) => (object instanceof PDFRawStream && object.dict.get(PDFName.of('Filter')) === PDFName.of('DCTDecode') ? [new Uint8Array(object.contents)] : []))
			expect(pictures).toEqual(photo === jpeg ? [quarters.slice(0, -2)] : [])
		}
		await renderer.close()
	})

	test('a turned photo has the watermark’s angle and opacity', async () => {
		const blank = await PDFDocument.create()
		blank.addPage([200, 200])
		const { bytes } = await addWatermark(await blank.save(), { image: { bytes: withSegments(quarters, exifSegment(6)), width: 60 }, angle: 30, opacity: 0.5 })
		const renderer = testRenderer()
		const { width, data } = await renderer.renderPage(bytes, 1, 72)
		await renderer.close()
		// The middle of each quarter of the 60 × 120 picture, counter-clockwise around the page's middle; half as strong on white.
		const [cos, sin] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)]
		const quarter = (x: number, up: number) => {
			const from = (Math.round(100 - x * sin - up * cos) * width + Math.round(100 + x * cos - up * sin)) * (data.length / (width * 200))
			return [0, 1, 2].map((c) => Math.round(data[from + c] / 32) * 32)
		}
		expect([quarter(-15, 30), quarter(15, 30), quarter(-15, -30), quarter(15, -30)]).toEqual([
			[128, 128, 256],
			[256, 128, 128],
			[256, 256, 128],
			[128, 224, 128]
		])
	})

	test('a tab and a space its font lacks are spaces, where the mark is as wide as it’s drawn', async () => {
		const blank = await PDFDocument.create()
		blank.addPage([600, 200])
		const bytes = await blank.save()
		const spaced = async (text: string) => {
			const boxes: UserRect[] = []
			const copy = (await addWatermark(bytes, { text })).bytes
			walkPage((await PDFDocument.load(copy)).getPage(0), (event) => event.kind === 'glyph' && boxes.push(event.box))
			return { texts: await texts(await readWithPdfjs(copy)), boxes }
		}
		const plain = await spaced('TOP SECRET')
		expect(plain.texts).toEqual(['TOP SECRET'])
		for (const text of ['TOP\tSECRET', 'TOP\u202fSECRET', 'TOP SE\u00adCRET']) expect(await spaced(text)).toEqual(plain)
	})
})
