/*
	Primality, the next and previous prime, and prime counting, against a sieve and published values.
	Each half of Baillie–PSW is graded on the composites only it catches.
*/

import { describe, expect, test } from 'bun:test'
import {
	divideOutSmallPrimes,
	integerSquareRoot,
	isPrime,
	jacobi,
	maxPrimeCount,
	nextPrime,
	powerMod,
	previousPrime,
	primeCount,
	primesBelow,
	strongLucasProbablePrime,
	strongProbablePrime
} from './primes'

/** The primes below 200,000, by the sieve: the oracle for every small number. */
const sieved = new Set(primesBelow(200_000))

describe('isPrime', () => {
	test('agrees with a sieve on every number from −5 to 200,000', () => {
		const wrong: number[] = []
		for (let n = -5; n < 200_000; n++) if (isPrime(BigInt(n)) !== sieved.has(n)) wrong.push(n)
		expect(wrong).toEqual([])
	})

	test('Carmichael numbers and strong pseudoprimes to base 2 are composite', () => {
		// Carmichael numbers fool Fermat's test for every base; 2047 … are strong pseudoprimes to base 2.
		const composites = [561n, 1105n, 1729n, 2465n, 2821n, 6601n, 8911n, 2047n, 3277n, 4033n, 4681n, 8321n, 1_373_653n, 25_326_001n, 3_215_031_751n]
		for (const n of composites) expect(isPrime(n)).toBe(false)
		// The smallest strong pseudoprime to every base up to 37: the deterministic bases still catch it.
		expect(isPrime(318_665_857_834_031_151_167_461n)).toBe(false)
		expect(isPrime(3_825_123_056_546_413_051n)).toBe(false)
		// The smallest that fools all 13 bases, exactly at the deterministic bound: Baillie–PSW decides it.
		expect(isPrime(3_317_044_064_679_887_385_961_981n)).toBe(false)
	})

	test('Mersenne numbers: the primes, and composites that are strong pseudoprimes to base 2', () => {
		for (const p of [2n, 3n, 5n, 7n, 13n, 17n, 19n, 31n, 61n, 89n, 107n, 127n, 521n]) expect(isPrime(2n ** p - 1n)).toBe(true)
		// 2^p − 1 for a prime p passes base 2's strong test whether prime or not; past 3.3·10²⁴ only the
		// Lucas half of Baillie–PSW can tell these composites apart.
		for (const p of [11n, 23n, 67n, 101n, 103n, 109n, 113n]) {
			const n = 2n ** p - 1n
			expect(strongProbablePrime(n, 2n)).toBe(true)
			expect(isPrime(n)).toBe(false)
		}
	})

	test('large primes and products of large primes, on both sides of the deterministic bound', () => {
		const primes = [1_000_000_007n, 2n ** 61n - 1n, 10n ** 24n + 7n, 10n ** 30n + 57n, 2n ** 127n - 1n, 10n ** 50n + 151n]
		for (const p of primes) expect(isPrime(p)).toBe(true)
		for (const a of primes) for (const b of primes) expect(isPrime(a * b)).toBe(false)
		// A square of a prime has no Lucas parameter: it is caught before the Lucas test.
		expect(isPrime((10n ** 30n + 57n) ** 2n)).toBe(false)
	})
})

describe("Baillie–PSW's parts", () => {
	test('strong Lucas pseudoprimes pass the Lucas test and fail base 2', () => {
		// The first strong Lucas pseudoprimes with Selfridge's parameters (OEIS A217255).
		for (const n of [5459n, 5777n, 10877n, 16109n, 18971n, 22499n, 24569n, 25199n, 40309n, 58519n]) {
			expect(strongLucasProbablePrime(n)).toBe(true)
			expect(strongProbablePrime(n, 2n)).toBe(false)
		}
	})

	test('the Lucas test passes every prime and fails most composites', () => {
		const odd = [...sieved].filter((p) => p > 2 && p < 20_000)
		for (const p of odd) expect(strongLucasProbablePrime(BigInt(p))).toBe(true)
		let passed = 0
		for (let n = 9; n < 20_000; n += 2) if (!sieved.has(n) && Math.sqrt(n) % 1 !== 0 && strongLucasProbablePrime(BigInt(n))) passed++
		// 5459, 5777, 10877, 16109 and 18971 are the only strong Lucas pseudoprimes below 20,000.
		expect(passed).toBe(5)
	})

	test("the Jacobi symbol matches Euler's criterion for primes", () => {
		for (const p of [3n, 5n, 7n, 11n, 13n, 101n, 997n]) {
			for (let a = -20n; a <= 20n; a++) {
				const euler = powerMod(a, (p - 1n) / 2n, p)
				expect(jacobi(a, p)).toBe(euler === 0n ? 0 : euler === 1n ? 1 : -1)
			}
		}
		expect(jacobi(2n, 15n)).toBe(1)
		expect(jacobi(7n, 15n)).toBe(-1)
		expect(jacobi(5n, 15n)).toBe(0)
	})
})

describe('next and previous prime', () => {
	test('agree with the sieve, strictly above and below', () => {
		const ordered = [...sieved]
		for (let n = -3; n < 5000; n++) {
			expect(nextPrime(BigInt(n))).toBe(BigInt(ordered.find((p) => p > n) as number))
			const below = ordered.filter((p) => p < n).at(-1)
			expect(previousPrime(BigInt(n))).toBe(below === undefined ? null : BigInt(below))
		}
	})

	test('around large numbers', () => {
		expect(nextPrime(2n ** 64n)).toBe(18_446_744_073_709_551_629n)
		expect(previousPrime(2n ** 64n)).toBe(18_446_744_073_709_551_557n)
		expect(nextPrime(10n ** 30n)).toBe(10n ** 30n + 57n)
		expect(nextPrime(2n ** 61n - 2n)).toBe(2n ** 61n - 1n)
	})
})

describe('primeCount', () => {
	test('π of the powers of ten, as published', () => {
		const published = [4, 25, 168, 1229, 9592, 78_498, 664_579, 5_761_455, 50_847_534, 455_052_511]
		published.forEach((count, i) => expect(primeCount(10 ** (i + 1))).toBe(count))
	})

	test('agrees with the sieve below 20,000, at primes and between them', () => {
		let count = 0
		for (let n = -2; n < 20_000; n++) {
			if (sieved.has(n)) count++
			expect(primeCount(n)).toBe(count)
		}
	})

	test('its limit stays where its floats are exact and its tables small', () => {
		expect(maxPrimeCount).toBe(1e12)
		expect(maxPrimeCount).toBeLessThan(2 ** 53)
	})
})

describe('helpers', () => {
	test('integerSquareRoot rounds down', () => {
		for (let n = 0n; n < 2000n; n++) {
			const root = integerSquareRoot(n)
			expect(root * root <= n && (root + 1n) * (root + 1n) > n).toBe(true)
		}
		expect(integerSquareRoot(10n ** 60n)).toBe(10n ** 30n)
		expect(integerSquareRoot(10n ** 60n - 1n)).toBe(10n ** 30n - 1n)
	})

	test('powerMod', () => {
		expect(powerMod(7n, 128n, 13n)).toBe(3n)
		expect(powerMod(-2n, 3n, 5n)).toBe(2n)
		expect(powerMod(5n, 0n, 1n)).toBe(0n)
		expect(powerMod(0n, 0n, 7n)).toBe(1n)
	})

	test('divideOutSmallPrimes leaves 1, or a number with no factor below 2¹⁶', () => {
		expect(divideOutSmallPrimes(360n)).toEqual({
			found: [
				[2n, 3],
				[3n, 2],
				[5n, 1]
			],
			rest: 1n
		})
		// A prime above 2¹⁶ but below 2³² is known prime at once.
		expect(divideOutSmallPrimes(2n * 4_294_967_291n)).toEqual({
			found: [
				[2n, 1],
				[4_294_967_291n, 1]
			],
			rest: 1n
		})
		// Two primes above 2¹⁶ stay together.
		expect(divideOutSmallPrimes(3n * 65_537n * 65_539n)).toEqual({ found: [[3n, 1]], rest: 65_537n * 65_539n })
		// The bigint path, above 2⁵³.
		expect(divideOutSmallPrimes(2n ** 70n * 3n)).toEqual({
			found: [
				[2n, 70],
				[3n, 1]
			],
			rest: 1n
		})
		expect(divideOutSmallPrimes(7n * (2n ** 61n - 1n))).toEqual({ found: [[7n, 1]], rest: 2n ** 61n - 1n })
	})
})
