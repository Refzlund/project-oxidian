import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { LiveText, type LiveTextView } from '@oxidian/sync-client'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { readCompanionNote, writeCompanionNote, emptyCompanion } from '../core/companion'
import type { Annotation } from '../core/types'
import { fakeVault } from '../testing/fake-vault'
import { twoDevices, type DeviceNote } from '../testing/two-devices'
import type { CompanionSource, CompanionStore as Store } from './companion-store.svelte'
import type { LiveLink } from '../../../shared/live-view'

/*
	A PDF's companion note bound live on two devices: each device's store behind `LiveText`, as `PdfView` binds it
	(`liveFile`/`liveText`/`liveIncoming`/`liveSent`), over a network that takes 40 ms each way. A finished annotation
	reaches the other device's store in about one trip, not after the 1.5 s save and a file sync.
*/

const source: CompanionSource = { say: () => {}, fingerprint: async () => ({ sha256: 'abc', size: 100 }), pageCount: () => 2, texts: () => null }

const stroke = (id: string, page: number, x = 100): Annotation => ({ id, type: 'stroke', page, map: 0, x, y: 520, w: 10, h: 10, points: [[0, 0, 0.5]] }) as Annotation

const notePath = 'Paper.pdf.annotations.md'
const delayMs = 40

let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

/** One device: its vault (with the note as both devices have it), its store, and the store bound through `LiveText`. */
async function device(text: string, side: DeviceNote) {
	const vault = fakeVault()
	const pdf = vault.pdf('Paper.pdf')
	vault.put(notePath, text)
	const store = CompanionStore.open(vault.app as never, pdf as never, source)
	await store.ready
	let live: LiveText | null = null
	const link: LiveLink = { changed: () => live?.changed(), awareness: side.awareness, readOnly: side.note.level === 'read' }
	store.attachLive(link)
	const view: LiveTextView = { text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t) }
	live = new LiveText(side.note, view)
	return { vault, store, live, link }
}

/** Two devices with the same companion note, bound live. */
async function pair(level: ['edit' | 'read', 'edit' | 'read'] = ['edit', 'edit']) {
	const text = writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', size: 100, pages: 2 }, annotations: [stroke('s0', 1)] }, 'Paper.pdf')
	const net = twoDevices(text, delayMs, level)
	const a = await device(text, net.a)
	const b = await device(text, net.b)
	return { net, a, b }
}

const ids = (store: Store) => store.companion.annotations.map((a) => a.id)

/** Waits (polling each ms) until `ready` holds; how long that took. */
async function timeUntil(ready: () => boolean, limit = 3000): Promise<number> {
	const start = performance.now()
	while (!ready()) {
		if (performance.now() - start > limit) throw new Error('never happened')
		await Bun.sleep(1)
	}
	return performance.now() - start
}

describe('a PDF companion note bound live', () => {
	test('only a companion in one note, whole here, is bound', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const store = CompanionStore.open(vault.app as never, pdf as never, source)
		await store.ready
		const told: (string | null)[] = []
		store.onLiveFile(() => told.push(store.liveFile()))
		// No note yet: nothing to bind; the first annotation makes it, and the panes are told.
		expect(store.liveFile()).toBe(null)
		store.add(stroke('s1', 1))
		await store.flush()
		expect(store.liveFile()).toBe(notePath)
		expect(told).toEqual([notePath])
		await store.close(source)
	})

	test('a finished annotation reaches the other device within about one network trip, and both files follow', async () => {
		const { net, a, b } = await pair()
		a.store.add(stroke('s1', 2))
		const took = await timeUntil(() => ids(b.store).includes('s1'))
		// One trip is 40 ms; the 1.5 s save and a file sync were what it took before.
		expect(took).toBeLessThan(200)
		await net.quiet()
		await a.store.flush()
		await b.store.flush()
		const onA = a.vault.text(notePath)!
		const onB = b.vault.text(notePath)!
		expect(onB).toBe(onA)
		expect(readCompanionNote(onB).companion.annotations.map((x) => x.id)).toEqual(['s0', 's1'])
		expect(net.a.doc.getText('content').toString()).toBe(onA)
		await a.store.close(source)
		await b.store.close(source)
	})

	test('a change arriving while a save waits on the file is kept, never written over or taken for a deletion', async () => {
		const { net, a, b } = await pair()
		// B's save of its own change waits on the file (a slow disk, a sync client's lock) while A's change arrives.
		b.vault.beforeNextWrite(async () => {
			a.store.add(stroke('fromA', 2))
			await timeUntil(() => ids(b.store).includes('fromA'))
		})
		b.store.add(stroke('fromB', 1))
		await timeUntil(() => ids(a.store).includes('fromB'))
		await net.quiet()
		await a.store.flush()
		await b.store.flush()
		await net.quiet()
		for (const side of [a, b]) {
			expect(ids(side.store).sort()).toEqual(['fromA', 'fromB', 's0'])
			expect(readCompanionNote(side.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(['fromA', 'fromB', 's0'])
		}
		expect(net.a.doc.getText('content').toString()).toBe(net.b.doc.getText('content').toString())
		await a.store.close(source)
		await b.store.close(source)
	})

	test('a comment written while another device’s change arrives, after it hit the disk, is kept on both (QA4)', async () => {
		const { net, a, b } = await pair()
		const comment = '\n> [!note] B: a comment\n'
		// B's comment is on disk; before B's write hears it's done, A's annotation arrives (live, and the file follows).
		b.vault.afterNextProcess(async () => {
			a.store.add(stroke('fromA', 2))
			await timeUntil(() => ids(b.store).includes('fromA'))
		})
		await b.store.writeComments((text) => [{ from: text.length, to: text.length, insert: comment }])
		await net.quiet()
		await a.store.flush()
		await b.store.flush()
		await net.quiet()
		for (const side of [a, b]) {
			const onDisk = side.vault.text(notePath)!
			expect(onDisk.includes('B: a comment')).toBe(true)
			expect(onDisk.split('B: a comment').length).toBe(2)
			expect(readCompanionNote(onDisk).companion.annotations.map((x) => x.id).sort()).toEqual(['fromA', 's0'])
			expect(side.store.noteText).toBe(onDisk)
		}
		expect(net.a.doc.getText('content').toString()).toBe(b.vault.text(notePath)!)
		await a.store.close(source)
		await b.store.close(source)
	})

	test('two people changing different annotations at the same moment both keep their change', async () => {
		const { net, a, b } = await pair()
		a.store.add(stroke('fromA', 1))
		b.store.update('s0', { x: 300 } as Partial<Annotation>)
		await net.quiet()
		await a.store.flush()
		await b.store.flush()
		await net.quiet()
		for (const side of [a, b]) {
			expect(ids(side.store).sort()).toEqual(['fromA', 's0'])
			expect(side.store.companion.annotations.find((x) => x.id === 's0')!.x).toBe(300)
		}
		expect(a.vault.text(notePath)).toBe(b.vault.text(notePath))
		await a.store.close(source)
		await b.store.close(source)
	})

	test('someone who may only read sees the others’ annotations live, and their own commit path does nothing', async () => {
		const { net, a, b } = await pair(['edit', 'read'])
		expect(b.store.reader).toBe(true)
		expect(b.store.readOnly).toBe(true)
		const docBefore = net.b.doc.getText('content').toString()
		// Refused here, and nothing reaches the live document or the file.
		expect(b.store.add(stroke('reader', 1))).toBe(false)
		expect(b.store.update('s0', { x: 999 } as Partial<Annotation>)).toBe(false)
		await expect(b.store.saveChange((c) => c)).rejects.toThrow('only read')
		await net.quiet()
		expect(net.a.doc.getText('content').toString()).toBe(docBefore)
		expect(b.vault.writes.filter((p) => p === notePath)).toEqual([])
		// What the writer commits still reaches the reader, and the reader's file follows the document.
		a.store.add(stroke('s1', 1))
		await timeUntil(() => ids(b.store).includes('s1'))
		await net.quiet()
		await b.store.flush()
		expect(b.vault.text(notePath)).toBe(net.b.doc.getText('content').toString())
		await a.store.close(source)
		await b.store.close(source)
	})

	test('someone a pane says may only read (the PDF’s own presence, the note not bound) can change nothing', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put(notePath, writeCompanionNote(null, { ...emptyCompanion(), annotations: [stroke('s0', 1)] }, 'Paper.pdf'))
		const store = CompanionStore.open(vault.app as never, pdf as never, source)
		await store.ready
		const pane = {}
		store.setReader(pane, true)
		expect(store.reader).toBe(true)
		// Every way in refuses: the editor's, the highlight pop-up's and the sidebar's (`change`, `add`), a comment's pin.
		expect(store.add(stroke('s1', 1))).toBe(false)
		expect(store.change((c) => ({ ...c, annotations: [] }))).toBe(false)
		await expect(store.saveChange((c) => c)).rejects.toThrow('only read')
		await expect(store.writeComments(() => [])).rejects.toThrow('only read')
		await store.flush()
		expect(vault.writes).toEqual([])
		store.setReader(pane, false)
		expect(store.add(stroke('s1', 1))).toBe(true)
		await store.close(source)
	})

	test('a late save of an older text coming back from disk is not taken for an edit', async () => {
		const { net, a, b } = await pair()
		const older = b.vault.text(notePath)!
		a.store.add(stroke('s1', 1))
		await timeUntil(() => ids(b.store).includes('s1'))
		await net.quiet()
		// (Another pane's save of the note, older than what arrived live since, lands on disk.)
		b.vault.put(notePath, older)
		await Bun.sleep(20)
		await b.store.flush()
		await net.quiet()
		expect(ids(b.store)).toEqual(['s0', 's1'])
		expect(ids(a.store)).toEqual(['s0', 's1'])
		await a.store.close(source)
		await b.store.close(source)
	})

	test('an edit made on disk by another app while bound is merged and sent to the others', async () => {
		const { net, a, b } = await pair()
		const current = b.vault.text(notePath)!
		const companion = readCompanionNote(current).companion
		b.vault.put(notePath, writeCompanionNote(current, { ...companion, annotations: [...companion.annotations, stroke('byHand', 2)] }, 'Paper.pdf'))
		await timeUntil(() => ids(a.store).includes('byHand'))
		await net.quiet()
		expect(ids(b.store)).toEqual(['s0', 'byHand'])
		await a.store.close(source)
		await b.store.close(source)
	})

	test('a companion split into parts while bound stays bound, the trimmed main note in the live document; let go later, nothing doubled', async () => {
		// 700 strokes over 140 pages: past 1 MB as one note, so the next save splits it.
		const inked = (id: string, page: number): Annotation => ({ ...stroke(id, page), points: Array.from({ length: 120 }, (_, i) => [i * 1.37, (i * 7) % 23, 0.5 + (i % 5) / 10]) }) as Annotation
		const text = writeCompanionNote(null, { ...emptyCompanion(), annotations: Array.from({ length: 700 }, (_, i) => inked(`s${i}`, 1 + (i % 140))) }, 'Paper.pdf')
		const net = twoDevices(text, delayMs)
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put(notePath, text)
		const store = CompanionStore.open(vault.app as never, pdf as never, { ...source, fingerprint: async () => null, pageCount: () => 140 })
		await store.ready
		let live: LiveText | null = null
		const link: LiveLink = { changed: () => live?.changed(), awareness: net.a.awareness, readOnly: false }
		store.attachLive(link)
		live = new LiveText(net.a.note, { text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t), valid: () => store.liveFile() === notePath })
		// As sync lets go when the note can't be bound any more (`ViewBindings.unbind`, synchronously in its refresh):
		// the last send, if the view still shows the note, then the document written over the file (`close`, docWins).
		const letGo = () => {
			live!.sync()
			store.attachLive(null, link)
			vault.put(notePath, net.a.doc.getText('content').toString())
		}
		let unbound = false
		store.onLiveFile(() => {
			if (store.liveFile() !== null || unbound) return
			unbound = true
			letGo()
		})
		store.add(inked('new', 70))
		await store.flush()
		await Bun.sleep(20)
		expect(vault.paths()).toContain('Paper.pdf.annotations 51-100.md')
		expect(unbound).toBe(false)
		expect(store.liveFile()).toBe(notePath)
		// The live document has the trimmed main note, as written.
		expect(net.a.doc.getText('content').toString()).toBe(vault.text(notePath)!)
		// The pane closes later: let go then, and the files are as they should be.
		letGo()
		await Bun.sleep(20)
		await store.flush()
		const onDisk = (path: string) => readCompanionNote(vault.text(path)!).companion.annotations
		const main = onDisk(notePath)
		const parts = [...onDisk('Paper.pdf.annotations 51-100.md'), ...onDisk('Paper.pdf.annotations 101-150.md')]
		expect(main.every((a) => a.page <= 50)).toBe(true)
		expect(main.filter((a) => parts.some((b) => b.id === a.id))).toEqual([])
		expect(main.length + parts.length).toBe(701)
		expect(store.companion.annotations).toHaveLength(701)
		await store.close(source)
	})
})
