import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { LiveText } from '@oxidian/sync-client'
import type { Peer } from '../../../shared/live-view'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { DrawingPresence } from '../../drawings/drawing-presence'
import { elementsDraft, heldDraft, type HeldDraft, type Preview } from '../../drawings/live-drafts'
import type { DrawingElement } from '../../drawings/model'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation, PageGeometry } from '../core/types'
import type { CompanionStore as Store } from '../store/companion-store.svelte'
import { fakeVault } from '../testing/fake-vault'
import { twoDevices } from '../testing/two-devices'
import { arrange, inkOnCanvas, storedFrom, type Arrangement } from './canvas-elements'
import { arrivalMs, pdfSharedSpace } from './pdf-live'
import { areaDraft, textDraft, type PeerMark } from './peer-drafts'
import { pointOut } from './shared-space'

/*
	A PDF open on two devices, end to end as the editor runs it (`DrawingPresence`, which `Drawing.svelte` drives,
	with the PDF's `shared` space), each device laying the pages out its own way: the laptop in one column, the other
	in spreads with every page turned a quarter and room to write. The other device sees the laptop's pointer, and
	each kind of preview (a move, a resize, ink being drawn, text being typed), at the same place ON THE PAGE; and
	when the laptop commits, the change reaches the other device's companion note in about one network trip, while
	the preview is still shown, and the preview then gives way to the committed annotation where it showed.
*/

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const pages = [letter, letter]
const layouts: Arrangement[] = [arrange(pages, 0, { mode: 'column' }, []), arrange(pages, 90, { mode: 'spread', roomToWrite: 0.5 }, [])]

const notePath = 'Paper.pdf.annotations.md'
const source = { say: () => {}, fingerprint: async () => ({ sha256: 'abc', size: 100 }), pageCount: () => 2, texts: () => null }

let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir + '/../store', ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

/** The page and place on it of a world point, through a layout. */
const onPage = (layout: Arrangement, p: { x: number; y: number }) => pointOut(layout, p)!
const middle = (el: DrawingElement) => ({ x: el.x + el.w / 2, y: el.y + el.h / 2 })
const near = (a: readonly number[], b: readonly number[], within = 1) => {
	expect(a[0]).toBe(b[0])
	expect(Math.hypot(a[1] - b[1], a[2] - b[2])).toBeLessThan(within)
}

/** Real time, frames every 16 ms on timers: bun has no display to time them by. */
const later = (fn: () => void, ms: number) => {
	const timer = setTimeout(fn, ms)
	return () => clearTimeout(timer)
}
const clocks = { sending: { now: () => performance.now(), later }, playing: { now: () => performance.now(), frame: (fn: () => void) => later(fn, 16), later } }

/** What the network between the two devices takes, each way. */
const TRIP_MS = 40

/** Two devices with the PDF's companion note (one box on page 1) bound live, each running the editor's presence. */
async function devices() {
	const box: Annotation = { id: 'box', type: 'rectangle', page: 1, map: 0, x: 100, y: 500, w: 60, h: 40 } as Annotation
	const text = writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', size: 100, pages: 2 }, annotations: [box] }, 'Paper.pdf')
	const net = twoDevices(text, TRIP_MS)
	const sides = []
	for (const [i, side] of [net.a, net.b].entries()) {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put(notePath, text)
		const store = CompanionStore.open(vault.app as never, pdf as never, source)
		await store.ready
		let binding: LiveText | null = null
		store.attachLive({ changed: () => binding?.changed(), awareness: side.awareness, readOnly: false })
		binding = new LiveText(side.note, { text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t) })
		const layout = layouts[i]
		side.awareness.setLocalState({ user: { name: i ? 'Basia' : 'Laptop', color: i ? '#ff6633' : '#3366ff' } })
		/** The editor's elements: the note's, in this device's world, as the bridge gives them. */
		const elements = () => inkOnCanvas(store.companion.annotations, layout).elements
		let inHand: HeldDraft | null = null
		const seen = { peers: [] as Peer[], previews: [] as Preview[], marks: [] as PeerMark[] }
		const presence = new DrawingPresence(
			side.awareness,
			{ selected: () => [], inHand: () => inHand, elements, waitsFor: () => null },
			(peers, previews) => Object.assign(seen, { peers, previews }),
			pdfSharedSpace(() => ({ arrangement: layout, store, layer: { setPeerMarks: (marks: PeerMark[]) => (seen.marks = marks) } }) as never),
			clocks
		)
		sides.push({ store, layout, elements, presence, seen, hold: (body: HeldDraft | null) => (inHand = body) })
	}
	return { net, laptop: sides[0], other: sides[1] }
}

/** Waits until `ready` holds (a few seconds at most). */
async function until(ready: () => boolean): Promise<void> {
	const start = performance.now()
	while (!ready()) {
		if (performance.now() - start > 4000) throw new Error('never happened')
		await Bun.sleep(2)
	}
}

/** Waits until what glides to a place on a page has come to it, however slow the machine is, and is still there a trip later. */
async function comesTo(place: () => readonly number[], at: readonly number[]): Promise<void> {
	const start = performance.now()
	const off = () => (place()[0] === at[0] ? Math.hypot(place()[1] - at[1], place()[2] - at[2]) : Infinity)
	while (off() >= 1 && performance.now() - start < 4000) await Bun.sleep(2)
	await Bun.sleep(TRIP_MS)
	near(place(), at)
}

describe('a PDF on two devices laid out differently', () => {
	test('the laptop’s pointer shows on the other device at the same place on the page, and follows it smoothly', async () => {
		const { net, laptop, other } = await devices()
		const page2 = laptop.layout.slots[1].page
		const path = Array.from({ length: 40 }, (_, i) => ({ x: page2.x + 100 + i * 4, y: page2.y + 200 + i * 2 }))
		const shown: number[][] = []
		for (const p of path) {
			laptop.presence.point(p)
			await Bun.sleep(16)
			const them = other.seen.peers.find((x) => x.name === 'Laptop')?.place as { x: number | null; y: number | null } | undefined
			if (them?.x != null) shown.push(onPage(other.layout, { x: them.x, y: them.y! }))
		}
		const last = () => other.seen.peers.find((x) => x.name === 'Laptop')!.place as { x: number; y: number }
		await comesTo(() => onPage(other.layout, last()), onPage(laptop.layout, path.at(-1)!))
		// Many distinct places on the way, not a jump every packet.
		expect(new Set(shown.map((s) => s.join())).size).toBeGreaterThan(15)
		laptop.presence.leave()
		other.presence.leave()
		await net.quiet()
	})

	for (const kind of ['move', 'resize', 'ink', 'text'] as const) {
		test(`a ${kind} shows on the other device as it happens, and its commit lands where the preview was, without snapping back`, async () => {
			const { net, laptop, other } = await devices()
			const [start] = laptop.elements()
			const step = (i: number): DrawingElement => {
				if (kind === 'move') return { ...start, x: start.x + i * 6, y: start.y + i * 3 }
				if (kind === 'resize') return { ...start, w: start.w + i * 4, h: start.h + i * 2 }
				// (New ones on page 2: each page lands by its own place on the other device.)
				const page2 = laptop.layout.slots[1].page
				const fresh = { x: page2.x + 120, y: page2.y + 300, page: 2 }
				if (kind === 'ink') return { ...start, ...fresh, id: 'ink', type: 'stroke', w: 4 * i + 1, h: 6, points: Array.from({ length: i + 1 }, (_, k) => [k * 4, (k % 3) * 2, 0.5]) } as unknown as DrawingElement
				return { ...start, ...fresh, id: 'note', type: 'text', text: 'Hello world'.slice(0, i + 1) } as unknown as DrawingElement
			}
			const body = (i: number) => (kind === 'move' || kind === 'resize' ? elementsDraft(kind, [start], [step(i)]) : heldDraft(kind === 'ink' ? 'stroke' : 'text', [step(i)]))
			for (let i = 1; i <= 10; i++) {
				laptop.hold(body(i))
				if (i === 1) laptop.presence.nudge()
				await Bun.sleep(30)
			}
			await until(() => other.seen.previews.length > 0)
			const showing = () => {
				const preview = other.seen.previews[0]
				expect(preview.kind).toBe('put')
				return (preview as Extract<Preview, { kind: 'put' }>).put[0]
			}
			// (Its place is the same from its first letter on.)
			if (kind === 'text') await until(() => (showing() as unknown as { text: string }).text === 'Hello world')
			// On the same place of the same page as the laptop has it, though the page is elsewhere (and turned) there.
			await comesTo(() => onPage(other.layout, middle(showing())), onPage(laptop.layout, middle(step(10))))
			const shownThere = showing()

			// The drop: committed into the store (saved at once, bound live) and sent as dropped.
			const final = step(10)
			laptop.hold(null)
			laptop.presence.drop(body(10)!)
			const { elements, shown } = inkOnCanvas(laptop.store.companion.annotations, laptop.layout)
			const next = [...elements.filter((e) => e.id !== final.id), final]
			// (As the bridge stores the editor's elements: each in its page's user space, `storedFrom`.)
			laptop.store.change((c) => ({ ...c, annotations: storedFrom(next, c.annotations, shown, laptop.layout, c.header.pageMap) }))
			const there = () => other.elements().find((e) => e.id === final.id)
			const landed = () => {
				const el = there()
				if (!el) return false
				const [page, x, y] = onPage(other.layout, middle(el))
				const [p, fx, fy] = onPage(laptop.layout, middle(final))
				return page === p && Math.hypot(x - fx, y - fy) < 1 && el.w === final.w
			}
			// (Looked at the moment the other device's note takes the change, before any frame after it.)
			let previewWhenArrived = null as boolean | null
			// How long it takes, in network trips made one after the other from the same moment: a slow machine slows them as much.
			let trips = 0
			const counting = setInterval(() => trips++, TRIP_MS)
			let tookTrips = Infinity
			const stop = other.store.subscribe(() => {
				if (previewWhenArrived !== null || !landed()) return
				previewWhenArrived = other.seen.previews.length > 0
				tookTrips = trips
			})
			await until(() => previewWhenArrived !== null).finally(() => clearInterval(counting))
			stop()
			// About one network trip, not the 1.5 s save and a file sync.
			expect(tookTrips).toBeLessThan(4)
			// The preview was still shown when the commit arrived: nothing went back to where it started meanwhile.
			expect(previewWhenArrived).toBe(true)
			// It then gives way to the committed annotation, which is where the preview showed it.
			await until(() => other.seen.previews.length === 0)
			near(onPage(other.layout, middle(there()!)), onPage(other.layout, middle(shownThere)), 2)
			laptop.presence.leave()
			other.presence.leave()
			await net.quiet()
			await laptop.store.close(source)
			await other.store.close(source)
		})
	}
})

describe("the PDF's own tools on two devices laid out differently", () => {
	/** A world box's page and middle on it, through a layout. */
	const boxOnPage = (layout: Arrangement, box: { x: number; y: number; w: number; h: number }) => onPage(layout, { x: box.x + box.w / 2, y: box.y + box.h / 2 })

	for (const kind of ['cover', 'redaction'] as const) {
		test(`a ${kind === 'cover' ? 'cleared area' : 'redaction'} being dragged shows on the other device on its page, and gives way to the one made`, async () => {
			const { net, laptop, other } = await devices()
			// The laptop drags from a spot on page 2 (as \`areaTool\` holds it: the page's rectangle, the id it'll get).
			const area = (i: number) => ({ page: 2, rect: [100, 300, 100 + i * 10, 300 + i * 5] as [number, number, number, number] })
			for (let i = 1; i <= 10; i++) {
				laptop.hold({ g: 'host', host: areaDraft(kind, 'area-1', area(i)) })
				if (i === 1) laptop.presence.nudge()
				await Bun.sleep(30)
			}
			await until(() => other.seen.marks.length > 0)
			// Its middle is the same place on page 2 as the laptop's rectangle, on a page laid out and turned otherwise.
			await comesTo(() => boxOnPage(other.layout, other.seen.marks[0].boxes[0]), [2, 150, 325])
			expect(other.seen.marks[0]).toMatchObject({ kind, name: 'Laptop', color: '#3366ff' })

			// Dropped, and made: the preview stays until the annotation with its id is in the other device's note.
			laptop.hold(null)
			laptop.presence.drop({ g: 'host', host: areaDraft(kind, 'area-1', area(10)) })
			const made = kind === 'cover' ? { id: 'area-1', type: 'cover', page: 2, map: 0, rect: area(10).rect, paper: '#ffffff' } : { id: 'area-1', type: 'redaction', page: 2, map: 0, rects: [area(10).rect] }
			await Bun.sleep(100)
			expect(other.seen.marks).toHaveLength(1)
			laptop.store.add(made as Annotation)
			// (Looked at the moment the other device's note takes the change, before any frame after it.)
			let markWhenArrived = null as boolean | null
			const stop = other.store.subscribe((companion) => {
				if (markWhenArrived === null && companion.annotations.some((a) => a.id === 'area-1')) markWhenArrived = other.seen.marks.length > 0
			})
			await until(() => markWhenArrived !== null)
			stop()
			expect(markWhenArrived).toBe(true)
			await until(() => other.seen.marks.length === 0)
			laptop.presence.leave()
			other.presence.leave()
			await net.quiet()
			await laptop.store.close(source)
			await other.store.close(source)
		})
	}

	test('text being selected with a marking tool shows on the other device over the same lines, until its mark arrives', async () => {
		const { net, laptop, other } = await devices()
		const page1 = laptop.layout.slots[0].page
		// Two lines selected on page 1 (world boxes, as the selection's client rects come back from the screen).
		const lines = [
			{ x: page1.x + 72, y: page1.y + 100, w: 300, h: 12 },
			{ x: page1.x + 72, y: page1.y + 114, w: 180, h: 12 }
		]
		const body = textDraft('highlight', '#ffd400', lines, laptop.layout)!
		laptop.hold({ g: 'host', host: body })
		laptop.presence.nudge()
		await until(() => other.seen.marks.length > 0)
		const [mark] = other.seen.marks
		expect(mark.kind).toBe('highlight')
		expect(mark.boxes).toHaveLength(2)
		for (const [i, box] of mark.boxes.entries()) {
			const there = boxOnPage(other.layout, box)
			const here = boxOnPage(laptop.layout, lines[i])
			near(there, here)
		}
		// Marked: kept until a new mark shows on page 1 of the other device's note.
		laptop.hold(null)
		laptop.presence.drop({ g: 'host', host: body })
		await Bun.sleep(150)
		expect(other.seen.marks).toHaveLength(1)
		laptop.store.add({ id: 'hl', type: 'highlight', page: 1, map: 0, color: '#ffd400', quads: body.t === 'text' ? body.parts[0].rects : [], quote: { exact: 'two lines', prefix: '', suffix: '' } } as unknown as Annotation)
		// (By the mark itself: well before a preview is let go that nothing came for.)
		const added = performance.now()
		await until(() => other.seen.marks.length === 0)
		expect(other.store.companion.annotations.map((a) => a.id)).toContain('hl')
		expect(performance.now() - added).toBeLessThan(arrivalMs / 4)
		laptop.presence.leave()
		other.presence.leave()
		await net.quiet()
		await laptop.store.close(source)
		await other.store.close(source)
	})
})
