import { describe, expect, test } from 'bun:test'
import { entry } from '../views/test-events'
import { refusesReadOnly } from './read-only'

describe('an entry its calendar repeats', () => {
	test('is refused for every edit, and an ordinary entry is not', () => {
		expect(refusesReadOnly({ ...entry('Ada', { Start: '1990-03-14' }), pattern: 'Every year' })).toBe(true)
		expect(refusesReadOnly(entry('Lunch', { Start: '2026-03-14' }))).toBe(false)
	})
})
