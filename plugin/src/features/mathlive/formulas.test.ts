import { describe, expect, test } from 'bun:test'
import { formulasIn, formulasLosingBox, indexFormulas, keepsDecoration, type TokenNode } from './formulas'

// Node names as Obsidian's parser gives them (token classes joined by `_`).
const begin = 'formatting_formatting-math_formatting-math-begin_keyword_math'
const blockBegin = 'formatting_formatting-math_formatting-math-begin_keyword_math_math-block'
const end = 'formatting_formatting-math_formatting-math-end_keyword_math_math-'
const node = (name: string, from: number, to: number): TokenNode => ({ name, from, to })

describe('formulasIn', () => {
	test('pairs a begin token with the next end token', () => {
		// `a $x+1$ b $y$`
		const nodes = [
			node('Document', 0, 14),
			node(begin, 2, 3),
			node('math', 3, 6),
			node(end, 6, 7),
			node(begin, 10, 11),
			node('math', 11, 12),
			node(end, 12, 13)
		]
		expect(formulasIn(nodes)).toEqual([
			{ from: 2, to: 7 },
			{ from: 10, to: 13 }
		])
	})

	test('block maths spans both $$ delimiters', () => {
		expect(formulasIn([node(blockBegin, 0, 2), node('math', 2, 10), node(end, 10, 12)])).toEqual([{ from: 0, to: 12 }])
	})

	test('an end without a begin, and a begin without an end, make no formula', () => {
		expect(formulasIn([node(end, 3, 4)])).toEqual([])
		expect(formulasIn([node(begin, 3, 4), node('strong', 5, 9)])).toEqual([])
	})

	test('a later begin replaces an unclosed one', () => {
		expect(formulasIn([node(begin, 0, 1), node(begin, 5, 6), node(end, 8, 9)])).toEqual([{ from: 5, to: 9 }])
	})

	test('ignores tokens in code blocks', () => {
		const nodes = [node(`${begin}_hmd-codeblock`, 0, 1), node(`${end}_hmd-codeblock`, 3, 4)]
		expect(formulasIn(nodes)).toEqual([])
	})

	test('a plain $ (no maths tokens) is no formula', () => {
		expect(formulasIn([node('strong', 0, 20), node('formatting_formatting-strong_strong', 0, 2)])).toEqual([])
	})
})

describe('keepsDecoration', () => {
	const formulas = indexFormulas([
		{ from: 10, to: 15 },
		{ from: 40, to: 52 }
	])
	const none = indexFormulas([])

	test('keeps a replacement covering exactly one formula', () => {
		expect(keepsDecoration(10, 15, formulas, 100)).toBe(true)
		expect(keepsDecoration(40, 52, formulas, 100)).toBe(true)
	})

	test('drops a replacement Obsidian shows no formula for', () => {
		// MathLive pairing a stray `$` with the next one, across lines.
		expect(keepsDecoration(3, 12, formulas, 100)).toBe(false)
		expect(keepsDecoration(10, 52, formulas, 100)).toBe(false)
		expect(keepsDecoration(11, 15, formulas, 100)).toBe(false)
	})

	test('a zero-width widget must sit right after a formula', () => {
		expect(keepsDecoration(52, 52, formulas, 100)).toBe(true)
		expect(keepsDecoration(53, 53, formulas, 100)).toBe(false)
	})

	test('leaves anything Obsidian has not parsed yet to MathLive', () => {
		expect(keepsDecoration(90, 120, formulas, 100)).toBe(true)
		expect(keepsDecoration(3, 12, none, 10)).toBe(true)
	})

	test('with no formulas, every parsed decoration goes', () => {
		expect(keepsDecoration(0, 5, none, 100)).toBe(false)
	})
})

describe('formulasLosingBox', () => {
	const formulas = [
		{ from: 10, to: 15 },
		{ from: 20, to: 25 },
		{ from: 40, to: 52 }
	]

	test('formulas inside or partly inside a dropped box', () => {
		// MathLive's `$x … $` box ending on the first `$` of the second formula.
		expect(formulasLosingBox(formulas, [{ from: 2, to: 21 }])).toEqual([
			{ from: 10, to: 15 },
			{ from: 20, to: 25 }
		])
		expect(formulasLosingBox(formulas, [{ from: 24, to: 41 }])).toEqual([
			{ from: 20, to: 25 },
			{ from: 40, to: 52 }
		])
	})

	test('a dropped box touching a formula only at its edge does not count', () => {
		expect(formulasLosingBox(formulas, [{ from: 15, to: 20 }])).toEqual([])
		expect(formulasLosingBox(formulas, [{ from: 2, to: 10 }])).toEqual([])
	})

	test('nothing dropped, nothing lost', () => {
		expect(formulasLosingBox(formulas, [])).toEqual([])
	})

	test('several dropped boxes', () => {
		expect(
			formulasLosingBox(formulas, [
				{ from: 0, to: 11 },
				{ from: 30, to: 45 }
			])
		).toEqual([
			{ from: 10, to: 15 },
			{ from: 40, to: 52 }
		])
	})
})
