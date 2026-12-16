import { afterEach, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { PLACE_FIELD, type Peer, type Place } from '../../shared/live-view'
import type { BoxElement, DrawingElement } from './model'
import { drawingPlace, drawingPlaceOf, hereText, labelInk, onScreen, peerMarks, placePublisher, pointerInterval, watchPeers, type PublishClock } from './presence'

const rect = (id: string, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x: 10, y: 20, w: 100, h: 50, ...over })
const peer = (place: Place | null, over: Partial<Peer> = {}): Peer => ({ id: 7, name: 'Basia', color: '#ffcc00', place, ...over })
const camera = { x: 100, y: 50, zoom: 2 }

/** Awarenesses made by a test, destroyed after it (each keeps a timer running). */
const made: Awareness[] = []
const awareness = () => {
	const a = new Awareness(new Y.Doc())
	made.push(a)
	return a
}
afterEach(() => {
	for (const a of made.splice(0)) a.destroy()
})

/** A clock a test moves by hand (`advance`), running the publisher's timers as their time comes. */
function handClock(): PublishClock & { advance(ms: number): void } {
	let now = 0
	const timers: { at: number; fn: () => void; live: boolean }[] = []
	return {
		now: () => now,
		later(fn, ms) {
			const timer = { at: now + ms, fn, live: true }
			timers.push(timer)
			return () => (timer.live = false)
		},
		advance(ms) {
			const end = now + ms
			for (;;) {
				const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
				if (!due) break
				now = due.at
				due.live = false
				due.fn()
			}
			now = end
		}
	}
}

/** A publisher on a hand clock, and every place it put into the awareness. */
function publishing() {
	const own = awareness()
	const sent: unknown[] = []
	own.on('change', () => sent.push(own.getLocalState()?.[PLACE_FIELD]))
	const clock = handClock()
	return { own, sent, clock, publisher: placePublisher(own, clock) }
}

describe('this person’s place', () => {
	test('is the pointer in world coordinates and the selection, sorted', () => {
		expect(drawingPlace({ x: 3, y: 4 }, new Set(['b', 'a']))).toEqual({ kind: 'drawing', x: 3, y: 4, selected: ['a', 'b'] })
	})

	test('off the canvas, the pointer is null', () => {
		expect(drawingPlace(null, [])).toEqual({ kind: 'drawing', x: null, y: null, selected: [] })
	})

	test('goes into the awareness once per change, and leaves with the drawing', () => {
		const { own, sent, clock, publisher } = publishing()
		publisher.publish(drawingPlace({ x: 1, y: 2 }, ['a']))
		publisher.publish(drawingPlace({ x: 1, y: 2 }, ['a']))
		clock.advance(pointerInterval)
		publisher.publish(drawingPlace({ x: 1, y: 3 }, ['a']))
		expect(sent).toEqual([
			{ kind: 'drawing', x: 1, y: 2, selected: ['a'] },
			{ kind: 'drawing', x: 1, y: 3, selected: ['a'] }
		])
		publisher.leave()
		expect(own.getLocalState()?.[PLACE_FIELD]).toBeNull()
	})

	test('a pointer moving goes out at most every pointerInterval, its latest place last', () => {
		const { sent, clock, publisher } = publishing()
		// A second of a mouse moving at 60 frames a second.
		for (let frame = 0; frame < 60; frame++) {
			publisher.publish(drawingPlace({ x: frame, y: 0 }, []))
			clock.advance(1000 / 60)
		}
		clock.advance(pointerInterval)
		expect(sent.length).toBeLessThanOrEqual(Math.ceil(1000 / pointerInterval) + 1)
		expect(sent.at(-1)).toEqual({ kind: 'drawing', x: 59, y: 0, selected: [] })
	})

	test('a move sooner than pointerInterval waits, and only the latest waiting goes', () => {
		const { sent, clock, publisher } = publishing()
		publisher.publish(drawingPlace({ x: 0, y: 0 }, []))
		clock.advance(30)
		publisher.publish(drawingPlace({ x: 1, y: 0 }, []))
		publisher.publish(drawingPlace({ x: 2, y: 0 }, []))
		expect(sent).toHaveLength(1)
		clock.advance(pointerInterval - 30)
		expect(sent).toEqual([drawingPlace({ x: 0, y: 0 }, []), drawingPlace({ x: 2, y: 0 }, [])])
	})

	test('a changed selection goes at once, the pointer with it, and nothing waiting follows', () => {
		const { sent, clock, publisher } = publishing()
		publisher.publish(drawingPlace({ x: 0, y: 0 }, []))
		publisher.publish(drawingPlace({ x: 1, y: 0 }, []))
		publisher.publish(drawingPlace({ x: 2, y: 0 }, ['a']))
		expect(sent).toEqual([drawingPlace({ x: 0, y: 0 }, []), drawingPlace({ x: 2, y: 0 }, ['a'])])
		clock.advance(pointerInterval * 2)
		expect(sent).toHaveLength(2)
	})

	test('leaving drops a move waiting to go', () => {
		const { own, sent, clock, publisher } = publishing()
		publisher.publish(drawingPlace({ x: 0, y: 0 }, []))
		publisher.publish(drawingPlace({ x: 1, y: 0 }, []))
		publisher.leave()
		clock.advance(pointerInterval * 2)
		expect(sent.at(-1)).toBeNull()
		expect(own.getLocalState()?.[PLACE_FIELD]).toBeNull()
	})
})

describe('others’ places, drawn', () => {
	test('a pointer is at its world point through the camera', () => {
		expect(onScreen({ x: 10, y: 20 }, camera)).toEqual({ x: 120, y: 90 })
		const [mark] = peerMarks([peer({ kind: 'drawing', x: 10, y: 20, selected: [] })], camera, new Map())
		expect(mark.cursor).toEqual({ x: 120, y: 90 })
		// Panned and zoomed out: it stays on the same spot of the drawing.
		const [moved] = peerMarks([peer({ kind: 'drawing', x: 10, y: 20, selected: [] })], { x: -40, y: 0, zoom: 0.5 }, new Map())
		expect(moved.cursor).toEqual({ x: -35, y: 10 })
	})

	test('no cursor while their pointer is off the canvas', () => {
		const [mark] = peerMarks([peer({ kind: 'drawing', x: null, y: null, selected: [] })], camera, new Map())
		expect(mark.cursor).toBeNull()
	})

	test('their selection is outlined, standing off it, through the camera; ids not in this drawing are left out', () => {
		const elements = new Map<string, DrawingElement>([['a', rect('a')]])
		const [mark] = peerMarks([peer({ kind: 'drawing', x: null, y: null, selected: ['a', 'gone'] })], camera, elements)
		expect(mark.outlines).toEqual([{ id: 'a', x: 116, y: 86, w: 208, h: 108, angle: 0 }])
	})

	test('a turned shape is outlined turned', () => {
		const elements = new Map<string, DrawingElement>([['a', rect('a', { angle: 30 })]])
		const [mark] = peerMarks([peer({ kind: 'drawing', x: null, y: null, selected: ['a'] })], camera, elements)
		expect(mark.outlines[0]).toMatchObject({ x: 116, y: 86, angle: 30 })
	})

	test('a place that isn’t a drawing’s, or is malformed, draws nothing or no cursor', () => {
		expect(peerMarks([peer(null), peer({ kind: 'sheet', sheet: 's', ranges: [], row: 0, col: 0, editing: false })], camera, new Map())).toEqual([])
		const odd = { kind: 'drawing', x: 'NaN', y: Infinity, selected: [3, 'a'] } as unknown as Place
		expect(drawingPlaceOf(odd)).toEqual({ kind: 'drawing', x: null, y: null, selected: ['a'] })
	})

	test('an id sent more than once is outlined once (the outlines are keyed by id)', () => {
		const repeated = { kind: 'drawing', x: null, y: null, selected: ['a', 'b', 'a', 'a'] } as Place
		expect(drawingPlaceOf(repeated)?.selected).toEqual(['a', 'b'])
		const elements = new Map<string, DrawingElement>([['a', rect('a')]])
		expect(peerMarks([peer(repeated)], camera, elements)[0].outlines.map((o) => o.id)).toEqual(['a'])
	})

	test('the name tag’s text is readable on their colour', () => {
		expect(labelInk('#ffcc00')).toBe('#000000')
		expect(labelInk('#1e3a8a')).toBe('#ffffff')
		expect(peerMarks([peer({ kind: 'drawing', x: 0, y: 0, selected: [] }, { color: '#1e3a8a' })], camera, new Map())[0].ink).toBe('#ffffff')
	})

	test('a screen reader hears who is here', () => {
		const marks = peerMarks([peer({ kind: 'drawing', x: null, y: null, selected: [] }), peer({ kind: 'drawing', x: null, y: null, selected: [] }, { id: 8, name: 'Tom' })], camera, new Map())
		expect(hereText(marks)).toBe('Basia and Tom are here')
		expect(hereText(marks.slice(0, 1))).toBe('Basia is here')
		expect(hereText([])).toBe('')
	})
})

describe('following the others', () => {
	test('hears someone arrive and move, not this person’s own place going out', () => {
		const own = awareness()
		const other = awareness()
		const seen: Peer[][] = []
		const stop = watchPeers(own, (peers) => seen.push(peers))
		expect(seen).toEqual([[]])

		placePublisher(own).publish(drawingPlace({ x: 1, y: 1 }, []))
		expect(seen.length).toBe(1)

		other.setLocalStateField('user', { name: 'Basia', color: '#ff0000' })
		other.setLocalStateField(PLACE_FIELD, drawingPlace({ x: 5, y: 6 }, ['a']))
		applyAwarenessUpdate(own, encodeAwarenessUpdate(other, [other.clientID]), 'remote')
		expect(seen.at(-1)).toEqual([{ id: other.clientID, name: 'Basia', color: '#ff0000', place: { kind: 'drawing', x: 5, y: 6, selected: ['a'] } }])

		stop()
		other.setLocalStateField(PLACE_FIELD, drawingPlace({ x: 7, y: 6 }, []))
		applyAwarenessUpdate(own, encodeAwarenessUpdate(other, [other.clientID]), 'remote')
		expect(seen.length).toBe(2)
	})
})
