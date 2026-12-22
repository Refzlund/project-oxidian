import { describe, expect, test } from 'bun:test'
import { hasToBeSeen } from './cut-edges'
import { drawnWith, type Ink } from './drawn-page-in-tests'
import type { UserRect } from './types'

/*
	Whether a person has to look at the page a part was moved from, on drawn pages of rectangles: letters are strokes 2
	points wide and 9 tall, from 100 up to 109. (`write/cut-through.test.ts` has it in whole copies, also with the search for
	where letters end finding nothing.)
*/

const page: UserRect = [0, 0, 400, 200]
const word = Array.from({ length: 11 }, (_, i): UserRect => [50 + i * 5, 100, 52 + i * 5, 109])
/** A part cut through its middle, one that has all of it, and the marks over the word in them. */
const cut = { part: [40, 95, 120, 105] as UserRect, mark: [48, 95, 104, 105] as UserRect }
const whole = { part: [40, 95, 120, 112] as UserRect, mark: [48, 95, 104, 112] as UserRect }

/** Asks it, nothing being known of what's drawn there unless told otherwise. */
const asks = (ink: readonly Ink[], { part, mark }: typeof cut, { known = [] as UserRect[], drawn = [] as UserRect[], added = [] as UserRect[], speckle = 0 } = {}) => {
	const pixels = drawnWith(page, ink)
	if (speckle) for (let i = 0; i < pixels.data.length; i++) if (i % 4 < 3) pixels.data[i] = Math.min(255, Math.max(0, pixels.data[i] - 12 + (((Math.floor(i / 4) * 7919) % 1009) % speckle)))
	return hasToBeSeen(pixels, { known, drawn }, [part], [mark], added)
}

describe('something crosses the edge a mark ends at', () => {
	test('letters do, on any side, slanted ones too; not those that end in the part', () => {
		expect([asks(word, cut), asks(word, whole)]).toEqual([true, false])
		expect(asks(word, { part: [40, 104, 120, 115], mark: [40, 104, 120, 115] })).toBe(true)
		// (A dash through the part's side.)
		const dash: UserRect[] = [[116, 104, 124, 106]]
		expect(asks(dash, { part: [40, 95, 120, 112], mark: [48, 95, 120, 112] })).toBe(true)
		expect(asks(dash, { part: [120, 95, 180, 112], mark: [120, 95, 170, 112] })).toBe(true)
		const slanted = Array.from({ length: 30 }, (_, i): UserRect => [60 + i * 0.3, 100 + i * 0.3, 61 + i * 0.3, 100.4 + i * 0.3])
		expect(asks(slanted, cut)).toBe(true)
	})

	test('through a line lying right along it too, and a stroke that hardly rises', () => {
		for (const line of [[20, 104.2, 300, 105.2], [20, 104.6, 300, 105.8], [20, 105, 300, 106.5], [48, 104.6, 90, 105.8]] as UserRect[]) {
			expect([line, asks([...word, line], cut)]).toEqual([line, true])
			// The line by itself, and letters standing on it, don't cross.
			expect([line, asks([line], cut)]).toEqual([line, false])
			expect([line, asks([...word.map(([l, , r]): UserRect => [l, 95, r, line[1]]), line], cut)]).toEqual([line, false])
		}
		const flat = Array.from({ length: 40 }, (_, i): UserRect => [50 + i, 102.6 + i * 0.12, 51.2 + i, 102.96 + i * 0.12])
		expect(asks(flat, cut)).toBe(true)
	})

	test('those that begin right past it, or end so close to it that nobody could read what’s left, don’t', () => {
		expect(asks(word.map(([l, , r]): UserRect => [l, 105.7, r, 113]), cut)).toBe(false)
		expect(asks(word.map(([l, , r]): UserRect => [l, 98, r, 105.9]), cut)).toBe(false)
	})

	test('nor does it matter where a mark ends in the part, out of reach of its edge', () => {
		expect(asks(word, { part: whole.part, mark: [48, 95, 104, 105] })).toBe(false)
		expect(asks(word, { part: whole.part, mark: [48, 95, 104, 109.5] })).toBe(false)
	})

	test('what’s certainly the page’s text by itself, or a table’s, doesn’t count; what’s drawn over it does', () => {
		const known: UserRect[] = [[48, 97, 104, 112]]
		expect(asks(word, cut, { known })).toBe(false)
		expect(asks(word, cut, { known, drawn: [[200, 90, 210, 120]] })).toBe(false)
		expect(asks(word, cut, { known, drawn: [[74, 90, 78, 120]] })).toBe(true)
		// (Past where the text is said to be, nobody can account for it.)
		expect(asks(word, cut, { known: [[48, 97, 96, 112]] })).toBe(true)
	})

	test('a thin straight line much longer than a letter is none, also where others cross it or its page is speckled; a short one may be one', () => {
		const upright: UserRect = [75, 20, 75.8, 180]
		expect(asks([upright], cut)).toBe(false)
		expect(asks([upright, [20, 90, 300, 90.8], [20, 120, 300, 120.8]], cut)).toBe(false)
		expect(asks([upright], cut, { speckle: 20 })).toBe(false)
		expect(asks([[75, 97, 75.8, 113]], cut)).toBe(true)
		expect(asks([upright, word[3]], cut)).toBe(true)
		// (Long, but as thick as a heading's strokes.)
		expect(asks([[75, 0, 79, 200]], cut)).toBe(true)
	})

	test('speckles aren’t anything; letters among them are, faint ones on clean paper too', () => {
		expect(asks([], cut, { speckle: 20 })).toBe(false)
		expect(asks(word, cut, { speckle: 20 })).toBe(true)
		expect(asks(word.map((rect) => ({ rect, colour: '#e8e8e8' })), cut)).toBe(true)
	})

	test('a shaded row that begins at the edge, or lies all along it, isn’t; letters in it are', () => {
		const row: Ink = { rect: [0, 103, 400, 130], colour: '#ccd9f2' }
		expect(asks([row], cut)).toBe(false)
		expect(asks([row, ...word], cut)).toBe(true)
	})

	test('where the page ends, so does what’s on it', () => {
		expect(asks([[60, 180, 62, 200]], { part: [40, 170, 120, 210], mark: [48, 170, 104, 210] })).toBe(false)
	})
})

describe('something was marked besides', () => {
	test('that showed anything: another line may be what went', () => {
		const line: UserRect[] = [[48, 114, 104, 123]]
		expect(asks([...word, ...line], whole, { added: [[48, 111, 104, 125]] })).toBe(true)
		// Empty paper, or only what's under the mark itself.
		expect(asks([...word, ...line], whole, { added: [[48, 95, 104, 113]] })).toBe(false)
	})
})
