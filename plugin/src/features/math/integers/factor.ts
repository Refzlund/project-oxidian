/*
	──────────────────────────────
	   Prime factorisation
	──────────────────────────────
	Whole numbers split into primes: trial division by the primes below 2¹⁶, then Pollard's rho (Brent's
	variant) on what is left, testing each part with `isPrime`. Also what a factorisation gives at once:
	Euler's totient and the divisors.

	→ KEY: `factorize` takes a budget of rho steps and answers null when it runs out. While a note is typed
	  the budget is small, so the caller hands the number to a job; a job's (`jobRhoSteps`) is a few seconds'
	  work. It must be finite: where workers are refused, jobs run on the main thread, and nothing but
	  the job itself can end it there (`engines/host.ts`).
	→ NOTE: rho finds a factor in about √p steps for its smallest prime p, so a job's budget (a few million
	  steps) splits off primes of up to about 13 digits; a number whose two smallest primes are both
	  larger answers null, and the formula says no factor was found.
*/

import { divideOutSmallPrimes, isPrime } from './primes'

/** A prime and its power, as a factorisation lists them. */
export type PrimePower = [prime: bigint, power: number]

/** How many rho steps run between two gcds: one gcd per batch keeps the bigint work mostly multiplying. */
const batch = 128

/** The greatest common divisor of two whole numbers ≥ 0. */
function gcd(a: bigint, b: bigint): bigint {
	while (b !== 0n) [a, b] = [b, a % b]
	return a
}

/** Rho's work in a job, in steps on a number of up to 64 bits (each about 0.2 µs on a desktop): about 4 s. */
const jobRhoWork = 2e7

/**
 * @description The rho budget a job gets for a number: `jobRhoWork`, fewer steps as the number grows,
 * since a step multiplies numbers of its size (cost about the square of its bits).
 * @param bits - the number's size in bits
 */
export function jobRhoSteps(bits: number): number {
	const words = Math.max(1, bits / 64)
	return Math.floor(jobRhoWork / (words * words))
}

/**
 * @description One proper factor of a composite number by Pollard's rho, Brent's variant, with the
 * polynomial x² + c.
 * @param n - an odd composite that is not a perfect square
 * @param budget - the steps it may still take, across every c it tries; it takes its steps from it
 * @returns a factor strictly between 1 and n, or null when the budget ran out
 */
export function rhoFactor(n: bigint, budget: { left: number }): bigint | null {
	for (let c = 1n; budget.left > 0; c++) {
		let y = 2n
		let x = 2n
		let ys = 2n
		let product = 1n
		let found = 1n
		// Brent: x is fixed while y runs `range` steps, then range doubles.
		for (let range = 1; found === 1n && budget.left > 0; range *= 2) {
			x = y
			for (let i = 0; i < range; i++) y = (y * y + c) % n
			for (let done = 0; done < range && found === 1n && budget.left > 0; done += batch) {
				ys = y
				const count = Math.min(batch, range - done)
				for (let i = 0; i < count; i++) {
					y = (y * y + c) % n
					product = (product * (x > y ? x - y : y - x)) % n
				}
				budget.left -= count
				found = gcd(product, n)
			}
		}
		// The batch overshot to n: retrace it one step at a time from where it began.
		if (found === n) {
			do {
				ys = (ys * ys + c) % n
				found = gcd(x > ys ? x - ys : ys - x, n)
			} while (found === 1n)
		}
		if (found !== 1n && found !== n) return found
	}
	return null
}

/**
 * @description The prime factorisation of a whole number.
 * @param n - ≥ 1
 * @param steps - the rho budget (see the header); a job's is `jobRhoSteps`
 * @returns each prime with its power, in increasing order (empty for 1); or null when the budget ran out
 * @example factorize(360n, 0) // [[2n, 3], [3n, 2], [5n, 1]]
 */
export function factorize(n: bigint, steps: number): PrimePower[] | null {
	const { found, rest } = divideOutSmallPrimes(n)
	const powers = new Map<bigint, number>(found)
	const budget = { left: steps }
	const pending = rest > 1n ? [rest] : []
	while (pending.length > 0) {
		const part = pending.pop() as bigint
		if (isPrime(part)) {
			powers.set(part, (powers.get(part) ?? 0) + 1)
			continue
		}
		// A perfect power splits at once; rho on one would need √p steps for its prime p, however large.
		const power = perfectPower(part)
		if (power !== null) {
			for (let i = 0; i < power.exponent; i++) pending.push(power.root)
			continue
		}
		const factor = rhoFactor(part, budget)
		if (factor === null) return null
		pending.push(factor, part / factor)
	}
	return [...powers].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/** The whole k-th root of n, rounded down, by Newton's method (n ≥ 1, k ≥ 2). */
function integerRoot(n: bigint, k: number): bigint {
	const power = BigInt(k)
	// A start above the root, from which Newton's steps only fall.
	let x = 1n << BigInt(Math.ceil(n.toString(2).length / k))
	for (;;) {
		const next = ((power - 1n) * x + n / x ** (power - 1n)) / power
		if (next >= x) return x
		x = next
	}
}

/**
 * @description Whether n is a perfect power r^k (k ≥ 2), as rho can't split one quickly.
 * @param n - > 1, with no prime factor below 2¹⁶ (so k is at most bits / 16)
 * @returns the root and exponent for the smallest prime exponent that fits, or null
 */
export function perfectPower(n: bigint): { root: bigint; exponent: number } | null {
	const limit = Math.floor(n.toString(2).length / 16)
	for (let k = 2; k <= Math.max(limit, 2); k++) {
		// Not the multiples of 2, 3, 5 and 7: r^6 is (r^2)^3, found as a square whose root is then a cube.
		if (k > 2 && [2, 3, 5, 7].some((p) => k !== p && k % p === 0)) continue
		const root = integerRoot(n, k)
		if (root ** BigInt(k) === n) return { root, exponent: k }
	}
	return null
}

/**
 * @description Euler's totient φ(n): how many of 1 … n share no factor with n.
 * @param powers - the factorisation of n (`factorize`)
 * @returns φ(n); 1 for n = 1
 */
export function totient(powers: readonly PrimePower[]): bigint {
	let result = 1n
	for (const [prime, power] of powers) result *= (prime - 1n) * prime ** BigInt(power - 1)
	return result
}

/**
 * @description How many divisors a number has, from its factorisation.
 * @param powers - the factorisation (`factorize`)
 */
export function divisorCount(powers: readonly PrimePower[]): number {
	return powers.reduce((count, [, power]) => count * (power + 1), 1)
}

/**
 * @description Every positive divisor of a number, in increasing order.
 * @param powers - the factorisation (`factorize`); the caller checks `divisorCount` first, since a
 *   number with many primes has more divisors than any list can hold
 */
export function divisors(powers: readonly PrimePower[]): bigint[] {
	let all = [1n]
	for (const [prime, power] of powers) {
		const next: bigint[] = []
		let multiple = 1n
		for (let i = 0; i <= power; i++) {
			for (const divisor of all) next.push(divisor * multiple)
			multiple *= prime
		}
		all = next
	}
	return all.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}
