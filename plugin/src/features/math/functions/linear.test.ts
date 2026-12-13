/*
	The linear algebra functions: answer tables in `=` formulas (hand-worked answers; the decompositions'
	own properties are `math/linear/decompositions.test.ts`'s), exact and complex matrices, and every place
	the Math epic's "Works everywhere" table names: a note's calculations and formulas, a drawing's text, a
	spreadsheet's cells (fed by a note's variables too), a chart, and what a note saves.
*/

import { describe, expect, test } from 'bun:test'
import { readCell, resolveData } from '../../charts/resolve-data'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { error, near, table } from '../../sheets/engine/functions/answers-table'
import { valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { evaluateNote, type NoteContext } from '../../variables/evaluate'
import { formatAnswer, type Resolver } from '../../variables/expression'
import { nextVariables } from '../../variables/frontmatter'
import { answerText } from '../../variables/render'
import { savedVariable } from '../../variables/saved-values'
import { scan } from '../../variables/scan'
import { complex, exact } from '../value'
import { maxIterativeSize } from './linear'

const root5 = Math.sqrt(5)

table('DET, INV, TRACE and MRANK', [
	['=DET({1,2;3,4})', -2],
	['=DET({2,0,0;0,3,0;0,0,4})', 24],
	['=DET({1,2;2,4})', 0],
	['=DET(A1:B2)', 1, { A1: '1', B2: '1' }], // a blank counts as 0, as in MMULT
	['=DET({1,2,3})', error('#VALUE!')], // not square
	['=DET({1,"a";2,3})', error('#VALUE!')],
	['=DET({1,TRUE;2,3})', error('#VALUE!')],
	['=DET({1,NA();2,3})', error('#N/A')],
	['=DET(5)', 5],
	[
		'=INV({1,2;3,4})',
		[
			[-2, 1],
			[1.5, -0.5]
		]
	],
	['=INV({1,2;2,4})', error('#NUM!')],
	[
		'=INV({1,1E13;0,1})',
		[
			[1, -1e13],
			[0, 1]
		]
	], // scales far apart are not singular
	['=INV(4)', 0.25],
	['=TRACE({1,2;3,4})', 5],
	['=TRACE({1,2})', error('#VALUE!')],
	['=MRANK({1,2,3;4,5,6;7,8,9})', 2],
	['=MRANK({1,2;3,4})', 2],
	['=MRANK({1,2,3})', 1],
	['=MRANK({0,0;0,0})', 0]
])

table('MATMUL, MPOWER and MUNIT', [
	[
		'=MATMUL({1,2;3,4}, {1,2;3,4})',
		[
			[7, 10],
			[15, 22]
		]
	],
	['=MATMUL({1,2}, {3;4})', 11],
	['=MATMUL({1,2}, {3;4}, {5,6})', [[55, 66]]],
	['=MATMUL({1,2,3}, {1,2})', error('#VALUE!')],
	['=MATMUL({1,0;0,1}, {1,2}, {1;1})', error('#VALUE!')], // the second product doesn't fit
	[
		'=MPOWER({1,1;1,0}, 10)',
		[
			[89, 55],
			[55, 34]
		]
	],
	[
		'=MPOWER({1,2;3,4}, 0)',
		[
			[1, 0],
			[0, 1]
		]
	],
	[
		'=MPOWER({2,0;0,4}, -1)',
		[
			[0.5, 0],
			[0, 0.25]
		]
	],
	['=MPOWER({1,2;2,4}, -1)', error('#NUM!')],
	['=MPOWER({1,2;3,4}, 0.5)', error('#NUM!')],
	['=MPOWER({1,2,3}, 2)', error('#VALUE!')],
	[
		'=MUNIT(3)',
		[
			[1, 0, 0],
			[0, 1, 0],
			[0, 0, 1]
		]
	],
	[
		'=MUNIT(2.9)',
		[
			[1, 0],
			[0, 1]
		]
	],
	['=MUNIT(1)', 1],
	['=MUNIT(0)', error('#VALUE!')],
	['=MUNIT(5000)', error('#NUM!')], // 25 million cells: refused before it is built, as SEQUENCE does
	['=MPOWER(SEQUENCE(100,100)/1000000, 1000)', error('#NUM!')], // too much work to do while typing, though its answer is finite
	['=INDEX(MPOWER(SEQUENCE(30,30)/1000, 2), 1, 1)', 0.270165] // the bound leaves ordinary powers alone
])

table('LINSOLVE', [
	['=LINSOLVE({2,1;1,3}, {3;5})', [[0.8], [1.4]]],
	['=LINSOLVE({2,1;1,3}, {3,5})', [[0.8, 1.4]]], // a right-hand side written across answers across
	[
		'=LINSOLVE({2,1;1,3}, {3,1;5,2})',
		[
			[0.8, 0.2],
			[1.4, 0.6]
		]
	],
	['=LINSOLVE({1,2;2,4}, {1;2})', error('#NUM!')],
	['=LINSOLVE({1,2;3,4}, {1;2;3})', error('#VALUE!')],
	['=LINSOLVE({1,2,3;4,5,6}, {1;2})', error('#VALUE!')]
])

table('DOT, CROSS and NORM', [
	['=DOT({1,2,3}, {4;5;6})', 32],
	['=DOT({1,2}, {1,2,3})', error('#VALUE!')],
	['=DOT({1,2;3,4}, {1,2,3,4})', error('#VALUE!')], // not a vector
	['=CROSS({1,0,0}, {0,1,0})', [[0, 0, 1]]],
	['=CROSS({1;0;0}, {0,1,0})', [[0], [0], [1]]], // written as the first vector is
	['=CROSS({2,3,4}, {5,6,7})', [[-3, 6, -3]]],
	['=CROSS({1,2}, {3,4})', error('#VALUE!')],
	['=NORM({3,4})', 5],
	['=NORM({3;-4}, 1)', 7],
	['=NORM({3,-4}, "inf")', 4],
	['=NORM({1,1,1}, 3)', near(3 ** (1 / 3), 1e-14)],
	['=NORM({1,2}, 0.5)', error('#NUM!')],
	['=NORM({1,2}, "max")', error('#VALUE!')],
	['=NORM({1,2;3,4})', Math.sqrt(30)], // Frobenius by default
	['=NORM({1,2;3,4}, 1)', 6],
	['=NORM({1,2;3,4}, "INF")', 7],
	['=NORM({1,2;3,4}, 2)', near(5.464985704219043, 1e-14)],
	['=NORM({1,2;3,4}, 3)', error('#VALUE!')],
	['=NORM(-3)', 3]
])

table('LU, QR and SVD', [
	[
		'=LU({1,2;3,4}, "P")',
		[
			[0, 1],
			[1, 0]
		]
	],
	[
		'=LU({1,2;3,4}, "l")',
		[
			[1, 0],
			[near(1 / 3, 1e-15), 1]
		]
	],
	[
		'=LU({1,2;3,4}, "U")',
		[
			[3, 4],
			[0, near(2 / 3, 1e-15)]
		]
	],
	[
		'=LU({1,2,3;4,5,6}, "L")',
		[
			[1, 0],
			[0.25, 1]
		]
	], // a 2×3 matrix: L is 2×2, U 2×3
	[
		'=LU({1,2,3;4,5,6}, "U")',
		[
			[4, 5, 6],
			[0, 0.75, 1.5]
		]
	],
	['=LU({1,2;3,4}, "X")', error('#VALUE!')],
	[
		'=QR({3,0;4,5}, "Q")',
		[
			[0.6, -0.8],
			[0.8, 0.6]
		]
	],
	[
		'=QR({3,0;4,5}, "R")',
		[
			[5, 4],
			[0, 3]
		]
	],
	['=QR({1;1}, "R")', near(Math.SQRT2, 1e-15)],
	['=SVD({3,0;4,5})', [[near(3 * root5, 1e-14)], [near(root5, 1e-14)]]],
	[
		'=SVD({3,0;4,5}, "S")',
		[
			[near(3 * root5, 1e-14), 0],
			[0, near(root5, 1e-14)]
		]
	],
	['=SVD({1,2;3,4}, "W")', error('#VALUE!')],
	['=SVD({1,2,3})', near(Math.sqrt(14), 1e-14)]
])

table('EIGENVALUES and EIGENVECTORS', [
	['=EIGENVALUES({2,0;0,3})', [[2], [3]]],
	['=EIGENVALUES({1,2;3,4})', [[near((5 - Math.sqrt(33)) / 2, 1e-12)], [near((5 + Math.sqrt(33)) / 2, 1e-13)]]],
	['=EIGENVALUES({4,1;2,3})', [[2], [5]]],
	// A singular matrix: its eigenvalue 0 comes out of the QR steps as 1.6E-16, which is rounding.
	['=EIGENVALUES({1,2,3;4,5,6;7,8,9})', [[near((15 - Math.sqrt(297)) / 2, 1e-12)], [0], [near((15 + Math.sqrt(297)) / 2, 1e-13)]]],
	[
		'=EIGENVECTORS({2,0;0,3})',
		[
			[1, 0],
			[0, 1]
		]
	],
	[
		'=EIGENVECTORS({2,1;1,2})',
		[
			[near(Math.SQRT1_2, 1e-14), near(Math.SQRT1_2, 1e-14)],
			[near(-Math.SQRT1_2, 1e-14), near(Math.SQRT1_2, 1e-14)]
		]
	],
	// A real matrix's real eigenvectors are numbers, not complex values with a 0 imaginary part; each has
	// its largest entry positive (λ = 2's is (1, −2)/√5, turned).
	[
		'=EIGENVECTORS({4,1;2,3})',
		[
			[near(-1 / root5, 1e-14), near(Math.SQRT1_2, 1e-14)],
			[near(2 / root5, 1e-14), near(Math.SQRT1_2, 1e-14)]
		]
	],
	['=EIGENVALUES({1,2,3})', error('#VALUE!')],
	[`=EIGENVALUES(SEQUENCE(${maxIterativeSize + 1},${maxIterativeSize + 1}))`, error('#NUM!')],
	// The cap is 50 (measured: about 70 ms there), pinned by number so a change to it is a decision.
	['=ROWS(EIGENVALUES(SEQUENCE(50,50)))', 50],
	['=EIGENVALUES(SEQUENCE(51,51))', error('#NUM!')],
	['=EIGENVALUES({1E308,-1E308;1E308,1E308})', error('#NUM!')], // past a float's range: no size to measure rounding against
	// A real matrix's genuine complex pair, 1 ± 1E-7i, far above rounding: not a repeated real 1.
	['=IMAGINARY(INDEX(EIGENVALUES({1E6,0,0;0,1,-1E-7;0,1E-7,1}), 2, 1))', near(1e-7, 1e-9)],
	['=INDEX(EIGENVALUES({1E8,0;0,1E-7}), 1, 1)', 1e-7],
	['=INDEX(EIGENVALUES({1E13,0;0,0.1}), 1, 1)', 0.1]
])

describe('exact and complex matrices', () => {
	test('inside EXACTLY the answers are exact fractions', () => {
		const book = workbookWith({
			A1: '=EXACTLY(INV({1,2;3,4}))',
			C1: '=EXACTLY(DET({1,2;3,4}))',
			C2: '=EXACTLY(LINSOLVE({2,1;1,3}, {3;5}))',
			C4: '=EXACTLY(MPOWER({1,1;1,0}, 100))'
		})
		expect([valueOf(book, 'A1'), valueOf(book, 'B1'), valueOf(book, 'A2'), valueOf(book, 'B2')]).toEqual([exact(-2n), exact(1n), exact(3n, 2n), exact(-1n, 2n)])
		expect(valueOf(book, 'C1')).toEqual(exact(-2n))
		expect([valueOf(book, 'C2'), valueOf(book, 'C3')]).toEqual([exact(4n, 5n), exact(7n, 5n)])
		// Fibonacci 101, every digit: past a float's 2^53.
		expect(valueOf(book, 'C4')).toEqual(exact(573147844013817084101n))
	})

	test('an exact value beside a fractional decimal makes the matrix decimal, as in arithmetic', () => {
		const book = workbookWith({ A1: '=DET({EXACTLY(1/2), 0.25; 1, 1})', A2: '=DET({EXACTLY(1/2), 2; 1, 1})' })
		expect(valueOf(book, 'A1')).toBe(0.25)
		expect(valueOf(book, 'A2')).toEqual(exact(-3n, 2n))
	})

	test('an exact pivot too small for a float still counts: it is not 0', () => {
		const book = workbookWith({ A1: '=EXACTLY(DET({0, 1; 10^-330, 0}))', A2: '=EXACTLY(MRANK({0, 1; 10^-330, 0}))' })
		expect(valueOf(book, 'A1')).toEqual(exact(-1n, 10n ** 330n))
		expect(valueOf(book, 'A2')).toBe(2)
	})

	test("Sheets' MDETERM keeps Sheets' float answer for the same exact matrix (Math Q7)", () => {
		const book = workbookWith({ A1: '=EXACTLY(MDETERM({1,2;3,4}))' })
		expect(typeof valueOf(book, 'A1')).toBe('number')
	})

	test('a complex matrix answers in complex numbers', () => {
		const outside: Record<string, unknown> = {
			A: [
				[complex(1, 1), 2],
				[3, 4]
			]
		}
		const book = workbookWith(
			{ A1: '=DET($A)', A2: '=TRACE($A)', A3: '=DOT({1,2}, {3,4})', A4: '=MRANK($A)', B1: '=INV($A)' },
			{ external: { variable: (name) => outside[name] as never, reference: () => null } }
		)
		expect(valueOf(book, 'A1')).toEqual(complex(-2, 4))
		expect(valueOf(book, 'A2')).toEqual(complex(5, 1))
		expect(valueOf(book, 'A4')).toBe(2)
		// INV · A is the identity.
		const inv = [
			[valueOf(book, 'B1'), valueOf(book, 'C1')],
			[valueOf(book, 'B2'), valueOf(book, 'C2')]
		] as { re: number; im: number }[][]
		const a = [
			[complex(1, 1), complex(2, 0)],
			[complex(3, 0), complex(4, 0)]
		]
		for (let i = 0; i < 2; i++) {
			for (let j = 0; j < 2; j++) {
				let re = 0
				let im = 0
				for (let k = 0; k < 2; k++) {
					re += inv[i][k].re * a[k][j].re - inv[i][k].im * a[k][j].im
					im += inv[i][k].re * a[k][j].im + inv[i][k].im * a[k][j].re
				}
				expect(re).toBeCloseTo(i === j ? 1 : 0, 14)
				expect(im).toBeCloseTo(0, 14)
			}
		}
	})

	test('a singular matrix whose elimination leaves rounding is singular, real or complex', () => {
		// Row 2 is 3 × row 1, but 3 × 0.1 isn't 0.3 in floats: elimination leaves about 1E-17, not 0.
		const outside: Record<string, unknown> = {
			C: [
				[complex(0.1, 0.2), complex(0.3, 0.1)],
				[complex(0.3, 0.6), complex(0.9, 0.3)]
			]
		}
		const book = workbookWith(
			{ A1: '=LINSOLVE({0.1,0.3;0.3,0.9}, {1;2})', A2: '=INV($C)', A3: '=DET($C)', A4: '=MRANK($C)', A5: '=LINSOLVE($C, {1;2})' },
			{ external: { variable: (name) => outside[name] as never, reference: () => null } }
		)
		expect(valueOf(book, 'A1')).toMatchObject({ error: '#NUM!', message: expect.stringContaining('singular') })
		expect(valueOf(book, 'A2')).toMatchObject({ error: '#NUM!' })
		expect(valueOf(book, 'A3')).toEqual(complex(0, 0))
		expect(valueOf(book, 'A4')).toBe(1)
		expect(valueOf(book, 'A5')).toMatchObject({ error: '#NUM!', message: expect.stringContaining('singular') })
	})

	test('a real matrix with complex eigenvalues gives them as complex values, conjugates in order', () => {
		const book = workbookWith({ A1: '=EIGENVALUES({0,-1;1,0})' })
		const [low, high] = [valueOf(book, 'A1'), valueOf(book, 'A2')] as { re: number; im: number }[]
		expect([low.re, Math.round(low.im * 1e12) / 1e12, high.re, Math.round(high.im * 1e12) / 1e12]).toEqual([0, -1, 0, 1])
	})

	test("DOT conjugates the first vector, so a complex vector's dot with itself is its squared length", () => {
		const outside: Record<string, unknown> = { v: [[complex(3, 4), complex(0, 1)]] }
		const book = workbookWith({ A1: '=DOT($v, $v)' }, { external: { variable: (name) => outside[name] as never, reference: () => null } })
		expect(valueOf(book, 'A1')).toEqual(complex(26, 0))
	})

	test('an exact matrix to a huge power is worked out in decimals rather than freeze typing', () => {
		// Fibonacci 100001 has about 20,900 digits: past the exact bound, and past a float too.
		const book = workbookWith({ A1: '=EXACTLY(MPOWER({1,1;1,0}, 100000))', C1: '=EXACTLY(MPOWER({1,1;1,0}, 2000))' })
		expect(valueOf(book, 'A1')).toMatchObject({ error: '#NUM!' })
		expect(valueOf(book, 'C1')).toMatchObject({ kind: 'exact' })
	})

	test('exact work past the bound is done in decimals: elimination, and the inverse a negative power raises first', () => {
		// The identity times an exact 1: exact entries of one word. 20 × 20 is under the bound, 25 × 25 over it.
		const book = workbookWith({
			A1: '=INDEX(INV(MUNIT(20)*EXACTLY(1)), 1, 1)',
			A2: '=INDEX(INV(MUNIT(25)*EXACTLY(1)), 1, 1)',
			A3: '=INDEX(MPOWER(MUNIT(25)*EXACTLY(1), -1), 1, 1)',
			A4: '=INDEX(MPOWER(MUNIT(25)*EXACTLY(1), 1), 1, 1)'
		})
		expect(valueOf(book, 'A1')).toEqual(exact(1n))
		expect(valueOf(book, 'A2')).toBe(1)
		// Its inverse would be cheap to power, but inverting it exactly is past the bound.
		expect(valueOf(book, 'A3')).toBe(1)
		expect(valueOf(book, 'A4')).toEqual(exact(1n))
	})

	test('an exact negative power is bounded on the inverse it powers, whose denominators hold the determinant', () => {
		const m = '{1,-2,3,0,1;2,1,-3,1,0;0,3,1,-2,2;-1,0,2,3,-3;3,1,0,-1,2}'
		const book = workbookWith({ A1: `=EXACTLY(MPOWER(${m}, -8))`, G1: `=EXACTLY(MPOWER(${m}, -200))` })
		expect(valueOf(book, 'A1')).toMatchObject({ kind: 'exact' })
		// Past the bound: worked out in decimals (once 19 seconds of typing at −6000).
		expect(typeof valueOf(book, 'G1')).toBe('number')
	})
})

/** A note whose only other note, Budget, is a spreadsheet holding {1, 2; 3, 4} in A1:B2. */
const context: NoteContext = {
	external: (target) =>
		target.kind === 'property' && target.note === 'Budget'
			? {
					value: [
						[1, 2],
						[3, 4]
					]
				}
			: { error: 'No such note' },
	isThisNote: () => false
}

/** Every answer of a note, as shown after its `=`. */
function answers(note: string): (string | null)[] {
	return evaluateNote(scan(note), context).answers.map(answerText)
}

describe('in a note', () => {
	test("the task's examples: a matrix answer keeps its shape, `*` stays element by element", () => {
		const note = [
			'**$A = {1, 2; 3, 4}**',
			'DET($A) =',
			'INV($A) =',
			'MATMUL($A, $A) =',
			'$A * $A =',
			'CROSS({1, 0, 0}, {0, 1, 0}) =',
			'TRANSPOSE($A) =',
			'EXACTLY(INV({1, 2; 3, 4})) =',
			'LINSOLVE($A, {5; 6}) =',
			'=MMULT($A, $A)',
			'=MMULT(Budget:A1:B2, Budget:A1:B2)'
		].join('\n')
		expect(answers(note)).toEqual([
			' -2',
			' {-2, 1; 1.5, -0.5}',
			' {7, 10; 15, 22}',
			' {1, 4; 9, 16}',
			' 0, 0, 1',
			' {1, 3; 2, 4}',
			' {-2, 1; 3/2, -1/2}',
			' -4, 4.5',
			' = {7, 10; 15, 22}',
			' = {7, 10; 15, 22}'
		])
	})

	test('complex entries and eigenvalues', () => {
		const note = [
			'DET({1 + 1i, 2; 3, 4}) =',
			'EIGENVALUES({2, 0; 0, 3}) =',
			'EIGENVALUES({0, -1; 1, 0}) =',
			'EIGENVALUES({1, 2, 3; -2, 1, 0; 1, 0, 1}) =',
			'EIGENVALUES({3, -1, 0; 5, -1, 0; 3, -1, 1}) ='
		].join('\n')
		// The last two: complex steps leave the real eigenvalue 1 with a rounding imaginary part, which is
		// dropped; in the last its real part comes out 0.9999999999999998, which doesn't move it before 1 − i.
		expect(answers(note)).toEqual([' -2 + 4i', ' 2, 3', ' -1i, 1i', ' 1 - 1i, 1, 1 + 1i', ' 1 - 1i, 1, 1 + 1i'])
	})

	test('a matrix answer written into the note reads back as the same matrix', () => {
		const final = (text: string) => {
			const found = evaluateNote(scan(`**$m = ${text}**`), context).finalValues.get('m')
			return found && 'value' in found ? found.value : found
		}
		const shown = answers('**$A = {1, 2; 3, 4}**\nINV($A) =')[0]!.trim()
		expect(final(shown)).toEqual([
			[-2, 1],
			[1.5, -0.5]
		])
		// Text in it is quoted as Sheets writes it (rule 10): a quote doubled, a backslash an ordinary character.
		const texts = [
			['say "hi"', 1],
			['a\\b', 3]
		]
		expect(formatAnswer(texts)).toBe('{"say ""hi""", 1; "a\\b", 3}')
		// A list keeps its flat form, a column too (Math Q10), and so do rows of different lengths, which no literal holds.
		expect(formatAnswer([[1], [2], [3]])).toBe('1, 2, 3')
		expect(
			formatAnswer([
				[1, 2],
				[3, 4, 5]
			])
		).toBe('1, 2, 3, 4, 5')
		expect(final(formatAnswer(texts))).toEqual(texts)
	})
})

describe('in a drawing', () => {
	test("a text box's calculations, sharing the note's variables", () => {
		const box = (id: string, y: number, text: string): BoxElement => ({ id, type: 'text', x: 0, y, w: 100, h: 20, text })
		const note = `**$A = {1, 2; 3, 4}**\n\n${drawingBlock({ version: 1, elements: [box('a', 0, 'DET($A) ='), box('b', 50, 'INV($A) =')] })}\n`
		const found = scan(note)
		const values = drawingValues(found.drawings![0], evaluateNote(found, context))
		expect(answerText(values.answers.get('a')![0])).toBe(' -2')
		expect(answerText(values.answers.get('b')![0])).toBe(' {-2, 1; 1.5, -0.5}')
	})
})

describe('in a spreadsheet', () => {
	test('a range is a matrix, and a matrix answer fills the cells to the right and below', () => {
		const book = workbookWith({ A1: '1', B1: '2', A2: '3', B2: '4', D1: '=INV(A1:B2)', D4: '=DET(A1:B2)', D5: '=EIGENVALUES(A1:B2)' })
		expect([valueOf(book, 'D1'), valueOf(book, 'E1'), valueOf(book, 'D2'), valueOf(book, 'E2')]).toEqual([-2, 1, 1.5, -0.5].map((n) => expect.closeTo(n, 12)))
		expect(valueOf(book, 'D4')).toBeCloseTo(-2, 12)
		expect(valueOf(book, 'D6')).toBeCloseTo((5 + Math.sqrt(33)) / 2, 12)
	})

	test("a note's matrix variable reaches the cells", () => {
		const outside: Record<string, unknown> = {
			A: [
				[1, 2],
				[3, 4]
			]
		}
		const book = workbookWith({ A1: '=DET($A)', A2: '=MATMUL($A, $A)' }, { external: { variable: (name) => outside[name] as never, reference: () => null } })
		expect(valueOf(book, 'A1')).toBeCloseTo(-2, 12)
		expect([valueOf(book, 'A2'), valueOf(book, 'B2'), valueOf(book, 'A3'), valueOf(book, 'B3')]).toEqual([7, 10, 15, 22])
	})
})

describe('in a chart', () => {
	test("a chart of a sheet range holding a matrix answer, and a chart row reading a note's answer", () => {
		const book = workbookWith({ A1: '=INV({1,2;3,4})' })
		const spilled = [
			[valueOf(book, 'A1'), valueOf(book, 'B1')],
			[valueOf(book, 'A2'), valueOf(book, 'B2')]
		]
		const ranged = resolveData({ range: '{{Budget:A1:B2}}' } as never, { position: 0, readRange: () => ({ value: spilled }) })
		expect('table' in ranged && ranged.table.rows.flat()).toEqual([-2, 1, 1.5, -0.5].map((n) => expect.closeTo(n, 12)))

		// A chart cell reads variables, not function calls (`charts/resolve-data.ts`): an assigned answer charts.
		const final = evaluateNote(scan('**$d = DET({1, 2; 3, 4})**'), context).finalValues
		const resolver: Resolver = { variable: (name) => final.get(name) ?? { error: 'none' }, reference: () => ({ error: 'none' }) }
		expect(readCell('$d', resolver).value).toBeCloseTo(-2, 12)
	})
})

describe('saved for other notes', () => {
	test('a matrix saves as a nested list; an exact one also as its literal, which another note reads back', () => {
		const final = evaluateNote(scan('**$A = INV({1, 2; 3, 4})**\n**$E = EXACTLY(INV({1, 2; 3, 4}))**'), context).finalValues
		const saved = nextVariables({ variables: undefined, exact: undefined }, final)
		expect(saved?.variables?.$A).toEqual([
			[-2, 1],
			[1.5, -0.5]
		])
		expect(saved?.exact?.$A).toBeUndefined()
		expect(saved?.variables?.$E).toEqual([
			[-2, 1],
			[1.5, -0.5]
		])
		expect(saved?.exact?.$E).toBe('{-2, 1; 3/2, -1/2}')
		expect(savedVariable(saved?.variables?.$E, saved?.exact?.$E)).toEqual([
			[exact(-2n), exact(1n)],
			[exact(3n, 2n), exact(-1n, 2n)]
		])
	})
})
