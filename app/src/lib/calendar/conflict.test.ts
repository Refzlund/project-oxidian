import { describe, expect, test } from 'bun:test'
import { contestedKeys, keepTheirs, useMine } from './conflict'

const cmd = {
	t: 'set-properties' as const,
	fileId: 'f1',
	set: { Start: '2026-12-11T14:00', End: '2026-12-11T15:00', Location: 'Odense' },
	remove: ['Color'],
	add: { 'Repeat Pauses': ['2026-12-24'] },
	expect: { Start: '2026-12-11T10:00', End: '2026-12-11T11:00', Location: null, Color: '2e7d32' }
}

describe('resolving a refused save', () => {
	test('"Use mine" sends the same edit without expect', () => {
		expect(useMine(cmd)).toEqual({ t: 'set-properties', fileId: 'f1', set: cmd.set, remove: ['Color'], add: cmd.add })
	})

	test('"Keep theirs" on End also keeps their Start (and Repeat): never my start with their end', () => {
		expect(contestedKeys(['end'])).toEqual(new Set(['end', 'start', 'repeat']))
		expect(keepTheirs(cmd, ['End'])).toEqual({
			t: 'set-properties',
			fileId: 'f1',
			set: { Location: 'Odense' },
			remove: ['Color'],
			add: cmd.add,
			expect: { Location: null, Color: '2e7d32' }
		})
	})

	test('a contested property outside a group is dropped alone', () => {
		expect(keepTheirs(cmd, ['Location'])?.set).toEqual({ Start: '2026-12-11T14:00', End: '2026-12-11T15:00' })
	})

	test('nothing left to send: null', () => {
		expect(keepTheirs({ t: 'set-properties', fileId: 'f1', set: { Title: 'x' }, expect: { Title: 'y' } }, ['Title'])).toBeNull()
	})
})
