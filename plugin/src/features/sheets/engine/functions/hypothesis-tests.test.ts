/*
	Hypothesis tests and confidence intervals against Google Sheets' answers. Sources, per row
	comment: "Sheets" is the function's Google Sheets help page; "Excel" Microsoft's help page,
	whose answers Sheets shares; "scipy" an independent reference where neither publishes one.
	Rows marked "formula.js:" would fail on formula.js 4.6.1's T.TEST, which ignores tails and type.
*/

import { describe, expect, test } from 'bun:test'
import type { CellInputs } from '../workbook-fixture'
import { functionDefinitions } from './registry'
import { error, near, table } from './answers-table'

/** Cells holding a column of numbers each, from A1 down, B1 down… */
function columns(...data: (number | string)[][]): CellInputs {
	const cells: CellInputs = {}
	data.forEach((column, i) => {
		column.forEach((value, row) => {
			cells[`${String.fromCharCode(65 + i)}${row + 1}`] = String(value)
		})
	})
	return cells
}

/** Excel's T.TEST example data in A1:A9 and B1:B9. */
const samples = columns([3, 4, 5, 8, 9, 1, 2, 4, 5], [6, 19, 3, 2, 14, 4, 5, 17, 1])

/** Sheets' F.TEST example: this semester's and last semester's scores. */
const scores = columns([92, 75, 97, 85, 87, 82, 79], [84, 89, 87, 95, 82, 71])

/** Sheets' CHITEST example: a die rolled 60 times against 10 of each. */
const die = columns([11, 15, 8, 10, 2, 14], [10, 10, 10, 10, 10, 10])

/** 1…10 in A1:A10 and 1000…10000 in B1:B10: variances a million times apart. */
const spread = columns(
	[1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
	[1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000]
)

/** Excel's Z.TEST example data in A1:A10. */
const zData = columns([3, 6, 7, 8, 6, 5, 4, 2, 1, 9])

table('t-test', [
	['=T.TEST(A1:A9, B1:B9, 2, 1)', near(0.19601578492528215, 1e-12), samples], // Excel: 0.196016
	['=TTEST(A1:A9, B1:B9, 2, 1)', near(0.19601578492528215, 1e-12), samples],
	['=T.TEST(A1:A9, B1:B9, 1, 1)', near(0.09800789246264108, 1e-12), samples],
	['=T.TEST(A1:A9, B1:B9, 2, 2)', near(0.19199588676039625, 1e-12), samples], // scipy
	['=T.TEST(A1:A9, B1:B9, 2, 3)', near(0.2022939233686779, 1e-11), samples], // scipy
	['=T.TEST(A1:A9, B1:B9, 1, 3)', near(0.10114696168433895, 1e-11), samples], // scipy; formula.js: 0.1919958868 (two-tailed, n1+n2−2)
	['=T.TEST(A1:A9, B1:B9, 3, 1)', error('#NUM!'), samples],
	['=T.TEST(A1:A9, B1:B9, 2, 4)', error('#NUM!'), samples],
	['=T.TEST(A1:A9, B1:B8, 2, 1)', error('#N/A'), samples], // paired ranges differ in size
	['=T.TEST(A1:A9, B1:B9, 2)', error('#N/A'), samples],
	['=T.TEST(A1:A2, B1:B2, 2, 1)', error('#DIV/0!'), columns([1, 2], [2, 3])] // Sheets: no variance
])

table('chi-squared test', [
	['=CHITEST(A1:A6, B1:B6)', 0.05137998348, die], // Sheets
	['=CHISQ.TEST(A1:A6, B1:B6)', 0.05137998348, die],
	['=CHISQ.TEST(A1:B3, C1:D3)', near(0.00010659769293695305, 1e-10), columns([58, 35, 11], [25, 10, 23], [45.35, 47.65, 17.56], [16.44, 16.09, 16.91])], // scipy
	['=CHISQ.TEST(A1:A6, B1:B5)', error('#N/A'), die], // Sheets: the same size
	['=CHISQ.TEST(A1:A2, B1:B2)', error('#DIV/0!'), columns([1, 2], [0, 3])]
])

table('F-test', [
	['=FTEST(A1:A7, B1:B6)', 0.8600520777, scores], // Sheets
	['=F.TEST(A1:A7, B1:B6)', near(0.8600520776898263, 1e-10), scores], // scipy
	['=F.TEST(A1:A7, B1:B7)', 0.8600520777, { ...scores, B7: 'n/a' }], // Sheets: non-numeric cells ignored
	['=F.TEST(A1, B1:B6)', error('#DIV/0!'), scores],
	['=F.TEST(A1:A10, B1:B10)', near(1.3244827359088368e-25, 1e-10), spread], // mpmath
	['=F.TEST(B1:B10, A1:A10)', near(1.3244827359088368e-25, 1e-10), spread] // the same either way round; 1 − the left tail gave 0
])

table('z-test', [
	['=Z.TEST(A1:A10, 4)', near(0.09057419685136381, 1e-12), zData], // Excel: 0.090574
	['=ZTEST(A1:A10, 6)', near(0.8630433891295299, 1e-12), zData], // Excel: 0.863043
	['=Z.TEST({1,2,3,4,5,6}, 5.5, 1.2)', near(0.999977721454698, 1e-12)], // Sheets sample; scipy
	['=Z.TEST(A1:A10, 4, 0)', error('#DIV/0!'), zData],
	['=Z.TEST(A1, 4)', error('#DIV/0!'), zData]
])

table('confidence intervals', [
	['=CONFIDENCE.NORM(0.05, 2.5, 50)', near(0.6929519121748391, 1e-12)], // Excel: 0.692952
	['=CONFIDENCE(0.05, 1.6, 250)', near(0.19833441033745977, 1e-12)], // Sheets sample; scipy
	// → NOTE: Sheets' help page shows CONFIDENCE.T(0.05, 6.43, 27) = 2.5634026254, which no
	//   standard formula gives from those inputs (t(0.025, 26) × 6.43 / √27 is 2.5436232842);
	//   it matches a standard deviation of about 6.48, so the example's 6.43 looks rounded.
	//   Excel's example, below, is used instead.
	['=CONFIDENCE.T(0.05, 6.43, 27)', near(2.5436232841662925, 1e-12)], // scipy
	['=CONFIDENCE.T(0.05, 1, 50)', near(0.2841968554957299, 1e-10)], // Excel: 0.284196855
	['=CONFIDENCE.T(0.05, 1, 1)', error('#DIV/0!')],
	['=CONFIDENCE.NORM(1E-15, 1, 1)', near(8.026858882534541, 1e-13)], // mpmath; through 1 − alpha/2 it gave 8.01477
	['=CONFIDENCE.NORM(0, 2.5, 50)', error('#NUM!')],
	['=CONFIDENCE.NORM(0.05, 0, 50)', error('#NUM!')],
	['=CONFIDENCE.NORM(0.05, 2.5, 0.5)', error('#NUM!')]
])

describe('registered names', () => {
	test('every test and interval asked for, with the older names, is registered', () => {
		const names = 'T.TEST TTEST CHISQ.TEST CHITEST F.TEST FTEST Z.TEST ZTEST CONFIDENCE CONFIDENCE.NORM CONFIDENCE.T'.split(' ')
		expect(names.filter((name) => !functionDefinitions.has(name))).toEqual([])
	})
})
