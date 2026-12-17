import { describe, expect, test } from 'bun:test'
import { supporterLook, switchedText, tapAbout, TAPS_TO_SWITCH } from './about-taps'

/** Taps About `times` times from nothing with the look `lookNow` in effect; returns every tap's outcome. */
function tapsFromZero(times: number, lookNow = false) {
	const out = []
	let count = 0
	for (let i = 0; i < times; i++) {
		const tap = tapAbout(count, lookNow)
		out.push(tap)
		count = tap.count
	}
	return out
}

describe('tapping About', () => {
	test('the tenth tap switches, and only the tenth', () => {
		const taps = tapsFromZero(TAPS_TO_SWITCH)
		expect(taps.map((t) => t.switchTo !== null)).toEqual([false, false, false, false, false, false, false, false, false, true])
	})

	test('it counts down from the seventh tap', () => {
		expect(tapsFromZero(TAPS_TO_SWITCH).map((t) => t.countdown)).toEqual([null, null, null, null, null, null, '3 more taps', '2 more taps', '1 more tap', null])
	})

	test('after switching it starts over, so ten more switch it back', () => {
		const taps = tapsFromZero(TAPS_TO_SWITCH * 2)
		expect(taps.filter((t) => t.switchTo !== null)).toHaveLength(2)
		expect(taps[TAPS_TO_SWITCH - 1].count).toBe(0)
	})

	test('it flips the look in effect, paid or not', () => {
		// The free APK, never switched: off, so the tenth tap turns it on.
		expect(tapsFromZero(TAPS_TO_SWITCH, supporterLook(undefined, 'direct')).at(-1)?.switchTo).toBe(true)
		// The Play build, never switched: nothing saved, yet the look is on, so the tenth tap turns it OFF.
		expect(tapsFromZero(TAPS_TO_SWITCH, supporterLook(undefined, 'play')).at(-1)?.switchTo).toBe(false)
		// Once switched, the saved choice wins over the build.
		expect(tapsFromZero(TAPS_TO_SWITCH, supporterLook(false, 'play')).at(-1)?.switchTo).toBe(true)
		expect(tapsFromZero(TAPS_TO_SWITCH, supporterLook(true, 'direct')).at(-1)?.switchTo).toBe(false)
	})

	test('the notice says which way it went', () => {
		expect(switchedText(true)).toBe('Supporter look on')
		expect(switchedText(false)).toBe('Supporter look off')
	})
})

describe('the supporter look in effect', () => {
	test('on in the Play build and off in the free APK until switched, then as switched', () => {
		expect(supporterLook(undefined, 'play')).toBe(true)
		expect(supporterLook(undefined, 'direct')).toBe(false)
		// Before the status has loaded: off, never a flash of gold in the free APK.
		expect(supporterLook(undefined, undefined)).toBe(false)
		expect(supporterLook(false, 'play')).toBe(false)
		expect(supporterLook(true, 'direct')).toBe(true)
	})
})
