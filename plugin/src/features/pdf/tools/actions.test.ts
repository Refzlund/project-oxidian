import { afterEach, describe, expect, mock, test } from 'bun:test'
import { frontmatterBlock } from '@oxidian/metadata'
import '../../../testing/obsidian-dom'
import { companionPathFor, emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { corpusFile } from '../testing/corpus'
import { readEncryption } from '../write/load'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { setOnDemandFiles } from '../store/on-demand'
import { FakeFile, fakeApp } from './fake-app'

const notices: string[] = []
mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		constructor(message: unknown) {
			// A notice built of elements (the links notice) is read as its text.
			notices.push(message && typeof message === 'object' && 'textContent' in message ? String(message.textContent) : String(message))
		}
		hide() {}
	},
	normalizePath: (path: string) => path,
	Modal: class {},
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) })
}))

const { extractAction, imagesAction, markdownAction, mergeAction, splitAction, rotateAction } = await import('./actions')
const { paintAnnotations } = await import('./annotation-painter')
const { retireOriginal } = await import('./apply')
const { updateCompanion } = await import('./vault-io')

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

describe('notes sync keeps on demand, in the tools', () => {
	/** Sync's placeholder of a note, as its engine writes one (`clearToPlaceholder`, `newPlaceholder`): its frontmatter. */
	const standIn = (text: string) => frontmatterBlock(text)
	const main = companionPathFor('A.pdf')
	const part = 'A.pdf.annotations 51-100.md'
	const partText = writeCompanionNote(null, { ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], part: '51-100' }, annotations: [{ id: 'b60', type: 'bookmark', page: 60, map: 0, y: 100, name: 'Later' } as Annotation] }, 'A.pdf')

	/**
	 * A fake app with A.pdf whose notes in `held` are sync's placeholders; online, a download writes their whole
	 * text. `used` lists the paths the tools said they use.
	 */
	async function vaultWith(held: Record<string, string>, online: boolean) {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'A.pdf': bytes, 'B.pdf': bytes, ...Object.fromEntries(Object.entries(held).map(([path, text]) => [path, standIn(text)])) })
		const waiting = new Set(Object.keys(held))
		const used: string[] = []
		setOnDemandFiles(() => ({
			placeholderOf: (path: string) => (waiting.has(path) ? { size: held[path].length } : null),
			downloadNow: async (path: string) => {
				if (!waiting.has(path)) return true
				if (!online) return false
				waiting.delete(path)
				await v.app.vault.modify(v.file(path) as never, held[path])
				return true
			},
			markUsed: async (path: string) => void used.push(path),
			connected: false,
			events: { on: () => () => {} }
		}))
		const a = await inputOf(v.file('A.pdf'), bytes, 3)
		const b = await inputOf(v.file('B.pdf'), bytes, 3)
		v.record.writes.length = 0
		return { v, bytes, a, b, used }
	}
	afterEach(() => setOnDemandFiles(() => null))

	test('merge with “Trash the originals” refuses an original whose main note or part can’t be downloaded now, before anything is written', async () => {
		for (const held of [{ [main]: note(false) }, { [main]: note(false), [part]: partText }, { [part]: partText }]) {
			const { v, a, b } = await vaultWith(held, false)
			await expect(mergeAction(v.app as never, [{ input: a, pages: [1, 2, 3] }, { input: b, pages: [1, 2, 3] }] as never, 'Both', true)).rejects.toThrow('isn’t on this device')
			expect(v.record.writes).toEqual([])
			expect(v.record.trashedFiles).toEqual([])
			for (const [path, text] of Object.entries(held)) expect(v.textOf(path)).toBe(standIn(text))
		}
	})

	test('split with “Trash the original” refuses the same way', async () => {
		const { v, a } = await vaultWith({ [main]: note(false) }, false)
		await expect(splitAction(v.app as never, a as never, { kind: 'every', size: 2 }, true)).rejects.toThrow('isn’t on this device')
		expect(v.record.writes).toEqual([])
		expect(v.record.trashedFiles).toEqual([])
	})

	test('online, a placeholder main note is downloaded first: its annotations go into the merged file', async () => {
		const { v, a, b } = await vaultWith({ [main]: note(false) }, true)
		await mergeAction(v.app as never, [{ input: a, pages: [1, 2, 3] }, { input: b, pages: [1, 2, 3] }] as never, 'Both', true)
		expect(readCompanionNote(v.textOf(companionPathFor('Both.pdf'))!).companion.annotations.map((x) => x.id)).toEqual(['b1'])
		expect(v.paths()).not.toContain(main)
	})

	test('a new file is never made without the annotations it should carry: extract refuses first', async () => {
		const { v, a } = await vaultWith({ [main]: note(false) }, false)
		await expect(extractAction(v.app as never, a as never, [1, 3])).rejects.toThrow('isn’t on this device')
		expect(v.record.writes).toEqual([])
	})

	test('an original is never trashed while a note of it is only sync’s placeholder, even when nothing refused it before', async () => {
		const { v } = await vaultWith({ [main]: note(false) }, false)
		await expect(retireOriginal(v.app as never, v.file('A.pdf') as never, v.bytesOf('A.pdf')!, [1, 2, 3], ['B.pdf', 'B.pdf', 'B.pdf'])).rejects.toThrow('isn’t on this device')
		expect(v.record.trashedFiles).toEqual([])
		expect(v.record.writes).toEqual([])
	})

	test('an in-place page tool refuses before the PDF is rewritten', async () => {
		for (const held of [{ [main]: note(false) }, { [part]: partText }]) {
			const { v, bytes, a } = await vaultWith(held, false)
			await expect(rotateAction(v.app as never, a as never, [1], 90, 'apply')).rejects.toThrow('isn’t on this device')
			expect(v.record.writes).toEqual([])
			expect(v.bytesOf('A.pdf')).toEqual(bytes)
		}
	})

	test('*PDF to images* with annotations refuses before any picture is written; pictures would leave the annotations out', async () => {
		for (const held of [{ [main]: note(false) }, { [part]: partText }]) {
			const { v, a } = await vaultWith(held, false)
			await expect(imagesAction(v.app as never, a as never, { pages: [1], format: 'png', dpi: 72, annotations: true }, () => {})).rejects.toThrow('isn’t on this device')
			expect(v.record.writes).toEqual([])
		}
	})

	test('*PDF to Markdown* with highlights refuses before it reads the PDF or saves a picture', async () => {
		const { v, a } = await vaultWith({ [main]: note(false) }, false)
		const progress: string[] = []
		const choices = { pageLinks: true, pictures: true, highlights: true, comments: true, recognise: false }
		await expect(markdownAction(v.app as never, a as never, choices, (text) => progress.push(text))).rejects.toThrow('isn’t on this device')
		expect(progress).toEqual([])
		expect(v.record.writes).toEqual([])
	})

	test('a tool’s read tells sync the notes are in use, so they aren’t cleared while it works', async () => {
		const { v, a, used } = await vaultWith({ [main]: note(false), [part]: partText }, true)
		await extractAction(v.app as never, a as never, [1])
		expect(used).toEqual(expect.arrayContaining([main, part]))
	})

	test('a page preview leaves out the annotations of a note that isn’t here, and never refuses', async () => {
		const { v } = await vaultWith({ [main]: note(false) }, false)
		const viewport = { width: 100, height: 100, scale: 1, rotation: 0, viewBox: [0, 0, 100, 100], transform: [1, 0, 0, -1, 0, 100] }
		await expect(paintAnnotations(v.app as never, {} as never, { path: 'A.pdf', page: 1, viewport: viewport as never })).resolves.toBeUndefined()
		expect(v.record.writes).toEqual([])
	})

	describe('the PDF just moved, while sync’s queue hasn’t recorded the move of its note', () => {
		const moved = `Read/${main}`

		/**
		 * `Read/A.pdf`, whose main note (bookmark `b1` on page 1) is sync's placeholder, recorded under the path it
		 * had before the move: sync records a move when its queue gets to it (`engine.ts` enqueues the rename), and a
		 * download asked runs after it. So until something asks the queue, the record at the new path says "whole".
		 */
		async function movedWithLaggingRecord(online: boolean) {
			const { bytes } = await corpusFile('text')
			const whole = note(false)
			const v = fakeApp({ 'Read/A.pdf': bytes, [moved]: standIn(whole) })
			const records = new Map([[main, whole]])
			/** The move still waiting in sync's queue: it runs before any download asked of the queue. */
			let queued: (() => void) | null = () => {
				records.delete(main)
				records.set(moved, whole)
			}
			const asked: string[] = []
			setOnDemandFiles(() => ({
				placeholderOf: (path: string) => (records.has(path) ? { size: 1 } : null),
				downloadNow: async (path: string) => {
					asked.push(path)
					queued?.()
					queued = null
					const text = records.get(path)
					if (text === undefined) return true
					if (!online) return false
					records.delete(path)
					await v.app.vault.modify(v.file(path) as never, text)
					return true
				},
				markUsed: async () => {},
				connected: false,
				events: { on: () => () => {} }
			}))
			const a = await inputOf(v.file('Read/A.pdf'), bytes, 3)
			v.record.writes.length = 0
			return { v, bytes, a, whole, asked }
		}

		test('Split with “Trash the original” refuses before anything is written, and the note isn’t trashed (offline)', async () => {
			const { v, a, whole } = await movedWithLaggingRecord(false)
			await expect(splitAction(v.app as never, a as never, { kind: 'every', size: 2 }, true)).rejects.toThrow('isn’t on this device')
			expect(v.record.writes).toEqual([])
			expect(v.record.trashedFiles).toEqual([])
			expect(v.textOf(moved)).toBe(standIn(whole))
		})

		test('online, the split carries the annotations: the note comes down first, never read as empty', async () => {
			const { v, a, asked } = await movedWithLaggingRecord(true)
			await splitAction(v.app as never, a as never, { kind: 'every', size: 2 }, true)
			expect(asked).toContain(moved)
			const first = readCompanionNote(v.textOf(companionPathFor('Read/A (part 1).pdf'))!).companion
			expect(first.annotations.map((x) => x.id)).toEqual(['b1'])
		})

		test('online, a tool reading the notes once (extract) takes what came down, not the placeholder it read first', async () => {
			const { v, a } = await movedWithLaggingRecord(true)
			const file = await extractAction(v.app as never, a as never, [1])
			const carried = readCompanionNote(v.textOf(companionPathFor(file.path))!).companion
			expect(carried.annotations.map((x) => x.id)).toEqual(['b1'])
		})

		test('an in-place page tool refuses before the PDF is rewritten (offline)', async () => {
			const { v, bytes, a, whole } = await movedWithLaggingRecord(false)
			await expect(rotateAction(v.app as never, a as never, [1], 90, 'apply')).rejects.toThrow('isn’t on this device')
			expect(v.record.writes).toEqual([])
			expect(v.bytesOf('Read/A.pdf')).toEqual(bytes)
			expect(v.textOf(moved)).toBe(standIn(whole))
		})

		test('the original is never trashed on the lagging record: sync’s queue is asked first (offline)', async () => {
			const { v } = await movedWithLaggingRecord(false)
			await expect(retireOriginal(v.app as never, v.file('Read/A.pdf') as never, v.bytesOf('Read/A.pdf')!, [1, 2, 3], ['B.pdf', 'B.pdf', 'B.pdf'])).rejects.toThrow('isn’t on this device')
			expect(v.record.trashedFiles).toEqual([])
		})
	})

	test('a one-note change cleared by sync between its read and its write writes nothing into the placeholder', async () => {
		const { bytes } = await corpusFile('text')
		const whole = note(false)
		const v = fakeApp({ 'A.pdf': bytes, [main]: whole })
		// Sync clears the note just as the change is written (its event not yet heard).
		const process = v.app.vault.process
		v.app.vault.process = async (file, change) => {
			if (file.path === main) await v.app.vault.modify(file, standIn(whole))
			return process(file, change)
		}
		const turned = (c: Companion | null) => c && { ...c, header: { ...c.header, pageMap: c.header.pageMap + 1 } }
		await expect(updateCompanion(v.app as never, v.file('A.pdf') as never, turned)).rejects.toThrow('isn’t on this device')
		expect(v.textOf(main)).toBe(standIn(whole))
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
