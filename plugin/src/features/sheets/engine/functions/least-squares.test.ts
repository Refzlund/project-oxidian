/*
	LINEST, LOGEST, TREND and GROWTH against Google Sheets' answers. Sources, per row comment:
	"Excel" is Microsoft's help page example (Sheets gives the same fit); "numpy" an independent
	least-squares solution (numpy.linalg.lstsq) where neither publishes one.
*/

import { describe, expect, test } from 'bun:test'
import { calc, type CellInputs } from '../workbook-fixture'
import { functionDefinitions } from './registry'
import { error, near, table } from './answers-table'

/** Cells holding a column of values each, from A1 down, B1 down… */
function columns(...data: (number | string)[][]): CellInputs {
	const cells: CellInputs = {}
	data.forEach((column, i) => {
		column.forEach((value, row) => {
			cells[`${String.fromCharCode(65 + i)}${row + 1}`] = String(value)
		})
	})
	return cells
}

/** Excel's LINEST example: y in A1:A4, x in B1:B4, an exact line y = 2x + 1. */
const exactLine = columns([1, 9, 5, 7], [0, 4, 2, 3])

/** Two x variables: y in A1:A6, x₁ in B1:B6, x₂ in C1:C6. */
const twoVariables = columns([3.1, 4.9, 7.2, 8.8, 11.1, 13.2], [1, 2, 3, 4, 5, 6], [2, 1, 4, 3, 6, 5])

/** y in A1:A8, GDP (around 2e13) in B1:B8 and an interest rate (0.01–0.05) in C1:C8. */
const mixedScale = columns(
	[3.1, 4.6, 4.2, 6.3, 5.4, 6.9, 5.2, 7.1],
	[1.2e13, 1.35e13, 1.41e13, 1.55e13, 1.62e13, 1.78e13, 1.85e13, 1.97e13],
	[0.01, 0.035, 0.02, 0.05, 0.03, 0.045, 0.015, 0.04]
)

/** Excel's LOGEST and GROWTH example: months 11…16 in A1:A6, units in B1:B6. */
const growth = columns([11, 12, 13, 14, 15, 16], [33100, 47300, 69000, 102000, 150000, 220000])

/** Excel's TREND example: months 1…12 in A1:A12, costs in B1:B12. */
const costs = columns(
	[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
	[133890, 135000, 135790, 137300, 138130, 139100, 139900, 141120, 141890, 143230, 144000, 145290]
)

table('LINEST', [
	['=LINEST(A1:A4, B1:B4)', [[near(2, 1e-12), near(1, 1e-12)]], exactLine], // Excel: slope 2, intercept 1
	['=LINEST(A1:A4)', [[near(1.4, 1e-12), near(2, 1e-12)]], exactLine], // x defaults to 1, 2, 3, 4
	['=LINEST({1,9,5,7}, {0,4,2,3})', [[near(2, 1e-12), near(1, 1e-12)]]],
	['=LINEST(A1:A6, B1:C6)', [[near(0.10208333333333275, 1e-10), near(1.9354166666666668, 1e-12), near(0.9187500000000003, 1e-12)]], twoVariables], // numpy: last variable first
	['=LINEST(A1:A6, B1:C6, FALSE)', [[near(0.20986964618249523, 1e-12), near(2.043202979515828, 1e-12), 0]], twoVariables], // numpy
	[
		'=LINEST(A1:A6, B1:C6, TRUE, TRUE)',
		[
			[near(0.10208333333333275, 1e-10), near(1.9354166666666668, 1e-12), near(0.9187500000000003, 1e-12)],
			[near(0.06560570704059437, 1e-10), near(0.06560570704059439, 1e-10), near(0.148365906223868, 1e-10)],
			[near(0.9990098087183429, 1e-12), near(0.15365907428821465, 1e-10), error('#N/A')],
			[near(1513.3588235294144, 1e-9), 3, error('#N/A')],
			[near(71.46416666666666, 1e-12), near(0.07083333333333319, 1e-9), error('#N/A')]
		],
		twoVariables
	], // numpy
	[
		'=LINEST(A1:A6, B1:C6, FALSE, TRUE)',
		[
			[near(0.20986964618249523, 1e-12), near(2.043202979515828, 1e-12), 0],
			[near(0.2033674730267946, 1e-10), near(0.2033674730267946, 1e-10), error('#N/A')],
			[near(0.9978793562262056, 1e-12), near(0.49402387626163763, 1e-10), error('#N/A')],
			[near(941.1098351899874, 1e-9), 4, error('#N/A')],
			[near(459.37376163873336, 1e-12), near(0.9762383612662955, 1e-10), error('#N/A')]
		],
		twoVariables
	], // numpy: without an intercept, r² and F use sums about 0
	// A polynomial fit: x and x² side by side.
	['=LINEST({1;4;9.5;16;24.5}, {1;2;3;4;5}^{1,2})', [[near(0.8571428571428572, 1e-12), near(0.7571428571428579, 1e-11), near(-0.7000000000000006, 1e-10)]]], // numpy
	['=LINEST(A1:A5, B1:B5^{1,2})', [[near(0.8571428571428572, 1e-12), near(0.7571428571428579, 1e-11), near(-0.7000000000000006, 1e-10)]], columns([1, 4, 9.5, 16, 24.5], [1, 2, 3, 4, 5])], // the same, from cells
	['=LINEST(A1:A4, B1:B3)', error('#REF!'), exactLine],
	['=LINEST(A1:A4, B1:B4)', error('#VALUE!'), { ...exactLine, B2: 'x' }],
	['=LINEST({1,2}, {1,2}^{1;2;3})', error('#NUM!')], // more coefficients than points
	// GDP in the trillions beside rates of 0.01–0.05: a cut-off from the largest value in all of x
	// called the rate column dependent (#NUM!). numpy, on GDP scaled to 1E13: 3.19546755, 55.50531296, −1.43463795.
	['=LINEST(A1:A8, B1:C8)', [[near(55.50531296444205, 1e-9), near(3.195467550981207e-13, 1e-9), near(-1.4346379500348831, 1e-9)]], mixedScale],
	// Two points, an exact line: no residual degrees of freedom, so the error statistics are #NUM!.
	['=LINEST({1,3}, {1,2}, TRUE, TRUE)', [[near(2, 1e-12), near(-1, 1e-12)], [error('#NUM!'), error('#NUM!')], [near(1, 1e-12), error('#NUM!')], [error('#NUM!'), 0], [near(2, 1e-12), 0]]]
])

table('LOGEST', [
	['=LOGEST(B1:B6, A1:A6)', [[near(1.4632756281161754, 1e-12), near(495.30477015872697, 1e-9)]], growth], // Excel: 1.463275628, 495.3; numpy
	[
		'=LOGEST(B1:B6, A1:A6, TRUE, TRUE)',
		[
			[near(1.4632756281161754, 1e-12), near(495.30477015872697, 1e-9)],
			[near(0.0026334028914250527, 1e-9), near(0.03583428243571751, 1e-9)],
			[near(0.9998086197758176, 1e-12), near(0.011016314665073008, 1e-9)],
			[near(20896.80109942032, 1e-8), 4],
			[near(2.5360188299385635, 1e-11), near(0.00048543675519961053, 1e-8)]
		],
		growth
	], // numpy: statistics of the line through ln y
	['=LOGEST(B1:B6, A1:A6, FALSE)', [[near(2.300392763743786, 1e-12), 1]], growth], // numpy: b forced to 1
	['=LOGEST({1,-2,3})', error('#NUM!')] // y must be positive
])

table('TREND and GROWTH', [
	['=TREND(B1:B12, A1:A12, {13;14;15;16;17})', [[146171.51515151517], [147189.696969697], [148207.8787878788], [149226.06060606064], [150244.24242424246]], costs], // Excel
	['=TREND(B1:B2, A1:A2)', [[near(133890, 1e-12)], [near(135000, 1e-12)]], costs], // two points: the line through them
	['=TREND(A1:A4, B1:B4, 10)', near(21, 1e-12), exactLine],
	['=TREND(A1:A4, , {5,6})', [[near(9, 1e-12), near(10.4, 1e-12)]], exactLine], // x omitted: 1, 2, 3, 4
	['=TREND(A1:A6, B1:C6, {7,8})', near(0.9187500000000003 + 1.9354166666666668 * 7 + 0.10208333333333275 * 8, 1e-12), twoVariables],
	['=TREND(A1:A6, B1:C6, {7,8,9})', error('#REF!'), twoVariables],
	['=GROWTH(B1:B6, A1:A6, {17;18})', [[near(320196.718363471, 1e-10)], [near(468536.05418404634, 1e-10)]], growth], // Excel: 320196.72, 468536.05
	['=INDEX(GROWTH(B1:B6, A1:A6), 1)', near(32618.203773539655, 1e-10), growth] // Excel: 32618.20377
])

describe('LINEST in a cell', () => {
	test('spills its row of coefficients', () => {
		expect(calc('=ROWS(LINEST(A1:A4, B1:B4, TRUE, TRUE))', exactLine)).toBe(5)
		expect(calc('=COLUMNS(LINEST(A1:A6, B1:C6))', twoVariables)).toBe(3)
	})

	test('is registered with the trend functions', () => {
		expect(['LINEST', 'LOGEST', 'TREND', 'GROWTH'].filter((name) => !functionDefinitions.has(name))).toEqual([])
	})
})
