/*
	Saving every kind of value and reading it back as another note does: through `nextVariables` (what
	`sync.ts` writes), YAML text (Bun's, standing in for Obsidian's) and `savedVariable` (what
	`storedVariable` returns). One table says what each kind saves in both properties.
*/

import { describe, expect, test } from 'bun:test'
import { sameValue } from '../math/compare'
import { complex, dateValue, exact, expression, interval, quantity, solutions, type Rich } from '../math/value'
import type { Scalar } from '../math/value'
import { nextVariables } from './frontmatter'
import { exactEntry, savedVariable } from './saved-values'

/** What one value saves: its `variables` entry, and its `variables exact` entry (undefined for none). */
interface Row {
	value: Rich | Scalar | Scalar[][]
	plain: unknown
	exact: string | undefined
	/** What another note reads, where it is not the value itself. */
	read?: unknown
}

const third = exact(1n, 3n)
const x = { type: 'symbol', name: 'x' } as const

const rows: Record<string, Row> = {
	exact: { value: third, plain: 0.333333333333, exact: '1/3' },
	'exact integer': { value: exact(6n), plain: 6, exact: '6' },
	'big integer': { value: exact(2n ** 100n), plain: 1.26765060023e30, exact: '1267650600228229401496703205376' },
	complex: { value: complex(3, 4), plain: '3+4i', exact: '3+4i' },
	'complex with every digit': { value: complex(0.1 + 0.2, -1), plain: '0.30000000000000004-1i', exact: '0.30000000000000004-1i' },
	quantity: { value: quantity(5, 'km'), plain: 5, exact: '5 km' },
	date: { value: dateValue(46380, 'date'), plain: '2026-12-24', exact: '2026-12-24' },
	// Solutions save as their list (design §2), so a list of plain solutions reads back as that list.
	'plain solutions': { value: solutions([-7, 7]), plain: [-7, 7], exact: undefined, read: [-7, 7] },
	'no solution': { value: solutions([]), plain: [], exact: undefined, read: [] },
	'exact solutions': { value: solutions([third, 7]), plain: [0.333333333333, 7], exact: '{1/3, 7.0}' },
	interval: { value: interval(-2, 2), plain: 'INTERVAL(-2, 2)', exact: 'INTERVAL(-2.0, 2.0)' },
	'open interval of exact ends': { value: interval(exact(-1n, 2n), 2, true, false), plain: 'INTERVAL(-1/2, 2, TRUE, FALSE)', exact: 'INTERVAL(-1/2, 2.0, TRUE, FALSE)' },
	'plain matrix': { value: [[1, 2], [3, 4]], plain: [[1, 2], [3, 4]], exact: undefined },
	'matrix with exact elements': {
		value: [[third, 2], [quantity(5, 'km'), 'a, "b"']],
		plain: [[0.333333333333, 2], [5, 'a, "b"']],
		// (A `"` in text is written `""`, as the maths language reads it: rule 10.)
		exact: '{1/3, 2.0; 5 km, "a, ""b"""}'
	},
	'one-row matrix': { value: [[third, 2.5]], plain: [[0.333333333333, 2.5]], exact: '{1/3, 2.5}' },
	'one-column matrix with a blank': { value: [[third], [null]], plain: [[0.333333333333], [null]], exact: '{1/3; }' },
	'plain number': { value: 300, plain: 300, exact: undefined },
	// A float is read back as `variables` has always kept it, rounded to 12 digits.
	'floating-point noise': { value: 0.1 + 0.2, plain: 0.3, exact: undefined, read: 0.3 },
	text: { value: '5 km', plain: '5 km', exact: undefined },
	boolean: { value: true, plain: true, exact: undefined }
}

/** Saves one variable as a note would, through YAML text, and reads it back as another note does. */
function roundTrip(value: unknown): { plain: unknown; exact: unknown; read: unknown } {
	const next = nextVariables({ variables: undefined, exact: undefined }, new Map([['v', { value }]]))
	const yaml = Bun.YAML.stringify({ variables: next?.variables ?? {}, 'variables exact': next?.exact ?? {} })
	const frontmatter = Bun.YAML.parse(yaml) as { variables: Record<string, unknown>; 'variables exact': Record<string, unknown> }
	const plain = frontmatter.variables.$v
	const savedExact = frontmatter['variables exact'].$v
	return { plain, exact: savedExact, read: savedVariable(plain, savedExact) }
}

describe.each(Object.keys(rows))('%s', (name) => {
	const row = rows[name]

	test('saves its plain form in `variables`, and an exact entry only where that reads back differently', () => {
		const saved = roundTrip(row.value)
		expect(saved.plain).toEqual(row.plain)
		expect(saved.exact).toBe(row.exact)
	})

	test('reads back as the very same value', () => {
		const { read } = roundTrip(row.value)
		expect(sameValue(read, 'read' in row ? row.read : row.value)).toBe(true)
	})
})

describe('an expression, read back through the note parser (F4)', () => {
	const value = expression({ type: 'binary', op: '+', left: { type: 'binary', op: '^', left: x, right: { type: 'value', value: 2 } }, right: { type: 'value', value: 1 } })

	test('saves its text in both properties, with its constants as the note wrote them', () => {
		expect(exactEntry(value)).toBe('$x^2 + 1')
		expect(roundTrip(value).plain).toBe('$x^2 + 1')
	})

	test('reads back as the expression, through the YAML text and the consistency check', () => {
		const { read } = roundTrip(value)
		expect(sameValue(read, value)).toBe(true)
		expect(read).not.toBe('$x^2 + 1')
	})
})

describe('the consistency check: `variables` wins unless the exact entry matches it', () => {
	test('`variables` edited by hand wins over the exact entry', () => {
		expect(savedVariable(0.5, '1/3')).toBe(0.5)
		expect(savedVariable('5 km', '5 km')).toBe('5 km')
		expect(savedVariable([[1, 2]], '{1/3, 2.0}')).toEqual([[1, 2]])
	})

	test('an older version that rewrote `variables` alone leaves a stale exact entry that is ignored', () => {
		// The note now says `$third = 2`; the older plugin saved 2 and didn't know `variables exact`.
		expect(savedVariable(2, '1/3')).toBe(2)
		// It saved a list where the exact entry still holds the previous one.
		expect(savedVariable([1, 2], '{1/3, 2.0}')).toEqual([1, 2])
	})

	test('an exact entry that matches its plain entry is read', () => {
		expect(sameValue(savedVariable(0.333333333333, '1/3'), exact(1n, 3n))).toBe(true)
	})

	test('an exact entry that is not text, or not exact text, is ignored', () => {
		expect(savedVariable(0.333333333333, 0.5)).toBe(0.333333333333)
		expect(savedVariable(0.333333333333, '1/0')).toBe(0.333333333333)
		expect(savedVariable(5, 'SUM(1, 4)')).toBe(5)
		expect(savedVariable([[1, 2]], '{1, 2; 3}')).toEqual([[1, 2]])
	})

	test('an exact list written without `.0` (by hand, or before `savedText`) still matches: a whole float reads back as an exact integer', () => {
		const read = savedVariable([0.333333333333, 7], '{1/3, 7}')
		expect(sameValue(read, solutions([exact(1n, 3n), exact(7n)]))).toBe(true)
	})
})

describe('old notes', () => {
	test('with no `variables exact`, the saved value is read exactly as before', () => {
		expect(savedVariable('5 km', undefined)).toBe('5 km')
		expect(savedVariable(0.333333333333, undefined)).toBe(0.333333333333)
		expect(savedVariable([[1, 2]], undefined)).toEqual([[1, 2]])
	})
})
