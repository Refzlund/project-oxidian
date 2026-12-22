import { describe, expect, test } from 'bun:test'
import { letterAt, lettersCut, shareIn } from './letters'
import type { UserRect } from './types'

/*
	Which letters of the text a mark takes whole beside a part's old place. The letters here are 10 points in size and 6 wide,
	on a line at 100: their ink goes up to 107.2.
*/

/** A letter that begins at `x`; turned a quarter about where it begins when told. */
const letter = (char: string, x = 100, isTurned = false) => {
	const place = (along: number, up: number) => (isTurned ? { x: x - up * 10, y: 100 + along * 6 } : { x: x + along * 6, y: 100 + up * 10 })
	const type: UserRect = isTurned ? [x - 10, 100, x + 2.5, 106] : [x, 97.5, x + 6, 110]
	return letterAt(char, type, place)
}

test('how much of a letter’s ink a mark has: up from its line, or along it, whichever is less', () => {
	const share = (char: string, mark: UserRect, isTurned = false) => Math.round(shareIn(letter(char, 100, isTurned).band, mark) * 100)
	expect(share('4', [90, 90, 120, 103.6])).toBe(50)
	expect(share('4', [90, 103.6, 120, 120])).toBe(50)
	expect(share('4', [90, 90, 101.5, 120])).toBe(25)
	expect(share('4', [90, 90, 101.5, 103.6])).toBe(25)
	expect([share('4', [90, 90, 120, 120]), share('4', [90, 108, 120, 120]), share('4', [110, 90, 120, 120])]).toEqual([100, 0, 0])
	// A tail counts, where there is one.
	expect([share('4', [90, 90, 120, 100]), share('p', [90, 90, 120, 100]), share('ç', [90, 90, 120, 100]), share('É', [90, 90, 120, 100])]).toEqual([0, 23, 23, 0])
	// On its side, up is to the left.
	expect([share('4', [96.4, 90, 120, 120], true), share('4', [80, 90, 120, 101.5], true)]).toEqual([50, 25])
})

describe('which letters go whole', () => {
	const part: UserRect = [80, 80, 140, 104]
	const cut = (char: string, mark: UserRect, parts: UserRect[] = [part]) => lettersCut([letter(char)], parts, [mark])[0].length === 1

	test('one a quarter of which is marked, where the part was cut through it; less may be another line’s', () => {
		expect(cut('4', [90, 80, 120, 104])).toBe(true)
		expect(cut('4', [90, 80, 120, 102], [[80, 80, 140, 102]])).toBe(true)
		expect(cut('4', [90, 80, 120, 101.5], [[80, 80, 140, 101.5]])).toBe(false)
		// Its upper half in the part, and only its side.
		expect(cut('4', [90, 104, 120, 120], [[80, 104, 140, 120]])).toBe(true)
		expect(cut('4', [102, 90, 130, 120], [[102, 90, 130, 120]])).toBe(true)
	})

	test('one the mark ends in, a little short of the part’s edge; not one it ends in anywhere else, nor one that’s all in it', () => {
		const whole: UserRect = [80, 80, 140, 108]
		expect(cut('4', [90, 80, 120, 105.5], [whole])).toBe(true)
		expect(cut('4', [90, 80, 120, 104], [whole])).toBe(false)
		expect(cut('4', [90, 80, 103, 108], [whole])).toBe(false)
		expect(cut('4', [90, 80, 120, 108], [whole])).toBe(false)
		// (An accent may reach further than that.)
		expect(cut('É', [90, 80, 120, 108], [whole])).toBe(true)
	})

	test('no letter of a mark on the page itself, where the part had nothing of it', () => {
		expect(cut('4', [60, 80, 103, 120], [[40, 80, 70, 120]])).toBe(false)
	})
})
