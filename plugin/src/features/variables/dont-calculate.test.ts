import { describe, expect, test } from 'bun:test'
import { calculateChange, dontCalculateChange } from './dont-calculate'
import { scan } from './scan'

/*
	"Don't calculate" and "Calculate" (`dont-calculate.ts`), over the note's real scanner: the mark makes the
	calculation ask nothing, the way back gives the note its text again, letter for letter.
*/

/** A text with one change made. */
const applied = (text: string, change: { from: number; to: number; insert: string }) => text.slice(0, change.from) + change.insert + text.slice(change.to)

/** The one calculation a note asks, and the note once "Don't calculate" has written its mark. */
function notCalculated(note: string): string {
	const queries = scan(note).queries
	expect(queries.length).toBe(1)
	const change = dontCalculateChange(note, queries[0])
	if (!change) throw new Error(`No mark for ${note}`)
	return applied(note, change)
}

describe("Don't calculate", () => {
	// Each kind of calculation, the note it leaves, and the stretch a right-click on it reaches ("Calculate").
	const kinds: { kind: string; note: string; marked: string }[] = [
		{ kind: 'a formula asking with its own =', note: 'Half: $\\frac12=$', marked: 'Half: $\\frac12\\mathrel{=}$' },
		{ kind: 'a formula followed by =', note: '$\\log_2 3$ =', marked: '$\\log_2 3$ \\=' },
		{ kind: 'a display block asking with its own =', note: 'Sum\n\n$$\n1 + 2 \\cdot 3 =\n$$\n\nafter', marked: 'Sum\n\n$$\n1 + 2 \\cdot 3 \\mathrel{=}\n$$\n\nafter' },
		{ kind: 'a display block in a quote', note: '> $$\n> 4 + 5 =\n> $$', marked: '> $$\n> 4 + 5 \\mathrel{=}\n> $$' },
		{ kind: 'a calculation ending in a formula with its own =', note: '1 + $\\frac12=$', marked: '1 + $\\frac12\\mathrel{=}$' },
		{ kind: 'a calculation holding a formula', note: '$\\frac12$ + 1 =', marked: '$\\frac12$ + 1 \\=' },
		{ kind: 'a calculation', note: 'I had 3 apples and 2 + 2 =', marked: 'I had 3 apples and 2 + 2 \\=' },
		{ kind: 'a calculation in bold, in a list', note: '- **2 + 2 =**', marked: '- **2 + 2 \\=**' },
		{ kind: 'a formula and its closing =', note: '=SUM(1, 2) =', marked: '=SUM(1, 2) \\=' },
		{ kind: 'a formula answered after it', note: 'Total =SUM(1, 2)', marked: 'Total \\=SUM(1, 2)' }
	]

	for (const { kind, note, marked } of kinds) {
		test(`${kind}: its = is marked, and it asks nothing then`, () => {
			expect(notCalculated(note)).toBe(marked)
			expect(scan(marked).queries).toEqual([])
		})
	}

	test('nothing in code (a \\ would show there), nor for an answer written already', () => {
		const [inCode] = scan('```\n2 + 2 =\n```').queries
		expect(inCode.inCode).toBeDefined()
		expect(dontCalculateChange('```\n2 + 2 =\n```', inCode)).toBeNull()
		const written = 'Total =SUM(1, 2) = 3'
		expect(dontCalculateChange(written, scan(written).queries[0])).toBeNull()
	})

	test('nothing where the text changed under the calculation: its = is no longer where it was', () => {
		const [query] = scan('2 + 2 =').queries
		expect(dontCalculateChange('2 + 2 !', query)).toBeNull()
	})
})

describe('Calculate (taking it back)', () => {
	for (const { kind, note, marked } of [
		{ kind: 'a formula asking with its own =', note: 'Half: $\\frac12=$', marked: 'Half: $\\frac12\\mathrel{=}$' },
		{ kind: 'a formula followed by =', note: '$\\log_2 3$ =', marked: '$\\log_2 3$ \\=' },
		{ kind: 'a display block', note: 'Sum\n\n$$\n1 + 2 \\cdot 3 =\n$$\n\nafter', marked: 'Sum\n\n$$\n1 + 2 \\cdot 3 \\mathrel{=}\n$$\n\nafter' },
		{ kind: 'a display block in a quote', note: '> $$\n> 4 + 5 =\n> $$', marked: '> $$\n> 4 + 5 \\mathrel{=}\n> $$' }
	] as const) {
		test(`${kind}: a right-click on the formula writes the = again`, () => {
			const formula = scan(marked).maths?.[0]
			expect(formula).toBeDefined()
			const change = calculateChange(marked, formula!.from, formula!.to)
			expect(change).not.toBeNull()
			expect(applied(marked, change!)).toBe(note)
		})
	}

	test('a calculation without a formula: its line, as the editor menu reads it', () => {
		const marked = 'Intro\n\nI had 3 apples and 2 + 2 \\=\n\nafter'
		const line = { from: 7, to: 7 + 'I had 3 apples and 2 + 2 \\='.length }
		expect(applied(marked, calculateChange(marked, line.from, line.to)!)).toBe('Intro\n\nI had 3 apples and 2 + 2 =\n\nafter')
		const formula = 'Total \\=SUM(1, 2)'
		expect(applied(formula, calculateChange(formula, 0, formula.length)!)).toBe('Total =SUM(1, 2)')
	})

	test('every mark is undone: each round trip gives the note back letter for letter', () => {
		for (const note of ['$\\frac12$ + 1 =', '1 + $\\frac12=$', '=SUM(1, 2) =', '- **2 + 2 =**']) {
			const marked = notCalculated(note)
			const change = calculateChange(marked, 0, marked.length)
			expect(change && applied(marked, change)).toBe(note)
		}
	})

	test('nothing to take back: a relation written as one, an escaped backslash, a mark that asks nothing written as `=`', () => {
		// `$a \mathrel{=} b$` with its `=` is `$a = b$`: an equation's look, no question.
		expect(calculateChange('$a \\mathrel{=} b$', 0, 16)).toBeNull()
		// `\\=` is a backslash shown, and an `=`: no mark.
		expect(calculateChange('2 + 2 \\\\=', 0, 9)).toBeNull()
		// `\=` mid-sentence: with `=` it still asks nothing (words follow it).
		expect(calculateChange('a \\= b, and more', 0, 15)).toBeNull()
		expect(calculateChange('2 + 2 =', 0, 7)).toBeNull()
	})

	test('only on the line it is asked on: a mark on another line is not this formula’s', () => {
		const note = '$\\frac12$ here\n\n3 + 4 \\='
		const formula = scan(note).maths![0]
		expect(calculateChange(note, formula.from, formula.to)).toBeNull()
	})
})
