import { describe, expect, test } from 'bun:test'
import type { Result } from './expression'
import { nextVariables } from './frontmatter'

const values = (entries: Record<string, Result>) => new Map(Object.entries(entries))

describe('nextVariables', () => {
	test('adds assigned variables with $ keys', () => {
		expect(nextVariables(undefined, values({ budget: { value: 300 }, name: { value: 'Arthur' } }))).toEqual({
			$budget: 300,
			$name: 'Arthur'
		})
	})

	test('error cells (alone or in a range) are saved as their error text, not as objects', () => {
		const error = { error: '#DIV/0!', message: 'Divided by zero' }
		expect(nextVariables(undefined, values({ one: { value: error }, range: { value: [[1, error], [3, 4]] } }))).toEqual({
			$one: '#DIV/0!',
			$range: [
				[1, '#DIV/0!'],
				[3, 4]
			]
		})
	})

	test('nothing to do when values match', () => {
		expect(nextVariables({ $budget: 300 }, values({ budget: { value: 300 } }))).toBeNull()
	})

	test('a note without assignments or stored variables is left alone', () => {
		expect(nextVariables(undefined, values({}))).toBeNull()
	})

	test('updates changed values and rounds floating-point noise', () => {
		expect(nextVariables({ $x: 1 }, values({ x: { value: 0.1 + 0.2 } }))).toEqual({ $x: 0.3 })
	})

	test('removes variables added by hand', () => {
		expect(nextVariables({ $manual: 5 }, values({ x: { value: 1 } }))).toEqual({ $x: 1 })
	})

	test('overwrites values changed by hand', () => {
		expect(nextVariables({ $x: 99 }, values({ x: { value: 1 } }))).toEqual({ $x: 1 })
	})

	test('removes variables no longer assigned in the text', () => {
		expect(nextVariables({ $old: 1, $x: 1, $manual: 5 }, values({ x: { value: 1 } }))).toEqual({ $x: 1 })
	})

	test('a note without assignments empties its variables', () => {
		expect(nextVariables({ $x: 1 }, values({}))).toEqual({})
		expect(nextVariables({}, values({}))).toBeNull()
	})

	test('errors keep the stored value', () => {
		expect(nextVariables({ $x: 7 }, values({ x: { error: 'Unknown $y' } }))).toBeNull()
		expect(nextVariables({ $x: 7, $manual: 1 }, values({ x: { error: 'Unknown $y' } }))).toEqual({ $x: 7 })
		expect(nextVariables({}, values({ x: { error: 'Unknown $y' } }))).toBeNull()
	})

	test('a variables property holding something else is never overwritten', () => {
		expect(nextVariables('see appendix', values({ x: { value: 1 } }))).toBeNull()
		expect(nextVariables(['a'], values({ x: { value: 1 } }))).toBeNull()
	})

	test('an empty variables property gets filled', () => {
		expect(nextVariables(null, values({ x: { value: 1 } }))).toEqual({ $x: 1 })
	})
})
