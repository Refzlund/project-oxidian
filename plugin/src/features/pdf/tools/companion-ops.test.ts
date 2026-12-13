import { describe, expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { pdfVersionState } from '../core/remap'
import { companionAfterRewrite, companionForCopy, companionForPages, takeCrops, withCropsKept } from './companion-ops'

const facts = { sha256: 'new', size: 10, pages: 3 }

/** A bookmark on a page, in a numbering version. */
const mark = (id: string, page: number, map = 0, extra: Record<string, unknown> = {}): Annotation => ({ id, type: 'bookmark', page, map, y: 100, name: id, ...extra }) as Annotation

/** A companion at numbering `pageMap`, for a PDF with SHA `sha`. */
const companion = (annotations: Annotation[], pageMap = 0, sha = 'old'): Companion => ({ ...emptyCompanion(), header: { version: 1, pageMap, remaps: [], sha256: sha }, annotations })

describe('a page tool that rewrote the original', () => {
	test('records the remap with the new PDF, and annotations on deleted pages can’t be placed', () => {
		const after = companionAfterRewrite(companion([mark('a', 1), mark('b', 2), mark('c', 3)]), [1, null, 2], facts, 'old', 'r1')
		expect(after.header).toMatchObject({ pageMap: 1, sha256: 'new', size: 10, pages: 3 })
		expect(after.header.remaps).toEqual([{ id: 'r1', from: 0, to: 1, pages: [1, null, 2], sha256: 'new', fromSha256: 'old' }])
		expect(after.annotations.map((a) => [a.id, a.page, a.map])).toEqual([
			['a', 1, 1],
			['c', 2, 1]
		])
		expect(after.unplaced).toEqual([{ ...mark('b', 2), unplaced: 'page-deleted' }])
	})

	test('a crop or a turn records a remap too, pages unchanged, so a device with the old PDF waits for the new one', () => {
		const after = companionAfterRewrite(companion([mark('a', 2)]), [1, 2, 3], facts, 'old', 'r1')
		expect(after.header.remaps[0]).toMatchObject({ pages: [1, 2, 3], fromSha256: 'old', sha256: 'new' })
		expect(after.annotations[0]).toMatchObject({ page: 2, map: 1 })
	})

	test('the remap names the bytes replaced, even for a note made by this rewrite or naming an older PDF', () => {
		const fresh = companionAfterRewrite(emptyCompanion(), [1, 2, 3], facts, 'replaced', 'r1')
		expect(fresh.header.remaps[0]).toMatchObject({ fromSha256: 'replaced', sha256: 'new' })
		expect(pdfVersionState(fresh.header, 'replaced')).toBe('behind')
		const stale = companionAfterRewrite(companion([], 0, 'older'), [1, 2, 3], facts, 'replaced', 'r1')
		expect(stale.header.remaps[0].fromSha256).toBe('replaced')
	})
})

describe('a new file with the same pages', () => {
	test('gets the same annotations, its header naming the new file', () => {
		const source = companion([mark('a', 1)], 2)
		const copy = companionForCopy(source, facts)
		expect(copy.annotations).toEqual(source.annotations)
		expect(copy.header).toMatchObject({ pageMap: 2, sha256: 'new', size: 10, pages: 3 })
		expect(source.header.sha256).toBe('old')
	})
})

describe('a file made from other PDFs’ pages (merge, split)', () => {
	test('takes each source’s annotations on the pages that came along, renumbered from version 0', () => {
		const first = companion([mark('a', 1), mark('b', 2)])
		const second = companion([mark('c', 1), mark('d', 2)])
		const out = companionForPages(
			[
				{ companion: first, map: [1, null] },
				{ companion: second, map: [2, 3] }
			],
			facts
		)!
		expect(out.header).toEqual({ version: 1, pageMap: 0, remaps: [], sha256: 'new', size: 10, pages: 3 })
		expect(out.annotations.map((a) => [a.id, a.page, a.map])).toEqual([
			['a', 1, 0],
			['c', 2, 0],
			['d', 3, 0]
		])
	})

	test('an annotation made in an older numbering is brought forward before it moves; one whose page is gone stays behind', () => {
		const source: Companion = {
			...companion([mark('old', 3, 0), mark('gone', 1, 0)], 1),
			header: { version: 1, pageMap: 1, remaps: [{ id: 'r', from: 0, to: 1, pages: [null, 1, 2], sha256: 'x' }] }
		}
		const out = companionForPages([{ companion: source, map: [5, 6] }], facts)!
		expect(out.annotations.map((a) => [a.id, a.page])).toEqual([['old', 6]])
	})

	test('ids two sources share are told apart, and references within a source follow', () => {
		const one = companion([mark('h1', 1)])
		const two = companion([mark('h1', 1), mark('c1', 1, 0, { on: { id: 'h1', fx: 1 } })])
		const out = companionForPages(
			[
				{ companion: one, map: [1] },
				{ companion: two, map: [2] }
			],
			facts
		)!
		expect(out.annotations.map((a) => a.id)).toEqual(['h1', 'h1-2', 'c1'])
		expect(out.annotations[2].on).toEqual({ id: 'h1-2', fx: 1 })
	})

	test('kept crops move with their pages; nothing carried means no note', () => {
		const cropped: Companion = { ...companion([]), header: { version: 1, pageMap: 0, remaps: [], crops: { '2': [0, 0, 10, 10] } } }
		expect(companionForPages([{ companion: cropped, map: [null, 1] }], facts)?.header.crops).toEqual({ '1': [0, 0, 10, 10] })
		expect(companionForPages([{ companion: companion([mark('a', 1)]), map: [null] }], facts)).toBeNull()
	})
})

describe('crops kept for Remove crop', () => {
	test('a page cropped twice keeps the box from before the first crop', () => {
		const once = withCropsKept(emptyCompanion(), { 1: [0, 0, 612, 792] })
		const twice = withCropsKept(once, { 1: [10, 10, 600, 780], 2: [0, 0, 612, 792] })
		expect(twice.header.crops).toEqual({ '1': [0, 0, 612, 792], '2': [0, 0, 612, 792] })
	})

	test('Remove crop takes the boxes it restores out of the note', () => {
		const kept = withCropsKept(emptyCompanion(), { 1: [0, 0, 1, 1], 2: [0, 0, 2, 2] })
		const some = takeCrops(kept, [2])
		expect(some.restore).toEqual({ 2: [0, 0, 2, 2] })
		expect(some.companion.header.crops).toEqual({ '1': [0, 0, 1, 1] })
		const all = takeCrops(some.companion)
		expect(all.restore).toEqual({ 1: [0, 0, 1, 1] })
		expect('crops' in all.companion.header).toBe(false)
	})
})
