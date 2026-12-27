import { describe, expect, test } from 'bun:test'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { draftTimeoutMs, dropLingerMs, packetMs, playoutMs, presencePublisher, PeerPlayback, type PeerFrame, type PlaybackClock, type PresenceClock } from '../../../shared/live-presence'
import type { DrawingElement } from '../../drawings/model'
import type { PageGeometry } from '../core/types'
import { arrange, type Arrangement } from './canvas-elements'
import { elementsIn, elementsOut, pdfKind, pointIn, pointOut } from './shared-space'

/*
	Two devices with one PDF open, laid out differently: the laptop in one column, the other in spreads with every
	page turned a quarter and room to write. What one device sends in page space (`shared-space.ts`) is played back
	on the other (`presencePublisher` → `PeerPlayback`, the shared live presence) at the same place ON THE PAGE, in
	that device's own world, for the pointer and for each preview kind (a move, a resize, ink being drawn, text being
	typed); a device gone mid-gesture leaves no ghost, and a dropped preview stays until the commit is seen.
*/

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const pages = [letter, letter, letter]
const column = arrange(pages, 0, { mode: 'column' }, [])
const spreads = arrange(pages, 90, { mode: 'spread', roomToWrite: 0.5 }, [])

/** Where a world point is on its page, in user space, through an arrangement (`pointOut` read as numbers). */
const onPage = (arrangement: Arrangement, p: { x: number; y: number }) => pointOut(arrangement, p)!

const close = (a: readonly number[], b: readonly number[], digits = 1) => a.forEach((n, i) => expect(n).toBeCloseTo(b[i], digits))

describe('page space', () => {
	test('a point goes as its page and its place on it, and lands on the same place on another layout', () => {
		// Page 2's middle on the laptop's column.
		const slot = column.slots[1].page
		const sent = pointOut(column, { x: slot.x + slot.w / 2, y: slot.y + slot.h / 4 })!
		expect(sent).toEqual([2, 306, 594])
		const there = pointIn(spreads, sent)!
		// The same place on page 2 on the other device, though its world puts page 2 elsewhere, turned.
		close(onPage(spreads, there), sent)
		const theirs = spreads.slots[1].page
		expect(there.x).toBeGreaterThan(theirs.x)
		expect(there.x).toBeLessThan(theirs.x + theirs.w)
		expect(pointIn(spreads, [9, 1, 1])).toBe(null)
		expect(pointIn(spreads, [1.5, 1, 1])).toBe(null)
	})

	test('beside a page counts as on it: room to write keeps its place', () => {
		const slot = spreads.slots[0].page
		const sent = pointOut(spreads, { x: slot.x + slot.w + 40, y: slot.y + 10 })!
		expect(sent[0]).toBe(1)
		close(pointOut(spreads, pointIn(spreads, sent)!)!, sent)
	})

	test('an element goes in its page’s user space and comes back where it is on that page, turned with it', () => {
		const slot = column.slots[2].page
		const ink = { id: 'k', type: 'stroke', x: slot.x + 100, y: slot.y + 200, w: 50, h: 20, points: [[0, 0, 0.5], [50.123456, 20, 0.5]] } as unknown as DrawingElement
		const sent = elementsOut(column, [ink])
		expect(sent).toHaveLength(1)
		expect((sent[0] as unknown as { page: number }).page).toBe(3)
		expect((sent[0].points as number[][])[1][0]).toBe(50.12)
		const back = elementsIn(column, JSON.parse(JSON.stringify(sent)))!
		close([back[0].x, back[0].y, back[0].w, back[0].h], [ink.x, ink.y, ink.w, ink.h], 2)
		// On the turned layout it's on page 3, turned a quarter like the page.
		const there = elementsIn(spreads, sent)![0]
		expect(there.angle).toBe(90)
		const centre = { x: there.x + there.w / 2, y: there.y + there.h / 2 }
		close(pointOut(spreads, centre)!, pointOut(column, { x: ink.x + ink.w / 2, y: ink.y + ink.h / 2 })!)
		// A page the receiver doesn't show, and anything that isn't an element, are left out.
		expect(elementsIn(spreads, [{ ...sent[0], page: 7 }, null, { page: 1 }])).toEqual([])
		expect(elementsIn(spreads, 'nope')).toBe(null)
		// Whatever arrives is checked before it's turned: a bad angle, points that aren't numbers, no id.
		for (const bad of [{ angle: 'x' }, { angle: Infinity }, { points: [[0, 'a']] }, { points: 'many' }, { points: [[0]] }, { id: 7 }, { w: null }, { page: 1.5 }])
			expect(elementsIn(spreads, [{ ...sent[0], ...bad }])).toEqual([])
		expect(elementsIn(spreads, [{ ...sent[0], points: Array.from({ length: 6000 }, () => [0, 0]) }])).toEqual([])
	})

	test('an element goes with the page under its middle, as its drop will store it; beside the pages, with its own', () => {
		const slot = column.slots[0].page
		const over = { id: 'n', type: 'rectangle', x: slot.x + 10, y: slot.y + slot.h + 30, w: 40, h: 40, page: 1 } as unknown as DrawingElement
		expect((elementsOut(column, [over])[0] as unknown as { page: number }).page).toBe(2)
		const beside = { ...over, x: slot.x + slot.w + 200, y: slot.y + slot.h + 30 } as DrawingElement
		expect((elementsOut(column, [beside])[0] as unknown as { page: number }).page).toBe(1)
		expect((elementsOut(column, [{ ...beside, page: undefined } as unknown as DrawingElement])[0] as unknown as { page: number }).page).toBe(2)
	})
})

/* ── Two devices ──────────────────────────────────────────────────────── */

/** A clock both devices share, moved by the test, with timers and frames that fire as it passes them. */
function testClock() {
	let now = 1000
	let timers: { at: number; fn: () => void; id: number }[] = []
	let ids = 0
	const later = (fn: () => void, ms: number) => {
		const id = ++ids
		timers.push({ at: now + ms, fn, id })
		return () => void (timers = timers.filter((t) => t.id !== id))
	}
	return {
		now: () => now,
		later,
		frame: (fn: () => void) => later(fn, 16),
		/** Moves on by `ms`, firing what comes due in order. */
		advance(ms: number) {
			const end = now + ms
			for (;;) {
				const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
				if (!due) break
				timers = timers.filter((t) => t !== due)
				now = Math.max(now, due.at)
				due.fn()
			}
			now = end
		}
	}
}

/** Two awarenesses joined by a network of `delay` ms on `clock`. */
function linked(clock: ReturnType<typeof testClock>, delay: number) {
	const a = new Awareness(new Y.Doc())
	const b = new Awareness(new Y.Doc())
	a.setLocalState({ user: { name: 'Laptop', color: '#3366ff' } })
	b.setLocalState({ user: { name: 'Basia', color: '#ff6633' } })
	let up = true
	for (const [from, to] of [
		[a, b],
		[b, a]
	]) {
		from.on('update', ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
			if (origin === 'net' || !up) return
			const payload = encodeAwarenessUpdate(from, [...added, ...updated, ...removed])
			clock.later(() => applyAwarenessUpdate(to, payload, 'net'), delay)
		})
		// (Both have the note open already.)
		applyAwarenessUpdate(to, encodeAwarenessUpdate(from, [from.clientID]), 'net')
	}
	return {
		a,
		b,
		/** The network drops: nothing more gets through either way (a crashed device, a lost connection). */
		cut: () => void (up = false)
	}
}

/** The other device as played back on `b`: each frame, the laptop's pointer and drafts in `b`'s world. */
function watching(b: Awareness, clock: PlaybackClock) {
	const frames: { at: number; point: { x: number; y: number } | null; drafts: PeerFrame['drafts'] }[] = []
	const playback = new PeerPlayback(
		b,
		(all) => {
			const laptop = all.find((f) => f.peer.name === 'Laptop')
			if (laptop) frames.push({ at: clock.now(), point: laptop.point ? pointIn(spreads, laptop.point) : null, drafts: laptop.drafts })
		},
		clock
	)
	return { frames, playback }
}

describe('two devices', () => {
	test('the pointer is played back smoothly at the same place on the page, crossing to the next page without sliding', () => {
		const clock = testClock()
		const { a, b } = linked(clock, 40)
		const publisher = presencePublisher(a, { kind: pdfKind, place: () => ({ kind: pdfKind, at: null, selected: [] }), draft: () => null }, clock as PresenceClock)
		const { frames, playback } = watching(b, clock)
		// Down page 1 to its foot, then on to page 2's head: a sample a frame.
		const p1 = column.slots[0].page
		const p2 = column.slots[1].page
		const path: { x: number; y: number }[] = []
		for (let i = 0; i < 30; i++) path.push({ x: p1.x + 100 + i * 5, y: p1.y + p1.h - 150 + i * 5 })
		for (let i = 0; i < 30; i++) path.push({ x: p2.x + 250 + i * 5, y: p2.y + i * 5 })
		for (const p of path) {
			publisher.point(pointOut(column, p))
			clock.advance(16)
		}
		clock.advance(playoutMs + packetMs + 100)
		const shown = frames.filter((f) => f.point)
		// Played on most frames, not once a packet.
		expect(shown.length).toBeGreaterThan(40)
		// Every frame is somewhere the laptop's pointer really was on its page: never between the two pages.
		for (const f of shown) {
			const [page, x, y] = pointOut(spreads, f.point!)!
			const onLaptop = path.map((p) => pointOut(column, p)!).filter((s) => s[0] === page)
			const nearest = Math.min(...onLaptop.map((s) => Math.hypot(s[1] - x, s[2] - y)))
			expect(nearest).toBeLessThan(10)
		}
		// It ends where the laptop's pointer ended.
		close(pointOut(spreads, shown.at(-1)!.point!)!, pointOut(column, path.at(-1)!)!)
		playback.stop()
		publisher.leave()
	})

	/** A drag on the laptop as the editor sends it with `shared` set: absolute elements in page space. */
	const dragged = (el: DrawingElement) => ({ g: 'move', put: elementsOut(column, [el]), gone: [] })

	for (const kind of ['move', 'resize', 'ink', 'text'] as const) {
		test(`a ${kind} preview reaches the other device on its page, and its drop stays until the commit is seen`, () => {
			const clock = testClock()
			const { a, b } = linked(clock, 40)
			const p1 = column.slots[0].page
			let body: unknown = null
			const publisher = presencePublisher(a, { kind: pdfKind, place: () => ({ kind: pdfKind, at: null, selected: [] }), draft: () => body }, clock as PresenceClock)
			const { frames, playback } = watching(b, clock)
			const base = { id: 'e', type: kind === 'ink' ? 'stroke' : kind === 'text' ? 'text' : 'rectangle', x: p1.x + 100, y: p1.y + 100, w: 60, h: 30 } as unknown as DrawingElement
			const step = (i: number): DrawingElement => {
				if (kind === 'move') return { ...base, x: base.x + i * 4, y: base.y + i * 2 }
				if (kind === 'resize') return { ...base, w: base.w + i * 3, h: base.h + i }
				if (kind === 'ink') return { ...base, w: 4 * i + 1, points: Array.from({ length: i + 1 }, (_, k) => [k * 4, (k % 3) * 2, 0.5]) } as DrawingElement
				return { ...base, text: 'Hello world'.slice(0, i + 1) } as unknown as DrawingElement
			}
			for (let i = 0; i < 10; i++) {
				body = dragged(step(i))
				if (i === 0) publisher.nudge()
				clock.advance(30)
			}
			clock.advance(playoutMs + packetMs)
			const held = frames.at(-1)!.drafts
			expect(held).toHaveLength(1)
			expect(held[0].lingering).toBe(false)
			const shownThere = elementsIn(spreads, (held[0].draft!.body as { put: unknown }).put)![0]
			const last = step(9)
			// Where the laptop has it on page 1, on this device's page 1.
			close(pointOut(spreads, { x: shownThere.x + shownThere.w / 2, y: shownThere.y + shownThere.h / 2 })!, pointOut(column, { x: last.x + last.w / 2, y: last.y + last.h / 2 })!)
			if (kind === 'ink') expect((shownThere.points as number[][]).length).toBe(10)
			if (kind === 'text') expect((shownThere as unknown as { text: string }).text).toBe('Hello worl')
			// Dropped: the preview stays (lingering) while the commit is on its way, so nothing snaps back...
			body = null
			publisher.drop(dragged(last))
			clock.advance(playoutMs + 200)
			const dropped = frames.at(-1)!.drafts
			expect(dropped).toHaveLength(1)
			expect(dropped[0].lingering).toBe(true)
			// ...until the editor sees the commit arrive, and lets it go.
			playback.settle(a.clientID, dropped[0].seq)
			playback.render()
			expect(frames.at(-1)!.drafts).toEqual([])
			playback.stop()
			publisher.leave()
		})
	}

	test('a dropped preview whose commit never comes goes after the linger, not before', () => {
		const clock = testClock()
		const { a, b } = linked(clock, 40)
		const publisher = presencePublisher(a, { kind: pdfKind, place: () => null, draft: () => null }, clock as PresenceClock)
		const { frames, playback } = watching(b, clock)
		const el = { id: 'e', type: 'rectangle', x: 100, y: 100, w: 10, h: 10 } as unknown as DrawingElement
		publisher.drop(dragged(el))
		clock.advance(dropLingerMs - 200)
		expect(frames.at(-1)!.drafts).toHaveLength(1)
		clock.advance(400)
		playback.render()
		expect(frames.at(-1)!.drafts).toEqual([])
		playback.stop()
	})

	test('a device gone mid-gesture leaves no ghost: its preview goes once it isn’t heard from', () => {
		const clock = testClock()
		const net = linked(clock, 40)
		const { a, b } = net
		const body = dragged({ id: 'e', type: 'rectangle', x: 100, y: 100, w: 10, h: 10 } as unknown as DrawingElement)
		const publisher = presencePublisher(a, { kind: pdfKind, place: () => null, draft: () => body }, clock as PresenceClock)
		const { frames, playback } = watching(b, clock)
		publisher.nudge()
		clock.advance(600)
		expect(frames.at(-1)!.drafts).toHaveLength(1)
		// The laptop drops off the network (crashed, or its connection lost): nothing more comes from it.
		net.cut()
		clock.advance(draftTimeoutMs + 100)
		expect(frames.at(-1)!.drafts).toEqual([])
		playback.stop()
	})
})
