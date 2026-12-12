import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { PageTexts, pageText } from '../render/page-text'
import type { CompanionSource, CompanionStore as Store } from './companion-store.svelte'

/*
	The companion store against a vault in memory: Obsidian's `vault` events, `read`, `create` and `process`,
	enough of them for the store, and a PDF given as its fingerprint and page texts.
*/

/** Obsidian's `TFile`: its path follows renames. */
class FakeFile {
	stat = { size: 100, mtime: 1, ctime: 1 }
	constructor(public path: string) {}
	get name() {
		return this.path.split('/').pop()!
	}
}

type Handler = (...args: unknown[]) => void

/** A vault in memory, with ways to change it as another device would (`put`) and to see what was written. */
function fakeVault() {
	const texts = new Map<string, string>()
	const files = new Map<string, FakeFile>()
	const handlers = new Map<string, Set<Handler>>()
	const writes: string[] = []
	const emit = (name: string, ...args: unknown[]) => handlers.get(name)?.forEach((h) => h(...args))
	const vault = {
		on: (name: string, handler: Handler) => {
			if (!handlers.has(name)) handlers.set(name, new Set())
			handlers.get(name)!.add(handler)
			return { name, handler }
		},
		offref: (ref: { name: string; handler: Handler }) => handlers.get(ref.name)?.delete(ref.handler),
		getFileByPath: (path: string) => files.get(path) ?? null,
		read: async (file: FakeFile) => texts.get(file.path) ?? '',
		create: async (path: string, text: string) => {
			const file = new FakeFile(path)
			files.set(path, file)
			texts.set(path, text)
			writes.push(path)
			emit('create', file)
			return file
		},
		process: async (file: FakeFile, edit: (text: string) => string) => {
			const text = edit(texts.get(file.path) ?? '')
			texts.set(file.path, text)
			writes.push(file.path)
			emit('modify', file)
			return text
		}
	}
	const app = { vault, metadataCache: { fileToLinktext: (file: FakeFile) => file.name } }
	return {
		app,
		pdf: (path: string) => {
			const file = new FakeFile(path)
			files.set(path, file)
			return file
		},
		/** Another device (or a hand edit) writes a note. */
		put: (path: string, text: string) => {
			const existed = files.has(path)
			const file = files.get(path) ?? new FakeFile(path)
			files.set(path, file)
			texts.set(path, text)
			emit(existed ? 'modify' : 'create', file)
		},
		/** Another device (or the person) deletes a note. */
		remove: (path: string) => {
			const file = files.get(path)
			files.delete(path)
			texts.delete(path)
			emit('delete', file)
		},
		text: (path: string) => texts.get(path) ?? null,
		writes
	}
}

/** A PDF of `pages` pages, with these texts, known by this SHA-256. */
const source = (sha256: string | null, pages: string[] = ['Page one text.', 'Page two text.']): CompanionSource => ({
	say: () => {},
	fingerprint: async () => (sha256 ? { sha256, size: 100 } : null),
	pageCount: () => pages.length,
	texts: () => new PageTexts(pages.length, async (page) => pageText({ items: [{ str: pages[page - 1], dir: 'ltr', transform: [12, 0, 0, 12, 72, 700], width: 100, height: 12, fontName: 'f', hasEOL: false }], styles: {} }))
})

const stroke = (id: string, page: number): Annotation => ({ id, type: 'stroke', page, map: 0, x: 630, y: 520, w: 10, h: 10, points: [[0, 0, 0.5]] }) as Annotation

/** Lets queued promises (reads after an event) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

describe('the companion store', () => {
	test('opening a PDF writes nothing; the first annotation makes the note, with the PDF it belongs to', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Papers/Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('ready')
		await store.flush()
		expect(vault.writes).toEqual([])

		expect(store.add(stroke('s1', 2))).toBe(true)
		await store.flush()
		const text = vault.text('Papers/Paper.pdf.annotations.md')!
		expect(text.startsWith('---\noxidian-pdf: "[[Paper.pdf]]"\n---\n```oxidian-pdf\n')).toBe(true)
		const saved = readCompanionNote(text).companion
		expect(saved.header).toMatchObject({ sha256: 'abc', size: 100, pages: 2 })
		expect(saved.annotations).toEqual([expect.objectContaining({ id: 's1', page: 2, x: 630, y: 520 })])
		expect(store.exists).toBe(true)
		await store.close(from)
	})

	test("its own write isn't taken for a change made elsewhere; one made elsewhere is shown", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		const heard: unknown[] = []
		store.subscribe((_c, origin) => heard.push(origin))
		store.add(stroke('s1', 1), 'editor')
		await store.flush()
		await settle()
		expect(heard).toEqual(['editor'])

		const elsewhere: Companion = { ...store.companion, annotations: [...store.companion.annotations, stroke('s2', 2)] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(vault.text('Paper.pdf.annotations.md'), elsewhere, 'Paper.pdf'))
		await settle()
		expect(heard).toEqual(['editor', null])
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1', 's2'])
		await store.close(from)
	})

	test('unsaved changes here and a change elsewhere are merged and written back; the comments section stays', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const comments = '<!-- oxidian-comments -->\n{"k3a9x2m1":[]}\n<!-- /oxidian-comments -->'
		const start: Companion = { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations: [stroke('s1', 1)], unplaced: [], broken: [] }
		vault.put('Paper.pdf.annotations.md', `${writeCompanionNote(null, start, 'Paper.pdf')}\n${comments}\n`)
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.add(stroke('mine', 1))
		const theirs = { ...start, annotations: [...start.annotations, stroke('theirs', 2)] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(vault.text('Paper.pdf.annotations.md'), theirs, 'Paper.pdf'))
		await settle()
		await store.flush()
		const text = vault.text('Paper.pdf.annotations.md')!
		expect(readCompanionNote(text).companion.annotations.map((a) => a.id).sort()).toEqual(['mine', 's1', 'theirs'])
		expect(text).toContain(comments)
		await store.close(from)
	})

	test('a write merges a change on disk that has not reached the store yet', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const start: Companion = { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations: [stroke('s1', 1)], unplaced: [], broken: [] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, start, 'Paper.pdf'))
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.add(stroke('mine', 1))
		// Changed on disk without an event yet (sync writing while this device saves).
		const path = 'Paper.pdf.annotations.md'
		const quiet = writeCompanionNote(vault.text(path), { ...start, annotations: [...start.annotations, stroke('theirs', 2)] }, 'Paper.pdf')
		;(vault.app.vault as unknown as { read: unknown }).read = async () => quiet
		const process = vault.app.vault.process
		vault.app.vault.process = async (file, edit) => process(file, () => edit(quiet))
		await store.flush()
		expect(readCompanionNote(vault.text(path)!).companion.annotations.map((a) => a.id).sort()).toEqual(['mine', 's1', 'theirs'])
		expect(store.companion.annotations.map((a) => a.id).sort()).toEqual(['mine', 's1', 'theirs'])
		await store.close(from)
	})

	test('a PDF the note has moved on from shows the annotations read-only, waiting for the new version', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const note: Companion = {
			header: { version: 1, pageMap: 1, remaps: [{ id: 'r1', from: 0, to: 1, pages: [2, 1], sha256: 'new', fromSha256: 'old' }], sha256: 'new' },
			annotations: [{ ...stroke('s1', 1), map: 1 } as Annotation],
			unplaced: [],
			broken: []
		}
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, note, 'Paper.pdf'))
		const from = source('old')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('waiting')
		expect(store.readOnly).toBe(true)
		expect(store.add(stroke('s2', 1))).toBe(false)
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1'])
		await store.close(from)

		// Only a placeholder here: waiting too.
		const placeholder = source(null)
		const again = CompanionStore.open(vault.app as never, pdf as never, placeholder)
		await again.ready
		expect(again.status).toBe('waiting')
		await again.close(placeholder)
	})

	test('a PDF no version knows: highlights are found again by their quotes, and the change is recorded', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const quote = { exact: 'Gravity bends light', prefix: '', suffix: ' around stars.' }
		const note: Companion = {
			header: { version: 1, pageMap: 0, remaps: [], sha256: 'old', pages: 1 },
			annotations: [{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[0, 0, 1, 1]], quote } as Annotation],
			unplaced: [],
			broken: []
		}
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, note, 'Paper.pdf'))
		const from = source('new', ['A new cover page.', 'Gravity bends light around stars.'])
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('ready')
		const saved = readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion
		expect(saved.header).toMatchObject({ sha256: 'new', pageMap: 1 })
		expect(saved.annotations[0]).toMatchObject({ id: 'h1', page: 2, map: 1 })
		expect(store.problems).toEqual({ couldntPlace: [], checkThis: [] })
		await store.close(from)
	})

	test('two panes on one PDF share one store; it closes with the last', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const one = source('abc')
		const two = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, one)
		expect(CompanionStore.open(vault.app as never, pdf as never, two)).toBe(store)
		await store.ready
		await store.close(one)
		expect(store.add(stroke('s1', 1))).toBe(true)
		await store.close(two)
		// Written on the way out, then closed: a new open reads it afresh.
		expect(vault.text('Paper.pdf.annotations.md')).toContain('"id":"s1"')
		const three = source('abc')
		const reopened = CompanionStore.open(vault.app as never, pdf as never, three)
		expect(reopened).not.toBe(store)
		await reopened.ready
		expect(reopened.companion.annotations.map((a) => a.id)).toEqual(['s1'])
		await reopened.close(three)
	})

	test('the note deleted elsewhere takes its annotations with it; a new change makes it again', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.add(stroke('s1', 1))
		await store.flush()
		vault.remove('Paper.pdf.annotations.md')
		expect(store.exists).toBe(false)
		expect(store.companion.annotations).toEqual([])
		store.add(stroke('s2', 1))
		await store.flush()
		expect(readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion.annotations.map((a) => a.id)).toEqual(['s2'])
		await store.close(from)
	})
})
