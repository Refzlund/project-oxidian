import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { NoteMerges } from '@oxidian/sync-client'
import { online, until, World, type TestDevice } from '../../../../../server/tests/harness'
import { heldLine } from '../../../../../server/tests/saved-meanwhile'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { ViewBindings } from '../../sync/view-binding'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import type { CompanionStore as Store } from '../store/companion-store.svelte'
import { registerPdfSyncMerge } from '../store/sync-merge'
import { fakeVault } from '../testing/fake-vault'

/*
	A PDF open on two devices, then closed on hers, through the real store, sync's own `ViewBindings`, the real engine and
	server. Her store writes the companion note itself, so nothing tells sync what it last saved (`lastSavedData`, which
	only Obsidian's text views have). Sync knows an older save of hers by the texts the view had (`Bound.texts`): the note's
	document goes over that one, and what another program saved is merged in.
	Store and sync share one disk per device here.
*/

const pdfPath = 'Papers/Paper.pdf'
const notePath = 'Papers/Paper.pdf.annotations.md'
const source = { say: () => {}, fingerprint: async () => ({ sha256: 'abc', size: 100 }), pageCount: () => 2, texts: () => null }
const box = (id: string, x: number): Annotation => ({ id, type: 'rectangle', page: 1, map: 0, x, y: 500, w: 60, h: 40 }) as Annotation
const start = writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', size: 100, pages: 2 }, annotations: [box('first', 100)] }, 'Paper.pdf')

let world: World
let runes: CompiledRunes
let CompanionStore: typeof Store
// (Obsidian's window, for a binding that tries again later.)
const windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window')
beforeAll(async () => {
	Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true, writable: true })
	runes = await compileRunes(import.meta.dir + '/../store', ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
}, 60_000)
afterEach(() => world.stop())
afterAll(() => {
	if (windowBefore) Object.defineProperty(globalThis, 'window', windowBefore)
	else delete (globalThis as { window?: unknown }).window
	return runes.remove()
})

/** The PDF feature's own merge, as the plugin registers it. */
function merges(): NoteMerges {
	const registered = new NoteMerges()
	registerPdfSyncMerge({ register: () => {}, sync: { merges: registered } } as never)
	return registered
}

/**
 * The PDF open on a device. `refuse`: its note's next writes fail that many times (another program has it).
 * @param shows - runs as the PDF is on screen, its note still opening
 */
async function open(device: TestDevice, shows: (store: Store) => void = () => {}) {
	const vault = fakeVault()
	const pdf = vault.pdf(pdfPath)
	vault.put(notePath, device.fs.text(notePath)!)
	let refused = 0
	let views: ViewBindings | null = null
	Object.assign(vault.app.vault, {
		read: async ({ path }: { path: string }) => device.fs.text(path) ?? '',
		process: async ({ path }: { path: string }, edit: (text: string) => string) => {
			if (refused-- > 0) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
			const next = edit(device.fs.text(path) ?? '')
			if (next !== device.fs.text(path)) device.fs.put(path, next)
			vault.put(path, next)
			// Obsidian's `modify`.
			views?.fileSaved(path)
			device.engine.fileChanged(path)
			return next
		}
	})
	const store = CompanionStore.open(vault.app as never, pdf as never, source) as unknown as Store
	await store.ready
	let shown: Store | null = store
	let link: unknown = null
	const view = {
		liveFile: () => shown?.liveFile() ?? null,
		liveText: () => shown?.liveText() ?? '',
		liveIncoming: (text: string) => shown?.liveIncoming(text) ?? false,
		liveSent: (text: string) => shown?.liveSent(text),
		liveAttach(next: unknown) {
			const before = link
			link = next
			shown?.attachLive(next as never, before as never)
		}
	}
	const bindings = new ViewBindings({ workspace: { iterateAllLeaves: (each: (leaf: unknown) => void) => each({ view }) } } as never, () => device.engine)
	views = bindings
	const bound = bindings.refresh()
	shows(store)
	await bound
	return {
		store,
		refuse: (times: number) => void (refused = times),
		/** In `PdfView`'s order: what it holds is written, its live side let go, then its store. */
		async close() {
			await store.flush()
			await Promise.resolve()
			if (link) store.attachLive(null, link as never)
			shown = null
			void bindings.refresh()
			await store.close(source)
		}
	}
}

// Her device has no room for the note's document as she closes the PDF: what she closed is still to be written then.
for (const how of ['she opens the PDF again and makes another mark', 'another program adds a mark to the note'] as const)
	test(`the store refuses the note of a PDF she closes, and ${how}: both marks stay, on both`, async () => {
		world = new World()
		const arthur = await world.setup('Arthur', { merges: merges() })
		await online(arthur)
		const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { merges: merges() })
		await online(basia)
		arthur.fs.put(pdfPath, new Uint8Array([37, 80, 68, 70]))
		arthur.fs.put(notePath, start)
		await world.settle()

		const hers = await open(basia)
		const key = `doc:${basia.engine.fileIdOf(notePath)}`
		let full = true
		const { store } = basia
		const set = store.set.bind(store)
		store.set = async (at, value) => {
			if (full && at === key) throw new Error('no room')
			await set(at, value)
		}
		hers.store.change((c) => ({ ...c, annotations: [...c.annotations, box('hers', 200)] }))
		await until(() => marks(basia).includes('hers at 200'), 10_000)
		await Bun.sleep(100)
		await hers.close()
		await world.settle()

		if (how.startsWith('she')) {
			const again = await open(basia)
			again.store.change((c) => ({ ...c, annotations: [...c.annotations, box('later', 300)] }))
			await until(() => marks(basia).includes('later at 300'), 10_000)
			await Bun.sleep(100)
			await again.close()
		} else {
			const text = basia.fs.text(notePath)!
			const { companion } = readCompanionNote(text)!
			basia.fs.put(notePath, writeCompanionNote(text, { ...companion, annotations: [...companion.annotations, box('later', 300)] }, 'Paper.pdf'))
			basia.engine.fileChanged(notePath)
		}
		await world.settle()
		full = false
		await world.settle()
		for (const device of [arthur, basia]) {
			expect(marks(device)).toEqual(['first at 100', 'hers at 200', 'later at 300'])
			expect([...device.fs.files.keys()].filter((p) => p.includes('(conflict'))).toEqual([])
		}
	}, 60_000)

// Opening its note waits for the server, up to three seconds; her mark is saved a moment after she makes it.
for (const answers of [true, false])
	test(`she makes a mark as the PDF opens, and the server ${answers ? 'answers late' : 'never answers: the connection died as the laptop slept'}: the mark stays, on both`, async () => {
		world = new World()
		const arthur = await world.setup('Arthur', { merges: merges() })
		await online(arthur)
		const line = heldLine()
		const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { merges: merges(), socket: line.socket })
		await online(basia)
		arthur.fs.put(pdfPath, new Uint8Array([37, 80, 68, 70]))
		arthur.fs.put(notePath, start)
		await world.settle()
		await until(() => basia.engine.connected)

		line.hold()
		const hers = await open(basia, (store) => {
			store.change((c) => ({ ...c, annotations: [...c.annotations, box('hers', 200)] }))
			void until(() => marks(basia).includes('hers at 200'), 10_000).then(() => answers && line.release())
		})
		const shown = () => hers.store.companion.annotations.map((a) => a.id)
		expect(shown()).toEqual(['first', 'hers'])
		await Bun.sleep(200)
		expect([shown(), marks(basia)]).toEqual([['first', 'hers'], ['first at 100', 'hers at 200']])
		line.release()
		await hers.close()
		await world.settle()
		for (const device of [arthur, basia]) expect(marks(device)).toEqual(['first at 100', 'hers at 200'])
	}, 60_000)

// Her file is then many texts behind the document, and still her own.
test('he deletes the mark she made and goes on for a while, her disk refusing it all, and she closes the PDF: his changes stay, on both', async () => {
	world = new World()
	const arthur = await world.setup('Arthur', { merges: merges() })
	await online(arthur)
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { merges: merges() })
	await online(basia)
	arthur.fs.put(pdfPath, new Uint8Array([37, 80, 68, 70]))
	arthur.fs.put(notePath, start)
	await world.settle()
	const his = await open(arthur)
	const hers = await open(basia)
	hers.store.change((c) => ({ ...c, annotations: [...c.annotations, box('hers', 200)] }))
	await until(() => his.store.companion.annotations.some((a) => a.id === 'hers') && marks(basia).includes('hers at 200'), 10_000)
	await Bun.sleep(100)

	hers.refuse(1000)
	const at = () => (hers.store.companion.annotations as { id: string; x: number }[]).map((a) => `${a.id} at ${a.x}`)
	his.store.change((c) => ({ ...c, annotations: (c.annotations as Annotation[]).filter((a) => a.id !== 'hers') as never }))
	await until(() => at().join() === 'first at 100', 10_000)
	for (let x = 101; x <= 125; x++) {
		his.store.change((c) => ({ ...c, annotations: (c.annotations as Annotation[]).map((a) => ({ ...a, x })) as never }))
		await until(() => at().join() === `first at ${x}`, 10_000)
	}
	// (Her file is where it was before all that.)
	expect(marks(basia)).toEqual(['first at 100', 'hers at 200'])
	await hers.close()
	await world.settle()
	await his.close()
	await world.settle()
	for (const device of [arthur, basia]) expect(marks(device)).toEqual(['first at 125'])
}, 60_000)

// What another program saves is in the file alone: nothing else has it.
for (const when of ['just before', 'as sync is busy after', 'just after'] as const)
	for (const refused of [false, true])
		test(`another program adds a mark to the note ${when} she closes the PDF${refused ? ', into her older save, her disk having refused the last' : ''}: it stays, on both`, async () => {
			world = new World()
			const arthur = await world.setup('Arthur', { merges: merges() })
			await online(arthur)
			const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { merges: merges() })
			await online(basia)
			arthur.fs.put(pdfPath, new Uint8Array([37, 80, 68, 70]))
			arthur.fs.put(notePath, start)
			await world.settle()
			const his = await open(arthur)
			const hers = await open(basia)

			hers.store.change((c) => ({ ...c, annotations: [...c.annotations, box('hers', 200)] }))
			await until(() => his.store.companion.annotations.some((a) => a.id === 'hers') && marks(basia).includes('hers at 200'), 10_000)
			await Bun.sleep(100)
			if (refused) hers.refuse(1)
			his.store.change((c) => ({ ...c, annotations: (c.annotations as Annotation[]).filter((a) => a.id !== 'hers') as never }))
			await until(() => !hers.store.companion.annotations.some((a) => a.id === 'hers'), 10_000)
			await Bun.sleep(200)
			expect(marks(basia).includes('hers at 200')).toBe(refused)

			/** Another program, which reads the file, and writes it with one mark more. */
			const other = () => {
				const text = basia.fs.text(notePath)!
				const { companion } = readCompanionNote(text)!
				basia.fs.put(notePath, writeCompanionNote(text, { ...companion, annotations: [...companion.annotations, box('other', 300)] }, 'Paper.pdf'))
				basia.engine.fileChanged(notePath)
			}
			let go = () => {}
			if (when === 'just before') other()
			if (when === 'as sync is busy after') (basia.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => new Promise((resolve) => (go = resolve)))
			await hers.close()
			if (when !== 'just before') other()
			go()
			await world.settle()
			await his.close()
			await world.settle()
			for (const device of [arthur, basia]) {
				// (The mark he deleted was still in the file the other program wrote again: from there it counts as that program's.)
				expect(marks(device)).toEqual(['first at 100', ...(refused ? ['hers at 200'] : []), 'other at 300'])
				expect([...device.fs.files.keys()].filter((p) => p.includes('(conflict'))).toEqual([])
			}
		}, 60_000)

/** The marks in a device's note, each with where it is. */
const marks = (device: TestDevice) =>
	readCompanionNote(device.fs.text(notePath)!)
		.companion.annotations.map((a) => `${a.id} at ${(a as { x: number }).x}`)
		.sort()

for (const [what, change, left] of [
	['deletes', (marks: Annotation[]) => marks.filter((a) => a.id !== 'hers'), ['first at 100']],
	['moves', (marks: Annotation[]) => marks.map((a) => (a.id === 'hers' ? { ...a, x: 555 } : a)) as Annotation[], ['first at 100', 'hers at 555']]
] as const)
	for (const [refused, meanwhile] of [
		[false, 'nothing'],
		[true, 'nothing'],
		[false, 'a pass'],
		[true, 'a pass'],
		[true, 'opened again']
	] as const)
		test(`he ${what} the mark she made${refused ? ', which her disk refuses to write once' : ''}, and she closes the PDF${{ nothing: '', 'a pass': ' as a pass runs', 'opened again': ', and opens it again at once' }[meanwhile]}: his change stays, on both`, async () => {
			world = new World()
			const arthur = await world.setup('Arthur', { merges: merges() })
			await online(arthur)
			const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { merges: merges() })
			await online(basia)
			arthur.fs.put(pdfPath, new Uint8Array([37, 80, 68, 70]))
			arthur.fs.put(notePath, start)
			await world.settle()
			const his = await open(arthur)
			const hers = await open(basia)

			hers.store.change((c) => ({ ...c, annotations: [...c.annotations, box('hers', 200)] }))
			await until(() => his.store.companion.annotations.some((a) => a.id === 'hers') && marks(basia).includes('hers at 200'), 10_000)
			await Bun.sleep(100)
			if (refused) hers.refuse(1)
			his.store.change((c) => ({ ...c, annotations: change(c.annotations as Annotation[]) as never }))
			await until(() => !hers.store.companion.annotations.some((a) => a.id === 'hers' && (a as { x: number }).x === 200), 10_000)
			await Bun.sleep(200)
			// (Her file still has her mark where she made it: that is the case.)
			expect(marks(basia).includes('hers at 200')).toBe(refused)

			if (meanwhile === 'a pass') void basia.engine.syncNow()
			// (Sync is busy: what the close queues waits.)
			let go = () => {}
			if (meanwhile === 'opened again') (basia.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => new Promise((resolve) => (go = resolve)))
			await hers.close()
			if (meanwhile === 'opened again') {
				const again = await open(basia)
				go()
				await again.close()
			}
			await world.settle()
			await his.close()
			await world.settle()
			for (const device of [arthur, basia]) {
				expect(marks(device)).toEqual([...left])
				expect([...device.fs.files.keys()].filter((p) => p.includes('(conflict'))).toEqual([])
			}
		}, 60_000)
