import { describe, expect, test } from 'bun:test'
import { drawnWith, type Ink } from './drawn-page-in-tests'
import { farthest } from './drawn-page'
import { drawnPast, type CutFrom } from './drawn-past'
import type { UserRect } from './types'

/*
	What of the letters a part was cut through is taken with a mark on it, on drawn pages of rectangles: letters are
	strokes 2 points wide and 9 tall, from 100 up to 109. (`write/cut-through.test.ts` has real letters, in whole copies.)
*/

const page: UserRect = [0, 0, 400, 200]
const from = (rect: UserRect, paper = '#ffffff'): CutFrom => ({ from: { page: 1, map: 0, rect }, paper })
/** The word: strokes from 50 to 100. */
const word = Array.from({ length: 11 }, (_, i): UserRect => [50 + i * 5, 100, 52 + i * 5, 109])
/** A part cut through its middle, and the mark over the word in it. */
const part: UserRect = [40, 95, 120, 105]
const mark: UserRect = [48, 95, 104, 105]

/** The marks made besides, and whether anything couldn't be told. */
const look = (ink: readonly Ink[], { marks = [mark], parts = [from(part)], words = [] as UserRect[], box = page } = {}) => drawnPast(drawnWith(box, ink), words, parts, marks)
/** Whether what's found covers a point. */
const covers = (found: ReturnType<typeof look>, [x, y]: readonly [number, number]) => found.past.flat().some(([l, b, r, t]) => x > l && x < r && y > b && y < t)
/** How far up what's found reaches; null when nothing is. */
const reach = (found: ReturnType<typeof look>) => (found.past.flat().length ? Math.max(...found.past.flat().map(([, , , top]) => top)) : null)

test('the rest of the letters, up to where they end, and as wide as the mark', () => {
	const found = look(word)
	expect(found.unsure).toBe(false)
	expect(found.past).toHaveLength(1)
	const [[left, bottom, right, top]] = found.past[0]
	expect([Math.abs(left - 48) < 1, bottom < 105, Math.abs(right - 104) < 1]).toEqual([true, true, true])
	expect([top >= 109, top < 110.5]).toEqual([true, true])
	// Nothing where they end in the part, nor for a mark beside it.
	expect(look(word, { parts: [from([40, 95, 120, 112])], marks: [[48, 95, 104, 112]] }).past.flat()).toEqual([])
	expect(look(word, { marks: [[48, 120, 104, 130]] }).past.flat()).toEqual([])
})

test('a mark ending a little short of the part’s edge, as a hand’s does, counts as ending at it; one ending well inside doesn’t', () => {
	expect(reach(look(word, { marks: [[48, 95, 104, 103]] }))).toBeGreaterThanOrEqual(109)
	expect(reach(look(word, { parts: [from([40, 95, 120, 108])], marks: [[48, 95, 104, 103]] }))).toBeNull()
})

test('a line through the letters where the part was cut doesn’t end them, however wide it runs', () => {
	expect(reach(look([...word, [20, 104.6, 300, 105.8]]))).toBeGreaterThanOrEqual(109)
})

test('the bars of a row of letters, or of one marked by itself, are no line, thin as they are', () => {
	// (Cut just under them; the row goes on past the mark at both ends.)
	const bars = Array.from({ length: 14 }, (_, i): UserRect => [23 + i * 9, 104.2, 29.5 + i * 9, 105.9])
	expect(reach(look(bars))).toBeGreaterThanOrEqual(105.9)
	expect(reach(look([[60, 104.2, 90, 105.9]], { marks: [[59.9, 95, 90.1, 105]] }))).toBeGreaterThanOrEqual(105.9)
})

test('a line on its own is no letter: a table’s just past the part, or one that crosses its edge', () => {
	const whole = word.map(([l, b, r]): UserRect => [l, b, r, 104])
	expect(look([...whole, [0, 106, 400, 107]]).past.flat()).toEqual([])
	expect(look([...whole, [75, 0, 76, 200]]).past.flat()).toEqual([])
})

test('lines scanned askew: the gap above the letters is found where it is, though no row of the page is blank all along', () => {
	// (Up 4 points in every 100: the line's end is cut through, its beginning whole; another line runs 4 points above.)
	const askew = Array.from({ length: 41 }, (_, i): UserRect[] => [100, 113].map((y): UserRect => [50 + i * 5, y + i * 0.2, 52 + i * 5, y + i * 0.2 + 9])).flat()
	const found = look(askew, { parts: [from([40, 95, 270, 110])], marks: [[48, 95, 254, 110]] })
	expect(found.unsure).toBe(false)
	expect(reach(found)).toBeGreaterThanOrEqual(117)
	expect(reach(found)).toBeLessThan(121)
	expect(Math.min(...found.past.flat().map(([left]) => left))).toBeGreaterThan(48)
})

test('one blank row is a gap in a badly printed letter; two are where it ends', () => {
	const row = 72 / 200
	const broken = (rows: number) => [...word.map(([l, b, r]): UserRect => [l, b, r, 106]), ...word.map(([l, , r]): UserRect => [l, 106 + rows * row, r, 112])]
	expect(reach(look(broken(1)))).toBeGreaterThanOrEqual(112)
	expect(reach(look(broken(2)))).toBeLessThan(107.5)
})

test('the dots over the letters go with them, over those that end in the part too; the line above them stays', () => {
	// (Two i's: the first ends at 104, in the part. Their dots are 1.5 points over them.)
	const letters: UserRect[] = [[50, 95, 52, 104], [50, 105.5, 52, 107], ...word.slice(4), [90, 110.5, 92, 112]]
	const lineAbove: UserRect = [40, 114, 120, 123]
	const found = look([...letters, lineAbove])
	for (const at of [[51, 106.5], [91, 111.5]] as const) expect([at, covers(found, at)]).toEqual([at, true])
	expect(reach(found)).toBeLessThan(114)
	// Where nothing was cut there's nothing to take: a comma of the line above, say.
	expect(look([...word.map(([l, , r]): UserRect => [l, 95, r, 104]), [60, 106, 62, 108]]).past.flat()).toEqual([])
})

test('how much of a letter is in the part counts from the part’s edge, where the mark stops short of it', () => {
	// (Small print, 7 points high: the part has 4 of them, the mark 1.5.)
	const small = word.map(([l, , r]): UserRect => [l, 101, r, 108])
	expect(covers(look(small, { marks: [[48, 95, 104, 102.5]] }), [61, 107.7])).toBe(true)
})

test('stretches set aside as another line’s aren’t taken back through letters beside them that were', () => {
	// The tails of the line above are in the part: some of 2 points, one of 4; its letters touch from one stretch to the next.
	const own = word.map(([l, , r]): UserRect => [l, 90, r, 99])
	const body: UserRect = [48, 105, 104, 114]
	const found = look([...own, body, [50, 103, 52, 105], [66, 103, 68, 105], [94, 101, 96, 105]])
	expect(covers(found, [95, 112])).toBe(true)
	expect(covers(found, [51, 112])).toBe(false)
	expect(covers(found, [67, 112])).toBe(false)
})

test('a mark more beside the part than in it is one on the page: it ends where it was meant to', () => {
	const beside = look(word, { parts: [from([40, 80, 120, 84])], marks: [[48, 82, 104, 104]] })
	expect(beside).toEqual({ past: [[]], unsure: false })
})

describe('bands of colour', () => {
	const band = (bottom: number, top: number): Ink => ({ rect: [0, bottom, 400, top], colour: '#1f4e9c' })

	test('one that begins past the part’s edge is no letter', () => {
		expect(look([[60, 97, 62, 101], band(106, 130)])).toEqual({ past: [[]], unsure: false })
		expect(look([[60, 97, 62, 101], band(104, 130)])).toEqual({ past: [[]], unsure: false })
	})

	test('a cell of a table, the part a little into the rows above and below: nothing beside it goes', () => {
		const letters = [60, 100, 140, 180, 220].map((x): UserRect => [x, 100, x + 20, 109])
		const lines = [90, 120].map((y): UserRect => [20, y - 0.4, 300, y + 0.4])
		const table: Ink[] = [{ rect: [20, 120, 300, 144], colour: '#ccd9f2' }, { rect: [20, 66, 300, 90], colour: '#1f4e9c' }, ...lines, ...letters]
		// (Also right inside the table's own sides.)
		table.push([20, 60, 20.8, 150], [299.2, 60, 300, 150])
		for (const cell of [[90, 88, 170, 122], [15, 88, 170, 122], [15, 88, 310, 122], [23, 88, 297, 122]] as UserRect[]) expect([cell, look(table, { parts: [from(cell)], marks: [cell] })]).toEqual([cell, { past: [[]], unsure: false }])
	})

	test('letters in it that the part was cut through are, few as they may be', () => {
		const wide: UserRect = [10, 90, 390, 105]
		const white: Ink[] = [0, 5, 10].map((x) => ({ rect: [100 + x, 100, 102 + x, 109], colour: '#ffffff' }))
		const found = look([band(80, 130), ...white], { parts: [from(wide)], marks: [wide] })
		expect(reach(found)).toBeGreaterThanOrEqual(109)
		expect(found.unsure).toBe(false)
	})

	test('a big letter’s bar is none, though a tight mark is hardly wider', () => {
		// (The foot of a letter: a bar of 58 points, 10 thick, and nothing over it.)
		const cut: UserRect = [45, 76, 120, 86]
		expect(covers(look([[50, 80, 108, 90]], { parts: [from(cut)], marks: [[49, 76, 109, 86]] }), [79, 89])).toBe(true)
	})
})

test('a letter wider than what’s looked at in one go is taken whole, hollow as it is', () => {
	// (Two of 28 points, cut near their feet: an E, blank to its right between its bars, and an O, blank in its middle.)
	const cut: UserRect = [40, 78, 200, 83]
	const e: Ink[] = [[50, 80, 60, 104], [50, 80, 108, 84], [50, 90, 108, 94], [50, 100, 108, 104]]
	const o: Ink[] = [[120, 80, 128, 104], [172, 80, 180, 104], [120, 80, 180, 84], [120, 100, 180, 104]]
	const found = look([...e, ...o], { parts: [from(cut)], marks: [[48, 78, 184, 83]] })
	for (const x of [55, 70, 85, 100, 107, 125, 140, 150, 165, 178]) for (const y of [83.6, 103.5]) expect([x, y, covers(found, [x, y])]).toEqual([x, y, true])
	expect(found.unsure).toBe(false)
})

test('where the PDF has words they aren’t looked for: the line above a tightly cut one stays', () => {
	const line = [...word, [48, 109, 100, 118] as UserRect]
	expect(reach(look(line))).toBeGreaterThanOrEqual(118)
	expect(look(line, { words: [[48, 98, 104, 118]] }).past.flat()).toEqual([])
	// Something drawn beside such words is, though it fills what little of the row is left.
	expect(reach(look([[38, 100, 46, 109], [88, 100, 108, 109]], { words: [[46, 98, 90, 118]] }))).toBeGreaterThanOrEqual(109)
})

test('of another line, a sliver in the part takes none of the rest along; the marked line’s own letters go whole though that line touches them', () => {
	const next = word.map(([l, , r]): UserRect => [l, 104, r, 113])
	const whole = word.map(([l, , r]): UserRect => [l, 95, r, 101])
	expect(look([...whole, ...next])).toEqual({ past: [[]], unsure: false })
	// (Cut through themselves, with that line right on top of them.)
	expect(reach(look([...word, ...word.map(([l, , r]): UserRect => [l, 109, r, 118])]))).toBeGreaterThanOrEqual(118)
	// (A part so thin that they go right through it has nothing else to be marked.)
	expect(reach(look(word.map(([l, , r]): UserRect => [l, 100, r, 112]), { parts: [from([40, 103, 120, 105])], marks: [[48, 103, 104, 105]] }))).toBeGreaterThanOrEqual(112)
	// (No more in the part than a sliver would be, but the rest of them isn't much either.)
	expect(reach(look(word.map(([l, , r]): UserRect => [l, 103, r, 108])))).toBeGreaterThanOrEqual(108)
})

test('a letter cut at the part’s corner goes whole', () => {
	// (Its right half and its upper half are outside.)
	const letter: UserRect[] = [[90, 100, 96, 109]]
	const found = look(letter, { parts: [from([40, 95, 93, 105])], marks: [[80, 95, 93, 105]] })
	for (const at of [[91, 108], [95, 101], [95, 108]] as const) expect(covers(found, at)).toBe(true)
})

describe('something that goes on past a line’s height', () => {
	// (Checked, 3 points a square: no row or column is blank, or one colour.)
	const checked = (top: number) => Array.from({ length: 60 * 30 }, (_, i): UserRect => [(i % 60) * 6 + (Math.floor(i / 60) % 2) * 3, 60 + Math.floor(i / 60) * 3, 3 + (i % 60) * 6 + (Math.floor(i / 60) % 2) * 3, 63 + Math.floor(i / 60) * 3]).filter(([, , , t]) => t <= top)

	test('is taken up to there, and said', () => {
		const found = look(checked(150))
		expect(found.unsure).toBe(true)
		expect(reach(found)!).toBeGreaterThanOrEqual(105 + farthest - 1)
		expect(reach(found)!).toBeLessThan(105 + farthest + 2)
	})

	test('unless the page ends first: then all of it is taken', () => {
		const found = look(checked(120), { box: [0, 0, 400, 120], parts: [from([-10, 95, 410, 105])], marks: [[-10, -10, 410, 105]] })
		expect(found.unsure).toBe(false)
		expect(reach(found)!).toBeGreaterThanOrEqual(119.5)
	})
})

test('copies of a part are cut from one place: what’s beside it is marked once', () => {
	expect(look(word, { parts: [from(part), from(part)] }).past.flat()).toHaveLength(1)
})

test('a letter drawn past the end of the words marked besides, whose stem is under them: all of it is taken', () => {
	// (An E over the last of some typed underscores: its stem is under their box, and right over the edge there's only that.)
	const letter: UserRect[] = [[92, 100, 94, 109], [92, 107.5, 101, 109], [92, 100, 101, 101.5]]
	const typed: UserRect = [48, 97, 95, 110]
	const found = drawnPast(drawnWith(page, letter), [], [from(part)], [mark], undefined, [typed])
	expect(found.past).toHaveLength(2)
	expect(covers(found, [100, 108.5])).toBe(true)
})

test('what’s found at a side is as wide as a mark can be checked, reaching into the mark: little of a letter may be there', () => {
	const side: UserRect = [60, 95, 120, 112]
	const [[found]] = look([[59.2, 100, 61, 109]], { parts: [from(side)], marks: [side] }).past
	expect(found[0]).toBeLessThan(59.3)
	expect(found[2] - found[0]).toBeGreaterThan(2)
})
