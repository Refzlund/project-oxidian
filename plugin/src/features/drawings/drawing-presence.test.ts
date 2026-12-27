import { afterEach, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { packetMs, playoutMs } from '../../shared/live-presence'
import { DRAFT_FIELD, MOTION_FIELD, PLACE_FIELD, type Draft, type Motion, type PropertiesWait } from '../../shared/live-view'
import { handClock } from '../../testing/hand-clock'
import { DrawingPresence } from './drawing-presence'
import { heldDraft, type DrawingDraftBody, type Preview } from './live-drafts'
import type { BoxElement, DrawingElement } from './model'
import { worldSpace, type SharedSpace } from './presence'

/*
	A drawing's presence in a host's own space (a PDF: a page and a spot on it), between two editors whose
	awarenesses pass every update to each other, on one clock the test moves by hand. `live-drafts.test.ts` checks
	the space's conversions on their own; this runs them through `DrawingPresence`, as the editor does.
*/

/** Pages 1000 high, laid out one under another here (as `live-drafts.test.ts`'s). */
const pages: SharedSpace = {
	kind: 'pdf',
	pointOut: (p) => [Math.floor(p.y / 1000), p.x, p.y % 1000],
	pointIn: (v) => ({ x: v[1], y: v[0] * 1000 + v[2] }),
	elementsOut: (els) => els.map((el) => ({ page: Math.floor(el.y / 1000), el: { ...el, y: el.y % 1000 } })),
	elementsIn: (sent) => (Array.isArray(sent) ? sent.map((s: { page: number; el: DrawingElement }) => ({ ...s.el, y: s.page * 1000 + s.el.y })) : null)
}

const rect = (id: string, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x: 0, y: 0, w: 100, h: 50, ...over })

const made: Awareness[] = []
afterEach(() => {
	for (const a of made.splice(0)) a.destroy()
})

/** Two editors in `pages`, their awarenesses joined: the sender's hand (set by the test), and what the receiver shows. */
function twoEditors(space = pages) {
	const [mine, theirs] = [new Awareness(new Y.Doc()), new Awareness(new Y.Doc())]
	made.push(mine, theirs)
	for (const [from, to] of [
		[mine, theirs],
		[theirs, mine]
	])
		from.on('update', (_: unknown, origin: unknown) => {
			if (origin !== 'remote') applyAwarenessUpdate(to, encodeAwarenessUpdate(from, [from.clientID]), 'remote')
		})
	// (Both are there for each other, as whoever opens a note says who they are.)
	for (const a of [mine, theirs]) a.setLocalStateField('user', { name: 'Someone' })
	const clock = handClock()
	const clocks = { sending: clock, playing: clock }
	const hand = { body: null as DrawingDraftBody | null }
	const own = { waits: null as PropertiesWait }
	const sender = new DrawingPresence(mine, { selected: () => ['t'], inHand: () => hand.body, elements: () => [], waitsFor: () => own.waits }, () => {}, space, clocks)
	let shown: Preview[] = []
	const receiver = new DrawingPresence(theirs, { selected: () => [], inHand: () => null, elements: () => [], waitsFor: () => null }, (_, previews) => (shown = previews), pages, clocks)
	/** Every motion the sender put into its awareness. */
	const motions: Motion[] = []
	mine.on('update', () => {
		const motion = mine.getLocalState()?.[MOTION_FIELD] as Motion | null | undefined
		if (motion) motions.push(motion)
	})
	return {
		mine,
		clock,
		hand,
		own,
		draft: () => mine.getLocalState()?.[DRAFT_FIELD] as Draft | null | undefined,
		sender,
		motions,
		shown: () => shown,
		done: () => {
			sender.leave()
			receiver.leave()
		}
	}
}

describe('a drawing’s presence in a host’s space', () => {
	test('the pointer onto another page starts a new run of motion, so the others see it jump there (M49)', () => {
		const { clock, sender, motions, done } = twoEditors()
		sender.point({ x: 5, y: 1500 })
		clock.advance(20)
		sender.point({ x: 6, y: 1510 })
		clock.advance(packetMs + 10)
		// (The premise: on one page, one run.)
		expect(new Set(motions.map((m) => m.seq)).size).toBe(1)
		sender.point({ x: 5, y: 2500 })
		clock.advance(packetMs + 10)
		const runs = [...new Set(motions.map((m) => m.seq))]
		expect(runs).toHaveLength(2)
		// The new run carries only the new page's sample: nothing joins one page to the other.
		expect(motions.filter((m) => m.seq === runs[1]).flatMap((m) => m.samples.map((s) => s[1]))).toEqual([2])
		done()
	})

	test('what’s in hand, and its drop, go in the space, and the others show them where they are (M50)', () => {
		const { clock, hand, sender, shown, done } = twoEditors()
		// A text on page 1 (world y 1500), typed, then committed at page 1's y 520.
		hand.body = heldDraft('text', [rect('t', { y: 1500, text: 'Hi' })])
		sender.nudge()
		clock.advance(playoutMs + 20)
		expect(shown()).toEqual([{ kind: 'put', put: [rect('t', { y: 1500, text: 'Hi' })], gone: [] }])
		hand.body = null
		sender.drop(heldDraft('text', [rect('t', { y: 1520, text: 'Hello' })]))
		// Playback has reached the drop: what's shown is the drop itself, as this device places it.
		clock.advance(playoutMs + 100)
		const previews = shown()
		expect(previews).toHaveLength(1)
		expect(previews[0]).toMatchObject({ kind: 'put', put: [{ id: 't', y: 1520, text: 'Hello' }] })
		done()
	})

	test('what’s in hand is taken back while the note’s own properties wait, and rests with its window left', () => {
		const { clock, hand, own, sender, draft, done } = twoEditors()
		hand.body = heldDraft('text', [rect('t', { text: 'Hi' })])
		sender.nudge()
		expect(draft()).toMatchObject({ state: 'held' })
		expect(draft()?.rests).toBeUndefined()

		own.waits = 'unsent'
		clock.advance(packetMs + 10)
		expect(draft()).toBeNull()

		own.waits = null
		clock.advance(packetMs + 10)
		expect(draft()).toMatchObject({ state: 'held' })
		done()
	})

	test.each([['a PDF', pages], ['a drawing', worldSpace]] as const)('while it waits the pointer isn’t there, and comes back with it (%s)', (_, space) => {
		const { mine, clock, hand, own, sender, motions, done } = twoEditors(space)
		const place = () => mine.getLocalState()?.[PLACE_FIELD] as { at?: number[] | null; x?: number | null; selected: string[] }
		const across = () => (space === pages ? place().at?.[1] : place().x) ?? null
		own.waits = 'unsent'
		sender.point({ x: 1, y: 10 })
		clock.advance(packetMs)
		expect(across()).toBe(1)
		// (What is selected on a PDF is in its note, whose properties wait.)
		expect(place().selected).toEqual(space === pages ? [] : ['t'])
		hand.body = heldDraft('stroke', [rect('s')])
		sender.nudge()
		const before = motions.length
		for (const x of [2, 3, 4]) {
			sender.point({ x, y: 10 })
			clock.advance(packetMs)
		}
		expect(across()).toBeNull()
		expect(motions).toHaveLength(before)
		own.waits = null
		clock.advance(packetMs)
		expect(across()).toBe(4)
		expect(place().selected).toEqual(['t'])
		done()
	})

	test('what’s made here stays here: the others get the pointer, and nothing of what is selected or in hand', () => {
		const { mine, clock, hand, sender, motions, shown, done } = twoEditors({ ...pages, keepsMarks: () => true })
		const sent: string[] = []
		mine.on('update', () => sent.push(JSON.stringify({ ...mine.getLocalState(), user: null })))
		sender.point({ x: 1, y: 10 })
		clock.advance(packetMs * 2)
		hand.body = heldDraft('text', [rect('t', { y: 1500, text: 'Hi' })])
		sender.nudge()
		sender.point({ x: 2, y: 20 })
		clock.advance(playoutMs + 20)
		expect(shown()).toEqual([])
		sender.drop(heldDraft('text', [rect('t', { y: 1520, text: 'Hello' })]))
		hand.body = null
		clock.advance(packetMs * 2)
		sender.point({ x: 3, y: 30 })
		clock.advance(playoutMs + 100)
		expect(shown()).toEqual([])
		expect(sent.length).toBeGreaterThan(2)
		expect(sent.filter((one) => /"t"|Hi|Hello/.test(one))).toEqual([])
		// (Its place goes too: gone while something is in hand.)
		expect(motions.flatMap((m) => m.samples.map((s) => s[2])).filter((x) => x === 2)).toEqual([])
		expect(motions.at(-1)?.samples.at(-1)?.[2]).toBe(3)
		done()
	})
})
