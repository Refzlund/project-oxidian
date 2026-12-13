import { afterEach, describe, expect, mock, test } from 'bun:test'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import '../../../testing/obsidian-dom'
import { readCompanionNote, companionPathFor } from '../core/companion'
import { corpusFile } from '../testing/corpus'
import { readEncryption } from '../write/load'
import { readWithPdfjs, testDocumentParams } from '../write/pdfjs-in-tests'
import { FakeFile, fakeApp } from './fake-app'

/** Every notice shown, by its text. */
const notices: string[] = []
mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		constructor(message: string | DocumentFragment) {
			notices.push(typeof message === 'string' ? message : (message.textContent ?? ''))
		}
		hide() {}
	},
	Modal: class {},
	normalizePath: (path: string) => path,
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) }),
	// Obsidian's PDF.js stands in as pdfjs-dist, opened with the test fonts (`pdfjs-in-tests.ts`).
	loadPdfJs: async () => ({ ...pdfjs, getDocument: (params: object) => pdfjs.getDocument({ ...params, ...testDocumentParams }) })
}))

const { cropAction, removeCropAction, rotateAction } = await import('./actions')

afterEach(() => {
	notices.length = 0
})

/**
 * The corpus text PDF as A.pdf (page 1's runs: the title, an empty run, the account line, an empty run, the
 * contact line), a note linking passages by `selection=`, and page 1's box with its top 12% (the title) cut off.
 */
async function vaultWithSelections(note: string) {
	const { bytes } = await corpusFile('text')
	const v = fakeApp({ 'A.pdf': bytes, 'Lecture.md': note })
	const [x0, y0, x1, y1] = (await (await readWithPdfjs(bytes)).getPage(1)).view
	const box: [number, number, number, number] = [x0, y0, x1, y1 - (y1 - y0) * 0.12]
	/** The tool's input for A.pdf as it is now. */
	const input = async () => {
		const now = v.bytesOf('A.pdf')!
		return { file: v.file('A.pdf'), bytes: now, pages: 3, encryption: await readEncryption(now) }
	}
	return { v, box, input }
}

describe('crop and Remove crop keep selection= links on their text', () => {
	const note = 'Account: [[A.pdf#page=1&selection=2,0,2,7|the account]]. Title: [[A.pdf#page=1&selection=0,0,0,9]]. Page 2: [[A.pdf#page=2&selection=0,0,0,3]].'

	test('a crop hiding the title: links after it follow their text, one in the title is left and listed as pointing elsewhere', async () => {
		const { v, box, input } = await vaultWithSelections(note)
		await cropAction(v.app as never, (await input()) as never, [1], box, 'apply')
		expect(v.textOf('Lecture.md')).toBe('Account: [[A.pdf#page=1&selection=0,0,0,7|the account]]. Title: [[A.pdf#page=1&selection=0,0,0,9]]. Page 2: [[A.pdf#page=2&selection=0,0,0,3]].')
		const links = notices.find((text) => text.includes('elsewhere'))
		expect(links).toContain('Updated 1 link to A.pdf in 1 place.')
		expect(links).toContain('1 link marked text the crop hid, so it now points elsewhere:')
		expect(links).toContain('[[A.pdf#page=1&selection=0,0,0,9]] (Lecture.md)')
	})

	test('Remove crop puts the links that followed back where they were', async () => {
		const followed = 'Account: [[A.pdf#page=1&selection=2,0,2,7|the account]]. Contact: [[A.pdf#page=1&selection=4,0,4,7]].'
		const { v, box, input } = await vaultWithSelections(followed)
		await cropAction(v.app as never, (await input()) as never, [1], box, 'apply')
		expect(v.textOf('Lecture.md')).toBe('Account: [[A.pdf#page=1&selection=0,0,0,7|the account]]. Contact: [[A.pdf#page=1&selection=2,0,2,7]].')
		await removeCropAction(v.app as never, (await input()) as never)
		expect(v.textOf('Lecture.md')).toBe(followed)
	})

	test('a link the crop listed as pointing elsewhere is, to Remove crop, a link to the text it marks then, and follows that', async () => {
		// Nothing tells it from one made while the page was cropped: both name the account line by then.
		const { v, box, input } = await vaultWithSelections('Title: [[A.pdf#page=1&selection=0,0,0,9]].')
		await cropAction(v.app as never, (await input()) as never, [1], box, 'apply')
		await removeCropAction(v.app as never, (await input()) as never)
		expect(v.textOf('Lecture.md')).toBe('Title: [[A.pdf#page=1&selection=2,0,2,9]].')
	})

	test('a highlight’s stored selection follows too; one in the hidden title loses it', async () => {
		const { v, box, input } = await vaultWithSelections('')
		const quote = (exact: string) => ({ exact, prefix: '', suffix: '' })
		const highlight = (id: string, selection: number[]) => ({ id, type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[0, 0, 1, 1]], quote: quote(id), selection })
		const { writeCompanionNote, emptyCompanion } = await import('../core/companion')
		await v.app.vault.create(companionPathFor('A.pdf'), writeCompanionNote(null, { ...emptyCompanion(), annotations: [highlight('account', [2, 0, 2, 7]), highlight('title', [0, 0, 0, 9])] as never }, 'A.pdf'))
		await cropAction(v.app as never, (await input()) as never, [1], box, 'apply')
		const { companion } = readCompanionNote(v.textOf(companionPathFor('A.pdf'))!)
		expect(companion.annotations.map((a) => [a.id, a.selection])).toEqual([
			['account', [0, 0, 0, 7]],
			['title', undefined]
		])
	})

	test('a crop that hides no text, and a rotation, leave every selection as it is', async () => {
		const { v, input } = await vaultWithSelections(note)
		const [x0, y0, x1, y1] = (await (await readWithPdfjs(v.bytesOf('A.pdf')!)).getPage(1)).view
		await cropAction(v.app as never, (await input()) as never, [1], [x0, y0, x1 - 1, y1 - 1], 'apply')
		await rotateAction(v.app as never, (await input()) as never, [1], 90, 'apply')
		expect(v.textOf('Lecture.md')).toBe(note)
		expect(notices.some((text) => text.includes('links'))).toBe(false)
	})
})
