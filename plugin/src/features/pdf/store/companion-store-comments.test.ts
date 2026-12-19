import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { frontmatterBlock } from '@oxidian/metadata'
import { PdfCommentHost } from '../../comments/hosts/pdf-host'
import { displayMatrix } from '../core/coords'
import { setOnDemandFiles } from './on-demand'
import { serializeLine, type CommentLine } from '@oxidian/comments/lines'
import { appendLines, applyEdits, readLines, removeLines } from '@oxidian/comments/section'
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
	/** Writes (`process`) still to fail, as a note locked by a sync client or a virus scanner makes them. */
	const locked = { writes: 0, after: 0 }
	/** Writes whose change event isn't heard (yet): the store must tell its listeners by itself. */
	const silent = { on: false }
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
			if (!silent.on) emit('create', file)
			return file
		},
		process: async (file: FakeFile, edit: (text: string) => string) => {
			if (locked.after > 0) locked.after--
			else if (locked.writes > 0 && locked.writes--) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
			const text = edit(texts.get(file.path) ?? '')
			texts.set(file.path, text)
			stamp(file)
			saves.push(text)
			if (!silent.on) emit('modify', file)
			return text
		}
	}
	return {
		app: { vault, metadataCache: { fileToLinktext: (file: FakeFile) => file.name }, loadLocalStorage: () => null, saveLocalStorage: () => {} },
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
		/** Another device (or the person) deletes a file. */
		remove: (path: string) => {
			const file = files.get(path)
			files.delete(path)
			texts.delete(path)
			emit('delete', file)
		},
		/** Another device's write landed, its event not heard yet. */
		quiet: (path: string, text: string) => void texts.set(path, text),
		text: (path: string) => texts.get(path) ?? null,
		saves,
		locked,
		silent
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

	test("a new thread through the PDF host: its lines first, then its pin; a pin not saved is taken back", async () => {
		const { vault, store, from } = await opened()
		const pdf = { store, arrangement: { slots: [{ page: { x: 0, y: 0, w: 600, h: 800 }, extent: { x: 0, y: 0, w: 600, h: 800 } }], matrices: [displayMatrix({ mediaBox: [0, 0, 600, 800], cropBox: [0, 0, 600, 800], rotate: 0 })] } }
		let n = 0
		const host = new PdfCommentHost({ ui: () => null, owner: () => ({}), pdf: () => pdf, embed: false, goTo: () => {}, session: () => ({ commentTarget: null, hostSteps: 0 }), side: () => 'right', bare: () => false, typing: () => false, confirm: async () => true, notify: () => {}, makeId: () => `pin${++n}` })
		const draft = { at: { x: 0, y: 0 }, spot: { page: 1, x: 10, y: 20 } }
		const write = (thread: string) => host.write({ section: (text) => [appendLines(text, [threadLine(thread)])], anchor: { kind: 'add', thread, draft }, undoable: true })

		await write('newthrd1')
		expect(vault.saves).toHaveLength(2)
		expect(readLines(vault.saves[0]).map((line) => line.id)).toContain('newthrd1')
		expect(vault.saves[0]).not.toContain('"thread":"newthrd1"')
		expect(readCompanionNote(vault.saves[1]).companion.annotations.map((a) => a.id)).toEqual(['s1', 'pin1'])

		// The pin's save is locked (the write after the lines'): rejected, the pin taken back, never saved later by
		// the store's retry.
		Object.assign(vault.locked, { after: 1, writes: 1 })
		// (The thread is saved: the write succeeds, its pin couldn't be placed, and the thread is detached.)
		await write('newthrd2')
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1', 'pin1'])
		await store.flush()
		const disk = vault.text(note)!
		expect(readCompanionNote(disk).companion.annotations.map((a) => a.id)).toEqual(['s1', 'pin1'])
		expect(readLines(disk).map((line) => line.id)).toContain('newthrd2')
		await store.close(from)
	})

	test("pinned shapes pasted from a drawing, the note locked: never a pin on disk without its thread's lines", async () => {
		const arrangement = { slots: [{ page: { x: 0, y: 0, w: 600, h: 800 }, extent: { x: 0, y: 0, w: 600, h: 800 } }], matrices: [displayMatrix({ mediaBox: [0, 0, 600, 800], cropBox: [0, 0, 600, 800], rotate: 0 })] }
		const lines = [threadLine('oldthrd1'), message('oldmsg01', 'oldthrd1', 'arthur', 'On the box')].map(serializeLine)
		/**
		 * Pastes one pinned shape (the shape is the editor's change; its pin is handed over) with `lock` on the note:
		 * its writes are the shape's save, the lines', then the pin's.
		 */
		async function paste(lock: { after: number; writes: number }) {
			const { vault, store, from } = await opened()
			const notices: string[] = []
			const pdf = { store, arrangement }
			const host = new PdfCommentHost({ ui: () => null, owner: () => ({}), pdf: () => pdf, embed: false, goTo: () => {}, session: () => ({ commentTarget: null, hostSteps: 0 }), side: () => 'right', bare: () => false, typing: () => false, confirm: async () => true, notify: (m) => void notices.push(m) })
			store.add({ id: 'r9', type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 100, h: 50 } as Annotation, 'editor')
			Object.assign(vault.locked, lock)
			const pin = { id: 'pz', type: 'comment', x: 150, y: 675, w: 0, h: 0, thread: 'newthrd1', on: { id: 'r9', fx: 0.5, fy: 0.5 }, page: 1, map: 0 } as never
			host.copied({ threads: new Map([['oldthrd1', 'newthrd1']]), kept: new Set(), lines, pins: [pin] })
			await settle()
			await settle()
			// (The store's own retry: whatever it kept unsaved goes out now.)
			await store.flush()
			const disk = vault.text(note)!
			await store.close(from)
			const threads = new Set(readLines(disk).filter((line) => line.type === 'thread').map((line) => line.id))
			const pins = readCompanionNote(disk).companion.annotations.filter((a) => a.type === 'comment') as { thread: string }[]
			return { pins, threads, notices }
		}

		const plain = await paste({ after: 0, writes: 0 })
		expect(plain.pins.map((p) => p.thread)).toEqual(['newthrd1'])
		expect(plain.threads.has('newthrd1')).toBe(true)
		// The shape's save (the flush before the lines) is locked: neither lines nor pin.
		const first = await paste({ after: 0, writes: 1 })
		expect(first.pins).toEqual([])
		// The shape is saved, the lines' write is locked: no pin.
		const lines2 = await paste({ after: 1, writes: 1 })
		expect(lines2.pins).toEqual([])
		expect(lines2.threads.has('newthrd1')).toBe(false)
		// The lines are written, the pin's save is locked: the thread, detached, and no pin.
		const second = await paste({ after: 2, writes: 1 })
		expect(second.pins).toEqual([])
		expect(second.threads.has('newthrd1')).toBe(true)
		expect(second.notices.at(-1)).toMatch(/copied, but their pins couldn’t be placed/)
	})

	test("the text is told by the store itself, whatever the vault's events: load, its own saves, a note made, a merge, a note gone", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		vault.silent.on = true
		// A first note made by a block save, then by a comment, each told.
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		let told = 0
		store.onNoteText(() => told++)
		await store.ready
		store.add(stroke('s1'))
		await store.flush()
		expect([told, store.noteText]).toEqual([1, vault.text(note)!])
		await store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])
		expect([told, store.noteText]).toEqual([2, vault.text(note)!])
		store.add(stroke('s2'))
		await store.flush()
		expect([told, store.noteText]).toEqual([3, vault.text(note)!])
		// Changed on disk with no event, met by the next save: merged, and told.
		const now = vault.text(note)!
		vault.quiet(note, applyEdits(now, [appendLines(now, [message('m000000h', 'newthrd1', 'dev', 'Quiet')])]))
		store.add(stroke('s3'))
		await store.flush()
		expect(told).toBeGreaterThanOrEqual(4)
		expect(readLines(store.noteText).map((line) => line.id)).toContain('m000000h')
		await store.close(from)

		// Read when opened: told to a listener there before it was ready.
		const reopened = CompanionStore.open(vault.app as never, pdf as never, from)
		let heard = 0
		reopened.onNoteText(() => heard++)
		await reopened.ready
		expect([heard, reopened.noteText]).toEqual([1, vault.text(note)!])
		// Deleted: told, with nothing left.
		vault.silent.on = false
		vault.remove(note)
		await settle()
		expect([heard, reopened.noteText]).toEqual([2, ''])
		await reopened.close(from)
	})

	test("a first comment's note is made with the PDF there only: a PDF deleted meanwhile gets none", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		vault.remove('Paper.pdf')
		await expect(store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])).rejects.toThrow(/no longer in the vault/)
		expect(vault.text(note)).toBeNull()
		await store.close(from)
	})

	test("a PDF with no note yet: the note a first comment makes takes this device's look and room", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from: CompanionSource = { ...source('abc'), deviceChoices: () => ({ room: 1, look: 'theme' }) }
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		await store.writeComments((text) => [appendLines(text, [threadLine('newthrd2')])])
		expect(readCompanionNote(vault.text(note)!).companion.header).toMatchObject({ look: 'theme', roomToWrite: 1 })
		await store.close(from)
	})

	test("a PDF with no note yet: the first comment makes the note, its block empty, the thread in its section", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.exists).toBe(false)
		let told = 0
		store.onNoteText(() => told++)
		// (Told by the store itself: the note's create event isn't heard here.)
		vault.silent.on = true
		await store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])
		vault.silent.on = false
		expect(told).toBe(1)
		expect(store.exists).toBe(true)
		const text = vault.text(note)!
		expect(readLines(text).map((line) => line.id)).toEqual(['newthrd1'])
		expect(readCompanionNote(text).companion.annotations).toEqual([])
		expect(store.noteText).toBe(text)
		// Then its pin, into the note now there.
		await store.saveChange((c) => ({ ...c, annotations: [{ id: 'p1', type: 'comment', page: 1, map: 0, x: 1, y: 2, w: 0, h: 0, thread: 'newthrd1' } as Annotation] }))
		expect(readCompanionNote(vault.text(note)!).companion.annotations.map((a) => a.id)).toEqual(['p1'])
		expect(readLines(vault.text(note)!).map((line) => line.id)).toEqual(['newthrd1'])
		await store.close(from)
	})

	test('the text is told once per change: a reply here, a reply from elsewhere, a save of the block', async () => {
		const { vault, store, from } = await opened()
		let told = 0
		store.onNoteText(() => told++)
		// (Told by the write itself, not only when its change event comes back.)
		vault.silent.on = true
		await store.writeComments((text) => [appendLines(text, [message('m000000f', 'k3a9x2m1', 'arthur', 'Here')])])
		expect(told).toBe(1)
		vault.silent.on = false
		const disk = vault.text(note)!
		vault.put(note, applyEdits(disk, [appendLines(disk, [message('m000000g', 'k3a9x2m1', 'dev', 'There')])]))
		await settle()
		expect(told).toBe(2)
		store.add(stroke('s2', 2))
		await store.flush()
		await settle()
		expect(told).toBe(3)
		expect(store.noteText).toBe(vault.text(note)!)
		await store.close(from)
	})

	test("a pin brought back with its target, its thread deleted on another device before the save: no pin on disk", async () => {
		const { vault, store, from } = await opened()
		const arrangement = { slots: [{ page: { x: 0, y: 0, w: 600, h: 800 }, extent: { x: 0, y: 0, w: 600, h: 800 } }], matrices: [displayMatrix({ mediaBox: [0, 0, 600, 800], cropBox: [0, 0, 600, 800], rotate: 0 })] }
		const pdf = { store, arrangement }
		const host = new PdfCommentHost({ ui: () => null, owner: () => ({}), pdf: () => pdf, embed: false, goTo: () => {}, session: () => ({ commentTarget: null, hostSteps: 0 }), side: () => 'right', bare: () => false, typing: () => false, confirm: async () => true, notify: () => {} })
		host.pdfChanged()
		const shape = { id: 'r1', type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 100, h: 50 } as Annotation
		const pin = { id: 'p1', type: 'comment', page: 1, map: 0, x: 150, y: 125, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r1', fx: 0.5, fy: 0.5 } } as Annotation
		store.change((c) => ({ ...c, annotations: [...c.annotations, shape, pin] }), 'editor')
		await store.flush()
		// The shape is deleted: its pin goes with it, and that is saved.
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.id !== 'r1') }), 'editor')
		await settle()
		await store.flush()
		expect(readCompanionNote(vault.text(note)!).companion.annotations.map((a) => a.id)).toEqual(['s1'])
		// Ctrl+Z brings the shape back, and the host its pin (unsaved yet)…
		store.change((c) => ({ ...c, annotations: [...c.annotations, shape] }), 'editor')
		await settle()
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1', 'r1', 'p1'])
		// …and before the save, the phone deletes the detached thread.
		const disk = vault.text(note)!
		vault.put(note, applyEdits(disk, removeLines(disk, ['k3a9x2m1', 'm0000001'])))
		await settle()
		await store.flush()
		const saved = readCompanionNote(vault.text(note)!).companion.annotations
		expect(saved.map((a) => a.id)).toEqual(['s1', 'r1'])
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1', 'r1'])
		await store.close(from)
	})

	test("a note made by a save never holds a pin: it has no comments section yet", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.change((c) => ({ ...c, annotations: [stroke('s1'), { id: 'p1', type: 'comment', page: 1, map: 0, x: 1, y: 2, w: 0, h: 0, thread: 'newthrd1' } as Annotation] }))
		await store.flush()
		expect(readCompanionNote(vault.text(note)!).companion.annotations.map((a) => a.id)).toEqual(['s1'])
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1'])
		await store.close(from)
	})

	test('a closed store writes no comment', async () => {
		const { vault, store, from } = await opened()
		await store.close(from)
		const before = vault.text(note)
		await expect(store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])).rejects.toThrow(/no longer open/)
		expect(vault.text(note)).toBe(before)
	})

	describe("while the note is only sync's placeholder", () => {
		afterEach(() => setOnDemandFiles(() => null))
		const onDemand = (held: Set<string>) =>
			setOnDemandFiles(() => ({ placeholderOf: (path: string) => (held.has(path) ? { size: 100 } : null), downloadNow: async () => false, markUsed: async () => {}, connected: false, events: { on: () => () => {} } }))

		test('a placeholder sync has recorded is never written into: refused, and waited for', async () => {
			const { vault, store, from } = await opened()
			onDemand(new Set([note]))
			const before = vault.text(note)
			await expect(store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])).rejects.toThrow(/isn’t on this device/)
			expect(vault.text(note)).toBe(before)
			expect(store.readOnly).toBe(true)
			await store.close(from)
		})

		test('a placeholder that can come down is downloaded first, then written into', async () => {
			const { vault, store, from } = await opened()
			const held = new Set([note])
			const whole = vault.text(note)!
			setOnDemandFiles(() => ({
				placeholderOf: (path: string) => (held.has(path) ? { size: 100 } : null),
				downloadNow: async (path: string) => (held.delete(path), vault.put(path, whole), true),
				markUsed: async () => {},
				connected: true,
				events: { on: () => () => {} }
			}))
			await store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])
			expect(held.size).toBe(0)
			expect(readLines(vault.text(note)!).map((line) => line.id)).toContain('newthrd1')
			await store.close(from)
		})

		test('one sync makes a placeholder between the download check and the write is never written into', async () => {
			const { vault, store, from } = await opened()
			// (Whole when the write asks whether to download it; a placeholder from the next question on.)
			let asked = 0
			setOnDemandFiles(() => ({ placeholderOf: (path: string) => (path === note && asked++ > 0 ? { size: 100 } : null), downloadNow: async () => false, markUsed: async () => {}, connected: true, events: { on: () => () => {} } }))
			const before = vault.text(note)
			await expect(store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])).rejects.toThrow(/isn’t on this device/)
			expect(vault.text(note)).toBe(before)
			await store.close(from)
		})

		test("one written before sync recorded it (the note cleared to its properties) is refused too: lostToPlaceholder", async () => {
			const { vault, store, from } = await opened()
			onDemand(new Set())
			const cleared = frontmatterBlock(vault.text(note)!)
			vault.quiet(note, cleared)
			await expect(store.writeComments((text) => [appendLines(text, [threadLine('newthrd1')])])).rejects.toThrow(/isn’t on this device/)
			expect(vault.text(note)).toBe(cleared)
			await settle()
			expect(store.readOnly).toBe(true)
			await store.close(from)
		})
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
