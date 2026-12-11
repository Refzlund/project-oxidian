/*
	MMULT, MDETERM and MINVERSE against Google Sheets' answers ("Sheets": the help page's sample
	formulas; "Excel": Microsoft's help page examples, whose answers Sheets shares).
*/

import { error, near, table } from './answers-table'

table('MMULT', [
	['=MMULT({1,2,3;4,5,6}, {7;8;9})', [[50], [122]]], // Sheets sample
	['=MMULT({1,2;3,4}, {5,6;7,8})', [[19, 22], [43, 50]]],
	['=MMULT({1,2}, {3;4})', 11],
	['=MMULT(A1:B2, A1:B2)', [[7, 10], [15, 22]], { A1: '1', B1: '2', A2: '3', B2: '4' }],
	['=MMULT(A1:B2, {1;1})', [[1], [3]], { A1: '1', A2: '3', B2: '' }], // a blank counts as 0
	['=MMULT({1,2,3}, {1,2})', error('#VALUE!')], // columns of the first must equal rows of the second
	['=MMULT({1,"a"}, {1;2})', error('#VALUE!')],
	['=MMULT({1,2}, {1;NA()})', error('#N/A')]
])

table('MDETERM', [
	['=MDETERM({1,3,8,5;1,3,6,1;1,1,1,0;7,3,10,2})', near(88, 1e-12)], // Excel
	['=MDETERM({3,6,1;1,1,0;3,10,2})', near(1, 1e-12)], // Excel
	['=MDETERM({3,6;1,1})', near(-3, 1e-12)], // Excel
	['=MDETERM({1,3,8,5;1,3,6,1})', error('#VALUE!')], // Excel: not square
	['=MDETERM({1,2,3,4;5,6,7,8;9,10,11,12;13,14,15,16})', 0], // Sheets sample: singular
	['=MDETERM(5)', 5],
	['=MDETERM({1,1E13;0,1})', 1], // scales far apart are not singular
	['=MINVERSE({1,1E13;0,1})', [[1, -1e13], [0, 1]]],
	['=MDETERM({1,"a";2,3})', error('#VALUE!')]
])

table('MINVERSE', [
	['=MINVERSE({4,-1;2,0})', [[0, near(0.5, 1e-12)], [-1, near(2, 1e-12)]]], // Excel
	[
		'=MINVERSE({1,2,1;3,4,-1;0,2,0})',
		[
			[near(0.25, 1e-12), near(0.25, 1e-12), near(-0.75, 1e-12)],
			[0, 0, near(0.5, 1e-12)],
			[near(0.75, 1e-12), near(-0.25, 1e-12), near(-0.25, 1e-12)]
		]
	], // Excel
	['=MINVERSE({1,0,0,0;0,0,4,0;0,1,1,0;0,0,0,1})', [[1, 0, 0, 0], [0, near(-0.25, 1e-12), 1, 0], [0, near(0.25, 1e-12), 0, 0], [0, 0, 0, 1]]], // Sheets sample
	['=MINVERSE({1,2;2,4})', error('#NUM!')], // singular
	['=MINVERSE({1,2,3,4;5,6,7,8;9,10,11,12;13,14,15,16})', error('#NUM!')],
	['=MINVERSE({1,2,3})', error('#VALUE!')], // not square
	['=MINVERSE(4)', 0.25],
	['=ROUND(MMULT({2,1;1,3}, MINVERSE({2,1;1,3})), 12)', [[1, 0], [0, 1]]]
])
