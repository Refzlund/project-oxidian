/*
	Fibonacci numbers, factorials, binomials, modular inverses and powers, against plain loops; and the
	size bounds the functions decide with, against the real sizes.
*/

import { describe, expect, test } from 'bun:test'
import { binomial, binomialBits, factorial, factorialBits, fibonacci, modularInverse, modularPower, rangeProduct } from './sequences'

/** The size of a bigint in bits. */
const bits = (value: bigint): number => value.toString(2).length

describe('fibonacci', () => {
	test('agrees with the recurrence from −60 to 600', () => {
		const forward = [0n, 1n]
		for (let i = 2; i <= 600; i++) forward.push(forward[i - 1] + forward[i - 2])
		for (let n = 0; n <= 600; n++) expect(fibonacci(BigInt(n))).toBe(forward[n])
		// F(−n) = (−1)ⁿ⁺¹ F(n): 1, −1, 2, −3, 5…
		for (let n = 1; n <= 60; n++) expect(fibonacci(BigInt(-n))).toBe(n % 2 === 0 ? -forward[n] : forward[n])
	})

	test('a large one, checked by the identity F(2n) = F(n)·(F(n−1) + F(n+1))', () => {
		const n = 12_345n
		expect(fibonacci(2n * n)).toBe(fibonacci(n) * (fibonacci(n - 1n) + fibonacci(n + 1n)))
	})
})

describe('factorials and binomials', () => {
	test('factorial and rangeProduct agree with a loop', () => {
		let product = 1n
		for (let n = 0n; n <= 300n; n++) {
			if (n > 0n) product *= n
			expect(factorial(n)).toBe(product)
		}
		expect(rangeProduct(5n, 4n)).toBe(1n)
		expect(rangeProduct(10n, 40n)).toBe(factorial(40n) / factorial(9n))
	})

	test("binomial agrees with Pascal's triangle", () => {
		let row = [1n]
		for (let n = 0; n <= 120; n++) {
			for (let k = 0; k <= n; k++) expect(binomial(BigInt(n), BigInt(k))).toBe(row[k])
			row = [1n, ...row.slice(1).map((value, i) => value + row[i]), 1n]
		}
	})

	test('the size bounds are never below the real size, and close to it', () => {
		for (const n of [2, 3, 10, 100, 1000, 5000, 20_000]) {
			const real = bits(factorial(BigInt(n)))
			expect(factorialBits(n)).toBeGreaterThanOrEqual(real)
			expect(factorialBits(n) - real).toBeLessThan(3)
		}
		for (const [n, k] of [
			[10, 3],
			[100, 50],
			[1000, 1],
			[2000, 1000],
			[10 ** 9, 20],
			[50_000, 25_000]
		]) {
			const real = bits(binomial(BigInt(n), BigInt(k)))
			expect(binomialBits(n, k)).toBeGreaterThanOrEqual(real)
		}
		expect(factorialBits(Number(10n ** 400n))).toBe(Number.POSITIVE_INFINITY)
		expect(binomialBits(Number(10n ** 400n), 10)).toBe(Number.POSITIVE_INFINITY)
		expect(binomialBits(100, 0)).toBe(1)
	})
})

describe('modular arithmetic', () => {
	test('modularInverse agrees with a search, and is null when there is none', () => {
		for (let m = 1n; m <= 60n; m++) {
			for (let a = -70n; a <= 70n; a++) {
				let found: bigint | null = null
				for (let x = 0n; x < m; x++) if ((((a * x - 1n) % m) + m) % m === 0n) found ??= x
				expect(modularInverse(a, m)).toBe(found)
			}
		}
		expect(modularInverse(3n, 11n)).toBe(4n)
		expect(modularInverse(6n, 9n)).toBeNull()
	})

	test('modularPower takes negative exponents as powers of the inverse', () => {
		expect(modularPower(7n, 128n, 13n)).toBe(3n)
		expect(modularPower(3n, -1n, 11n)).toBe(4n)
		expect(modularPower(3n, -2n, 11n)).toBe(5n)
		expect(modularPower(6n, -1n, 9n)).toBeNull()
		expect(modularPower(2n, 10n ** 30n, 10n ** 9n + 7n)).toBe(modularPower(2n, 10n ** 30n % (10n ** 9n + 6n), 10n ** 9n + 7n))
	})
})
