/*
	Whole-number jobs: primality, factorisation and the rest of number theory on numbers too large to
	work out while a note is typed. Runs only inside the maths worker (see `worker/main.ts`). The
	algorithms are Oxidian's own (`math/integers/`), with no library, so the plugin uses the same code
	on the main thread for small numbers.

	→ KEY: arguments and answers are bigints and plain data, which structured clone carries as they are.
	  Each function in `functions/number-theory.ts` checks its arguments before posting a job, so a job
	  only ever gets numbers its algorithm takes, and none larger than its `max…` limits there.
	→ GOTCHA: where workers are refused these run on the main thread, and nothing interrupts them
	  (`engines/host.ts`). So every job here is bounded by those size limits, and factorising by its
	  rho budget, to a few seconds: never by the time limit alone.
*/

import { factorize, jobRhoSteps } from '../../integers/factor'
import { isPrime, nextPrime, previousPrime, primeCount } from '../../integers/primes'
import { binomial, factorial, modularInverse, modularPower } from '../../integers/sequences'
import type { JobTable } from '../../worker/serve'

export default {
	/** @returns whether n is prime (`isPrime`) */
	'integers.isPrime': (n: bigint) => isPrime(n),
	/** @returns n's primes with their powers, smallest first, for n ≥ 2; null when rho's budget ran out (`factorize`) */
	'integers.factorize': (n: bigint) => factorize(n, jobRhoSteps(n.toString(2).length)),
	/** @returns the smallest prime above n */
	'integers.nextPrime': (n: bigint) => nextPrime(n),
	/** @returns the largest prime below n, for n > 2 */
	'integers.previousPrime': (n: bigint) => previousPrime(n),
	/** @returns how many primes are at most n, for n up to `maxPrimeCount` */
	'integers.primeCount': (n: number) => primeCount(n),
	/** @returns base^exponent mod modulus (modulus ≥ 1), or null for a negative exponent of a base with no inverse */
	'integers.modularPower': (base: bigint, exponent: bigint, modulus: bigint) => modularPower(base, exponent, modulus),
	/** @returns the inverse of a modulo m (m ≥ 1), or null when there is none */
	'integers.modularInverse': (a: bigint, m: bigint) => modularInverse(a, m),
	/** @returns n! for n ≥ 0 */
	'integers.factorial': (n: bigint) => factorial(n),
	/** @returns C(n, k) for 0 ≤ k ≤ n */
	'integers.binomial': (n: bigint, k: bigint) => binomial(n, k)
} satisfies JobTable
