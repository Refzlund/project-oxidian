import { describe, expect, test } from 'bun:test'
import { undoOf } from './undo'

describe('undo of a property edit', () => {
	test('puts back each value it replaced, removes what it added, and expects what it wrote', () => {
		const before = { Start: '2026-12-11T10:00', End: '2026-12-11T11:00', Location: 'Old' }
		const undo = undoOf([{ t: 'set-properties', fileId: 'f', set: { Start: '2026-12-12T10:00', Deadline: 7 }, remove: ['Location'] }], before)
		expect(undo).toEqual({
			t: 'set-properties',
			fileId: 'f',
			set: { Start: '2026-12-11T10:00', Location: 'Old' },
			remove: ['Deadline'],
			expect: { Start: '2026-12-12T10:00', Location: null }
		})
	})

	test('matches the note\'s key regardless of capitals, and swaps list items back', () => {
		const undo = undoOf([{ t: 'set-properties', fileId: 'f', set: { Done: true }, add: { 'Repeat Changes': ['b'] }, drop: { 'Repeat Changes': ['a'] } }], { done: false })
		expect(undo).toEqual({ t: 'set-properties', fileId: 'f', set: { Done: false }, add: { 'Repeat Changes': ['a'] }, drop: { 'Repeat Changes': ['b'] }, expect: { Done: true } })
	})

	test('an edit that also makes a note, or one that wrote nothing, or a value that cannot be written, has no undo', () => {
		expect(undoOf([{ t: 'add-note', folder: '', name: 'X', properties: {} }, { t: 'set-properties', fileId: 'f', set: { A: 'b' } }], {})).toBeNull()
		expect(undoOf([{ t: 'set-properties', fileId: 'f', remove: ['Gone'] }], {})).toBeNull()
		expect(undoOf([{ t: 'set-properties', fileId: 'f', set: { Map: 'x' } }], { Map: { nested: 1 } })).toBeNull()
		expect(undoOf([], {})).toBeNull()
	})
})
