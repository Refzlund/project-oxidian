import { describe, expect, test } from 'bun:test'
import type { HeadingCache } from 'obsidian'
import { headingOffset, isInOrder, sectionStart } from './section-anchor'

/** A note's headings as Obsidian's metadata cache lists them: `[level, text]` each, at offsets 0, 10, 20, … */
const headingsOf = (...list: [number, string][]): HeadingCache[] =>
	list.map(([level, heading], i) => ({ heading, level, position: { start: { offset: i * 10 } } }) as HeadingCache)

// # A / ## Total / # B / ## Total: one name, under two parents.
const twoTotals = headingsOf([1, 'A'], [2, 'Total'], [1, 'B'], [2, 'Total'])

describe('headingOffset', () => {
	test('a name used once is found; one used twice is no place', () => {
		expect(headingOffset(twoTotals, ['B'])).toBe(20)
		expect(headingOffset(twoTotals, ['Total'])).toBeNull()
		expect(headingOffset(twoTotals, ['None'])).toBeNull()
	})

	test('a #A#B path picks the one under the named parent', () => {
		expect(headingOffset(twoTotals, ['A', 'Total'])).toBe(10)
		expect(headingOffset(twoTotals, ['B', 'Total'])).toBe(30)
		// A parent further up counts too: # A / ## B / ### C.
		expect(headingOffset(headingsOf([1, 'A'], [2, 'B'], [3, 'C']), ['A', 'C'])).toBe(20)
	})

	test('a path that still fits two is no place', () => {
		// # A / ## Total / ## Total
		expect(headingOffset(headingsOf([1, 'A'], [2, 'Total'], [2, 'Total']), ['A', 'Total'])).toBeNull()
	})

	test('a heading of the same level is a sibling, not a parent', () => {
		// # A / ## X / ## Total: `X#Total` names nothing.
		expect(headingOffset(headingsOf([1, 'A'], [2, 'X'], [2, 'Total']), ['X', 'Total'])).toBeNull()
	})
})

describe('isInOrder', () => {
	const chain = headingsOf([1, 'A'], [2, 'B'], [3, 'C'])
	test('the names among the headings, in order, not necessarily next to each other', () => {
		expect(isInOrder(['A', 'C'], chain)).toBe(true)
		expect(isInOrder([], chain)).toBe(true)
		expect(isInOrder(['C', 'A'], chain)).toBe(false)
		expect(isInOrder(['A', 'D'], chain)).toBe(false)
	})
})

describe('sectionStart', () => {
	const cache = { headings: twoTotals, blocks: { blk: { id: 'blk', position: { start: { offset: 99 } } } } } as never

	test('by a heading in the section: only when its name is the only one, or the link’s path says which', () => {
		expect(sectionStart(cache, { heading: 'B', src: null })).toBe(20)
		expect(sectionStart(cache, { heading: 'Total', src: null })).toBeNull()
		expect(sectionStart(cache, { heading: 'Total', src: 'Note#B#Total' })).toBe(30)
		// The link names a different heading: the section's own one decides, and it is ambiguous.
		expect(sectionStart(cache, { heading: 'Total', src: 'Note#B' })).toBeNull()
	})

	test('by the embed’s link: a whole note at its top, a heading path, a block', () => {
		expect(sectionStart(cache, { heading: null, src: 'Note' })).toBe(0)
		expect(sectionStart(cache, { heading: null, src: 'Note#A#Total' })).toBe(10)
		expect(sectionStart(cache, { heading: null, src: 'Note#Total' })).toBeNull()
		expect(sectionStart(cache, { heading: null, src: 'Note#^blk' })).toBe(99)
		expect(sectionStart(cache, { heading: null, src: 'Note#^BLK' })).toBe(99)
		expect(sectionStart(cache, { heading: null, src: null })).toBeNull()
	})
})
