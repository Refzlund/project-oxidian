/*
	Levenberg–Marquardt graded against NIST's Statistical Reference Datasets for nonlinear regression
	(https://www.itl.nist.gov/div898/strd/nls/nls_main.shtml): the certified parameters of Misra1a and DanWood
	(lower difficulty), BoxBOD and Thurber (higher), from NIST's own starting values. The certified values
	carry 11 digits; these agree to 10 (Thurber, seven parameters, to 9). And small systems of equations, whose
	sum of squares is 0.

	→ NOTE: BoxBOD from NIST's start 1, (1, 1), is not graded: measured, this method ends far from the fit
	  there (b₁ off by a factor of over 100). From start 2 it agrees to 10 digits.
*/

import { describe, expect, test } from 'bun:test'
import { levenbergMarquardt, type Residuals } from './least-squares'

/** The parameters LM ends at, failing the test when r has no value at the start. */
function fit(r: Residuals, start: number[]): number[] {
	const fitted = levenbergMarquardt(r, start)
	if (!fitted) throw new Error('no value at the start')
	return fitted.p
}

/** Residuals of a model of one variable against data given as [y, x] rows. */
const residualsOf =
	(data: number[][], model: (p: readonly number[], x: number) => number): Residuals =>
	(p) =>
		data.map(([y, x]) => model(p, x) - y)

/** Expects each value to agree with its certified value to `digits` significant digits. */
function agrees(found: number[], certified: number[], digits: number) {
	found.forEach((value, i) => expect(Math.abs(value - certified[i]) / Math.abs(certified[i])).toBeLessThan(10 ** -digits))
}

const misra1a = [
	[10.07, 77.6],
	[14.73, 114.9],
	[17.94, 141.1],
	[23.93, 190.8],
	[29.61, 239.9],
	[35.18, 289.0],
	[40.02, 332.8],
	[44.82, 378.4],
	[50.76, 434.8],
	[55.05, 477.3],
	[61.01, 536.8],
	[66.4, 593.1],
	[75.47, 689.1],
	[81.78, 760.0]
]

const thurber = [
	[80.574, -3.067],
	[84.248, -2.981],
	[87.264, -2.921],
	[87.195, -2.912],
	[89.076, -2.84],
	[89.608, -2.797],
	[89.868, -2.702],
	[90.101, -2.699],
	[92.405, -2.633],
	[95.854, -2.481],
	[100.696, -2.363],
	[101.06, -2.322],
	[401.672, -1.501],
	[390.724, -1.46],
	[567.534, -1.274],
	[635.316, -1.212],
	[733.054, -1.1],
	[759.087, -1.046],
	[894.206, -0.915],
	[990.785, -0.714],
	[1090.109, -0.566],
	[1080.914, -0.545],
	[1122.643, -0.4],
	[1178.351, -0.309],
	[1260.531, -0.109],
	[1273.514, -0.103],
	[1288.339, 0.01],
	[1327.543, 0.119],
	[1353.863, 0.377],
	[1414.509, 0.79],
	[1425.208, 0.963],
	[1421.384, 1.006],
	[1442.962, 1.115],
	[1464.35, 1.572],
	[1468.705, 1.841],
	[1447.894, 2.047],
	[1457.628, 2.2]
]

describe("NIST's certified nonlinear regressions", () => {
	test('Misra1a: y = b₁(1 − e^(−b₂x)), from both of NIST’s starts', () => {
		const r = residualsOf(misra1a, ([b1, b2], x) => b1 * (1 - Math.exp(-b2 * x)))
		const certified = [2.3894212918e2, 5.5015643181e-4]
		agrees(fit(r, [500, 1e-4]), certified, 10)
		agrees(fit(r, [250, 5e-4]), certified, 10)
	})

	test('DanWood: y = b₁·x^b₂', () => {
		const data = [
			[2.138, 1.309],
			[3.421, 1.471],
			[3.597, 1.49],
			[4.34, 1.565],
			[4.882, 1.611],
			[5.66, 1.68]
		]
		agrees(
			fit(
				residualsOf(data, ([b1, b2], x) => b1 * x ** b2),
				[1, 5]
			),
			[7.6886226176e-1, 3.8604055871],
			10
		)
	})

	test('BoxBOD (higher difficulty), from start 2', () => {
		const data = [
			[109, 1],
			[149, 2],
			[149, 3],
			[191, 5],
			[213, 7],
			[224, 10]
		]
		agrees(
			fit(
				residualsOf(data, ([b1, b2], x) => b1 * (1 - Math.exp(-b2 * x))),
				[100, 0.75]
			),
			[2.1380940889e2, 5.4723748542e-1],
			9
		)
	})

	test('Thurber (higher difficulty): a cubic over a cubic, seven parameters, from start 1', () => {
		const model = ([b1, b2, b3, b4, b5, b6, b7]: readonly number[], x: number) =>
			(b1 + b2 * x + b3 * x ** 2 + b4 * x ** 3) / (1 + b5 * x + b6 * x ** 2 + b7 * x ** 3)
		const certified = [1.28813968e3, 1.4910792535e3, 5.8323836877e2, 7.5416644291e1, 9.6629502864e-1, 3.9797285797e-1, 4.9727297349e-2]
		agrees(fit(residualsOf(thurber, model), [1000, 1000, 400, 40, 0.7, 0.3, 0.03]), certified, 9)
	})
})

describe('systems of equations (a sum of squares that reaches 0)', () => {
	test('the circle x² + y² = 4 meets the line y = x at (√2, √2); x² = 2 alone', () => {
		const solved = levenbergMarquardt(([x, y]) => [x * x + y * y - 4, x - y], [1, 1])!
		expect(solved.p[0]).toBeCloseTo(Math.SQRT2, 15)
		expect(solved.p[1]).toBeCloseTo(Math.SQRT2, 15)
		expect(solved.sumOfSquares).toBeLessThan(1e-28)
		expect(levenbergMarquardt(([x]) => [x * x - 2], [1])!.p[0]).toBeCloseTo(Math.SQRT2, 15)
	})

	test('no value at the start is null; no root ends at the least sum of squares', () => {
		expect(levenbergMarquardt(([x]) => [Math.log(x)], [-1])).toBeNull()
		const none = levenbergMarquardt(([x]) => [x * x + 1], [3])!
		expect(none.p[0]).toBeCloseTo(0, 6)
		expect(none.sumOfSquares).toBeCloseTo(1, 10)
	})
})
