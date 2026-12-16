import { describe, expect, test } from 'bun:test'
import type { PdfDocument } from '../render/pdfjs-types'
import { readOwnNotes, readPageLabels, readPageLabelsFor } from './read'

/** A document of `pages` pages, each with one comment, that counts the pages read. */
function fakeDoc(pages: number, labels?: unknown) {
	const read: number[] = []
	const doc = {
		numPages: pages,
		getPage: async (page: number) => ({
			getAnnotations: async () => {
				read.push(page)
				return [{ id: `${page}R`, subtype: 'Text', rect: [0, 0, 1, 1], contentsObj: { str: `p${page}` } }]
			}
		}),
		...(labels === undefined ? {} : { getPageLabels: async () => labels })
	}
	return { doc: doc as unknown as PdfDocument, read }
}

describe('readOwnNotes', () => {
	test('a long PDF’s comments arrive a batch at a time, then all of them', async () => {
		const { doc } = fakeDoc(60)
		const handed: number[] = []
		await readOwnNotes(doc, (notes) => handed.push(notes.length), () => true)
		expect(handed).toEqual([25, 50, 60])
	})

	test('reading stops once the PDF isn’t shown, and hands nothing on', async () => {
		const { doc, read } = fakeDoc(60)
		const handed: number[] = []
		await readOwnNotes(doc, (notes) => handed.push(notes.length), () => read.length < 10)
		expect(read).toHaveLength(10)
		expect(handed).toEqual([])
	})
})

describe('readPageLabels', () => {
	test('labels worth showing, or null (none, or a PDF.js without them)', async () => {
		expect(await readPageLabels(fakeDoc(2, ['i', 'ii']).doc)).toEqual(['i', 'ii'])
		expect(await readPageLabels(fakeDoc(2, null).doc)).toBeNull()
		expect(await readPageLabels(fakeDoc(2).doc)).toBeNull()
	})
})

describe('readPageLabelsFor', () => {
	test('keeps what it read on the opened PDF and in its companion note, for links to show (mutant: not remembered)', async () => {
		const remembered: [readonly string[] | null, unknown][] = []
		const opened: Parameters<typeof readPageLabelsFor>[0] = {
			doc: fakeDoc(2, ['i', 'ii']).doc,
			store: { rememberPageLabels: (labels, origin) => void remembered.push([labels, origin]) }
		}
		expect(await readPageLabelsFor(opened)).toEqual(['i', 'ii'])
		expect(opened.labels).toEqual(['i', 'ii'])
		// (The opened PDF as the change's origin, so its view can tell the change is its own.)
		expect(remembered).toEqual([[['i', 'ii'], opened]])
	})

	test('none worth showing is kept too, so a note keeping labels from before lets them go', async () => {
		const remembered: (readonly string[] | null)[] = []
		const opened: Parameters<typeof readPageLabelsFor>[0] = { doc: fakeDoc(2, null).doc, store: { rememberPageLabels: (labels) => void remembered.push(labels) } }
		expect(await readPageLabelsFor(opened)).toBeNull()
		expect([opened.labels, remembered]).toEqual([null, [null]])
	})
})
