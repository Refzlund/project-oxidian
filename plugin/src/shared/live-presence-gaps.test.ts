import { afterEach, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { handClock } from '../testing/hand-clock'
import { DRAFT_FIELD, MOTION_FIELD, type Draft } from './live-view'
import { draftTimeoutMs, heartbeatMs, maxDraftChars, PeerPlayback, playoutMs, PeerTimeline, presencePublisher } from './live-presence'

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
	// (Somebody else is there: nobody is sent what is in hand otherwise.)
	const theirs = awareness()
	theirs.setLocalStateField('user', { name: 'Basia', color: '#00897b' })
	applyAwarenessUpdate(own, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'remote')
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

describe('sending: a draft too big to send', () => {
	test('goes without its body, its number and state still sent, held and dropped (M13)', () => {
		const { drafts, clock, source, publisher } = publishing()
		// A text box with a big paste: more than `maxDraftChars` as JSON.
		source.body = { text: 'x'.repeat(maxDraftChars + 1) }
		publisher.nudge()
		expect(drafts.at(-1)).toMatchObject({ state: 'held', body: null })
		const seq = drafts.at(-1)!.seq
		clock.advance(heartbeatMs + 10)
		expect(drafts.at(-1)).toMatchObject({ seq, state: 'held', body: null })
		source.body = null
		publisher.drop({ text: 'y'.repeat(maxDraftChars + 1) })
		expect(drafts.at(-1)).toMatchObject({ seq, state: 'dropped', body: null })
		// (One of exactly `maxDraftChars` after it goes whole: `{"text":"…"}` is 11 characters more than its text.)
		const fits = { text: 'z'.repeat(maxDraftChars - 11) }
		expect(JSON.stringify(fits)).toHaveLength(maxDraftChars)
		source.body = fits
		publisher.nudge()
		expect(drafts.at(-1)).toMatchObject({ state: 'held', body: fits })
		// One character more, and it goes without.
		source.body = { text: `${fits.text}z` }
		clock.advance(heartbeatMs)
		expect(drafts.at(-1)).toMatchObject({ state: 'held', body: null })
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

/** A draft snapshot for a timeline. */
const snapshot = (seq: number, t: number, at: number, state: Draft['state'] = 'held', body: unknown = { t }): Draft => ({ kind: 'test', seq, t, at, state, body })
/** `from`'s state as `to` receives it. */
const arrive = (to: Awareness, from: Awareness) => applyAwarenessUpdate(to, encodeAwarenessUpdate(from, [from.clientID]), 'remote')

describe('playing back: the pointer', () => {
	test('a new run of motion jumps when its moment comes, however soon after the last (M21)', () => {
		const tl = new PeerTimeline()
		// The pointer left and came back elsewhere 100 ms later: well inside the rest that would jump anyway (500 ms).
		tl.take(0, { motion: { seq: 1, at: 0, samples: [[0, 0]] } })
		tl.take(100, { motion: { seq: 2, at: 100, samples: [[100, 100]] } })
		// Halfway between the two moments: still where the first run ended, never on its way across.
		expect(tl.pointAt(50 + playoutMs)).toEqual([0])
		expect(tl.pointAt(100 + playoutMs)).toEqual([100])
	})
})

describe('playing back everyone in a note', () => {
	test('a peer whose draft the view refused is drawn again once they send something new (M29)', () => {
		const own = awareness()
		const bad = awareness()
		const clock = handClock()
		let last: number[] = []
		const playback = new PeerPlayback(
			own,
			(frames) => {
				for (const f of frames) for (const d of f.drafts) if ((d.newest.body as { broken?: boolean }).broken) throw new Error('a view choked on a body')
				last = frames.flatMap((f) => f.drafts.map((d) => d.seq))
			},
			clock
		)
		const log = console.error
		const errors: unknown[] = []
		console.error = (...args: unknown[]) => errors.push(args)
		try {
			bad.setLocalState({ user: { name: 'Bad', color: '#000000' }, [DRAFT_FIELD]: snapshot(1, 0, 0, 'held', { broken: true }) })
			arrive(own, bad)
			clock.advance(playoutMs + 50)
			// (The premise: their draft was refused, and left out.)
			expect(errors.length).toBeGreaterThan(0)
			expect(last).toEqual([])
			// They give it up, then start something the view can draw.
			bad.setLocalState({ user: { name: 'Bad', color: '#000000' }, [DRAFT_FIELD]: null })
			arrive(own, bad)
			clock.advance(100)
			bad.setLocalState({ user: { name: 'Bad', color: '#000000' }, [DRAFT_FIELD]: snapshot(2, 200, 200) })
			arrive(own, bad)
			clock.advance(playoutMs + 50)
		} finally {
			console.error = log
		}
		expect(last).toEqual([2])
		playback.stop()
	})

	test('a peer already in the note, holding a draft, is played back from the start, before they send again (M32)', () => {
		const own = awareness()
		const other = awareness()
		const clock = handClock()
		other.setLocalState({ user: { name: 'Basia', color: '#00ff00' }, [DRAFT_FIELD]: snapshot(3, 0, 0) })
		arrive(own, other)
		let last: number[] = []
		const playback = new PeerPlayback(own, (frames) => (last = frames.flatMap((f) => f.drafts.map((d) => d.seq))), clock)
		// Nothing more arrives: well within the draft's timeout, it's shown.
		clock.advance(playoutMs + 50)
		expect(playoutMs + 50).toBeLessThan(draftTimeoutMs)
		expect(last).toEqual([3])
		playback.stop()
	})

	test('a frame the view throws on, for no draft’s sake, stops no playback: frames go on to the last sample (M28)', () => {
		const own = awareness()
		const other = awareness()
		const clock = handClock()
		let failing = 0
		const played: number[] = []
		const playback = new PeerPlayback(
			own,
			(frames) => {
				if (failing > 0) {
					failing--
					throw new Error('the view broke on something of its own')
				}
				played.push(frames[0]?.point?.[0] ?? -1)
			},
			clock
		)
		other.setLocalState({ user: { name: 'Basia', color: '#00ff00' }, [MOTION_FIELD]: { seq: 1, at: 0, samples: [[0, 0], [100, 100]] } })
		arrive(own, other)
		clock.advance(playoutMs + 40)
		// (The premise: mid-playback, the pointer under way.)
		const mid = played.at(-1)!
		expect(mid).toBeGreaterThan(0)
		expect(mid).toBeLessThan(100)
		// The next frame throws, and so does its retry (no draft to leave out): the throw reaches the frame's caller.
		failing = 2
		expect(() => clock.advance(16)).toThrow('the view broke')
		clock.advance(300)
		expect(played.at(-1)).toBe(100)
		playback.stop()
	})
})
