import { describe, expect, test } from 'bun:test'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { pageListText } from './naming'
import { firstCover, noteKeepsMore, retireBlockers, uncoveredPages } from './retire'

/** A companion note as the store writes it: a bookmark on page 1, nothing else. */
function plainNote(change: (companion: Companion) => Companion = (c) => c): string {
	const companion: Companion = {
		...emptyCompanion(),
		annotations: [{ id: 'b1', type: 'bookmark', page: 1, map: 0, y: 100, name: 'Start' } as Annotation]
	}
	return writeCompanionNote(null, change(companion), 'Paper.pdf')
}

describe('which pages the new files hold', () => {
	test('pages no map has are uncovered; several maps of one PDF combine, the first appearance winning', () => {
		expect(uncoveredPages([1, null, 2, null])).toEqual([2, 4])
		expect(firstCover([[1, null, null], [null, 5, 6], [null, 9, null]], 3)).toEqual([1, 5, 6])
		// A page in no map stays uncovered, and so does every page when there are no maps at all.
		expect(firstCover([[1, null]], 3)).toEqual([1, null, null])
		expect(firstCover([], 2)).toEqual([null, null])
	})

	test('pages are said the way a reader says them', () => {
		expect(pageListText([4])).toBe('4')
		expect(pageListText([4, 6])).toBe('4 and 6')
		expect(pageListText([2, 3, 4, 5, 9, 12])).toBe('2–5, 9 and 12')
	})
})

describe('what an original’s note would lose', () => {
	test('a note with only its property, its annotations and their text section loses nothing', () => {
		expect(noteKeepsMore(plainNote())).toBe(false)
	})

	test('comment threads, the person’s own text or properties, and unplaced or unreadable annotations would be lost', () => {
		expect(noteKeepsMore(plainNote() + '\n<!-- oxidian-comments -->\n- a thread\n<!-- /oxidian-comments -->\n')).toBe(true)
		expect(noteKeepsMore(plainNote() + '\nMy thoughts on this paper.\n')).toBe(true)
		expect(noteKeepsMore(plainNote().replace('---\n', '---\ntags: reading\n'))).toBe(true)
		expect(noteKeepsMore(plainNote((c) => ({ ...c, unplaced: [{ ...c.annotations[0], id: 'u1', unplaced: 'page-deleted' } as Annotation] })))).toBe(true)
		expect(noteKeepsMore(plainNote((c) => ({ ...c, broken: ['{not json'] })))).toBe(true)
	})

	test('an annotation in another device’s newer page numbering would be lost: the new notes carry only what is placed', async () => {
		const { companionForPages } = await import('./companion-ops')
		const ahead = plainNote((c) => ({ ...c, annotations: [...c.annotations, { ...c.annotations[0], id: 'b2', map: 3 } as Annotation] }))
		// The premise: the carry really drops it.
		const { companion } = (await import('../core/companion')).readCompanionNote(ahead)
		expect(companionForPages([{ companion, map: [1] }], { sha256: 'x', size: 1, pages: 1 })?.annotations.map((a) => a.id)).toEqual(['b1'])
		expect(noteKeepsMore(ahead)).toBe(true)
	})
})

describe('may the original go to the trash?', () => {
	test('every page covered and nothing else in the note: yes', () => {
		expect(retireBlockers('Paper.pdf', [1, 2, 3], plainNote())).toEqual([])
		expect(retireBlockers('Paper.pdf', [1, 2], null)).toEqual([])
	})

	test('a page left out, or a note with more than annotations: no, and each reason is said', () => {
		expect(retireBlockers('Paper.pdf', [1, null, null], null)).toEqual(['Paper.pdf can’t go to the trash: pages 2–3 aren’t in the new files.'])
		const blockers = retireBlockers('Paper.pdf', [null, 1], plainNote() + 'notes\n')
		expect(blockers).toHaveLength(2)
		expect(blockers[0]).toContain('page 1 isn’t in the new files')
		expect(blockers[1]).toContain('comments, text or annotations')
	})

	test('two versions of an annotation (two devices changed it at once): no, and which page it is on; not once it was changed', () => {
		const note = plainNote()
		const twice = note.replace(/(\{"id":"b1".*)/, (line) => `${line}\n${line.replace('"y":100', '"y":300')}`)
		expect(retireBlockers('Paper.pdf', [1], twice)).toEqual([
			'Paper.pdf can’t go to the trash: its annotations note holds two versions of an annotation on page 1, and the new notes would only get the one shown. Changing that annotation drops the other.'
		])
		expect(retireBlockers('Paper.pdf', [1], note, [twice])).toHaveLength(1)
		const { companion } = readCompanionNote(twice)
		const changed = writeCompanionNote(twice, { ...companion, annotations: [{ ...companion.annotations[0], y: 200 } as Annotation] }, 'Paper.pdf')
		expect(retireBlockers('Paper.pdf', [1], changed)).toEqual([])
	})

	test('a note in parts: each part is checked, its annotations brought forward by the main note’s remaps', () => {
		// The main note renumbered pages once (version 1); the part's stroke was made on version 0.
		const remaps = [{ id: 'r1', from: 0, to: 1, pages: Array.from({ length: 80 }, (_, i) => i + 1), sha256: 'pdf-1' }]
		const main = plainNote((c) => ({ ...c, header: { ...c.header, pageMap: 1, remaps } }))
		const part = (extra: Partial<Companion> = {}) =>
			writeCompanionNote(null, { ...emptyCompanion(), header: { version: 1, pageMap: 1, remaps: [], part: '51-100' }, annotations: [{ id: 's1', type: 'stroke', page: 70, map: 0, x: 1, y: 1, w: 1, h: 1, points: [] } as unknown as Annotation], ...extra }, 'Paper.pdf')
		expect(retireBlockers('Paper.pdf', [1, 2], main, [part()])).toEqual([])
		expect(retireBlockers('Paper.pdf', [1, 2], main, [part({ broken: ['not json'] })])).toEqual(['Paper.pdf can’t go to the trash: its annotations note holds comments, text or annotations the new notes wouldn’t get.'])
		expect(retireBlockers('Paper.pdf', [1, 2], main, [part() + '\nMy notes on chapter 3.\n'])).toHaveLength(1)
		// Two versions of the stroke, and a page put in at the start since: the page it is on now is named.
		const later = plainNote((c) => ({ ...c, header: { ...c.header, pageMap: 1, remaps: remaps.map((remap) => ({ ...remap, pages: remap.pages.map((page) => page + 1) })) } }))
		const twice = part().replace(/(\{"id":"s1".*)/, (line) => `${line}\n${line.replace('"y":1', '"y":5')}`)
		expect(retireBlockers('Paper.pdf', [1, 2], later, [twice])).toEqual([expect.stringContaining('two versions of an annotation on page 71,')])
	})
})
