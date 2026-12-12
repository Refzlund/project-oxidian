import { describe, expect, test } from 'bun:test'
import { solveInitialValue, tableSteps, type OdeFunction } from './ode'

/** Solves and expects values, failing the test with the failure when there is one. */
function solved(f: OdeFunction, t0: number, y0: number[], outputs: number[]): number[][] {
	const result = solveInitialValue(f, t0, y0, outputs)
	if (!Array.isArray(result)) throw new Error(`failed: ${JSON.stringify(result)}`)
	return result
}

describe('solveInitialValue against known solutions', () => {
	test("y' = y from y(0) = 1 is e^t, forwards and backwards", () => {
		const ts = [0, 0.5, 1, 2, 5]
		solved((_, y) => [y[0]], 0, [1], ts).forEach(([y], i) => expect(y / Math.exp(ts[i])).toBeCloseTo(1, 9))
		const back = [0, -1, -3]
		solved((_, y) => [y[0]], 0, [1], back).forEach(([y], i) => expect(y).toBeCloseTo(Math.exp(back[i]), 10))
	})

	test("y' = -2ty from y(0) = 1 is e^(-t²)", () => {
		const ts = tableSteps(0, 3, 30)
		solved((t, y) => [-2 * t * y[0]], 0, [1], ts).forEach(([y], i) => expect(y).toBeCloseTo(Math.exp(-(ts[i] ** 2)), 9))
	})

	test("y'' = -y as a system is cos t; its energy stays put over ten turns", () => {
		const ts = tableSteps(0, 20 * Math.PI, 40)
		const out = solved((_, [y, v]) => [v, -y], 0, [1, 0], ts)
		out.forEach(([y, v], i) => {
			expect(y).toBeCloseTo(Math.cos(ts[i]), 8)
			expect(y * y + v * v).toBeCloseTo(1, 8)
		})
	})

	test("a forced, damped oscillator: y'' + 2y' + 5y = 10 from y(0) = 0, y'(0) = 0", () => {
		// y = 2 − e^(−t)(2 cos 2t + sin 2t)
		const exact = (t: number) => 2 - Math.exp(-t) * (2 * Math.cos(2 * t) + Math.sin(2 * t))
		const ts = tableSteps(0, 6, 24)
		solved((_, [y, v]) => [v, 10 - 2 * v - 5 * y], 0, [0, 0], ts).forEach(([y], i) => expect(y).toBeCloseTo(exact(ts[i]), 9))
	})

	test('Lotka–Volterra keeps its conserved quantity', () => {
		const [alpha, beta, delta, gamma] = [1.1, 0.4, 0.1, 0.4]
		const conserved = ([x, y]: number[]) => delta * x - gamma * Math.log(x) + beta * y - alpha * Math.log(y)
		const ts = tableSteps(0, 50, 50)
		const out = solved((_, [x, y]) => [alpha * x - beta * x * y, delta * x * y - gamma * y], 0, [10, 10], ts)
		for (const point of out) expect(conserved(point)).toBeCloseTo(conserved([10, 10]), 7)
	})

	test('lands on each output exactly, t0 included; an empty list gives nothing', () => {
		expect(solved((_, y) => [y[0]], 1, [3], [1])).toEqual([[3]])
		expect(solved((_, y) => [0 * y[0] + 2], 0, [0], [0.1, 0.2, 0.3]).map(([y]) => y)).toEqual([0.2, 0.4, 0.6].map((v) => expect.closeTo(v, 14)) as never)
		expect(solved((_, y) => [y[0]], 0, [1], [])).toEqual([])
	})

	test('a jump in f at an output is not smeared across it', () => {
		const step: OdeFunction = (t) => [t < 1 ? 0 : 1]
		const [atOne, atTwo] = solved(step, 0, [0], [1, 2])
		// (The step landing on t = 1 reads f there, at its jump, with a weight of 11/84 of a step that has grown tiny by then.)
		expect(atOne[0]).toBeCloseTo(0, 9)
		expect(atTwo[0]).toBeCloseTo(1, 9)
	})

	test('a step cut short to land on an output leaves the next one its full length', () => {
		// Outputs in close pairs, 1E-7 apart: 2,413 evaluations measured; letting each short landing set the next
		// step's length took 4,381.
		let evaluations = 0
		const outputs = Array.from({ length: 50 }, (_, i) => [i * 0.2 + 0.1, i * 0.2 + 0.1 + 1e-7]).flat()
		const rows = solved((_, y) => (evaluations++, [-y[0]]), 0, [1], outputs)
		expect(rows.at(-1)![0]).toBeCloseTo(Math.exp(-outputs.at(-1)!), 10)
		expect(evaluations).toBeLessThan(3_000)
	})
})

describe('solutions that cannot be followed', () => {
	test("y' = y² from y(0) = 1 blows up at t = 1: stalled there, not a number, and soon", () => {
		let evaluations = 0
		const result = solveInitialValue((_, y) => (evaluations++, [y[0] ** 2]), 0, [1], [0.5, 2])
		// About 11,200 measured; checking the step's size only on rejected steps took 144,000.
		expect(evaluations).toBeLessThan(20_000)
		expect(Array.isArray(result)).toBe(false)
		const failure = result as { failure: string; at: number }
		expect(failure.failure).toBe('stalled')
		expect(failure.at).toBeGreaterThan(0.999)
		expect(failure.at).toBeLessThan(1)
	})

	test("y' = -1/(2y) from y(0) = 1 is √(1 − t): it ends at t = 1, where f has no value past it", () => {
		const result = solveInitialValue((_, [y]) => [y > 0 ? -1 / (2 * y) : Number.NaN], 0, [1], [0.75, 2])
		expect(Array.isArray(result)).toBe(false)
		expect((result as { at: number }).at).toBeGreaterThan(0.99)
	})

	test('an infinite slope is a blow-up too, not a missing value', () => {
		const result = solveInitialValue((t) => [t > 0.5 ? Number.POSITIVE_INFINITY : 1], 0, [0], [1])
		expect((result as { failure: string }).failure).toBe('stalled')
		expect((result as { at: number }).at).toBeCloseTo(0.5, 9)
	})

	test('f without a value at the start fails there, as does a start without a value', () => {
		expect(solveInitialValue(() => [Number.NaN], 2, [1], [3])).toEqual({ failure: 'undefined', at: 2 })
		expect(solveInitialValue(() => [1], 2, [Number.NaN], [3])).toEqual({ failure: 'undefined', at: 2 })
	})
})

describe('tableSteps', () => {
	test('equal steps, both ends included, without float noise', () => {
		expect(tableSteps(0, 1, 10)).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1])
		expect(tableSteps(2, -2, 2)).toEqual([2, 0, -2])
	})
})
