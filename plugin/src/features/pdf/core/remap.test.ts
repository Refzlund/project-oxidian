import { describe, expect, test } from 'bun:test'
import { emptyCompanion } from './companion'
import { applyRemaps, composeRemap, forwardPage, makeRemap, pdfVersionState, recordRemap, remapConflict, remapCrops, recordReplacement, remapFromOrder, remapWinner, shiftTable, withCurrentSource, type PageOperation, type Refinding } from './remap'
import type { Annotation, Companion, CompanionHeader, PageRemap } from './types'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** Random organise steps valid for a document of `count` pages, and the count after them. */
function randomOperations(random: () => number, count: number, steps: number): { operations: PageOperation[]; count: number } {
	const operations: PageOperation[] = []
	const at = (max: number) => 1 + Math.floor(random() * max)
	for (let i = 0; i < steps; i++) {
		const kind = count ? Math.floor(random() * 4) : 2
		if (kind === 0) operations.push({ op: 'move', from: at(count), to: at(count) })
		else if (kind === 1) operations.push({ op: 'delete', at: at(count) }), count--
		else if (kind === 2) {
			const n = 1 + Math.floor(random() * 2)
			operations.push({ op: 'insert', at: at(count + 1), count: n })
			count += n
		} else operations.push({ op: 'duplicate', at: at(count) }), count++
	}
	return { operations, count }
}

/**
 * The reference: pages as labels in an array, every step done literally. A page's new number is where its
 * label ends up; copies and inserted pages carry other labels.
 */
function simulate(oldCount: number, operations: PageOperation[]): (number | null)[] {
	const order: string[] = Array.from({ length: oldCount }, (_, i) => `p${i + 1}`)
	for (const step of operations) {
		if (step.op === 'move') order.splice(step.to - 1, 0, order.splice(step.from - 1, 1)[0])
		else if (step.op === 'delete') order.splice(step.at - 1, 1)
		else if (step.op === 'insert') order.splice(step.at - 1, 0, ...new Array(step.count ?? 1).fill('new'))
		else order.splice(step.at, 0, `copy of ${order[step.at - 1]}`)
	}
	return Array.from({ length: oldCount }, (_, i) => {
		const at = order.indexOf(`p${i + 1}`)
		return at < 0 ? null : at + 1
	})
}

describe('page tables', () => {
	test('each kind of step', () => {
		expect(makeRemap(6, [{ op: 'delete', at: 4 }])).toEqual({ pages: [1, 2, 3, null, 4, 5], count: 5 })
		expect(makeRemap(3, [{ op: 'move', from: 1, to: 3 }]).pages).toEqual([3, 1, 2])
		expect(makeRemap(3, [{ op: 'insert', at: 1, count: 2 }])).toEqual({ pages: [3, 4, 5], count: 5 })
		expect(makeRemap(3, [{ op: 'insert', at: 4 }])).toEqual({ pages: [1, 2, 3], count: 4 })
		expect(makeRemap(3, [{ op: 'duplicate', at: 2 }])).toEqual({ pages: [1, 2, 4], count: 4 })
		// A copy moved in front of its original doesn't take the original's annotations.
		expect(makeRemap(2, [{ op: 'duplicate', at: 2 }, { op: 'move', from: 3, to: 1 }]).pages).toEqual([2, 3])
		expect(makeRemap(0, [{ op: 'insert', at: 1 }])).toEqual({ pages: [], count: 1 })
	})

	test('steps naming places that do not exist are refused', () => {
		expect(() => makeRemap(3, [{ op: 'delete', at: 4 }])).toThrow(RangeError)
		expect(() => makeRemap(3, [{ op: 'move', from: 0, to: 1 }])).toThrow(RangeError)
		expect(() => makeRemap(3, [{ op: 'insert', at: 5 }])).toThrow(RangeError)
		expect(() => makeRemap(3, [{ op: 'insert', at: 1, count: -1 }])).toThrow(RangeError)
		expect(() => makeRemap(-1, [])).toThrow(RangeError)
		expect(() => remapFromOrder(2, [3])).toThrow(RangeError)
	})

	test('from a new order', () => {
		expect(remapFromOrder(4, [null, 4, 1, 1, 2])).toEqual([3, 5, null, 2])
	})

	test('property: matches doing every step literally', () => {
		const random = seeded(8)
		for (let round = 0; round < 500; round++) {
			const oldCount = Math.floor(random() * 12)
			const { operations, count } = randomOperations(random, oldCount, Math.floor(random() * 8))
			const made = makeRemap(oldCount, operations)
			expect(made.pages).toEqual(simulate(oldCount, operations))
			expect(made.count).toBe(count)
		}
	})

	test('property: composing two tables is doing both lists of steps', () => {
		const random = seeded(12)
		for (let round = 0; round < 500; round++) {
			const oldCount = 1 + Math.floor(random() * 10)
			const first = randomOperations(random, oldCount, 1 + Math.floor(random() * 5))
			const second = randomOperations(random, first.count, 1 + Math.floor(random() * 5))
			const composed = composeRemap(makeRemap(oldCount, first.operations).pages, makeRemap(first.count, second.operations).pages)
			expect(composed).toEqual(makeRemap(oldCount, [...first.operations, ...second.operations]).pages)
		}
		expect(() => composeRemap([3], [1, 2])).toThrow(RangeError)
	})
})

const remap = (id: string, from: number, pages: (number | null)[], sha256 = `sha-${id}`): PageRemap => ({ id, from, to: from + 1, pages, sha256 })
const bookmark = (id: string, page: number, map: number): Annotation => ({ id, type: 'bookmark', page, map, y: 100, name: id })

describe('bringing annotations forward', () => {
	const remaps = [remap('r1', 0, [2, 1, null, 3]), remap('r2', 1, [1, null, 2])]

	test('through a chain of remaps', () => {
		expect(applyRemaps(bookmark('a', 2, 0), remaps, 2)).toEqual({ annotation: bookmark('a', 1, 2), status: 'placed' })
		// Old page 1 became page 2, which the second remap deleted.
		expect(applyRemaps(bookmark('a', 1, 0), remaps, 2).status).toBe('page-deleted')
		expect(applyRemaps(bookmark('a', 4, 0), remaps, 2)).toEqual({ annotation: bookmark('a', 2, 2), status: 'placed' })
		expect(applyRemaps(bookmark('a', 4, 0), remaps, 1).annotation.page).toBe(3)
	})

	test('a deleted page leaves the annotation as it was', () => {
		const a = bookmark('a', 3, 0)
		expect(applyRemaps(a, remaps, 2)).toEqual({ annotation: a, status: 'page-deleted' })
		// Page 1 in version 0 is page 2 in version 1, which r2 deletes.
		expect(applyRemaps(bookmark('b', 1, 0), [remaps[0], remap('r2', 1, [1, null])], 2).status).toBe('page-deleted')
	})

	test('a gap, a newer numbering, a page the remap never had', () => {
		expect(applyRemaps(bookmark('a', 1, 0), [remaps[1]], 2).status).toBe('no-remap')
		expect(applyRemaps(bookmark('a', 1, 3), remaps, 2).status).toBe('ahead')
		expect(applyRemaps(bookmark('a', 9, 0), remaps, 2).status).toBe('out-of-range')
		expect(forwardPage(1, 0, remaps, 0)).toEqual({ page: 1, status: 'placed' })
	})

	test('the same annotation object comes back when nothing moves', () => {
		const a = bookmark('a', 1, 2)
		expect(applyRemaps(a, remaps, 2).annotation).toBe(a)
	})

	test('a moved part of a page follows both its pages, each from its own numbering; without either it can’t be placed', () => {
		const piece = (page: number, map: number, from: number, fromMap: number) => ({ id: 'p', type: 'piece', page, map, x: 0, y: 0, w: 10, h: 10, from: { page: from, map: fromMap, rect: [0, 0, 10, 10] }, paper: '#ffffff' }) as unknown as Annotation
		expect(applyRemaps(piece(2, 0, 4, 0), remaps, 2)).toEqual({ annotation: piece(1, 2, 2, 2), status: 'placed' })
		// Moved to another page after the first remap: the two are in different numberings.
		expect(applyRemaps(piece(3, 1, 2, 0), remaps, 2)).toEqual({ annotation: piece(2, 2, 1, 2), status: 'placed' })
		// Its own page is up to date, only its source isn't.
		expect(applyRemaps(piece(2, 2, 4, 0), remaps, 2)).toEqual({ annotation: piece(2, 2, 2, 2), status: 'placed' })
		const sourceGone = piece(2, 0, 3, 0)
		// (The editor's own copy of one, its page aside: its source followed, or nothing to show.)
		expect(withCurrentSource(piece(2, 0, 4, 0), remaps, 2)).toEqual(piece(2, 0, 2, 2))
		expect(withCurrentSource(sourceGone, remaps, 2)).toBeNull()
		expect(applyRemaps(sourceGone, remaps, 2)).toEqual({ annotation: sourceGone, status: 'page-deleted' })
		expect(applyRemaps(piece(3, 0, 2, 0), remaps, 2).status).toBe('page-deleted')
		const upToDate = piece(1, 2, 2, 2)
		expect(applyRemaps(upToDate, remaps, 2).annotation).toBe(upToDate)
	})

	test('crops follow their pages; a deleted page loses its crop', () => {
		expect(remapCrops({ '1': [0, 0, 1, 1], '3': [0, 0, 2, 2], '4': [0, 0, 3, 3] }, remaps, 0, 1)).toEqual({ '2': [0, 0, 1, 1], '3': [0, 0, 3, 3] })
		expect(remapCrops(undefined, remaps, 0, 1)).toBeUndefined()
	})
})

describe('recording a remap', () => {
	test('moves every annotation, keeps the deleted ones, and records the PDF it came from', () => {
		const c: Companion = {
			...emptyCompanion(),
			header: { version: 1, pageMap: 0, remaps: [], sha256: 'old', pages: 3, crops: { '2': [0, 0, 5, 5] } },
			annotations: [bookmark('a', 1, 0), bookmark('b', 2, 0), bookmark('c', 3, 0)]
		}
		const next = recordRemap(c, { id: 'r1', pages: makeRemap(3, [{ op: 'delete', at: 2 }]).pages, sha256: 'new', count: 2 })
		expect(next.header).toEqual({ version: 1, pageMap: 1, remaps: [{ id: 'r1', from: 0, to: 1, pages: [1, null, 2], sha256: 'new', fromSha256: 'old' }], sha256: 'new', pages: 2, crops: {} })
		expect(next.annotations).toEqual([bookmark('a', 1, 1), bookmark('c', 2, 1)])
		expect(next.unplaced).toEqual([{ ...bookmark('b', 2, 0), unplaced: 'page-deleted' }])
		// The input is left as it was.
		expect(c.annotations).toHaveLength(3)
	})
})

describe('two page tools at once', () => {
	const base: CompanionHeader = { version: 1, pageMap: 1, remaps: [remap('r1', 0, [1])], sha256: 'v1' }
	const ours: CompanionHeader = { ...base, pageMap: 2, remaps: [...base.remaps, remap('phone', 1, [2, 1])], sha256: 'sha-phone' }
	const theirs: CompanionHeader = { ...base, pageMap: 2, remaps: [...base.remaps, remap('desktop', 1, [null, 1])], sha256: 'sha-desktop' }

	test('are found', () => {
		const conflict = remapConflict(base, ours, theirs)
		expect(conflict?.from).toBe(1)
		expect(conflict?.ours.id).toBe('phone')
		expect(conflict?.theirs.id).toBe('desktop')
	})

	test('a remap both sides share is not a conflict, nor is one side alone', () => {
		expect(remapConflict(base, ours, ours)).toBeNull()
		expect(remapConflict(base, ours, base)).toBeNull()
		// Theirs got ours' remap and then made another on top of it.
		const after: CompanionHeader = { ...ours, pageMap: 3, remaps: [...ours.remaps, remap('later', 2, [1, 2])] }
		expect(remapConflict(base, ours, after)).toBeNull()
	})

	test("the winner is the side whose PDF this device has; neither while it hasn't arrived", () => {
		const conflict = remapConflict(base, ours, theirs)!
		expect(remapWinner(conflict, 'sha-desktop')).toBe('theirs')
		expect(remapWinner(conflict, 'sha-phone')).toBe('ours')
		expect(remapWinner(conflict, 'v1')).toBeNull()
		expect(remapWinner(conflict, null)).toBeNull()
	})
})

describe('shiftTable', () => {
	test('moves every page by the shift; pages outside the new PDF are gone', () => {
		expect(shiftTable(4, 5, 1)).toEqual([2, 3, 4, 5])
		expect(shiftTable(4, 4, 1)).toEqual([2, 3, 4, null])
		expect(shiftTable(3, 3, -1)).toEqual([null, 1, 2])
		expect(shiftTable(3, 2, 0)).toEqual([1, 2, null])
	})
})

describe('recordReplacement', () => {
	const highlight = (id: string, page: number, map = 0, extra: object = {}): Annotation => ({
		id,
		type: 'highlight',
		page,
		map,
		color: 'yellow',
		quads: [[1, 2, 3, 4]],
		quote: { exact: id, prefix: '', suffix: '' },
		...extra
	})
	const found = (page: number, fuzzy = false, context = 1) => ({ match: { page, start: 0, end: 1, fuzzy, errors: fuzzy ? 1 : 0, context } })
	const stroke = (id: string, page: number) => ({ id, type: 'stroke', page, map: 0, x: 1, y: 2, w: 3, h: 4, size: 2, points: [[0, 0, 1]] }) as Annotation
	const companion: Companion = {
		...emptyCompanion(),
		header: { version: 1, pageMap: 0, remaps: [], sha256: 'old', pages: 10 },
		annotations: [highlight('h3', 3), stroke('s1', 1), highlight('h10', 10), bookmark('b5', 5, 0), highlight('gone', 4), highlight('ocr', 6)],
		unplaced: [highlight('back', 2, 0, { unplaced: 'not-found' })]
	}

	test('a new edition without its preface: quotes placed where found, the rest follows the shift they agree on', () => {
		const refound = new Map<string, Refinding>([
			['h3', found(2)],
			['h10', { ...found(9), quads: [[5, 6, 7, 8]] }],
			['gone', { match: null }],
			['ocr', found(5, true)],
			['back', found(7)]
		])
		const next = recordReplacement(companion, refound, { id: 'q1', sha256: 'new', count: 9 })
		expect(next.header).toMatchObject({ pageMap: 1, sha256: 'new', pages: 9 })
		expect(next.header.remaps).toEqual([{ id: 'q1', from: 0, to: 1, pages: [null, 1, 2, 3, 4, 5, 6, 7, 8, 9], sha256: 'new', fromSha256: 'old', replaced: true }])
		const placed = Object.fromEntries(next.annotations.map((a) => [a.id, a]))
		expect(placed.h3).toMatchObject({ page: 2, map: 1 })
		expect(placed.h10).toMatchObject({ page: 9, map: 1, quads: [[5, 6, 7, 8]] })
		// The bookmark follows the shift the quotes agree on.
		expect(placed.b5).toMatchObject({ page: 4, map: 1 })
		// Approximate matches are placed and marked for a look; they don't decide the shift.
		expect(placed.ocr).toMatchObject({ page: 5, map: 1, unverified: true })
		// One that couldn't be placed before and is found now comes back.
		expect(placed.back).toMatchObject({ page: 7, map: 1 })
		expect(placed.back.unplaced).toBeUndefined()
		// Not found, and a drawing on the dropped preface: Couldn't place, as they were.
		expect(next.unplaced).toEqual([{ ...stroke('s1', 1), unplaced: 'page-deleted' }, { ...highlight('gone', 4), unplaced: 'not-found' }])
		// The old PDF is behind on every other device now, not "changed" again.
		expect(pdfVersionState(next.header, 'old')).toBe('behind')
		expect(companion.annotations).toHaveLength(6)
	})

	test('a re-found highlight on a page the shift table drops is still placed where it was found', () => {
		// The quotes disagree, so there is no shift; old page 10 is past the new last page, yet h10 was found.
		const next = recordReplacement(companion, new Map([['h3', found(3)], ['h10', found(9)]]), { id: 'q1', sha256: 'new', count: 9 })
		expect(next.header.remaps[0].pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, null])
		expect(next.annotations.find((a) => a.id === 'h10')).toMatchObject({ page: 9, map: 1 })
		expect(next.unplaced!.map((a) => a.id)).toEqual(['back'])
	})

	test('a far match whose context no longer fits places its own highlight but moves nothing else', () => {
		const next = recordReplacement(companion, new Map([['h3', found(9, true, 0)]]), { id: 'q1', sha256: 'new', count: 10 })
		expect(next.header.remaps[0].pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
		expect(next.annotations.find((a) => a.id === 'b5')).toMatchObject({ page: 5 })
		expect(next.annotations.find((a) => a.id === 'h3')).toMatchObject({ page: 9, unverified: true })
	})
})

describe('the PDF and its note out of step', () => {
	const header: CompanionHeader = {
		version: 1,
		pageMap: 2,
		remaps: [{ ...remap('r1', 0, [1], 'v2'), fromSha256: 'v1' }, { ...remap('r2', 1, [1], 'v3'), fromSha256: 'v2' }],
		sha256: 'v3'
	}

	test('current, behind (the note synced first), waiting, changed, unrecorded', () => {
		expect(pdfVersionState(header, 'v3')).toBe('current')
		expect(pdfVersionState(header, 'v2')).toBe('behind')
		// The PDF before the first remap: known by the remap's `fromSha256`, so it waits instead of re-placing.
		expect(pdfVersionState(header, 'v1')).toBe('behind')
		expect(pdfVersionState(header, null)).toBe('waiting')
		expect(pdfVersionState(header, 'other')).toBe('changed')
		expect(pdfVersionState({ version: 1, pageMap: 0, remaps: [] }, 'any')).toBe('unrecorded')
	})
})
