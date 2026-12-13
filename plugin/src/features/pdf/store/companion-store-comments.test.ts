import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { serializeLine, type CommentLine } from '@oxidian/comments/lines'
import { appendLines, applyEdits, readLines } from '@oxidian/comments/section'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import type { CompanionSource, CompanionStore as Store } from './companion-store.svelte'

/*
	The companion store's comment writes (`writeComments`) against a vault in memory: what each save carries, and
	replies from two devices meeting in one note.
*/

class FakeFile {
	stat = { size: 100, mtime: 1, ctime: 1 }
	constructor(public path: string) {}
	get name() {
		return this.path.split('/').pop()!
	}
}

type Handler = (...args: unknown[]) => void

/** A vault in memory: Obsidian's events, `read`, `create` and `process`, and what each write left on disk. */
function fakeVault() {
	const texts = new Map<string, string>()
	const files = new Map<string, FakeFile>()
	const handlers = new Map<string, Set<Handler>>()
	/** The note's text after each write this device made, in order. */
	const saves: string[] = []
	let clock = 1
	const stamp = (file: FakeFile) => void (file.stat = { ...file.stat, mtime: ++clock })
	const emit = (name: string, ...args: unknown[]) => handlers.get(name)?.forEach((h) => h(...args))
	const vault = {
		on: (name: string, handler: Handler) => {
			if (!handlers.has(name)) handlers.set(name, new Set())
			handlers.get(name)!.add(handler)
			return { name, handler }
		},
		offref: (ref: { name: string; handler: Handler }) => handlers.get(ref.name)?.delete(ref.handler),
		getFileByPath: (path: string) => files.get(path) ?? null,
		getFiles: () => [...files.values()],
		read: async (file: FakeFile) => texts.get(file.path) ?? '',
		create: async (path: string, text: string) => {
			const file = new FakeFile(path)
			stamp(file)
			files.set(path, file)
			texts.set(path, text)
			saves.push(text)
			emit('create', file)
			return file
		},
		process: async (file: FakeFile, edit: (text: string) => string) => {
			const text = edit(texts.get(file.path) ?? '')
			texts.set(file.path, text)
			stamp(file)
			saves.push(text)
			emit('modify', file)
			return text
		}
	}
	return {
		app: { vault, metadataCache: { fileToLinktext: (file: FakeFile) => file.name } },
		pdf: (path: string) => {
			const file = new FakeFile(path)
			files.set(path, file)
			return file
		},
		/** Another device's write arriving (sync), heard at once. */
		put: (path: string, text: string) => {
			const existed = files.has(path)
			const file = files.get(path) ?? new FakeFile(path)
			files.set(path, file)
			texts.set(path, text)
			stamp(file)
			emit(existed ? 'modify' : 'create', file)
		},
		/** Another device's write landed, its event not heard yet. */
		quiet: (path: string, text: string) => void texts.set(path, text),
		text: (path: string) => texts.get(path) ?? null,
		saves
	}
}

const source = (sha256: string | null): CompanionSource => ({ say: () => {}, fingerprint: async () => (sha256 ? { sha256, size: 100 } : null), pageCount: () => 2, texts: () => null })
const stroke = (id: string, page = 1): Annotation => ({ id, type: 'stroke', page, map: 0, x: 630, y: 520, w: 10, h: 10, points: [[0, 0, 0.5]] }) as Annotation
const at = '2026-12-13T10:00:00.000Z'
const threadLine = (id: string): CommentLine => ({ id, type: 'thread', by: 'arthur', name: 'Arthur', at })
const message = (id: string, thread: string, by: string, text: string): CommentLine => ({ id, type: 'message', thread, by, name: by, at, text })
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const note = 'Paper.pdf.annotations.md'

/** A note with one stroke and one thread in its comments section, and its store open. */
async function opened() {
	const vault = fakeVault()
	const pdf = vault.pdf('Paper.pdf')
	const start: Companion = { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations: [stroke('s1')], unplaced: [], broken: [] }
	const text = writeCompanionNote(null, start, 'Paper.pdf')
	vault.put(note, applyEdits(text, [appendLines(text, [threadLine('k3a9x2m1'), message('m0000001', 'k3a9x2m1', 'arthur', 'First')])]))
	const from = source('abc')
	const store = CompanionStore.open(vault.app as never, pdf as never, from)
	await store.ready
	vault.saves.length = 0
	return { vault, store, from }
}

let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

describe("the companion store's comment writes", () => {
	test('unsaved annotations are saved first, on their own; the reply is a second save changing only the section', async () => {
		const { vault, store, from } = await opened()
		store.add(stroke('mine', 2))
		const reply = message('m0000002', 'k3a9x2m1', 'arthur', 'A reply')
		await store.writeComments((text) => [appendLines(text, [reply])])

		expect(vault.saves).toHaveLength(2)
		const [blockSave, replySave] = vault.saves
		expect(readCompanionNote(blockSave).companion.annotations.map((a) => a.id)).toEqual(['s1', 'mine'])
		expect(blockSave).not.toContain('m0000002')
		// The second save is the first with the reply's line put in, and nothing else.
		expect(replySave.replace(`${serializeLine(reply)}\n`, '')).toBe(blockSave)
		expect(store.noteText).toBe(replySave)
		await store.close(from)
	})

	test("a reply from another device and one from here are both kept, heard first or not", async () => {
		const { vault, store, from } = await opened()
		const heard: string[] = []
		store.onNoteText(() => heard.push(store.noteText))
		const theirs = message('m000000b', 'k3a9x2m1', 'dev', 'From the phone')
		// Their reply arrives (sync) and is heard: only the section changed, so the annotations don't.
		const disk = vault.text(note)!
		vault.put(note, applyEdits(disk, [appendLines(disk, [theirs])]))
		await settle()
		expect(heard).toHaveLength(1)
		expect(readLines(store.noteText).map((line) => line.id)).toContain('m000000b')

		await store.writeComments((text) => [appendLines(text, [message('m000000a', 'k3a9x2m1', 'arthur', 'From here')])])
		// Another reply lands while this device writes, before its event: written over, never lost.
		const now = vault.text(note)!
		vault.quiet(note, applyEdits(now, [appendLines(now, [message('m000000c', 'k3a9x2m1', 'dev', 'Late')])]))
		await store.writeComments((text) => [appendLines(text, [message('m000000d', 'k3a9x2m1', 'arthur', 'Again')])])
		await settle()
		const ids = readLines(vault.text(note)!).map((line) => line.id)
		expect(ids).toEqual(['k3a9x2m1', 'm0000001', 'm000000b', 'm000000a', 'm000000c', 'm000000d'])
		expect(readLines(store.noteText).map((line) => line.id)).toEqual(ids)
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1'])
		await store.close(from)
	})

	test("ink another device added, its event not heard yet when the reply is written, still reaches the annotations", async () => {
		const { vault, store, from } = await opened()
		const now = vault.text(note)!
		const theirs = { ...readCompanionNote(now).companion }
		vault.quiet(note, writeCompanionNote(now, { ...theirs, annotations: [...theirs.annotations, stroke('theirs', 2)] }, 'Paper.pdf'))
		await store.writeComments((text) => [appendLines(text, [message('m000000e', 'k3a9x2m1', 'arthur', 'Reply')])])
		await settle()
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1', 'theirs'])
		store.add(stroke('mine', 1))
		await store.flush()
		expect(readCompanionNote(vault.text(note)!).companion.annotations.map((a) => a.id).sort()).toEqual(['mine', 's1', 'theirs'])
		expect(readLines(vault.text(note)!).map((line) => line.id)).toContain('m000000e')
		await store.close(from)
	})

	test("a new thread's pin goes into the block first, then its lines", async () => {
		const { vault, store, from } = await opened()
		const pin = { id: 'p1', type: 'comment', page: 1, map: 0, x: 10, y: 20, w: 0, h: 0, thread: 'newthrd1' } as Annotation
		await store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])], (c) => ({ ...c, annotations: [...c.annotations, pin] }), 'host')
		expect(vault.saves).toHaveLength(2)
		expect(readCompanionNote(vault.saves[0]).companion.annotations.map((a) => a.id)).toEqual(['s1', 'p1'])
		expect(vault.saves[0]).not.toContain('"id":"newthrd1","type":"thread"')
		expect(readLines(vault.saves[1]).map((line) => line.id)).toContain('newthrd1')
		await store.close(from)
	})

	test('refused while the annotations are read-only (the note waits for its PDF): nothing is written', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const start: Companion = { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations: [stroke('s1')], unplaced: [], broken: [] }
		vault.put(note, writeCompanionNote(null, start, 'Paper.pdf'))
		const from = source(null)
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.readOnly).toBe(true)
		const before = vault.text(note)
		await expect(store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])).rejects.toThrow(/can’t be changed/)
		expect(vault.text(note)).toBe(before)
		await store.close(from)
	})
})
