import { describe, expect, test } from 'bun:test'
import { readCalendarSettings } from '../calendars'
import { readViewSetup, viewEntries, type ViewNote } from './view-entries'
import { compareEntrySort, compareSorted, compareValues, limitResults, naturalCompare, readLimit, readSort, sortValuesOf, type SortKey } from './view-sort'

/** A note as the phone has it: its path and its properties as JSON, the path as its handle. */
const note = (path: string, properties: Record<string, unknown> | null): ViewNote<string> => ({ file: path, path, properties })

const settings = readCalendarSettings(null)

describe('reading a view’s Sort and Limit as Obsidian reads them', () => {
	test('a bare name is a note property; an item without ASC or DESC is left out; an old `column` counts', () => {
		expect(
			readSort([
				{ property: 'Priority', direction: 'DESC' },
				{ property: 'file.name', direction: 'ASC' },
				{ property: 'note.Size', direction: 'asc' },
				{ column: 'formula.age', direction: 'ASC' },
				{ property: '', direction: 'ASC' },
				'note.X'
			])
		).toEqual([
			{ property: 'note.Priority', direction: 'DESC' },
			{ property: 'file.name', direction: 'ASC' },
			{ property: 'formula.age', direction: 'ASC' }
		])
		expect(readSort(undefined)).toEqual([])
	})

	test('a Limit is a number above 0', () => {
		expect(readLimit(10)).toBe(10)
		expect([readLimit(0), readLimit(-3), readLimit('10'), readLimit(null)]).toEqual([null, null, null, null])
	})
})

describe('comparing as Obsidian compares', () => {
	test('numbers in text by size, capitals and accents ignored, a shorter text first', () => {
		expect(naturalCompare('Room 9', 'Room 10')).toBe(-1)
		expect(naturalCompare('ada', 'Ada')).toBe(0)
		expect(naturalCompare('Éva', 'eva')).toBe(0)
		expect(naturalCompare('007', '7')).toBe(0)
		expect(naturalCompare('Ada', 'Ada B')).toBe(-1)
		expect(naturalCompare('2026-12-18', '2026-12-18T10:00')).toBe(-1)
	})

	test('an empty value comes last in BOTH directions; numbers by size; true after false', () => {
		const up: SortKey[] = [{ property: 'note.P', direction: 'ASC' }]
		const down: SortKey[] = [{ property: 'note.P', direction: 'DESC' }]
		expect(compareSorted(up, [null], [1])).toBe(1)
		expect(compareSorted(down, [null], [1])).toBe(1)
		expect(compareSorted(up, [null], [null])).toBe(0)
		expect(compareSorted(up, [2], [10])).toBe(-1)
		expect(compareSorted(down, [2], [10])).toBe(1)
		expect(compareSorted(up, [true], [false])).toBe(1)
		// A number against text compares as text, numbers in it by size.
		expect(compareSorted(up, [5], ['10'])).toBe(-1)
	})

	test('the second key decides when the first ties', () => {
		const keys: SortKey[] = [
			{ property: 'note.A', direction: 'ASC' },
			{ property: 'note.B', direction: 'DESC' }
		]
		expect(compareSorted(keys, ['x', 1], ['X', 2])).toBe(1)
	})

	test('a note property from the note (any capitals, a list joined); a file property from Bases', () => {
		const keys = readSort([
			{ property: 'priority', direction: 'ASC' },
			{ property: 'note.Tags', direction: 'ASC' },
			{ property: 'file.folder', direction: 'ASC' },
			{ property: 'formula.x', direction: 'ASC' }
		])
		expect(sortValuesOf(keys, { Priority: 2, tags: ['a', 'b'] }, (id) => (id === 'file.folder' ? 'People' : 'null'))).toEqual([2, 'a, b', 'People', null])
	})

	test('entries are compared by value only when their views sort alike; otherwise grouped by Sort, none first', () => {
		const keys: SortKey[] = [{ property: 'note.P', direction: 'ASC' }]
		const other: SortKey[] = [{ property: 'note.P', direction: 'DESC' }]
		expect(compareEntrySort({ keys, values: [1] }, { keys: [...keys], values: [2] })).toBe(-1)
		// Grouped, whatever the values: P ascending before P descending, both after no Sort at all.
		expect(compareEntrySort({ keys, values: [9] }, { keys: other, values: [1] })).toBe(-1)
		expect(compareEntrySort({ keys: other, values: [1] }, { keys, values: [9] })).toBe(1)
		expect(compareEntrySort({ keys, values: [1] }, undefined)).toBe(1)
		expect(compareEntrySort(undefined, undefined)).toBe(0)
	})

	test('mixing two views’ entries with a title order never contradicts itself (a JVM sort would refuse it)', () => {
		const p: SortKey[] = [{ property: 'note.P', direction: 'ASC' }]
		// A and C are one view's (C before A by P); B is another view's without a Sort; titles say A, B, C.
		const items = [
			{ title: 'A', sort: { keys: p, values: [2] } },
			{ title: 'B', sort: undefined },
			{ title: 'C', sort: { keys: p, values: [1] } }
		]
		const order = (x: (typeof items)[number], y: (typeof items)[number]) => compareEntrySort(x.sort, y.sort) || x.title.localeCompare(y.title)
		// Every pair agrees with one total order: B (no Sort), then C, A by P.
		const sorted = [...items].sort(order).map((i) => i.title)
		expect(sorted).toEqual(['B', 'C', 'A'])
		for (const [i, x] of sorted.entries()) for (const y of sorted.slice(i + 1)) expect(order(items.find((t) => t.title === x)!, items.find((t) => t.title === y)!)).toBe(-1)
	})
})

describe('a Limit keeps the first results in the Sort’s order', () => {
	const notes = [note('a/Cat.md', { P: 3 }), note('a/Ant.md', { P: 1 }), note('a/Bee.md', { P: 2 }), note('a/Dog.md', null)]
	const values = (n: ViewNote<string>, keys: readonly SortKey[]) => sortValuesOf(keys, n.properties ?? {}, (id) => (id === 'file.name' ? n.path.slice(2, -3) : null))

	test('by the Sort; with none, by file name (Obsidian’s default); ties keep their order', () => {
		expect(limitResults(notes, [{ property: 'note.P', direction: 'DESC' }], 2, values).map((n) => n.file)).toEqual(['a/Cat.md', 'a/Bee.md'])
		expect(limitResults(notes, [], 2, values).map((n) => n.file)).toEqual(['a/Ant.md', 'a/Bee.md'])
		expect(limitResults(notes, [{ property: 'note.None', direction: 'ASC' }], 3, values).map((n) => n.file)).toEqual(['a/Cat.md', 'a/Ant.md', 'a/Bee.md'])
	})

	test('viewEntries applies the view’s Limit before reading events, so a note that isn’t an event still uses a place', () => {
		const view = { type: 'oxidian-calendar', name: 'V', limit: 2, sort: [{ property: 'Rank', direction: 'ASC' }] }
		const list = [note('x/A.md', { Start: '2026-12-01', Rank: 3 }), note('x/B.md', { Rank: 1 }), note('x/C.md', { Start: '2026-12-02', Rank: 2 })]
		const entries = viewEntries(list, readViewSetup(view, settings), null)
		// B (rank 1) has no start: it takes a place and shows nothing, as in Obsidian.
		expect(entries.map((e) => e.file)).toEqual(['x/C.md'])
		expect(entries[0].sort).toEqual({ keys: [{ property: 'note.Rank', direction: 'ASC' }], values: [2] })
	})

	test('without a Sort or Limit an entry is as before: no sort, every note read', () => {
		const entries = viewEntries([note('x/A.md', { Start: '2026-12-01' })], readViewSetup({ type: 'oxidian-calendar' }, settings), null)
		expect(entries).toHaveLength(1)
		expect(entries[0].sort).toBeUndefined()
		expect(entries[0].propertyRows).toBeUndefined()
	})
})

describe('the comparison is an order, whatever kinds a property mixes', () => {
	/** Values of every kind, with the pairs Obsidian's own comparison gets wrong (true against 5 and "abc"). */
	const values = [true, false, 0, 5, -3, 2.5, -0, 'abc', 'Abc', 'Room 9', 'Room 10', '5', '007', 'café', 'cafe']
	// `|| 0`: -0 and 0 are the same answer to a sort, not to toEqual.
	const sign = (a: (typeof values)[number], b: (typeof values)[number]) => Math.sign(compareValues(a, b)) || 0

	test('each pair compares the opposite way round, and every chain of three agrees', () => {
		for (const a of values) {
			for (const b of values) {
				expect([a, b, sign(a, b) + sign(b, a)]).toEqual([a, b, 0])
				for (const c of values) {
					if (sign(a, b) <= 0 && sign(b, c) <= 0) expect([a, b, c, sign(a, c) <= 0]).toEqual([a, b, c, true])
					if (sign(a, b) === 0 && sign(b, c) === 0) expect([a, b, c, sign(a, c)]).toEqual([a, b, c, 0])
				}
			}
		}
	})

	test('kinds come first: true/false, then numbers, then texts; within a kind as Obsidian compares', () => {
		expect(sign(false, true)).toBe(-1)
		expect(sign(true, -3)).toBe(-1)
		expect(sign(5, 'abc')).toBe(-1)
		expect(sign(5, '5')).toBe(-1)
		expect(sign(-3, 2.5)).toBe(-1)
		expect(sign('Room 9', 'Room 10')).toBe(-1)
		expect(sign('abc', 'Abc')).toBe(0)
		expect(sign(0, -0)).toBe(0)
	})
})
