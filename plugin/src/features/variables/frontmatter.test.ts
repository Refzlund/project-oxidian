import { describe, expect, test } from 'bun:test'
import { exact } from '../math/value'
import type { Result } from './expression'
import { nextVariables as nextSaved } from './frontmatter'

const values = (entries: Record<string, Result>) => new Map(Object.entries(entries))

/**
 * The new `variables` of a note that has no `variables exact` and holds only plain values, as every note did
 * before rich values: asserts that such a note never gets a `variables exact` property.
 */
function nextVariables(existing: unknown, finalValues: ReadonlyMap<string, Result>) {
	const next = nextSaved({ variables: existing, exact: undefined }, finalValues)
	expect(next?.exact ?? null).toBeNull()
	return next?.variables ?? null
}

describe('nextVariables, for notes of plain values (as before `variables exact`)', () => {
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

describe('nextVariables, with values `variables` can only hold plainly', () => {
	const third = exact(1n, 3n)

	test('a rich value gets its plain form in `variables` and its full form in `variables exact`, in one result', () => {
		expect(nextSaved({ variables: undefined, exact: undefined }, values({ third: { value: third }, n: { value: 2 } }))).toEqual({
			variables: { $third: 0.333333333333, $n: 2 },
			exact: { $third: '1/3' }
		})
	})

	test('nothing to do when both properties already match', () => {
		expect(nextSaved({ variables: { $third: 0.333333333333 }, exact: { $third: '1/3' } }, values({ third: { value: third } }))).toBeNull()
	})

	test('a note saved by an older version (`variables` right, no `variables exact`) gets the exact property alone', () => {
		expect(nextSaved({ variables: { $third: 0.333333333333 }, exact: undefined }, values({ third: { value: third } }))).toEqual({
			variables: null,
			exact: { $third: '1/3' }
		})
	})

	test('a stale exact entry is removed once the value is plain again, and an emptied map removes the property', () => {
		expect(nextSaved({ variables: { $third: 0.333333333333 }, exact: { $third: '1/3' } }, values({ third: { value: 2 } }))).toEqual({
			variables: { $third: 2 },
			exact: {}
		})
	})

	test('exact entries added by hand are removed, as hand-added variables are', () => {
		expect(nextSaved({ variables: { $n: 2 }, exact: { $n: '2', $manual: '1/7' } }, values({ n: { value: 2 } }))).toEqual({ variables: null, exact: {} })
	})

	test('an error keeps both stored entries, so the pair still matches', () => {
		const stored = { variables: { $third: 0.333333333333, $n: 1 }, exact: { $third: '1/3' } }
		expect(nextSaved(stored, values({ third: { error: 'Unknown $y' }, n: { value: 1 } }))).toBeNull()
		expect(nextSaved(stored, values({ third: { error: 'Unknown $y' }, n: { value: 5 } }))).toEqual({
			variables: { $third: 0.333333333333, $n: 5 },
			exact: null
		})
	})

	test('a pending answer (a result without a value, design §5) keeps both stored entries too', () => {
		const stored = { variables: { $big: 1.26765060023e30 }, exact: { $big: '1267650600228229401496703205376' } }
		expect(nextSaved(stored, values({ big: { error: '#BUSY!' } }))).toBeNull()
		expect(nextSaved(stored, values({ big: { error: '#BUSY!' }, x: { value: 1 } }))).toEqual({
			variables: { $big: 1.26765060023e30, $x: 1 },
			exact: null
		})
	})

	test('a `variables` that is not a map leaves both properties alone', () => {
		expect(nextSaved({ variables: 'see appendix', exact: undefined }, values({ third: { value: third } }))).toBeNull()
		expect(nextSaved({ variables: ['a'], exact: { $third: '1/3' } }, values({ third: { value: third } }))).toBeNull()
	})

	test('a `variables exact` that is not a map is left alone, and `variables` is still saved', () => {
		expect(nextSaved({ variables: undefined, exact: 'mine' }, values({ third: { value: third } }))).toEqual({
			variables: { $third: 0.333333333333 },
			exact: null
		})
	})
})
