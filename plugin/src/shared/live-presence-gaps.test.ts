import { describe, expect, test } from 'bun:test'
import { playoutMs, PeerTimeline } from './live-presence'

/*
	Presence behaviour the mutation run on `live/drawings` (116b55ce) found no test of: each case here is the one
	that fails when its mutant (named in the case) is put back. `live-presence.test.ts` holds the rest.
*/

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
