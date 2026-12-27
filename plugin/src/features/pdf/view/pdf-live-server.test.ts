import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { LIMITS } from '@oxidian/protocol'
import { LiveText, type LivePresence, type LiveNote } from '@oxidian/sync-client'
import { online, until, World, type TestDevice } from '../../../../../server/tests/harness'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { DrawingPresence } from '../../drawings/drawing-presence'
import { elementsDraft, withPreviews, type HeldDraft, type Preview } from '../../drawings/live-drafts'
import type { DrawingElement } from '../../drawings/model'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation, PageGeometry } from '../core/types'
import type { CompanionStore as Store } from '../store/companion-store.svelte'
import { fakeVault } from '../testing/fake-vault'
import { arrange, inkOnCanvas, storedFrom, type Arrangement } from './canvas-elements'
import { pdfSharedSpace } from './pdf-live'
import { pointOut } from './shared-space'

/*
	A PDF open on two devices through the REAL sync server (the server tests' harness): each device's companion store
	(the real one, over a vault in memory, as Obsidian's) bound to the companion note's live document as the PDF view
	binds it, and the editor's real presence (`DrawingPresence`) on the PDF's own presence (`openPresence`), the pages
	laid out differently on each. Real clocks, and the plugin's own edit gathering (`LIMITS.liveBatchMs`), so the
	commit and the drop arrive in whatever order the network gives them, or the order a test forces.
*/

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const layouts: Arrangement[] = [arrange([letter, letter], 0, { mode: 'column' }, []), arrange([letter, letter], 90, { mode: 'spread', roomToWrite: 0.5 }, [])]
/** The PDF of this round, and its companion note (`both`). */
let pdfPath = ''
let notePath = ''
const source = { say: () => {}, fingerprint: async () => ({ sha256: 'abc', size: 100 }), pageCount: () => 2, texts: () => null }
const box = (id: string, x: number): Annotation => ({ id, type: 'rectangle', page: 1, map: 0, x, y: 500, w: 60, h: 40 }) as Annotation
const startText = writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', size: 100, pages: 2 }, annotations: [box('box', 100)] }, 'Paper.pdf')

let world: World
let laptop: TestDevice
let basia: TestDevice
let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir + '/../store', ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
	world = new World()
	world.liveBatchMs = LIMITS.liveBatchMs
	laptop = await world.setup('Arthur')
	await online(laptop)
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
	await online(basia)
	await until(() => laptop.engine.connected && basia.engine.connected)
}, 30_000)
afterAll(async () => {
	await world.stop()
	runes.remove()
})

const clearer = (timer: ReturnType<typeof setTimeout>) => () => clearTimeout(timer)
const clocks = { sending: { now: () => performance.now(), later: (fn: () => void, ms: number) => clearer(setTimeout(fn, ms)) }, playing: { now: () => performance.now(), frame: (fn: () => void) => clearer(setTimeout(fn, 16)), later: (fn: () => void, ms: number) => clearer(setTimeout(fn, ms)) } }

/** One device with the PDF open: its store bound to the companion note, its editor's presence on the PDF's. */
async function open(device: TestDevice, layout: Arrangement, text: string) {
	const vault = fakeVault()
	const pdf = vault.pdf(pdfPath)
	vault.put(notePath, text)
	const store = CompanionStore.open(vault.app as never, pdf as never, source)
	await store.ready
	const note = (await device.engine.openNote(notePath)) as LiveNote
	let binding: LiveText | null = null
	store.attachLive({ changed: () => binding?.changed(), awareness: note.awareness, readOnly: note.level === 'read' })
	binding = new LiveText(note, { text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t) })
	const presence = (await device.engine.openPresence(pdfPath)) as LivePresence
	await until(() => presence.answered)
	presence.awareness.setLocalStateField('user', { name: device === laptop ? 'Laptop' : 'Basia', color: device === laptop ? '#3366ff' : '#ff6633' })
	const elements = () => inkOnCanvas(store.companion.annotations, layout).elements
	let inHand: HeldDraft | null = null
	const seen = { previews: [] as Preview[], frames: [] as DrawingElement[][] }
	const editor = new DrawingPresence(
		presence.awareness,
		{ selected: () => [], inHand: () => inHand, elements, waitsFor: () => null },
		(_peers, previews) => {
			seen.previews = previews
			seen.frames.push(withPreviews(elements(), previews, new Set())?.elements ?? elements())
		},
		pdfSharedSpace(() => ({ arrangement: layout, store, layer: { setPeerMarks: () => {} } }) as never),
		clocks
	)
	return {
		vault,
		store,
		layout,
		elements,
		editor,
		seen,
		hold: (body: HeldDraft | null) => (inHand = body),
		/** Commits the editor's elements as the bridge does (`storedFrom`), the store saving at once while bound. */
		commit(next: DrawingElement[]) {
			const { shown } = inkOnCanvas(store.companion.annotations, layout)
			store.change((c) => ({ ...c, annotations: storedFrom(next, c.annotations, shown, layout, c.header.pageMap) }))
		},
		async close() {
			editor.leave()
			presence.close()
			await store.flush()
			binding?.close()
			await store.close(source)
		}
	}
}

/** Where an element's middle is on its page (`[page, x, y]`). */
const placeOf = (layout: Arrangement, el: DrawingElement) => pointOut(layout, { x: el.x + el.w / 2, y: el.y + el.h / 2 })!

/** Two devices with the PDF and its companion note open; the companion note synced first. */
async function both(name: string) {
	// → GOTCHA: a file of its own for each round. An earlier text put back within ten seconds counts as saved by a program that had read it before what
	//   was drawn since, and that stays (`JustWritten`).
	pdfPath = `Papers/${name}.pdf`
	notePath = `${pdfPath}.annotations.md`
	const text = startText.replace('```oxidian-pdf', `<!-- ${name} -->\n\`\`\`oxidian-pdf`)
	laptop.fs.put(pdfPath, new Uint8Array([37, 80, 68, 70]))
	laptop.fs.put(notePath, text)
	await world.settle()
	expect(basia.fs.text(notePath)).toBe(text)
	return { a: await open(laptop, layouts[0], text), b: await open(basia, layouts[1], text) }
}

describe('a PDF on two devices, through the real server', () => {
	for (const order of ['drop first', 'commit first'] as const) {
		test(`a dragged annotation, its drop and its commit arriving ${order}: the other device never shows it back where it started`, async () => {
			const { a, b } = await both(order)
			const [start] = a.elements()
			const startThere = placeOf(b.layout, b.elements()[0])
			const moved = (i: number) => ({ ...start, x: start.x + i * 8, y: start.y + i * 4 })
			for (let i = 1; i <= 12; i++) {
				a.hold(elementsDraft('move', [start], [moved(i)]))
				if (i === 1) a.editor.nudge()
				await Bun.sleep(25)
			}
			await until(() => b.seen.previews.length > 0)
			const final = moved(12)
			// (The hand is let go of and the drop made together, as the editor's `released()` does: a hand let go of
			// with no drop in the same packet reads on the other device as a gesture cancelled.)
			if (order === 'drop first') {
				a.hold(null)
				a.editor.drop(elementsDraft('move', [start], [final])!)
				// (The commit held back until the drop has surely arrived: the preview must hold its place meanwhile.)
				await Bun.sleep(300)
				a.commit([final])
			} else {
				// The commit goes while the hand is still held, and lands before the drop.
				a.commit([final])
				await until(() => Math.abs(placeOf(b.layout, b.elements()[0])[1] - placeOf(a.layout, final)[1]) < 1)
				a.hold(null)
				a.editor.drop(elementsDraft('move', [start], [final])!)
			}
			// It lands where the laptop put it, and the preview goes.
			await until(() => Math.abs(placeOf(b.layout, b.elements()[0])[1] - placeOf(a.layout, final)[1]) < 1, 5000)
			await until(() => b.seen.previews.length === 0, 5000)
			// From the first frame showing it moved on, no frame shows it back at its start.
			const places = b.seen.frames.map((frame) => placeOf(b.layout, frame.find((el) => el.id === 'box')!))
			const firstMoved = places.findIndex((p) => Math.hypot(p[1] - startThere[1], p[2] - startThere[2]) > 5)
			expect(firstMoved).toBeGreaterThanOrEqual(0)
			const back = places.slice(firstMoved).filter((p) => Math.hypot(p[1] - startThere[1], p[2] - startThere[2]) < 1)
			expect(back).toEqual([])
			await a.close()
			await b.close()
			await world.settle()
		}, 20_000)
	}

	test('what one person deletes as the other draws stays deleted, and both keep one order', async () => {
		// (Whose lines Yjs puts first is chance, kept while the note stays open: opened again for every session.)
		for (let session = 0; session < 4; session++) {
			const { a, b } = await both(`deletions ${session}`)
			const [one, other] = session % 2 ? [b, a] : [a, b]
			const ids = (side: typeof a) => side.store.companion.annotations.map((x) => x.id)
			const kept = ['box']
			for (let round = 0; round < 2; round++) {
				// Both at once, then one well after, then a deletion at the moment the other draws.
				one.store.add(box(`one${round}`, 100))
				one.store.add(box(`one too${round}`, 100))
				other.store.add(box(`other${round}`, 200))
				await Bun.sleep(300)
				other.store.add(box(`later${round}`, 200))
				await Bun.sleep(300)
				one.store.add(box(`drawn${round}`, 100))
				other.store.remove(`other${round}`)
				await Bun.sleep(400)
				kept.push(`one${round}`, `one too${round}`, `later${round}`, `drawn${round}`)
				expect([...ids(a)].sort()).toEqual([...kept].sort())
				expect(ids(b)).toEqual(ids(a))
			}
			await a.close()
			await b.close()
			await world.settle()
		}
	}, 30_000)

	test('a change arriving through the server while the other device’s save waits on the file is kept on both', async () => {
		const { a, b } = await both('save race')
		// B's save of its own change waits on the file (a slow disk, a sync client's lock) while A's change arrives.
		b.vault.beforeNextWrite(async () => {
			a.store.add(box('fromA', 300))
			await until(() => b.store.companion.annotations.some((x) => x.id === 'fromA'), 5000)
		})
		b.store.add(box('fromB', 200))
		await until(() => a.store.companion.annotations.some((x) => x.id === 'fromB'), 5000)
		await a.store.flush()
		await b.store.flush()
		await Bun.sleep(300)
		for (const side of [a, b]) {
			expect(side.store.companion.annotations.map((x) => x.id).sort()).toEqual(['box', 'fromA', 'fromB'])
			expect(readCompanionNote(side.vault.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(['box', 'fromA', 'fromB'])
		}
		await a.close()
		await b.close()
		await world.settle()
		// And the server's note, as every other device gets it.
		expect(readCompanionNote(laptop.fs.text(notePath)!).companion.annotations.map((x) => x.id).sort()).toEqual(['box', 'fromA', 'fromB'])
	}, 20_000)
})
