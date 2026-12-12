import { describe, expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import { recordRemap } from '../core/remap'
import type { Annotation, Companion } from '../core/types'
import { conflictCopyPath, outsideChange } from './outside'

const stroke = (id: string, page: number, extra: Record<string, unknown> = {}): Annotation =>
	({ id, type: 'stroke', page, map: 0, x: 10, y: 20, w: 30, h: 40, points: [[0, 0, 0.5]], ...extra }) as Annotation

const withAnnotations = (base: Companion, annotations: Annotation[]): Companion => ({ ...base, annotations })

describe('a companion note changed on disk', () => {
	const base = withAnnotations({ ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], sha256: 'aa' } }, [stroke('s1', 1)])

	test('with nothing unsaved here, the note on disk is taken as it is', () => {
		const theirs = withAnnotations(base, [stroke('s1', 1), stroke('s2', 2)])
		const result = outsideChange(base, base, theirs, false, 'aa')
		expect(result.companion).toBe(theirs)
		expect(result.write).toBe(false)
	})

	test('with unsaved changes here, both sides are kept, annotation by annotation, and written back', () => {
		const ours = withAnnotations(base, [stroke('s1', 1, { stroke: 'red' }), stroke('mine', 3)])
		const theirs = withAnnotations(base, [stroke('s1', 1), stroke('theirs', 4)])
		const result = outsideChange(base, ours, theirs, true, 'aa')
		expect(result.write).toBe(true)
		expect(result.companion.annotations.map((a) => a.id).sort()).toEqual(['mine', 's1', 'theirs'])
		expect((result.companion.annotations.find((a) => a.id === 's1') as { stroke?: string }).stroke).toBe('red')
		expect(result.conflictCopy).toBeNull()
	})

	test('two page tools at once: the side whose PDF this device has stays, the other goes to a copy', () => {
		const ours = recordRemap(base, { id: 'r-ours', pages: [2, 1], sha256: 'ours-pdf', count: 2 })
		const theirs = recordRemap(base, { id: 'r-theirs', pages: [1, null], sha256: 'theirs-pdf', count: 1 })
		const keptOurs = outsideChange(base, ours, theirs, true, 'ours-pdf')
		expect(keptOurs.companion).toBe(ours)
		expect(keptOurs.write).toBe(true)
		expect(keptOurs.conflictCopy).toBe(theirs)

		const keptTheirs = outsideChange(base, ours, theirs, true, 'theirs-pdf')
		expect(keptTheirs.companion).toBe(theirs)
		expect(keptTheirs.write).toBe(false)
		expect(keptTheirs.conflictCopy).toBe(ours)

		// Neither PDF here yet: the note on disk stands; ours is kept in the copy, never overwriting theirs.
		const unknown = outsideChange(base, ours, theirs, true, null)
		expect(unknown.companion).toBe(theirs)
		expect(unknown.conflictCopy).toBe(ours)
	})

	test("a conflict copy isn't a companion note's name, so it shows in the file explorer", () => {
		const path = conflictCopyPath('Papers/Paper.pdf.annotations.md', '2026-12-12 1405')
		expect(path).toBe('Papers/Paper.pdf.annotations (conflict 2026-12-12 1405).md')
		expect(path.endsWith('.pdf.annotations.md')).toBe(false)
	})
})
