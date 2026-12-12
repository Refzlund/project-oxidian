/*
	──────────────────────────────
	   Fibonacci, factorials, binomials
	──────────────────────────────
	Whole numbers of any size from their index: Fibonacci numbers by fast doubling (about log n squarings),
	factorials and binomial coefficients by splitting their products in halves, so the big multiplications
	are between numbers of similar size, which the engine's bigint multiplication handles fastest.
	Also the modular inverse, by the extended Euclidean algorithm, and powers modulo a number.
*/

import { powerMod } from './primes'

/**
 * @description The n-th Fibonacci number, F(0) = 0, F(1) = 1, and for negative n F(−n) = (−1)ⁿ⁺¹·F(n).
 * @param n - any whole number
 * @example fibonacci(10n) // 55n
 */
export function fibonacci(n: bigint): bigint {
	const size = n < 0n ? -n : n
	// Fast doubling from F(0), F(1): F(2k) = F(k)·(2F(k+1) − F(k)), F(2k+1) = F(k)² + F(k+1)².
	let a = 0n
	let b = 1n
	for (const bit of size.toString(2)) {
		const twice = a * (2n * b - a)
		const twiceAndOne = a * a + b * b
		if (bit === '1') {
			a = twiceAndOne
			b = twice + twiceAndOne
		} else {
			a = twice
			b = twiceAndOne
		}
	}
	return n < 0n && (size & 1n) === 0n ? -a : a
}

/**
 * @description The product of the whole numbers from `low` to `high`, split in halves.
 * @param low - the first factor
 * @param high - the last; an empty range (high < low) is 1
 */
export function rangeProduct(low: bigint, high: bigint): bigint {
	if (high < low) return 1n
	if (high - low < 16n) {
		let product = low
		for (let i = low + 1n; i <= high; i++) product *= i
		return product
	}
	const middle = (low + high) >> 1n
	return rangeProduct(low, middle) * rangeProduct(middle + 1n, high)
}

/**
 * @description n! for a whole n ≥ 0.
 * @param n - ≥ 0
 */
export function factorial(n: bigint): bigint {
	return rangeProduct(2n, n)
}

/**
 * @description The binomial coefficient C(n, k) for whole numbers 0 ≤ k ≤ n.
 * @param n - ≥ 0
 * @param k - 0 … n
 */
export function binomial(n: bigint, k: bigint): bigint {
	const smaller = k < n - k ? k : n - k
	return rangeProduct(n - smaller + 1n, n) / factorial(smaller)
}

/**
 * @description The inverse of `a` modulo `m`: the x in 0 … m − 1 with a·x ≡ 1 (mod m).
 * @param a - any whole number
 * @param m - ≥ 1
 * @returns the inverse, or null when a and m share a factor (then there is none)
 * @example modularInverse(3n, 11n) // 4n
 */
export function modularInverse(a: bigint, m: bigint): bigint | null {
	if (m === 1n) return 0n
	let [oldRest, rest] = [((a % m) + m) % m, m]
	let [oldX, x] = [1n, 0n]
	while (rest !== 0n) {
		const quotient = oldRest / rest
		;[oldRest, rest] = [rest, oldRest - quotient * rest]
		;[oldX, x] = [x, oldX - quotient * x]
	}
	if (oldRest !== 1n) return null
	return ((oldX % m) + m) % m
}

/**
 * @description `base^exponent mod modulus`, where a negative exponent is a power of the inverse.
 * @param base - any whole number
 * @param exponent - any whole number
 * @param modulus - ≥ 1
 * @returns the power in 0 … modulus − 1, or null for a negative exponent of a base with no inverse
 * @example modularPower(3n, -1n, 11n) // 4n
 */
export function modularPower(base: bigint, exponent: bigint, modulus: bigint): bigint | null {
	if (exponent >= 0n) return powerMod(base, exponent, modulus)
	const inverse = modularInverse(base, modulus)
	return inverse === null ? null : powerMod(inverse, -exponent, modulus)
}

/** log₂ of Stirling's n·ln n − n + ½·ln(2πn), the size of n! in bits up to a fraction of a bit (a lower bound). */
function stirlingBits(n: number): number {
	return (n * Math.log(n) - n + 0.5 * Math.log(2 * Math.PI * n)) / Math.LN2
}

/**
 * @description An upper bound on the size of n! in bits, for deciding before working it out.
 * @param n - ≥ 0 (as a float: Infinity for one too large for that, whose factorial is too large too)
 */
export function factorialBits(n: number): number {
	if (!Number.isFinite(n)) return Number.POSITIVE_INFINITY
	if (n < 2) return 0
	// Stirling's series falls short of log₂ n! by less than 1/(12n·ln 2), and a number x has ⌊log₂ x⌋ + 1 bits.
	return stirlingBits(n) + 2
}

/**
 * @description An upper bound on the size of C(n, k) in bits: the smaller of n (C(n, k) ≤ 2ⁿ) and
 * log₂(nᵏ / k!).
 * @param n - ≥ 0 (as a float, Infinity when too large for one)
 * @param k - 0 … n/2, the smaller choice
 */
export function binomialBits(n: number, k: number): number {
	if (!Number.isFinite(n) || !Number.isFinite(k)) return Number.POSITIVE_INFINITY
	if (k < 1) return 1
	// A number x has ⌊log₂ x⌋ + 1 bits.
	return Math.min(n, k * Math.log2(n) - stirlingBits(k)) + 1
}
