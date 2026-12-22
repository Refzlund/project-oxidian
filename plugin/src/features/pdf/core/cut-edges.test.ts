import { describe, expect, test } from 'bun:test'
import { hasToBeSeen, whatCrosses } from './cut-edges'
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

const asks = (ink: readonly Ink[], { part, mark }: typeof cut, { speckle = 0 } = {}) => {
	const pixels = drawnWith(page, ink)
	if (speckle) for (let i = 0; i < pixels.data.length; i++) if (i % 4 < 3) pixels.data[i] = pixels.data[i] * 0.9 - speckle / 2 + (((Math.floor(i / 4) * 7919) % 1009) % speckle)
	return hasToBeSeen(pixels, [part], [mark])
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

	test('a mark that stops short of the part’s edge: what it’s on crosses that, or is left in the part', () => {
		const tall = word.map(([l, , r]): UserRect => [l, 90, r, 118])
		// 2 points short, and as many as 11; not where the letters end in the part, or others are cut there.
		expect(asks(tall, { part: whole.part, mark: [48, 85, 104, 110] })).toBe(true)
		expect(asks(tall, { part: whole.part, mark: [48, 85, 104, 101] })).toBe(true)
		expect(asks(word, { part: whole.part, mark: [48, 95, 104, 105] })).toBe(false)
		expect(asks([...word, ...word.map(([l, , r]): UserRect => [l, 110, r, 119])], { part: whole.part, mark: [48, 95, 104, 105] })).toBe(false)
		expect(asks(tall, { part: whole.part, mark: [48, 85, 104, 99] })).toBe(false)
		// (Up to 3 points it's the end of the part that was meant: what the mark leaves of a letter there counts, and what's cut past it.)
		expect(asks(word, { part: [40, 95, 120, 110], mark: [48, 95, 104, 107.5] })).toBe(true)
		expect(asks(word.map(([l, , r]): UserRect => [l, 111, r, 119]), { part: whole.part, mark: [48, 95, 104, 109.5] })).toBe(true)
	})

	test('a letter with a gap in it, as between the bars of a display’s figures, right at the edge', () => {
		// (A row is 0.36 points; the mark takes up to 105.7.)
		for (const [from, to] of [[105.36, 105.72], [105.72, 106.08], [104.7, 105.7], [105.2, 106.2], [105.7, 106.7]]) {
			expect([from, asks(word.flatMap(([l, b, r, t]): UserRect[] => [[l, b, r, from], [l, to, r, t]]), cut)]).toEqual([from, true])
		}
		// (Two lines of text are further apart.)
		expect(asks(word.flatMap(([l, b, r]): UserRect[] => [[l, b - 5, r, 104.8], [l, 106.6, r, 114]]), cut)).toBe(false)
	})

	test('a thin straight line much longer than a letter is none, also where others cross it or its page is speckled; a short one may be one', () => {
		const upright: UserRect = [75, 20, 75.8, 180]
		expect(asks([upright], cut)).toBe(false)
		expect(asks([upright, [20, 90, 300, 90.8], [20, 120, 300, 120.8]], cut)).toBe(false)
		expect(asks([upright], cut, { speckle: 40 })).toBe(false)
		expect(asks([[75, 97, 75.8, 113]], cut)).toBe(true)
		expect(asks([upright, word[3]], cut)).toBe(true)
		// (As thick as a heading's strokes, and as long as those.)
		expect(asks([[75, 75, 79, 135]], cut)).toBe(true)
		expect(asks([[75, 60, 79, 140]], cut)).toBe(false)
	})

	test('a pattern half of which is ink: what’s usual there isn’t by turns the one and the other', () => {
		// (Checked, 3 points a square, as a photo may be.)
		const checked = Array.from({ length: 60 * 30 }, (_, i): UserRect => [(i % 60) * 6 + (Math.floor(i / 60) % 2) * 3, 60 + Math.floor(i / 60) * 3, 3 + (i % 60) * 6 + (Math.floor(i / 60) % 2) * 3, 63 + Math.floor(i / 60) * 3])
		for (const top of [103, 104, 105, 106]) expect([top, asks(checked, { part: [40, 95, 120, top], mark: [48, 95, 104, top] })]).toEqual([top, true])
	})

	test('several side by side may be a bar code, or a 1 and an l; a table’s are further apart', () => {
		const bars = (apart: number, length: number, count = 6) => Array.from({ length: count }, (_, i): UserRect => [52 + i * apart, 105 - length / 2, 52.7 + i * apart, 105 + length / 2])
		expect([asks(bars(3, 60), cut), asks(bars(5, 120), cut)]).toEqual([true, true])
		expect([asks(bars(9, 34, 2), cut), asks(bars(9, 34, 1), cut)]).toEqual([true, false])
		expect([asks(bars(9, 160, 2), cut), asks(bars(13, 160, 4), cut)]).toEqual([false, false])
		// (Seen from beside them too, where the mark is on one.)
		expect(asks(bars(3, 60), { part: cut.part, mark: [54.5, 95, 56.5, 105] })).toBe(true)
	})

	test('speckles aren’t anything; letters among them are, faint ones on clean paper too', () => {
		expect(asks([], cut, { speckle: 40 })).toBe(false)
		expect(asks(word, cut, { speckle: 40 })).toBe(true)
		expect(asks(word.map((rect) => ({ rect, colour: '#e8e8e8' })), cut)).toBe(true)
	})

	test('a shaded row that begins at the edge, or lies all along it, isn’t; letters in it are', () => {
		const row: Ink = { rect: [0, 103, 400, 130], colour: '#ccd9f2' }
		expect(asks([row], cut)).toBe(false)
		expect(asks([row, ...word], cut)).toBe(true)
	})

	test('nor is one that goes on past the part’s side, whatever is written in it further on; a stroke of a letter there is', () => {
		const row = (colour: string): Ink => ({ rect: [20, 98, 300, 112], colour })
		const side = { part: [60, 80, 200, 130] as UserRect, mark: [60, 80, 200, 130] as UserRect }
		const inIt = word.map(([l, b, r, t]): UserRect => [l + 20, b, r + 20, t])
		for (const colour of ['#ccd9f2', '#1f4e9c']) {
			expect([colour, asks([row(colour), ...inIt], side)]).toEqual([colour, false])
			expect([colour, asks([row(colour), [55, 104, 66, 106]], side)]).toEqual([colour, true])
			// (White on it, as the paper around it is.)
			expect([colour, asks([row(colour), { rect: [55, 104, 66, 106], colour: '#ffffff' }], side)]).toEqual([colour, true])
		}
		// Two rows with a ruled line between them, one with a line along its side, and one that's only a bar.
		expect(asks([{ rect: [20, 84, 300, 98], colour: '#ccd9f2' }, { rect: [20, 98.8, 300, 112], colour: '#ccd9f2' }], side)).toBe(false)
		expect(asks([row('#ccd9f2'), [20, 111.4, 300, 112]], side)).toBe(false)
		expect(asks([row('#ccd9f2'), [54, 110, 66, 112]], side)).toBe(true)
		expect(asks([{ rect: [56, 98, 66, 112], colour: '#ccd9f2' }], side)).toBe(true)
		// The strokes of a title's letters, as thick as a row is high.
		const title: UserRect[] = [[70, 80, 84, 140], [110, 80, 124, 140]]
		expect([asks(title, side), asks(title, { part: [60, 60, 200, 110], mark: [60, 60, 200, 110] })]).toEqual([true, true])
		// (Seen from a word in a row, that's as wide as can be told.)
		expect(asks([{ rect: [20, 60, 300, 84], colour: '#ccd9f2' }], { part: [60, 74, 200, 130], mark: [90, 74, 110, 130] })).toBe(false)
	})

	test('nor one that’s hardly to well darker than the speckled paper it’s on, however much of it is seen', () => {
		const side = { part: [60, 80, 200, 130] as UserRect, mark: [60, 80, 200, 130] as UserRect }
		const inIt = word.map(([l, b, r, t]): UserRect => [l + 20, b, r + 20, t])
		for (const colour of ['#c8dff3', '#cddff3', '#d3dff3']) {
			const row: Ink = { rect: [20, 98, 300, 112], colour }
			expect([colour, asks([row, ...inIt], side, { speckle: 20 })]).toEqual([colour, false])
			expect([colour, asks([row, [55, 104, 66, 106]], side, { speckle: 20 })]).toEqual([colour, true])
		}
	}, 30_000)

	test('what plainly is no letter is told apart from nothing at all: there’s nothing to look for past it', () => {
		const crosses = (ink: readonly Ink[]) => whatCrosses(drawnWith(page, ink), cut.mark, 3)
		expect([crosses(word), crosses([[75, 20, 75.8, 180]]), crosses([])]).toEqual(['letters', 'plain', 'nothing'])
	})

	test('where the page ends, so does what’s on it', () => {
		expect(asks([[60, 180, 62, 200]], { part: [40, 170, 120, 210], mark: [48, 170, 104, 210] })).toBe(false)
	})
})
