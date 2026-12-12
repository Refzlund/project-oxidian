/*
	Factorisation, the totient and divisors, against trial division for small numbers and SymPy's
	answers (`sympy.factorint`, `totient`, `divisor_count`, SymPy 1.14) for large ones.
*/

import { describe, expect, test } from 'bun:test'
import { divisorCount, divisors, factorize, jobRhoSteps, rhoFactor, totient, type PrimePower } from './factor'

/** The factorisation by plain trial division: the oracle for small numbers. */
function slowFactors(n: number): PrimePower[] {
	const found: PrimePower[] = []
	for (let p = 2; p * p <= n; p++) {
		let power = 0
		while (n % p === 0) {
			n /= p
			power++
		}
		if (power) found.push([BigInt(p), power])
	}
	if (n > 1) found.push([BigInt(n), 1])
	return found
}

/** A factorisation with a job's budget, as the worker factors. */
const inJob = (n: bigint): PrimePower[] | null => factorize(n, jobRhoSteps(n.toString(2).length))

/** A factorisation written as SymPy prints one, `{p: e, …}`. */
const powersOf = (record: Record<string, number>): PrimePower[] => Object.entries(record).map(([p, e]) => [BigInt(p), e])

describe('factorize', () => {
	test('agrees with trial division for 1 … 20,000, without a single rho step', () => {
		for (let n = 1; n <= 20_000; n++) expect(factorize(BigInt(n), 0)).toEqual(slowFactors(n))
	})

	test('large numbers, as SymPy factors them', () => {
		const cases: [bigint, Record<string, number>][] = [
			[2n ** 64n + 1n, { 274177: 1, 67280421310721: 1 }],
			[10n ** 20n + 1n, { 73: 1, 137: 1, 1676321: 1, 5964848081: 1 }],
			[2n ** 100n - 1n, { 3: 1, 5: 3, 11: 1, 31: 1, 41: 1, 101: 1, 251: 1, 601: 1, 1801: 1, 4051: 1, 8101: 1, 268501: 1 }],
			[600_851_475_143n, { 71: 1, 839: 1, 1471: 1, 6857: 1 }],
			[2n ** 67n - 1n, { 193707721: 1, 761838257287: 1 }],
			[65_537n ** 3n, { 65537: 3 }],
			[(2n ** 31n - 1n) ** 2n, { 2147483647: 2 }],
			[1_000_000_007n * 1_000_000_009n, { 1000000007: 1, 1000000009: 1 }],
			[2n ** 53n - 1n, { 6361: 1, 69431: 1, 20394401: 1 }],
			[9_007_199_254_740_881n, { 9007199254740881: 1 }]
		]
		for (const [n, expected] of cases) expect(inJob(n)).toEqual(powersOf(expected))
	})

	test('powers of primes too large for rho split as powers', () => {
		const p = 2n ** 61n - 1n
		const q = 2n ** 31n - 1n
		expect(inJob(p ** 3n * q)).toEqual([
			[q, 1],
			[p, 3]
		])
		expect(inJob(p ** 6n)).toEqual([[p, 6]])
		expect(inJob((10n ** 24n + 7n) ** 5n)).toEqual([[10n ** 24n + 7n, 5]])
	})

	test('a small budget answers null rather than run on; trial division alone needs none', () => {
		const hard = 1_000_000_007n * 1_000_000_009n
		expect(factorize(hard, 10)).toBeNull()
		expect(factorize(hard, 1_000_000)).toEqual([
			[1_000_000_007n, 1],
			[1_000_000_009n, 1]
		])
		expect(factorize(2n ** 200n, 0)).toEqual([[2n, 200]])
	})

	test("a job's budget is finite, shrinking as numbers grow: a number too hard to split answers null", () => {
		expect(jobRhoSteps(64)).toBe(2e7)
		expect(jobRhoSteps(128)).toBe(5e6)
		expect(jobRhoSteps(1024)).toBe(78_125)
		// Two 62-bit primes: rho would need about 2³¹ steps.
		expect(inJob((2n ** 61n - 1n) * 4_611_686_018_427_387_847n)).toBeNull()
	})

	test('rho splits a composite, and spends from the budget it is given', () => {
		const budget = { left: 100_000 }
		const factor = rhoFactor(1_000_003n * 1_000_033n, budget)
		expect([1_000_003n, 1_000_033n]).toContain(factor as bigint)
		expect(budget.left).toBeLessThan(100_000)
		expect(rhoFactor(1_000_003n * 1_000_033n, { left: 0 })).toBeNull()
	})
})

describe('totient and divisors', () => {
	test('agree with counting for 1 … 2000', () => {
		const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
		for (let n = 1; n <= 2000; n++) {
			const powers = inJob(BigInt(n)) as PrimePower[]
			let coprime = 0
			const all: bigint[] = []
			for (let k = 1; k <= n; k++) {
				if (gcd(n, k) === 1) coprime++
				if (n % k === 0) all.push(BigInt(k))
			}
			expect(totient(powers)).toBe(BigInt(coprime))
			expect(divisors(powers)).toEqual(all)
			expect(divisorCount(powers)).toBe(all.length)
		}
	})

	test('large numbers, as SymPy counts them', () => {
		const at = (n: bigint) => inJob(n) as PrimePower[]
		expect(totient(at(2n ** 100n - 1n))).toBe(570_767_634_000_000_000_000_000_000_000n)
		expect(divisorCount(at(2n ** 100n - 1n))).toBe(8192)
		expect(totient(at(9_007_199_254_740_881n))).toBe(9_007_199_254_740_880n)
		expect(totient(at(8_086_598_962_041_600n))).toBe(1_236_054_048_768_000n)
		expect(divisorCount(at(8_086_598_962_041_600n))).toBe(41472)
		expect(divisors(at(2n ** 61n - 1n))).toEqual([1n, 2n ** 61n - 1n])
	})
})
