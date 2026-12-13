import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { App } from 'obsidian'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { newDrawingNote, writeDrawingNote } from '../../drawings/format'
import type { DrawingElement } from '../../drawings/model'
import type { SnippetStore as Store } from './store.svelte'

/*
	The snippet store against a vault in memory: Obsidian's `vault` events, `getMarkdownFiles`, `cachedRead`
	and `getAbstractFileByPath`, enough of them for the store.
*/

/** Obsidian's `TFile`: its path follows renames. */
class FakeFile {
	extension = 'md'
	constructor(public path: string) {}
}

type Handler = (...args: unknown[]) => void

/** A drawing note holding one rectangle. */
const drawing = () => writeDrawingNote(newDrawingNote(), { version: 1, elements: [{ id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10 } as DrawingElement] })

/** A vault in memory, changed as another device or the file explorer would. */
function fakeVault(initial: Record<string, string>) {
	const texts = new Map(Object.entries(initial))
	const files = new Map([...texts.keys()].map((path) => [path, new FakeFile(path)]))
	const handlers = new Map<string, Set<Handler>>()
	const emit = (name: string, ...args: unknown[]) => handlers.get(name)?.forEach((h) => h(...args))
	const vault = {
		on: (name: string, handler: Handler) => {
			if (!handlers.has(name)) handlers.set(name, new Set())
			handlers.get(name)!.add(handler)
			return { name, handler }
		},
		offref: (ref: { name: string; handler: Handler }) => handlers.get(ref.name)?.delete(ref.handler),
		getMarkdownFiles: () => [...files.values()].filter((f) => f.path.endsWith('.md')),
		getAbstractFileByPath: (path: string) => files.get(path) ?? null,
		cachedRead: async (file: FakeFile) => {
			const text = texts.get(file.path)
			if (text === undefined) throw new Error(`ENOENT: ${file.path}`)
			if (text === 'unreadable') throw new Error('EPERM')
			return text
		}
	}
	return {
		app: { vault } as unknown as App,
		listeners: () => [...handlers.values()].reduce((n, set) => n + set.size, 0),
		create(path: string, text: string) {
			const file = new FakeFile(path)
			texts.set(path, text)
			files.set(path, file)
			emit('create', file)
		},
		modify(path: string, text: string) {
			texts.set(path, text)
			emit('modify', files.get(path))
		},
		delete(path: string) {
			const file = files.get(path)
			texts.delete(path)
			files.delete(path)
			emit('delete', file)
		},
		rename(from: string, to: string) {
			const file = files.get(from)!
			files.delete(from)
			file.path = to
			files.set(to, file)
			texts.set(to, texts.get(from)!)
			texts.delete(from)
			emit('rename', file, from)
		}
	}
}

/** Until the store's reads of changed notes are done. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

let runes: CompiledRunes
let SnippetStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['store'])
	;({ SnippetStore } = await runes.load<{ SnippetStore: typeof Store }>('store'))
})

afterAll(() => runes.remove())

describe('SnippetStore', () => {
	test('lists the drawing notes in the folder that hold something, by name', async () => {
		const vault = fakeVault({
			'Snips/Stamp.md': drawing(),
			'Snips/Old/Initials.md': drawing(),
			'Snips/Plain note.md': '# Not a drawing',
			'Snips/Empty.md': newDrawingNote(),
			'Elsewhere/Signature.md': drawing()
		})
		const store = new SnippetStore(vault.app, () => 'Snips')
		await store.load()
		expect(store.loaded).toBe(true)
		expect(store.snippets.map((s) => s.path)).toEqual(['Snips/Old/Initials.md', 'Snips/Stamp.md'])
		expect(store.get('Snips/Stamp.md')?.kind).toBe('drawn')
	})

	test('follows notes made, changed, renamed and deleted in the folder', async () => {
		const vault = fakeVault({ 'Snips/Stamp.md': drawing() })
		const store = new SnippetStore(vault.app, () => 'Snips')
		await store.load()

		vault.create('Snips/Signature.md', newDrawingNote())
		await settle()
		expect(store.snippets.map((s) => s.name)).toEqual(['Stamp'])
		// Drawn in: now it holds something.
		vault.modify('Snips/Signature.md', drawing())
		await settle()
		expect(store.snippets.map((s) => s.name)).toEqual(['Signature', 'Stamp'])

		vault.rename('Snips/Stamp.md', 'Snips/Paid.md')
		await settle()
		expect(store.snippets.map((s) => s.name)).toEqual(['Paid', 'Signature'])
		vault.rename('Snips/Paid.md', 'Archive/Paid.md')
		await settle()
		expect(store.snippets.map((s) => s.name)).toEqual(['Signature'])

		vault.delete('Snips/Signature.md')
		await settle()
		expect(store.snippets).toEqual([])
	})

	test('ignores the vault’s events until its first read (Obsidian announces every file while it starts)', async () => {
		const vault = fakeVault({})
		const store = new SnippetStore(vault.app, () => 'Snips')
		vault.create('Snips/Signature.md', drawing())
		await settle()
		expect(store.snippets).toEqual([])
		await store.load()
		expect(store.snippets.map((s) => s.name)).toEqual(['Signature'])
	})

	test('a note made while the folder is being read is listed once the read is done', async () => {
		const vault = fakeVault({ 'Snips/Stamp.md': drawing() })
		const store = new SnippetStore(vault.app, () => 'Snips')
		const loading = store.load()
		vault.create('Snips/Signature.md', drawing())
		await loading
		await settle()
		expect(store.snippets.map((s) => s.name)).toEqual(['Signature', 'Stamp'])
	})

	test('reads the folder the setting names now', async () => {
		let folder = 'Snips'
		const vault = fakeVault({ 'Snips/Stamp.md': drawing(), 'Other/Signature.md': drawing() })
		const store = new SnippetStore(vault.app, () => folder)
		await store.load()
		folder = 'Other/'
		await store.load()
		expect(store.snippets.map((s) => s.path)).toEqual(['Other/Signature.md'])
	})

	test('a note that can’t be read leaves the others listed', async () => {
		const vault = fakeVault({ 'Snips/Stamp.md': drawing(), 'Snips/Locked.md': 'unreadable' })
		const store = new SnippetStore(vault.app, () => 'Snips')
		const logged = console.error
		console.error = () => {}
		try {
			await store.load()
		} finally {
			console.error = logged
		}
		expect(store.snippets.map((s) => s.name)).toEqual(['Stamp'])
	})

	test('dispose stops following the vault', async () => {
		const vault = fakeVault({})
		const store = new SnippetStore(vault.app, () => 'Snips')
		expect(vault.listeners()).toBe(4)
		store.dispose()
		expect(vault.listeners()).toBe(0)
	})
})
