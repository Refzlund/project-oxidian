/*
	The whole-number jobs as the worker runs them. Where workers are refused they run on the main thread,
	where nothing interrupts them (`engines/host.ts`), so each must end on its own.
*/

import { describe, expect, test } from 'bun:test'
import jobs from './integers'

describe('integers jobs', () => {
	test('answer plain data: booleans, bigints, prime-power pairs', () => {
		expect(jobs['integers.isPrime'](2n ** 127n - 1n)).toBe(true)
		expect(jobs['integers.factorize'](2n ** 64n + 1n)).toEqual([
			[274177n, 1],
			[67280421310721n, 1]
		])
		expect(jobs['integers.nextPrime'](10n ** 30n)).toBe(10n ** 30n + 57n)
		expect(jobs['integers.modularPower'](3n, -1n, 11n)).toBe(4n)
		expect(jobs['integers.modularInverse'](6n, 9n)).toBeNull()
	})

	test('a factorisation too hard to finish ends on its own, answering null, rather than running for ever', () => {
		// Two 62-bit primes: rho would need about 2³¹ steps; the job's budget is a few million.
		const started = performance.now()
		expect(jobs['integers.factorize']((2n ** 61n - 1n) * 4_611_686_018_427_387_847n)).toBeNull()
		expect(performance.now() - started).toBeLessThan(15_000)
	}, 30_000)
})
