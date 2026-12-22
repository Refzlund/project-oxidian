import { afterAll, beforeAll, expect, test } from 'bun:test'
import { LIMITS } from '@oxidian/protocol'
import { LiveText, MemoryFs, NoteMerges, type LiveNote } from '@oxidian/sync-client'
import { online, until, World, type TestDevice } from '../../../../../server/tests/harness'
import type { LiveLink } from '../../../shared/live-view'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { emptyCompanion, isCompanionPath, readCompanionNote, writeCompanionNote } from '../core/companion'
import { splitAbove } from '../core/companion-parts'
import { companionNoteMerge } from '../core/note-merge'
import type { Annotation } from '../core/types'
import type { CompanionStore as Store } from '../store/companion-store.svelte'
import { fakeVault, type FakeFile } from '../testing/fake-vault'

/*
	A companion note past 1 MB that splits while two people draw past page 50, through the REAL sync server:
	the main note live, the part as a file. Sync and the store share one disk on each device, as in Obsidian.
*/

const pdfPath = 'Papers/Paper.pdf'
const notePath = `${pdfPath}.annotations.md`
const source = { say: () => {}, fingerprint: async () => ({ sha256: 'abc', size: 100 }), pageCount: () => 100, texts: () => null }
const stroke = (id: string, page: number, points = 1): Annotation => ({ id, type: 'stroke', page, map: 0, x: 100, y: 520, w: 10, h: 10, points: Array.from({ length: points }, (_, k) => [k, k * 1.25, 0.5]) }) as Annotation

/** Sync's file system and the store's vault on one disk: what either writes to a note, the other sees. */
class Disk extends MemoryFs {
	readonly vault = fakeVault()
	device: TestDevice | null = null
	/** Sync is writing: what the vault then reports is sync's own write. */
	private syncing = false

	constructor() {
		super()
		const changed = (file: unknown) => {
			const { path } = file as FakeFile
			if (this.syncing || !path.endsWith('.md')) return
			const isNew = !this.files.has(path)
			this.put(path, this.vault.text(path)!)
			if (isNew) this.device!.engine.fileCreated(path, this.vault.text(path)!.length)
			else this.device!.engine.fileChanged(path)
		}
		this.vault.app.vault.on('create', changed)
		this.vault.app.vault.on('modify', changed)
	}

	override async writeText(path: string, text: string): Promise<void> {
		await super.writeText(path, text)
		this.toVault(path, text)
	}

	/** A note put on this disk as sync writes it. */
	seed(path: string, text: string): void {
		this.put(path, text)
		this.toVault(path, text)
	}

	private toVault(path: string, text: string): void {
		if (!path.endsWith('.md')) return
		this.syncing = true
		this.vault.put(path, text)
		this.syncing = false
	}
}

let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir + '/../store', ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

/** The PDF open on a device, its companion bound live for as long as it can be (`liveFile`), as the view does it. */
async function open(disk: Disk) {
	const pdf = disk.vault.pdf(pdfPath)
	const store = CompanionStore.open(disk.vault.app as never, pdf as never, source)
	await store.ready
	let live: LiveText | null = null
	let link: LiveLink | null = null
	let opening = false
	const timer = setInterval(async () => {
		if (live && !store.liveFile()) {
			live.sync()
			live.close()
			live = null
			store.attachLive(null, link)
			return
		}
		if (opening || live || !store.liveFile()) return
		opening = true
		const note = (await disk.device!.engine.openNote(store.liveFile()!)) as LiveNote | null
		opening = false
		if (!note) return
		link = { changed: () => live?.changed(), awareness: note.awareness, readOnly: false }
		store.attachLive(link)
		live = new LiveText(note, { text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t), valid: () => store.liveFile() === notePath })
	}, 20)
	return { store, bound: () => !!live, stop: () => clearInterval(timer) }
}

test('both draw past page 50 while the note, past 1 MB, splits on one device: every stroke is on both devices, on screen and on disk', async () => {
	const world = new World()
	world.liveBatchMs = LIMITS.liveBatchMs
	const merges = () => {
		const own = new NoteMerges()
		own.register('PDFs', isCompanionPath, companionNoteMerge)
		return own
	}
	const [mine, theirs] = [new Disk(), new Disk()]
	mine.device = await world.setup('Arthur', { fs: mine, merges: merges() })
	await online(mine.device)
	theirs.device = await world.join(await mine.device.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { fs: theirs, merges: merges() })
	await online(theirs.device)

	// Just past 1 MB, so the first save splits it.
	// → NOTE: two devices that both split it within a moment each make the part, which sync takes for two unrelated
	//   files (as it does two first notes made at once): not this test's subject, nor in the store's hands.
	const old = Array.from({ length: 1905 }, (_, i) => stroke(`old${i}`, 1 + (i % 100), 35))
	const text = writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', size: 100, pages: 100 }, annotations: old }, 'Paper.pdf')
	expect(text.length).toBeGreaterThan(splitAbove)
	mine.put(pdfPath, new Uint8Array([1]))
	mine.seed(notePath, text)
	await world.settle()
	await until(() => theirs.files.has(notePath), 9000)

	const [a, b] = [await open(mine), await open(theirs)]
	await until(() => a.bound() && b.bound(), 9000)
	for (let i = 0; i < 6; i++) {
		a.store.add(stroke(`a${i}`, 60))
		await Bun.sleep(150)
		b.store.add(stroke(`b${i}`, 61))
		await Bun.sleep(150)
	}
	for (let i = 0; i < 8; i++) {
		await Bun.sleep(500)
		await world.settle(1)
	}
	a.store.add(stroke('last a', 60))
	b.store.add(stroke('last b', 61))
	for (let i = 0; i < 6; i++) {
		await Bun.sleep(500)
		await world.settle(1)
	}

	const drawn = ['last a', 'last b', ...Array.from({ length: 6 }, (_, i) => [`a${i}`, `b${i}`]).flat()].sort()
	const isDrawn = (id: string) => !id.startsWith('old')
	const parts = (disk: Disk) => [...disk.files.keys()].filter((path) => path.endsWith('.md'))
	for (const [{ store }, disk] of [[a, mine], [b, theirs]] as const) {
		expect(parts(disk)).toHaveLength(2)
		expect(store.companion.annotations.map((x) => x.id).filter(isDrawn).sort()).toEqual(drawn)
		expect(store.companion.annotations).toHaveLength(old.length + drawn.length)
		const onDisk = parts(disk).flatMap((path) => readCompanionNote(disk.vault.text(path)!).companion.annotations.map((x) => x.id))
		expect(onDisk.filter(isDrawn).sort()).toEqual(drawn)
	}
	a.stop()
	b.stop()
	await world.stop()
}, 90_000)
