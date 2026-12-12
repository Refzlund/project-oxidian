import { describe, expect, test } from 'bun:test'
import { exactToNumber } from '../kinds/exact'
import { complex, exact, type Complex, type Exact, type Scalar } from '../value'
import { complexField, exactField, type Entry } from './field'
import { probedLinearSolution, type Probe } from './probed-system'

/*
	A system read off by working it out at points: each outcome, and the checks that keep a system that only
	looks linear from giving an answer.
*/

/** A point's values as exact numbers (the points are always exact). */
const exactly = (point: readonly Scalar[]) => point.map((value) => value as Exact)

/** A point's values as floats (the solution checked at the end is in floats where the system was). */
const floats = (point: readonly Scalar[]) => point.map((value) => (typeof value === 'number' ? value : exactToNumber(value as Exact)))

/** Σ cⱼ·xⱼ + c₀ for each row `[c₀, c₁, …]`, exactly. */
const linear =
	(...rows: number[][]): Probe<never> =>
	(point) =>
		rows.map(([constant, ...coefficients]) => exactly(point).reduce((sum, x, j) => exactField.add(sum, exactField.mul(exactField.from(coefficients[j]), x)), exactField.from(constant) as Exact))

/** The solution's values as floats, or the outcome's kind when there is none. */
function solved(size: number, probe: Probe<unknown>): number[] | string {
	const outcome = probedLinearSolution(size, probe)
	return outcome.kind === 'solved' ? outcome.values.map((value) => (typeof value === 'number' ? value : exactToNumber(value as Exact))) : outcome.kind
}

describe('a linear system', () => {
	test('square: solved exactly', () => {
		const outcome = probedLinearSolution(2, linear([-10, 1, 1], [-2, 1, -1]))
		expect(outcome).toEqual({ kind: 'solved', values: [exact(6n), exact(4n)] })
	})

	test('more equations than unknowns, where they agree; none where they don’t', () => {
		expect(solved(2, linear([-1, 1, 0], [-2, 0, 1], [-3, 1, 1]))).toEqual([1, 2])
		expect(solved(2, linear([-1, 1, 0], [-2, 0, 1], [-4, 1, 1]))).toBe('none')
	})

	test('dependent equations, or fewer than unknowns, leave one free; contradicting ones have none', () => {
		expect(solved(2, linear([-1, 1, 2], [-2, 2, 4]))).toBe('many')
		expect(solved(3, linear([-1, 1, 2, 3], [-2, 4, 5, 6]))).toBe('many')
		expect(solved(2, linear([-1, 1, 2], [-3, 2, 4]))).toBe('none')
		expect(solved(1, () => [])).toBe('many')
	})

	test('in floats, to about 9 digits', () => {
		const probe: Probe<never> = (point) => {
			const [a, b] = floats(point)
			return [0.1 * a + 0.2 * b - 0.5, 0.3 * a + 0.4 * b - 0.6]
		}
		const [a, b] = solved(2, probe) as number[]
		expect(a).toBeCloseTo(-4, 9)
		expect(b).toBeCloseTo(4.5, 9)
	})

	test('whole numbers worked out in floats count exactly, though a check point gives fractions in floats', () => {
		// As Sheets’ MMULT answers inside EXACTLY: {1, 2; 3, 4} times the point, minus {5; 6}.
		const probe: Probe<never> = (point) => {
			const [a, b] = floats(point)
			return [a + 2 * b - 5, 3 * a + 4 * b - 6]
		}
		expect(probedLinearSolution(2, probe)).toEqual({ kind: 'solved', values: [exact(-4n), exact(9n, 2n)] })
	})

	test('complex coefficients', () => {
		const probe: Probe<never> = (point) => {
			const [x] = point.map((value) => complexField.from(value as Exact))
			return [complexField.sub(complexField.mul(complex(1, 1), x), complex(2, 0)) as Complex]
		}
		const outcome = probedLinearSolution(1, probe)
		expect(outcome.kind === 'solved' && outcome.values).toEqual([complex(1, -1)])
	})
})

describe('what isn’t linear gives no answer', () => {
	test('a square', () => {
		expect(solved(1, (point) => [exactField.sub(exactField.mul(exactly(point)[0], exactly(point)[0]), exact(4n))])).toBe('not linear')
	})

	test('ABS, FLOOR and MOD, whose steps fall between 0 and 1 or below 0', () => {
		const at =
			(f: (x: number) => number): Probe<never> =>
			(point) => [f(floats(point)[0])]
		expect(
			solved(
				1,
				at((x) => Math.abs(x) - 1)
			)
		).toBe('not linear')
		expect(
			solved(
				1,
				at((x) => Math.floor(x) - 2)
			)
		).toBe('not linear')
		expect(
			solved(
				1,
				at((x) => (((x % 5) + 5) % 5) - 1)
			)
		).toBe('not linear')
	})

	test('a kink at 10 or 100 shows at the far check point, so |x − 10| = 1 is no linear equation with one root', () => {
		for (const kink of [10, 100]) expect(solved(1, (point) => [Math.abs(floats(point)[0] - kink) - 1])).toBe('not linear')
	})

	test('a kink beyond every point probed passes the model, but its solution is checked and refused', () => {
		// Linear (x − 20000) everywhere it is probed (the farthest point is about 1430), so the model solves to
		// 20000, where it is 7.
		const probe: Probe<never> = (point) => {
			const x = floats(point)[0]
			return [x < 5000 ? x - 20000 : 7]
		}
		expect(solved(1, probe)).toBe('not linear')
	})

	test('a point it can’t be worked out at, or a different number of equations there', () => {
		expect(solved(1, (point) => (floats(point)[0] < 0 ? null : [floats(point)[0]]))).toBe('not linear')
		expect(solved(1, (point) => (floats(point)[0] === 1 ? [1, 1] : [floats(point)[0]]))).toBe('not linear')
	})
})

test('a probe that stops (an answer still being worked out) stops the solving, with its reason', () => {
	const probe: Probe<string> = (point) => (floats(point)[0] === 1 ? { stop: 'waiting' } : ([0] as Entry[]))
	expect(probedLinearSolution(1, probe)).toEqual({ kind: 'stopped', stop: 'waiting' })
})
