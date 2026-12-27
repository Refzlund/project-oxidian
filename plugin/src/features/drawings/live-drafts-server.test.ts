import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { LIMITS } from '@oxidian/protocol'
import { joinTexts } from '@oxidian/notes'
import { LiveText, type LiveNote, type LiveTextView } from '@oxidian/sync-client'
import { offline, online, until, World, type TestDevice } from '../../../../server/tests/harness'
import { draftTimeoutMs, dropLingerMs } from '../../shared/live-presence'
import type { Peer } from '../../shared/live-view'
import { DrawingPresence } from './drawing-presence'
import { movingIds } from './edit'
import { newDrawingNote, readDrawingNote, serializeDrawing, writeDrawingNote } from './format'
import { elementsDraft, heldDraft, moveDraft, withPreviews, type DrawingDraftBody, type Preview } from './live-drafts'
import { mergeDrawings } from './merge'
import type { BoxElement, DrawingElement, PathElement, StrokeElement } from './model'

/*
	Drawing previews between two devices, through the REAL sync server: each device's editor stood in for by the
	view's live text logic (`DrawingView.liveIncoming` / `#takeIn`, with the real format and merge) and the
	editor's real presence (`DrawingPresence`: publisher, playback, previews, the drop handshake), on real clocks.
	The sender's "editor" says what it has in hand each moment as `Drawing.svelte`'s `inHand` would, with the
	same builders (`elementsDraft`, `moveDraft`, `heldDraft`). Kept in the plugin: the server never imports it.
*/

let world: World
let laptop: TestDevice
let basia: TestDevice

beforeAll(async () => {
	world = new World()
	// The plugin's own gathering, not the tests' 0: the order the edit and the awareness arrive in is the real one.
	world.liveBatchMs = LIMITS.liveBatchMs
	laptop = await world.setup('Arthur')
	await online(laptop)
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
	await online(basia)
	await until(() => laptop.engine.connected && basia.engine.connected)
}, 30_000)
afterAll(() => world.stop())

/** A drawing view bound live, as `DrawingView` binds (its `liveIncoming`, `#takeIn` and `liveSent`). */
class DrawingLiveView implements LiveTextView {
	data: string
	onDisk: string
	pending = false
	live: LiveText | null = null

	constructor(text: string) {
		this.data = text
		this.onDisk = text
	}

	get elements(): DrawingElement[] {
		return readDrawingNote(this.data).drawing.elements
	}

	/** @description A local commit (`commit` → `save` → the view's `#changed`): sent at once. */
	commit(change: (elements: DrawingElement[]) => DrawingElement[]): void {
		const drawing = readDrawingNote(this.data).drawing
		this.data = writeDrawingNote(this.data, { ...drawing, elements: change(drawing.elements) })
		this.pending = true
		this.live?.changed()
	}

	text(): string {
		return this.data
	}

	incoming(text: string): boolean {
		if (text === this.data) {
			this.onDisk = text
			this.pending = false
			return false
		}
		if (text !== this.onDisk) {
			const theirs = readDrawingNote(text).drawing
			if (!this.pending) this.data = text
			else this.data = writeDrawingNote(text, mergeDrawings(readDrawingNote(this.onDisk).drawing, readDrawingNote(this.data).drawing, theirs).drawing)
		}
		this.onDisk = text
		return this.pending
	}

	sent(text: string): void {
		this.onDisk = text
		this.pending = this.data !== text
	}
}

/** One device's editor: its view, its presence, and what it draws (the note's elements with others' previews). */
class Editor {
	view: DrawingLiveView
	presence: DrawingPresence
	inHand: DrawingDraftBody | null = null
	selected: string[] = []
	/** What this person has in hand themselves: shown as they have it, not as a peer's preview. */
	mine = new Set<string>()
	peers: Peer[] = []
	previews: Preview[] = []
	/** Every frame drawn, as the elements drawn. */
	frames: DrawingElement[][] = []

	constructor(
		readonly note: LiveNote,
		text: string
	) {
		this.view = new DrawingLiveView(text)
		this.view.live = new LiveText(note, this.view)
		this.presence = new DrawingPresence(
			note.awareness,
			{ selected: () => this.selected, inHand: () => this.inHand, elements: () => this.view.elements, waitsFor: () => null },
			(peers, previews) => {
				this.peers = peers
				this.previews = previews
				this.frames.push(this.drawn())
			},
			undefined,
			{ sending: { now: () => performance.now(), later: (fn, ms) => clearer(setTimeout(fn, ms)) }, playing: { now: () => performance.now(), frame: (fn) => clearer(setTimeout(fn, 16)), later: (fn, ms) => clearer(setTimeout(fn, ms)) } }
		)
	}

	/** What the editor draws now. */
	drawn(): DrawingElement[] {
		return withPreviews(this.view.elements, this.previews, this.mine)?.elements ?? this.view.elements
	}

	/** One element as drawn now. */
	shows(id: string): DrawingElement | undefined {
		return this.drawn().find((el) => el.id === id)
	}

	/** The note's own element (never a preview). */
	has(id: string): DrawingElement | undefined {
		return this.view.elements.find((el) => el.id === id)
	}

	close() {
		this.presence.leave()
		this.view.live?.close()
	}
}

const clearer = (timer: ReturnType<typeof setTimeout>) => () => clearTimeout(timer)
const sleep = (ms: number) => Bun.sleep(ms)

const rect = (id: string, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x: 0, y: 0, w: 100, h: 50, ...over })
const note = (elements: DrawingElement[]) => writeDrawingNote(newDrawingNote(), { ...readDrawingNote(newDrawingNote()).drawing, elements })

/** Both people's editors on one drawing, bound live. */
async function bothOpen(path: string, elements: DrawingElement[]) {
	const text = note(elements)
	laptop.fs.put(path, text)
	await world.settle()
	const [na, nb] = await Promise.all([laptop.engine.openNote(path), basia.engine.openNote(path)])
	const a = new Editor(na!, text)
	const b = new Editor(nb!, text)
	await until(() => a.view.text() === text && b.view.text() === text)
	// Each knows the other is there.
	await until(() => a.peers.length === 1 && b.peers.length === 1)
	return { a, b, close: () => [a, b].forEach((e) => e.close()) }
}

/**
 * @description `a` drags for `ms`: each 16 ms frame, `step(f)` (0 to 1) says where the pointer is and what's in
 *   hand, as `onPointerMove` and `inHand` do.
 */
async function gesture(a: Editor, ms: number, step: (f: number) => { at: { x: number; y: number }; hand: DrawingDraftBody | null; offset?: { dx: number; dy: number } }) {
	const frames = Math.round(ms / 16)
	for (let i = 0; i <= frames; i++) {
		const { at, hand, offset } = step(i / frames)
		a.inHand = hand
		if (i === 0) a.presence.nudge()
		a.presence.point(at, offset ?? null)
		await sleep(16)
	}
}

/** The frames `b` drew from the first in which `seen` held until now. */
function since(b: Editor, seen: (frame: DrawingElement[]) => boolean): DrawingElement[][] {
	const first = b.frames.findIndex(seen)
	return first === -1 ? [] : b.frames.slice(first)
}

describe('what one person has in hand shows on the other device as it happens, never in the note', () => {
	test('a move: smooth (every frame, not each packet), then handed over to the note without a jump back', async () => {
		const { a, b, close } = await bothOpen('Move.md', [rect('box'), rect('other', { x: 500 })])
		a.selected = ['box']
		a.presence.changed()
		const ids = movingIds(a.view.elements, new Set(a.selected))
		const before = a.view.elements
		await gesture(a, 600, (f) => {
			const dx = Math.round(300 * f)
			return { at: { x: 50 + dx, y: 25 }, hand: dx ? moveDraft(before, ids, dx, 0) : null, offset: { dx, dy: 0 } }
		})
		// Mid-drag on the other device: shown moved, the note still where it was.
		await until(() => (b.shows('box')?.x ?? 0) > 100)
		expect(b.has('box')!.x).toBe(0)
		// The drop: the commit, then the draft as dropped (as the editor's `released`).
		a.view.commit((els) => els.map((el) => (el.id === 'box' ? { ...el, x: 300 } : el)))
		const final = a.inHand!
		a.inHand = null
		a.presence.drop(final)
		await until(() => b.has('box')?.x === 300 && b.previews.length === 0, 4000)
		const played = since(b, (frame) => (frame.find((el) => el.id === 'box')?.x ?? 0) > 0).map((frame) => frame.find((el) => el.id === 'box')!.x)
		console.log(`move: ${played.length} frames drawn on the other device, ${new Set(played).size} positions`)
		// Smooth: far more positions than the ~6 packets that carried them.
		expect(new Set(played).size).toBeGreaterThan(15)
		// Never back where it started (no flicker at the drop), and never moving backwards.
		for (let i = 1; i < played.length; i++) expect(played[i]).toBeGreaterThanOrEqual(played[i - 1] - 0.01)
		expect(played.at(-1)).toBe(300)
		close()
	}, 20_000)

	test('a stroke grows as it is drawn, and stays when the committed stroke with its id arrives', async () => {
		const { a, b, close } = await bothOpen('Stroke.md', [])
		const strokeOf = (n: number): StrokeElement => ({ id: 'ink', type: 'stroke', x: 0, y: 0, w: n, h: 1, size: 4, points: Array.from({ length: n }, (_, i) => [i, Math.sin(i / 3), 0.5, 0]) as StrokeElement['points'] })
		await gesture(a, 500, (f) => {
			const n = 2 + Math.round(60 * f)
			return { at: { x: n, y: 0 }, hand: heldDraft('stroke', [strokeOf(n)]) }
		})
		await until(() => ((b.shows('ink') as StrokeElement | undefined)?.points.length ?? 0) > 30)
		expect(b.has('ink')).toBeUndefined()
		const grew = since(b, (frame) => frame.some((el) => el.id === 'ink')).map((frame) => (frame.find((el) => el.id === 'ink') as StrokeElement | undefined)?.points.length ?? 0)
		expect(new Set(grew).size).toBeGreaterThan(5)
		a.view.commit((els) => [...els, strokeOf(62)])
		a.inHand = null
		a.presence.drop(heldDraft('stroke', [strokeOf(62)]))
		await until(() => !!b.has('ink') && b.previews.length === 0, 4000)
		// From its first frame on, the stroke never vanished.
		for (const frame of since(b, (f) => f.some((el) => el.id === 'ink'))) expect(frame.some((el) => el.id === 'ink')).toBe(true)
		close()
	}, 20_000)

	test('text typed into a new box shows letter by letter, the box with it, before editing ends', async () => {
		const { a, b, close } = await bothOpen('Text.md', [])
		const box = (text: string) => rect('t', { type: 'text', w: 10 + text.length * 10, h: 30, text })
		a.mine = new Set(['t'])
		a.inHand = heldDraft('text', [box('')])
		a.presence.nudge()
		const word = 'Hello there'
		for (let i = 1; i <= word.length; i++) {
			a.inHand = heldDraft('text', [box(word.slice(0, i))])
			await sleep(60)
		}
		await until(() => b.shows('t')?.text === word)
		const typed = [...new Set(since(b, (f) => f.some((el) => el.id === 't')).map((f) => f.find((el) => el.id === 't')?.text))]
		console.log(`typing: the other device showed ${typed.length} texts on the way`)
		expect(typed.length).toBeGreaterThan(4)
		expect(b.has('t')).toBeUndefined()
		// Editing ends: committed (trimmed, as `finishEditing` does), then dropped.
		a.view.commit((els) => [...els, box(word)])
		a.inHand = null
		a.presence.drop(heldDraft('text', [box(word)]))
		await until(() => b.has('t')?.text === word && b.previews.length === 0, 4000)
		close()
	}, 20_000)

	test('resize, rotate, create, a line drawn, a label, the eraser and a frame’s name: each shows mid-gesture, never in the note', async () => {
		const line: PathElement = { id: 'l', type: 'line', x: 0, y: 200, w: 100, h: 0, points: [[0, 0], [100, 0]], text: 'label', labelAt: 0.5 }
		const start = [rect('r'), rect('frame', { type: 'frame', x: 300, name: 'Frame 1' }), line, rect('gone', { x: 600 })]
		const { a, b, close } = await bothOpen('Kinds.md', start)
		const cases: { name: string; after: (els: DrawingElement[]) => DrawingElement[]; g: Parameters<typeof elementsDraft>[0] | 'rename'; check: (b: Editor) => boolean }[] = [
			{ name: 'resize', g: 'resize', after: (els) => els.map((el) => (el.id === 'r' ? { ...el, w: 180 } : el)), check: (e) => e.shows('r')?.w === 180 },
			{ name: 'rotate', g: 'rotate', after: (els) => els.map((el) => (el.id === 'r' ? { ...el, angle: 30 } : el)), check: (e) => e.shows('r')?.angle === 30 },
			{ name: 'create', g: 'create', after: (els) => [...els, rect('new', { x: 50, y: 400 })], check: (e) => !!e.shows('new') },
			{ name: 'path', g: 'path', after: (els) => [...els, { ...line, id: 'l2', text: undefined, labelAt: undefined, y: 300 }], check: (e) => !!e.shows('l2') },
			{ name: 'label', g: 'label', after: (els) => els.map((el) => (el.id === 'l' ? { ...el, labelAt: 0.9 } : el)), check: (e) => (e.shows('l') as PathElement | undefined)?.labelAt === 0.9 },
			{ name: 'erase', g: 'erase', after: (els) => els.filter((el) => el.id !== 'gone'), check: (e) => !e.shows('gone') },
			{ name: 'rename', g: 'rename', after: (els) => els.map((el) => (el.id === 'frame' ? { ...el, name: 'Plans' } : el)), check: (e) => (e.shows('frame') as BoxElement | undefined)?.name === 'Plans' }
		]
		for (const c of cases) {
			const before = a.view.elements
			const now = c.after(before)
			a.inHand = c.g === 'rename' ? heldDraft('rename', now.filter((el) => el.id === 'frame')) : elementsDraft(c.g, before, now)
			a.presence.nudge()
			a.presence.point({ x: 1, y: 1 })
			await until(() => c.check(b), 3000).catch(() => {
				throw new Error(`${c.name}: never shown on the other device`)
			})
			// Not in the note on either device.
			expect({ name: c.name, note: serializeDrawing(readDrawingNote(b.view.data).drawing) }).toEqual({ name: c.name, note: serializeDrawing(readDrawingNote(note(start)).drawing) })
			a.inHand = null
			a.presence.cancel()
			await until(() => b.previews.length === 0, 2000)
		}
		close()
	}, 30_000)

	test('a mind map idea dragged: it and the ideas under it move, and the layout leaves them where they’re held', async () => {
		const idea = (id: string, parent: string | undefined, x: number): BoxElement => rect(id, { x, mind: parent ? { parent, order: 0 } : { layout: 'free' } })
		const { a, b, close } = await bothOpen('Mind.md', [idea('root', undefined, 0), idea('child', 'root', 200), idea('leaf', 'child', 400)])
		a.selected = ['child']
		a.presence.changed()
		const ids = movingIds(a.view.elements, new Set(a.selected))
		expect(ids).toEqual(new Set(['child', 'leaf']))
		const before = a.view.elements
		await gesture(a, 300, (f) => ({ at: { x: 0, y: 0 }, hand: moveDraft(before, ids, 0, 100 * f || 1), offset: { dx: 0, dy: 100 * f || 1 } }))
		await until(() => (b.shows('leaf')?.y ?? 0) > 50)
		const shown = withPreviews(b.view.elements, b.previews, new Set())!
		expect(shown.moving).toEqual(new Set(['child', 'leaf']))
		expect(b.shows('root')?.y).toBe(0)
		a.inHand = null
		a.presence.cancel()
		await until(() => b.previews.length === 0)
		close()
	}, 20_000)
})

describe('the drop: handed over to the note’s own change, whichever arrives first', () => {
	test('the drop arriving well before the change: the preview stays, at the drop, until the change comes', async () => {
		const { a, b, close } = await bothOpen('DropFirst.md', [rect('box')])
		const before = a.view.elements
		const draftAt = (x: number) => elementsDraft('resize', before, before.map((el) => ({ ...el, w: x })))
		await gesture(a, 200, (f) => ({ at: { x: 0, y: 0 }, hand: draftAt(100 + 100 * f) }))
		a.inHand = null
		a.presence.drop(draftAt(200)!)
		// The change goes only after the awareness had time to arrive and the playback to reach the drop.
		await sleep(600)
		expect(b.has('box')!.w).toBe(100)
		expect(b.shows('box')!.w).toBe(200)
		a.view.commit((els) => els.map((el) => ({ ...el, w: 200 })))
		await until(() => b.has('box')!.w === 200 && b.previews.length === 0, 3000)
		const widths = since(b, (f) => f[0].w === 200).map((f) => f[0].w)
		expect(widths.every((w) => w === 200)).toBe(true)
		close()
	}, 20_000)

	test('the change arriving before the drop: nothing moves twice or flicks back', async () => {
		const { a, b, close } = await bothOpen('ChangeFirst.md', [rect('box')])
		a.selected = ['box']
		a.presence.changed()
		const before = a.view.elements
		await gesture(a, 300, (f) => ({ at: { x: 0, y: 0 }, hand: moveDraft(before, new Set(['box']), 200 * f || 1, 0), offset: { dx: 200 * f || 1, dy: 0 } }))
		a.view.commit((els) => els.map((el) => ({ ...el, x: 200 })))
		await until(() => b.has('box')!.x === 200, 3000)
		await sleep(200)
		a.inHand = null
		a.presence.drop(moveDraft(before, new Set(['box']), 200, 0)!)
		await until(() => b.previews.length === 0, 3000)
		const xs = since(b, (f) => f[0].x > 0).map((f) => f[0].x)
		for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThanOrEqual(xs[i - 1] - 0.01)
		expect(Math.max(...xs)).toBe(200)
		close()
	}, 20_000)

	test('a drop whose change never comes (refused, or lost) goes after the linger', async () => {
		const { a, b, close } = await bothOpen('Lost.md', [rect('box')])
		const before = a.view.elements
		a.inHand = elementsDraft('resize', before, before.map((el) => ({ ...el, w: 300 })))
		a.presence.nudge()
		await until(() => b.shows('box')!.w === 300)
		a.inHand = null
		a.presence.drop(elementsDraft('resize', before, before.map((el) => ({ ...el, w: 300 })))!)
		await sleep(dropLingerMs + 500)
		expect(b.previews).toHaveLength(0)
		expect(b.shows('box')!.w).toBe(100)
		close()
	}, 20_000)
})

describe('two people dragging the same element (no lock)', () => {
	test('each sees their own drag win while dragging; both drops land and both devices end on the same one', async () => {
		const { a, b, close } = await bothOpen('Both.md', [rect('box'), rect('other', { x: 500 })])
		for (const e of [a, b]) {
			e.selected = ['box']
			e.mine = new Set(['box'])
			e.presence.changed()
		}
		const before = a.view.elements
		const drag = (e: Editor, to: number) =>
			gesture(e, 400, (f) => ({ at: { x: 0, y: 0 }, hand: moveDraft(before, new Set(['box']), to * f || 1, 0), offset: { dx: to * f || 1, dy: 0 } }))
		await Promise.all([drag(a, 300), drag(b, -300)])
		// While dragging, each draws the box where they have it (the peer's preview doesn't fight it).
		expect(a.shows('box')!.x).toBe(0)
		expect(b.shows('box')!.x).toBe(0)
		// Both drop within a few ms of each other.
		a.view.commit((els) => els.map((el) => (el.id === 'box' ? { ...el, x: 300 } : el)))
		b.view.commit((els) => els.map((el) => (el.id === 'box' ? { ...el, x: -300 } : el)))
		for (const e of [a, b]) {
			const final = e.inHand!
			e.inHand = null
			e.mine = new Set()
			e.presence.drop(final)
		}
		const shared = (e: Editor) => joinTexts(e.note.segments())
		await until(() => shared(a) === shared(b) && a.has('box')?.x === b.has('box')?.x && a.previews.length === 0 && b.previews.length === 0, 6000)
		const x = a.has('box')!.x
		console.log(`both dragged: both devices ended with x = ${x}`)
		expect([300, -300]).toContain(x)
		expect(a.shows('box')!.x).toBe(x)
		expect(b.shows('box')!.x).toBe(x)
		expect(a.has('other')!.x).toBe(500)
		close()
	}, 20_000)
})

describe('a device gone mid-gesture leaves no ghost', () => {
	test('its preview goes within the timeout, though its awareness stays for 30 s', async () => {
		const { a, b, close } = await bothOpen('Ghost.md', [rect('box')])
		const before = a.view.elements
		a.inHand = elementsDraft('resize', before, before.map((el) => ({ ...el, w: 250 })))
		a.presence.nudge()
		await until(() => b.shows('box')!.w === 250)
		// Held still, it stays: heartbeats.
		await sleep(draftTimeoutMs + 500)
		expect(b.shows('box')!.w).toBe(250)
		const gone = performance.now()
		await offline(laptop)
		await until(() => b.shows('box')!.w === 100, draftTimeoutMs + 1500)
		const took = performance.now() - gone
		console.log(`a device gone mid-gesture: its preview went after ${took.toFixed(0)} ms`)
		// (Nothing told the other device it left: its awareness is still there.)
		expect(b.note.awareness.getStates().has(a.note.awareness.clientID)).toBe(true)
		expect(took).toBeLessThan(draftTimeoutMs + 1000)
		close()
		await online(laptop)
	}, 30_000)
})
