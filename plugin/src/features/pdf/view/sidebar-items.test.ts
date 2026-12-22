import { expect, test } from 'bun:test'
import type { Annotation } from '../core/types'
import { companionNotes, headingFor, problemNotes } from './sidebar-items'
import type { OutlineItem } from './sidebar/source'

const outline: OutlineItem[] = [
	{ title: 'Introduction', page: 1, items: [] },
	{ title: 'Method', page: 3, y: 500, items: [{ title: 'Samples', page: 4, y: 700, items: [] }] },
	{ title: 'Web', page: null, url: 'https://example.org', items: [] }
]

test('a bookmark is named after the heading it falls under, in reading order', () => {
	expect(headingFor(outline, 2, 100)).toBe('Introduction')
	// On page 3, above the heading (a larger user-space height) it is still the introduction; below, the method.
	expect(headingFor(outline, 3, 600)).toBe('Introduction')
	expect(headingFor(outline, 3, 400)).toBe('Method')
	expect(headingFor(outline, 4, 600)).toBe('Samples')
	expect(headingFor([], 1, 0)).toBeNull()
})

test('the Notes tab lists highlights, bookmarks, covers and drawings from the note, placed ones only', () => {
	const annotations = [
		{ id: 'h1', type: 'highlight', page: 2, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: 'Gravity bends light', prefix: '', suffix: '' } },
		{ id: 'b1', type: 'bookmark', page: 3, map: 0, y: 700, name: 'Method' },
		{ id: 't1', type: 'text', page: 1, map: 0, x: 10, y: 10, w: 100, h: 20, text: 'See [[Other]]', stroke: 'red' },
		{ id: 'r1', type: 'redaction', page: 1, map: 0, rects: [[0, 0, 1, 1]] },
		{ id: 'gone', type: 'bookmark', page: 1, map: 0, y: 1, name: 'Lost', unplaced: 'page-deleted' }
	] as Annotation[]
	const notes = companionNotes(annotations, (_page, rect) => (792 - rect[3]) / 792)
	expect(notes.map((n) => [n.id, n.kind, n.text, n.color ?? null])).toEqual([
		['h1', 'highlight', 'Gravity bends light', 'yellow'],
		['b1', 'bookmark', 'Method', null],
		['t1', 'drawing', 'See [[Other]]', 'red']
	])
	expect(notes[0]).toMatchObject({ page: 2, origin: 'oxidian', target: { page: 2, id: 'h1' } })
	expect(notes[0].top).toBeCloseTo(140 / 792)
})

test('a moved part says what it is, and which page it came from when that’s another', () => {
	const part = (id: string, from: number) => ({ id, type: 'piece', page: 2, map: 0, x: 10, y: 10, w: 100, h: 20, from: { page: from, map: 0, rect: [0, 0, 100, 20] }, paper: '#ffffff' })
	const notes = companionNotes([part('p1', 2), part('p2', 5)] as unknown as Annotation[], () => 0)
	expect(notes.map((note) => [note.kind, note.text])).toEqual([
		['drawing', 'Moved part of the page'],
		['drawing', 'Moved part of page 5']
	])
})

test("Couldn't place and Check this: in reading order, with why, and whether their words can be searched for", () => {
	const quote = { exact: 'Gravity bends light', prefix: '', suffix: '' }
	const couldntPlace = [
		{ id: 'lost', type: 'highlight', page: 5, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote, unplaced: 'not-found' },
		{ id: 'ink', type: 'stroke', page: 2, map: 0, x: 1, y: 1, w: 1, h: 1, stroke: 'red', unplaced: 'page-deleted' },
		{ id: 'r1', type: 'redaction', page: 1, map: 0, rects: [[0, 0, 1, 1]], unplaced: 'page-deleted' }
	] as Annotation[]
	const checkThis = [{ id: 'fuzzy', type: 'quote', page: 3, map: 1, quads: [[72, 640, 410, 652]], quote, unverified: true }] as Annotation[]
	const lists = problemNotes({ couldntPlace, checkThis }, (_page, rect) => (792 - rect[3]) / 792)
	// (A redaction isn't listed in the Notes tab, placed or not.)
	expect(lists.couldntPlace.map((n) => [n.id, n.page, n.reason, n.searchable, n.top])).toEqual([
		['ink', 2, 'page-deleted', false, 0],
		['lost', 5, 'not-found', true, 0]
	])
	expect(lists.checkThis.map((n) => [n.id, n.reason, n.searchable, n.text])).toEqual([['fuzzy', 'check', true, 'Gravity bends light']])
	expect(lists.checkThis[0].top).toBeCloseTo(140 / 792)
})
