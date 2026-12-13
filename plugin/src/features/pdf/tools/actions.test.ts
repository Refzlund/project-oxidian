import { describe, expect, mock, test } from 'bun:test'
import '../../../testing/obsidian-dom'
import { companionPathFor, emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { corpusFile } from '../testing/corpus'
import { readEncryption } from '../write/load'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { FakeFile, fakeApp } from './fake-app'

const notices: string[] = []
mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		constructor(message: unknown) {
			notices.push(String(message))
		}
		hide() {}
	},
	normalizePath: (path: string) => path,
	Modal: class {},
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) })
}))

const { extractAction, mergeAction, splitAction, rotateAction } = await import('./actions')

/** A tool's input as `session.svelte.ts` holds it, for a file in the fake vault. */
async function inputOf(file: FakeFile, bytes: Uint8Array, pages: number, passwords?: { user: string; owner?: string }) {
	return { file, bytes, pages, encryption: await readEncryption(bytes), passwords, password: passwords?.owner || passwords?.user }
}

/** A companion note with a bookmark on page 1, and a comment thread when asked. */
function note(withComments: boolean): string {
	const companion: Companion = { ...emptyCompanion(), annotations: [{ id: 'b1', type: 'bookmark', page: 1, map: 0, y: 100, name: 'Start' } as Annotation] }
	return writeCompanionNote(null, companion, 'Paper.pdf') + (withComments ? '\n<!-- oxidian-comments -->\n- a thread\n<!-- /oxidian-comments -->\n' : '')
}

describe('trashing the originals after merge and split', () => {
	test('a merge whose original has comment threads is refused before anything is written', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'A.pdf': bytes, 'B.pdf': bytes, [companionPathFor('B.pdf')]: note(true) })
		const entries = [
			{ input: await inputOf(v.file('A.pdf'), bytes, 3), pages: [1, 2, 3] },
			{ input: await inputOf(v.file('B.pdf'), bytes, 3), pages: [1, 2, 3] }
		]
		await expect(mergeAction(v.app as never, entries as never, 'Both', true)).rejects.toThrow('B.pdf can’t go to the trash')
		expect(v.record.writes).toEqual([])
		expect(v.record.trashedFiles).toEqual([])
	})

	test('a merge that leaves pages out keeps the original; one that takes every page (the same PDF twice) trashes it once', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'A.pdf': bytes, [companionPathFor('A.pdf')]: note(false), 'Notes/R.md': '[[A.pdf#page=3]]' })
		const a = await inputOf(v.file('A.pdf'), bytes, 3)
		await expect(mergeAction(v.app as never, [{ input: a, pages: [1, 2] }] as never, 'Part', true)).rejects.toThrow('page 3 isn’t in the new files')
		expect(v.record.writes).toEqual([])

		await mergeAction(v.app as never, [{ input: a, pages: [3] }, { input: a, pages: [1, 2] }] as never, 'Again', true)
		expect(v.record.trashedFiles.map((entry) => entry.path)).toEqual([companionPathFor('A.pdf'), 'A.pdf'])
		expect(v.textOf('Notes/R.md')).toBe('[[Again.pdf#page=1]]')
		// The bookmark on page 1 went with its page: to page 2 of the merged file.
		expect(readCompanionNote(v.textOf(companionPathFor('Again.pdf'))!).companion.annotations.map((a) => a.page)).toEqual([2])
	})

	test('links to the whole PDF follow it into the merged file: wikilinks, embeds, Markdown links, canvas nodes, bookmarks', async () => {
		const { bytes } = await corpusFile('text')
		const canvas = JSON.stringify({ nodes: [{ id: 'n', type: 'file', file: 'A.pdf' }], edges: [] })
		const bookmarks = [{ type: 'file', path: 'A.pdf', title: 'Whole' }]
		const v = fakeApp({ 'A.pdf': bytes, 'B.pdf': bytes, 'R.md': 'See [[A.pdf]], ![[A.pdf]] and [the paper](A.pdf).', 'Board.canvas': canvas }, { bookmarks })
		const entries = [
			{ input: await inputOf(v.file('A.pdf'), bytes, 3), pages: [1, 2, 3] },
			{ input: await inputOf(v.file('B.pdf'), bytes, 3), pages: [1, 2, 3] }
		]
		await mergeAction(v.app as never, entries as never, 'Both', true)
		expect(v.textOf('R.md')).toBe('See [[Both.pdf]], ![[Both.pdf]] and [the paper](Both.pdf).')
		expect(JSON.parse(v.textOf('Board.canvas')!).nodes[0]).toEqual({ id: 'n', type: 'file', file: 'Both.pdf' })
		expect(bookmarks[0]).toEqual({ type: 'file', path: 'Both.pdf', title: 'Whole' })
		expect(v.paths()).not.toContain('A.pdf')
	})

	test('an original whose links couldn’t all be checked stays, and the notice says so', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'A.pdf': bytes, 'R.md': '[[A.pdf#page=2]]', 'S.md': '[[A.pdf#page=1]]' })
		const process = v.app.vault.process
		v.app.vault.process = async (file, change) => {
			if (file.path === 'S.md') throw new Error('EPERM: operation not permitted')
			return process(file, change)
		}
		notices.length = 0
		await mergeAction(v.app as never, [{ input: await inputOf(v.file('A.pdf'), bytes, 3), pages: [1, 2, 3] }] as never, 'Copy', true)
		expect(v.paths()).toContain('A.pdf')
		expect(v.textOf('R.md')).toBe('[[Copy.pdf#page=2]]')
		expect(notices.at(-1)).toContain('A.pdf was kept')
	})

	test('a split into every page trashes the original, links following each page to its part', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'A.pdf': bytes, 'Notes/R.md': '[[A.pdf#page=3]] [[A.pdf#page=1]]' })
		await splitAction(v.app as never, (await inputOf(v.file('A.pdf'), bytes, 3)) as never, { kind: 'every', size: 2 }, true)
		expect(v.paths()).toEqual(['A (part 1).pdf', 'A (part 2).pdf', 'Notes/R.md'])
		expect(v.textOf('Notes/R.md')).toBe('[[A (part 2).pdf#page=1]] [[A (part 1).pdf#page=1]]')
	})
})

describe('extracting pages (the view’s page menu)', () => {
	test('the pages, in order, as a new PDF with their annotations, which opens; the original is left as it is', async () => {
		const { bytes } = await corpusFile('text')
		const marks = { ...emptyCompanion(), annotations: [1, 2, 3].map((page) => ({ id: `b${page}`, type: 'bookmark', page, map: 0, y: 100, name: `p${page}` }) as Annotation) }
		const v = fakeApp({ 'A.pdf': bytes, [companionPathFor('A.pdf')]: writeCompanionNote(null, marks, 'A.pdf') })
		const file = await extractAction(v.app as never, (await inputOf(v.file('A.pdf'), bytes, 3)) as never, [1, 3])
		expect(file.path).toBe('A (pages 1 and 3).pdf')
		const pdf = await readWithPdfjs(v.bytesOf(file.path)!)
		expect(pdf.numPages).toBe(2)
		await pdf.destroy()
		const carried = readCompanionNote(v.textOf(companionPathFor(file.path))!).companion.annotations
		expect(carried.map((a) => [a.id, a.page])).toEqual([
			['b1', 1],
			['b3', 2]
		])
		expect(v.bytesOf('A.pdf')).toEqual(bytes)
		expect(v.record.opened).toEqual(['A (pages 1 and 3).pdf'])
	})
})

describe('a protected input’s result', () => {
	test('a page tool’s result opens with the input’s open password, not the owner password the tool opened it with', async () => {
		const file = await corpusFile('encrypted')
		const v = fakeApp({ 'Locked.pdf': file.bytes })
		const input = await inputOf(v.file('Locked.pdf'), file.bytes, 3, file.password!)
		await rotateAction(v.app as never, input as never, [1], 90, 'new')
		const rotated = v.bytesOf('Locked (rotated).pdf')!
		expect((await readEncryption(rotated)).encrypted).toBe(true)
		const pdf = await readWithPdfjs(rotated, file.password!.user)
		expect(pdf.numPages).toBe(3)
		await pdf.destroy()
	})
})
