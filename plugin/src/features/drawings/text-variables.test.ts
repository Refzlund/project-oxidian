import { describe, expect, test } from 'bun:test'
import type { Evaluation } from '../variables/evaluate'
import type { Scan } from '../variables/scan'
import { textPlace, textVariables } from './text-variables'
import type { DrawingValues } from './values'

/** A placed text scan holding an assignment of `name` at each of `places`. */
const text = (...assigned: [string, number][]): Scan => ({
	assignments: assigned.map(([name, at]) => ({ name, expression: '1', start: at, end: at, source: 'plain' }) as Scan['assignments'][number]),
	equations: [],
	references: [],
	queries: []
})

// A note: `$price` above the drawing (ends at 10); the drawing (100–200) has texts a, b (empty), c and d.
const texts = new Map<string, Scan>([
	['a', text(['first', 101])],
	['b', text()],
	['c', text(['second', 102], ['third', 103])],
	['d', text(['last', 104])]
])
const assignments = [
	{ name: 'price', end: 10 },
	{ name: 'first', end: 101 },
	{ name: 'second', end: 102 },
	{ name: 'third', end: 103 },
	{ name: 'last', end: 104 },
	{ name: 'below', end: 300 }
]
const values = {
	texts,
	answers: new Map(),
	at: 200,
	evaluation: { assignments, valueAt: (name: string, at: number) => ({ value: `${name}@${at}` }) } as unknown as Evaluation
} satisfies DrawingValues

const names = (id: string | null) => textVariables(values, id).map((v) => v.name)

describe('the variables a drawing text reads from the rest of its note', () => {
	test('those above the drawing and those its earlier texts assign; not its own, later texts’ or below', () => {
		expect(names('a')).toEqual(['price'])
		expect(names('b')).toEqual(['price', 'first'])
		expect(names('c')).toEqual(['price', 'first'])
		expect(names('d')).toEqual(['price', 'first', 'second', 'third'])
	})

	test('valued as seen at the text’s place', () => {
		expect(textVariables(values, 'c')).toContainEqual({ name: 'first', value: 'first@101' })
	})

	test('a text not saved yet reads like one after the last; none without values or a text', () => {
		expect(names('new')).toEqual(['price', 'first', 'second', 'third', 'last'])
		expect(textVariables(null, 'a')).toEqual([])
		expect(textVariables(values, null)).toEqual([])
	})

	test('a drawing whose texts hold nothing: only what is above the drawing', () => {
		expect(textPlace(new Map([['a', text()]]), 200, 'a')).toBe(200)
		expect(textPlace(new Map([['a', text()], ['b', text(['x', 150])]]), 200, 'a')).toBe(149)
	})
})

describe('the text’s own variables', () => {
	test('valued as the note values them where the text as saved assigns them, so the list shows what renders', () => {
		// (`$second = $price * 2` worked out from the text alone can't see `$price` above the drawing.)
		const own = [
			{ name: 'second', value: '$price is not assigned above this line' },
			{ name: 'fresh', value: '7' }
		]
		expect(textVariables(values, 'c', own)).toEqual([
			{ name: 'price', value: 'price@101' },
			{ name: 'first', value: 'first@101' },
			{ name: 'second', value: 'second@102' },
			{ name: 'fresh', value: '7' }
		])
	})

	test('without the drawing’s values, as the text alone has them', () => {
		expect(textVariables(null, 'c', [{ name: 'x', value: '1' }])).toEqual([{ name: 'x', value: '1' }])
	})
})
