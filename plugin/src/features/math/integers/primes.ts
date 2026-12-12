/*
	──────────────────────────────
	   Primes
	──────────────────────────────
	Primality, the next and previous prime, and counting the primes up to a bound, on whole numbers of
	any size (bigints). Pure: no value kinds, no errors in Sheets' sense. The functions in
	`functions/number-theory.ts` decide what may run while a note is typed and what runs as a job.

	→ KEY: below 3.3·10²⁴ `isPrime` is a proof (Miller–Rabin with the first 13 primes as bases, which is
	  deterministic that far). Above it, it is the Baillie–PSW test: no number is known that it gets
	  wrong, and none exists below 2⁶⁴; Mathematica, PARI and SymPy answer the same way.
	→ GOTCHA: `primeCount` works in floats. Every value it holds is a count or a quotient of `n`, so it is
	  exact while `n` stays below 2⁵³; `maxPrimeCount` keeps it far below that, for time and memory.
*/

/** Below this, the first 13 primes as Miller–Rabin bases decide primality exactly (Sorenson and Webster, 2015). */
const deterministicBound = 3_317_044_064_679_887_385_961_981n

/** The Miller–Rabin bases that are deterministic below `deterministicBound`. */
const deterministicBases = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n]

/**
 * The largest bound `primeCount` counts to: about 1.5 s on a desktop, and its two tables hold 2·√n floats (16 MB).
 * Each tenfold costs about five times the time, so 10¹³ would pass a phone's time limit, and on the main-thread
 * fallback, where nothing interrupts a job, freeze typing for that long.
 */
export const maxPrimeCount = 1e12

/**
 * @description The primes below a bound, by the sieve of Eratosthenes.
 * @param limit - the bound, exclusive; a small number (the table is `limit` bytes)
 * @returns the primes in increasing order
 */
export function primesBelow(limit: number): number[] {
	const composite = new Uint8Array(Math.max(limit, 2))
	const primes: number[] = []
	for (let i = 2; i < limit; i++) {
		if (composite[i]) continue
		primes.push(i)
		for (let j = i * i; j < limit; j += i) composite[j] = 1
	}
	return primes
}

/** The primes below 2¹⁶, which trial division tries first: whatever survives them has no factor below 2¹⁶. */
export const smallPrimes: readonly number[] = primesBelow(1 << 16)

/** The same primes as bigints, for dividing a bigint without converting on every step. */
const smallPrimesBig: readonly bigint[] = smallPrimes.map(BigInt)

/** The primes `isPrime` divides by before any power test: a cheap filter that settles most composites. */
const filterPrimes = smallPrimesBig.slice(0, 168)

/** `x mod m`, never negative (bigint `%` keeps the dividend's sign). */
export function modulo(x: bigint, m: bigint): bigint {
	const rest = x % m
	return rest < 0n ? rest + m : rest
}

/**
 * @description `base^exponent mod modulus` by repeated squaring.
 * @param base - any whole number; reduced first
 * @param exponent - ≥ 0
 * @param modulus - ≥ 1
 * @returns the power in 0 … modulus − 1
 */
export function powerMod(base: bigint, exponent: bigint, modulus: bigint): bigint {
	if (modulus === 1n) return 0n
	let result = 1n
	let square = modulo(base, modulus)
	let rest = exponent
	while (rest > 0n) {
		if (rest & 1n) result = (result * square) % modulus
		rest >>= 1n
		if (rest > 0n) square = (square * square) % modulus
	}
	return result
}

/**
 * @description The whole square root, rounded down, by Newton's method on bigints.
 * @param n - ≥ 0
 * @returns the largest r with r² ≤ n
 */
export function integerSquareRoot(n: bigint): bigint {
	if (n < 2n) return n
	// A start above the root (2^⌈bits/2⌉), from which Newton's steps only fall.
	let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2))
	for (;;) {
		const next = (x + n / x) >> 1n
		if (next >= x) return x
		x = next
	}
}

/**
 * @description One strong probable-prime (Miller–Rabin) round.
 * @param n - odd, > 2
 * @param base - 2 ≤ base < n
 * @returns false when `base` proves `n` composite; true when `n` is a strong probable prime to it
 */
export function strongProbablePrime(n: bigint, base: bigint): boolean {
	let odd = n - 1n
	let twos = 0
	while ((odd & 1n) === 0n) {
		odd >>= 1n
		twos++
	}
	let x = powerMod(base, odd, n)
	if (x === 1n || x === n - 1n) return true
	for (let i = 1; i < twos; i++) {
		x = (x * x) % n
		if (x === n - 1n) return true
		if (x === 1n) return false
	}
	return false
}

/**
 * @description The Jacobi symbol (a / n).
 * @param a - any whole number
 * @param n - odd, > 0
 * @returns −1, 0 or 1
 */
export function jacobi(a: bigint, n: bigint): number {
	let top = modulo(a, n)
	let bottom = n
	let sign = 1
	while (top !== 0n) {
		while ((top & 1n) === 0n) {
			top >>= 1n
			// (2 / n) is −1 exactly when n is 3 or 5 mod 8.
			const rest = bottom & 7n
			if (rest === 3n || rest === 5n) sign = -sign
		}
		;[top, bottom] = [bottom, top]
		// Quadratic reciprocity: the sign flips when both are 3 mod 4.
		if ((top & 3n) === 3n && (bottom & 3n) === 3n) sign = -sign
		top %= bottom
	}
	return bottom === 1n ? sign : 0
}

/** `x / 2 mod n` for odd n: add n first when x is odd, so the halving is exact. */
function half(x: bigint, n: bigint): bigint {
	return ((x & 1n) === 0n ? x : x + n) >> 1n
}

/**
 * @description The strong Lucas probable-prime test with Selfridge's parameters (method A), the second
 * half of Baillie–PSW.
 * @param n - odd, > 2, and not a perfect square (no parameter D exists for a square)
 * @returns false when `n` is proved composite; true when it is a strong Lucas probable prime
 */
export function strongLucasProbablePrime(n: bigint): boolean {
	// D is the first of 5, −7, 9, −11, … with (D / n) = −1.
	let d = 5n
	for (;;) {
		const symbol = jacobi(d, n)
		if (symbol === -1) break
		// A shared factor (other than n itself) proves n composite.
		if (symbol === 0 && (d < 0n ? -d : d) !== n) return false
		d = d > 0n ? -(d + 2n) : -d + 2n
	}
	const p = 1n
	const q = (1n - d) / 4n

	// n + 1 = odd · 2^twos.
	let odd = n + 1n
	let twos = 0
	while ((odd & 1n) === 0n) {
		odd >>= 1n
		twos++
	}

	// U_k, V_k and Q^k mod n by the binary method, from U_1 = 1, V_1 = P.
	let u = 1n
	let v = p
	let qk = modulo(q, n)
	const bits = odd.toString(2)
	for (let i = 1; i < bits.length; i++) {
		u = (u * v) % n
		v = modulo(v * v - 2n * qk, n)
		qk = (qk * qk) % n
		if (bits[i] === '1') {
			const nextU = half(modulo(p * u + v, n), n)
			v = half(modulo(d * u + p * v, n), n)
			u = nextU
			qk = modulo(qk * q, n)
		}
	}
	if (u === 0n || v === 0n) return true
	for (let r = 1; r < twos; r++) {
		v = modulo(v * v - 2n * qk, n)
		if (v === 0n) return true
		qk = (qk * qk) % n
	}
	return false
}

/**
 * @description Whether a whole number is prime. Negative numbers, 0 and 1 are not.
 * @param n - any whole number
 * @returns the answer: proved below `deterministicBound`, by Baillie–PSW above it (see the header)
 * @example isPrime(2n ** 61n - 1n) // true
 */
export function isPrime(n: bigint): boolean {
	if (n < 2n) return false
	for (const prime of filterPrimes) {
		if (n === prime) return true
		if (n % prime === 0n) return false
	}
	// No factor up to 997, so anything below 997² is prime.
	if (n < 994_009n) return true
	if (n < deterministicBound) return deterministicBases.every((base) => strongProbablePrime(n, base))
	if (!strongProbablePrime(n, 2n)) return false
	const root = integerSquareRoot(n)
	return root * root !== n && strongLucasProbablePrime(n)
}

/**
 * @description The smallest prime greater than `n`.
 * @param n - any whole number
 * @returns a prime > n (2 for anything below 2)
 */
export function nextPrime(n: bigint): bigint {
	if (n < 2n) return 2n
	let candidate = n + 1n
	if (candidate > 2n && (candidate & 1n) === 0n) candidate++
	while (!isPrime(candidate)) candidate += 2n
	return candidate
}

/**
 * @description The largest prime less than `n`.
 * @param n - any whole number
 * @returns a prime < n, or null when there is none (n ≤ 2)
 */
export function previousPrime(n: bigint): bigint | null {
	if (n <= 2n) return null
	if (n === 3n) return 2n
	let candidate = n - 1n
	if ((candidate & 1n) === 0n) candidate--
	while (!isPrime(candidate)) candidate -= 2n
	return candidate
}

/**
 * @description How many primes are at most `n` (π(n)), by Lucy Hedgehog's method: about n^¾ steps and
 * 2·√n floats of memory.
 * @param n - a whole number, at most `maxPrimeCount`
 * @returns π(n); 0 below 2
 * @example primeCount(100) // 25
 */
export function primeCount(n: number): number {
	if (n < 2) return 0
	const root = Math.floor(Math.sqrt(n))
	// small[v] is the count for v ≤ root; large[i] for n / i (rounded down), i ≤ root. They start as the
	// count of 2 … v, and sieving out each prime p leaves the numbers with no factor below p.
	const small = new Float64Array(root + 1)
	const large = new Float64Array(root + 1)
	for (let v = 1; v <= root; v++) {
		small[v] = v - 1
		large[v] = Math.floor(n / v) - 1
	}
	for (let p = 2; p <= root; p++) {
		if (small[p] === small[p - 1]) continue
		const below = small[p - 1]
		const square = p * p
		const end = Math.min(root, Math.floor(n / square))
		for (let i = 1; i <= end; i++) {
			const d = i * p
			large[i] -= (d <= root ? large[d] : small[Math.floor(n / d)]) - below
		}
		for (let v = root; v >= square; v--) small[v] -= small[Math.floor(v / p)] - below
	}
	return large[1]
}

/**
 * @description Divides out the primes below 2¹⁶.
 * @param n - ≥ 1
 * @returns the prime factors found, with their powers, in increasing order, and what is left: 1, or a
 *   number with no prime factor below 2¹⁶ (so a prime when it is below 2³²)
 */
export function divideOutSmallPrimes(n: bigint): { found: [bigint, number][]; rest: bigint } {
	const found: [bigint, number][] = []
	let rest = n
	// Below 2⁵³ floats divide exactly and far faster than bigints.
	if (rest <= BigInt(Number.MAX_SAFE_INTEGER)) {
		let small = Number(rest)
		for (const prime of smallPrimes) {
			// Past √small, what is left has no smaller factor: it is 1 or a prime.
			if (prime * prime > small) break
			if (small % prime !== 0) continue
			let power = 0
			while (small % prime === 0) {
				small /= prime
				power++
			}
			found.push([BigInt(prime), power])
		}
		rest = BigInt(small)
	} else {
		for (const prime of smallPrimesBig) {
			if (rest % prime !== 0n) continue
			let power = 0
			while (rest % prime === 0n) {
				rest /= prime
				power++
			}
			found.push([prime, power])
		}
	}
	// No factor below 2¹⁶ and below (2¹⁶)²: prime, whether the loop stopped early or ran through.
	if (rest > 1n && rest < 1n << 32n) {
		found.push([rest, 1])
		rest = 1n
	}
	return { found, rest }
}
