import { afterEach, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { handClock } from '../testing/hand-clock'
import { DRAFT_FIELD, type Draft } from './live-view'
import { playoutMs, PeerTimeline, presencePublisher } from './live-presence'

/*
	Presence behaviour the mutation run on `live/drawings` (116b55ce) found no test of: each case here is the one
	that fails when its mutant (named in the case) is put back. `live-presence.test.ts` holds the rest.
*/

const made: Awareness[] = []
/** A real y-protocols awareness, destroyed after the test. */
const awareness = () => {
	const a = new Awareness(new Y.Doc())
	made.push(a)
	return a
}
afterEach(() => {
	for (const a of made.splice(0)) a.destroy()
})

/** A publisher on a hand clock, its source, and every draft field it put into the awareness. */
function publishing() {
	const own = awareness()
	own.setLocalStateField('user', { name: 'Arthur', color: '#3949ab' })
	const drafts: (Draft | null)[] = []
	own.on('update', () => drafts.push((own.getLocalState()?.[DRAFT_FIELD] ?? null) as Draft | null))
	const clock = handClock()
	const source = { body: null as unknown }
	const publisher = presencePublisher(own, { kind: 'test', place: () => null, draft: () => source.body }, clock)
	return { drafts, clock, source, publisher }
}

describe('sending: drafts', () => {
	test('a drop goes out as dropped, with its final body, even while the view already holds the next thing (M16)', () => {
		const { drafts, clock, source, publisher } = publishing()
		source.body = { text: 'A' }
		publisher.nudge()
		const held = drafts.at(-1)!
		expect(held).toMatchObject({ state: 'held', body: { text: 'A' } })
		clock.advance(40)
		// Going straight from one text box to the next: the editor's cleanup drops A when it already has B in hand.
		source.body = { text: 'B' }
		publisher.drop({ text: 'A typed' })
		expect(drafts.at(-1)).toMatchObject({ seq: held.seq, state: 'dropped', body: { text: 'A typed' } })
		// (B is its own draft once the view says so.)
		publisher.nudge()
		expect(drafts.at(-1)).toMatchObject({ state: 'held', body: { text: 'B' } })
		expect(drafts.at(-1)!.seq).not.toBe(held.seq)
	})
})

describe('playing back: the clock gap', () => {
	test('a slower route is adopted once the quick early trips have left the window (M19), so playback never runs ahead', () => {
		const tl = new PeerTimeline()
		// One quick packet (their 0 is this side's 0), then the route slows: every trip takes 100 ms from then on.
		tl.take(0, { motion: { seq: 1, at: 0, samples: [[0, 0]] } })
		for (let at = 100; at <= 2400; at += 100) tl.take(at + 100, { motion: { seq: 1, at, samples: [[at, at]] } })
		// 24 slow packets: more than the window (20), so the quick one is forgotten and the gap is 100. At 2450 here
		// it's 2350 there, and the moment shown is `playoutMs` before that.
		expect(tl.pointAt(2450)).toEqual([2350 - playoutMs])
	})
})
