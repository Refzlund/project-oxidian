/*
	The simplest answer: which numbers near a search's answer are tried, and that only a test that finds
	them no worse lets them in.
*/

import { describe, expect, test } from 'bun:test'
import { candidates, simplest } from './nice'

describe('candidates', () => {
	test('0, the whole number, then decimals of up to 7 digits, each within 1E−9 of the value', () => {
		expect(candidates(2.00000000003)).toEqual([2])
		expect(candidates(1e-12)).toEqual([0])
		expect(candidates(-1.2499999999995)).toEqual([-1.25])
		// Nothing simple that near: 0.3333333 is 3E−8 away, and 2 is 0.4 from 2.4.
		expect(candidates(0.3333333333333)).toEqual([])
		expect(candidates(2.4)).toEqual([])
		// A value already simple has nothing simpler near it but itself, which isn't a candidate.
		expect(candidates(3)).toEqual([])
	})
})

describe('simplest', () => {
	test('a coordinate takes its candidate only when the test says the point is no worse', () => {
		const flat = ([x]: readonly number[]) => (x - 2) ** 2 + 1
		expect(simplest([2.00000000003], (c, now) => flat(c) <= flat(now))).toEqual([2])
		const sharp = ([x]: readonly number[]) => (x - 2.00000000003) ** 2
		expect(simplest([2.00000000003], (c, now) => sharp(c) <= sharp(now))).toEqual([2.00000000003])
	})
})
