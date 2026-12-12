/*
	──────────────────────────────
	   Number theory
	──────────────────────────────
	ISPRIME, FACTORINT, NEXTPRIME, PREVPRIME, PRIMEPI, MODPOW, MODINV, TOTIENT, DIVISORS and FIBONACCI
	(all Oxidian names: Google Sheets has none of them). The algorithms are `math/integers/`; this file
	reads the arguments, decides what may be worked out while a note is typed, and hands the rest to a
	job (`engines/jobs/integers.ts`), whose answer shows as "working…" until it arrives.

	→ KEY: they take whole numbers, as Sheets' FACT does: a decimal is truncated toward zero. A decimal
	  above 2⁵³ has already lost digits (`2^61 - 1` is 2305843009213693952), so it is `#NUM!` with a
	  pointer to EXACTLY; an exact value (`EXACTLY(2^61 - 1)`, an exact variable) may have any size.
	→ KEY: an answer is exact when an argument was exact or the call is inside EXACTLY, and a decimal
	  otherwise, as everywhere (Math Q5). FACTORINT's answer is always exact: a factorisation that showed
	  a prime near 2⁵³ to 12 digits would name a different number.
	→ GOTCHA: what runs while typing is bounded by size (the `main…` limits below, each a millisecond or
	  so on a desktop); anything larger is a job, however quick it might turn out. FIBONACCI alone is
	  never a job: its answer can't pass `maxExactBits`, and fast doubling reaches that in a few ms.
	→ GOTCHA: a job is bounded too (the `max…` limits, each a second or two): where workers are refused,
	  jobs run on the main thread and nothing interrupts them (`engines/host.ts`). Past a limit the answer
	  is `#NUM!`, saying so.
*/

import { define, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { err, mapScalars, toNumber, toScalar, type Scalar, type Value } from '../../sheets/engine/values'
import { busyError, isCellError, type CellError } from '../../sheets/model'
import { factorize, divisorCount, divisors, totient, type PrimePower } from '../integers/factor'
import { isPrime, maxPrimeCount, nextPrime, previousPrime, primeCount } from '../integers/primes'
import { fibonacci, modularInverse, modularPower } from '../integers/sequences'
import { mathJobs } from '../jobs'
import { bitLength, maxExactBits } from '../kinds/exact'
import { exact, expression, isRich } from '../value'
import type { SymNode } from '../symbolic/node'

/** ISPRIME works numbers up to this many bits out while typing (a 2⁵¹²-sized one takes about 1 ms). */
export const mainPrimeBits = 512

/** NEXTPRIME and PREVPRIME search near numbers up to this many bits while typing. */
export const mainSearchBits = 64

/** Numbers up to this many bits are factored while typing, if rho needs no more than `mainRhoSteps`. */
export const mainFactorBits = 128

/** Rho steps a factorisation may take while typing (well under 1 ms); past them it is a job. */
export const mainRhoSteps = 2000

/** PRIMEPI counts up to this bound while typing (about 1.5 ms); above it, up to `maxPrimeCount`, it is a job. */
export const mainPrimeCount = 1e7

/** MODPOW's cost while typing, as exponent bits × (modulus bits)²; past it it is a job. */
export const mainPowerCost = 2 ** 28

/** MODPOW's exponent while typing, in bits: each bit costs a squaring however small the modulus. */
export const mainPowerBits = 1024

/** MODINV and MODPOW's inverse work moduli up to this many bits out while typing. */
export const mainInverseBits = 4096

/** The most divisors DIVISORS lists: they are listed again on each evaluation, so a few ms at most. */
export const maxDivisors = 10_000

/** The largest number ISPRIME tests and FACTORINT, TOTIENT and DIVISORS factor, in bits (a test takes about 1 s). */
export const maxPrimeBits = 8192

/** The largest number NEXTPRIME and PREVPRIME search near, in bits (a search tests dozens of numbers). */
export const maxSearchBits = 2048

/** MODPOW's largest cost in a job, as exponent bits × (modulus bits)² (about 1 s). */
export const maxPowerCost = 2 ** 38

/** The largest modulus MODINV and a negative MODPOW invert in a job, in bits (about 1 s). */
export const maxInverseBits = 2 ** 17

/** The largest n whose Fibonacci number fits a decimal; above it the decimal answer is `#NUM!`, as FACT(171) is. */
const maxDecimalFibonacci = 1476

/*
	──────────────────────────────
	          Arguments
	──────────────────────────────
*/

/** A whole-number argument: its value, and whether it was exact (so the answer is too). */
interface Whole {
	value: bigint
	exact: boolean
}

/**
 * @description An argument as a whole number, truncated toward zero.
 * @param value - one argument's value
 * @param name - the function, for messages
 * @param position - the argument's place, from 1, for messages
 * @returns the number, or the error it is: Sheets' coercion error, or `#NUM!` for a decimal past 2⁵³
 */
function wholeOf(value: Scalar, name: string, position: number): Whole | CellError {
	if (isCellError(value)) return value
	if (isRich(value) && value.kind === 'exact') return { value: value.num / value.den, exact: true }
	const number = toNumber(value, name, position)
	if (isCellError(number)) return number
	if (!Number.isFinite(number)) return err('#NUM!', `Function ${name} parameter ${position} must be a finite number.`)
	const whole = Math.trunc(number)
	if (!Number.isSafeInteger(whole)) {
		return err(
			'#NUM!',
			`Function ${name} parameter ${position} is past 2^53, where a decimal has already lost digits. Write it with EXACTLY to keep every digit: ${name}(EXACTLY(2^61 - 1)).`
		)
	}
	return { value: BigInt(whole), exact: false }
}

/** A whole-number answer: exact when it must be (see the header), else the nearest decimal. */
function answerOf(value: bigint, exactly: boolean): Scalar {
	return exactly ? exact(value) : Number(value)
}

/** The absolute value of a bigint. */
const magnitude = (value: bigint): bigint => (value < 0n ? -value : value)

/**
 * @description A function of whole numbers, applied cell by cell over ranges and arrays, with the exact
 * implementation EXACTLY uses (`FunctionDefinition.exact`).
 * @param signature - Sheets style, as `define` takes it
 * @param description - one sentence for autocomplete
 * @param answer - the answer for one set of whole arguments; `exactly` says the answer must be exact
 */
function wholeFunction(signature: string, description: string, answer: (args: bigint[], exactly: boolean, name: string) => Scalar): FunctionDefinition {
	const name = signature.slice(0, signature.indexOf('('))
	const run =
		(exactMode: boolean) =>
		(args: Value[]): Value =>
			mapScalars(args, (scalars) => {
				const wholes: bigint[] = []
				let exactly = exactMode
				for (let i = 0; i < scalars.length; i++) {
					const whole = wholeOf(scalars[i], name, i + 1)
					if (isCellError(whole)) return whole
					wholes.push(whole.value)
					exactly ||= whole.exact
				}
				return answer(wholes, exactly, name)
			})
	return define('Math', signature, description, run(false), { exact: run(true), engine: 'worker' })
}

/*
	──────────────────────────────
	          Jobs
	──────────────────────────────
*/

/**
 * @description A job's answer as a formula value, as `jobValue` (`job-function.ts`) gives one, except that the
 * job answers plain data (bigints, pairs), which `finish` turns into the value.
 * Side effects: a job not asked for before is posted to the maths engine.
 * @param fn - the job's name in `engines/jobs/integers.ts`
 * @param args - its arguments: bigints and numbers
 * @param finish - the value for the job's answer
 * @returns that value; `#BUSY!` with the job while it is worked out; `#VALUE!` with the job's error;
 *   `#N/A` when no maths engine runs
 */
export function integerJob<T, R extends Value = Scalar>(fn: string, args: unknown[], finish: (answer: T) => R): R | CellError {
	const jobs = mathJobs()
	if (!jobs) return err('#N/A', 'The maths engine isn’t running.')
	const answer = jobs.result(fn, args)
	if (answer.state === 'done') return finish(answer.value as T)
	if (answer.state === 'failed') return err('#VALUE!', answer.error)
	return busyError(answer.job, answer.message)
}

/**
 * @description The factorisation of a whole number ≥ 2, then `finish` on it: worked out at once when it is
 * small and quick, else by a job.
 */
function withFactors<R extends Value>(n: bigint, name: string, finish: (powers: PrimePower[]) => R): R | CellError {
	const bits = bitLength(n)
	if (bits > maxPrimeBits) return tooLarge(name, maxPrimeBits)
	const quick = bits <= mainFactorBits ? factorize(n, mainRhoSteps) : null
	if (quick) return finish(quick)
	return integerJob<PrimePower[] | null, R | CellError>('integers.factorize', [n], (powers) =>
		powers
			? finish(powers)
			: err('#NUM!', `Function ${name}: no factor of this number was found in a few seconds. It finds primes of up to about 13 digits in that time; this number's smallest are larger.`)
	)
}

/** The error for a number past a job's size limit (see the header). */
function tooLarge(name: string, bits: number): CellError {
	return err('#NUM!', `Function ${name} takes numbers of up to ${bits} bits (about ${Math.floor(bits * Math.log10(2))} digits): a larger one would take too long.`)
}

/** `MOD`'s rule for a remainder: the sign of the modulus (Sheets' MOD(-1, 5) is 4, MOD(1, -5) is -4). */
function signedAs(rest: bigint, modulus: bigint): bigint {
	return modulus < 0n && rest !== 0n ? rest + modulus : rest
}

/*
	──────────────────────────────
	   Answers
	──────────────────────────────
*/

/**
 * @description A factorisation as an expression, `2^3 * 3^2 * 5`; a prime (or 1) is that number itself.
 * Its numbers are always exact values, so every digit shows, even of a prime near 2⁵³.
 * @param negative - whether the number is negative: a factor −1 leads
 * @param powers - the primes and powers, smallest first
 */
export function factorisationValue(negative: boolean, powers: readonly PrimePower[]): Scalar {
	if (powers.length === 0) return exact(negative ? -1n : 1n)
	if (powers.length === 1 && powers[0][1] === 1) return exact(negative ? -powers[0][0] : powers[0][0])
	const leaf = (value: bigint): SymNode => ({ type: 'value', value: exact(value) })
	const factors = powers.map(
		([prime, power]): SymNode => (power === 1 ? leaf(prime) : { type: 'binary', op: '^', left: leaf(prime), right: leaf(BigInt(power)) })
	)
	if (negative) factors.unshift(leaf(-1n))
	return expression(factors.reduce((product, factor) => ({ type: 'binary', op: '*', left: product, right: factor })))
}

/**
 * @description DIVISORS's answer: the divisors as a column, or the one divisor of 1.
 * @returns the column, or `#NUM!` when there are more than `maxDivisors`
 */
function divisorList(powers: readonly PrimePower[], exactly: boolean): Value {
	const count = divisorCount(powers)
	if (count > maxDivisors) return err('#NUM!', `Function DIVISORS: the number has ${count} divisors, more than the ${maxDivisors} it lists.`)
	const column = divisors(powers).map((divisor) => [answerOf(divisor, exactly)])
	return column.length === 1 ? column[0][0] : column
}

/** The Oxidian number-theory functions. */
export const numberTheoryFunctions: FunctionDefinition[] = [
	wholeFunction('ISPRIME(value)', 'Whether a whole number is prime.', ([n]) => {
		const bits = bitLength(n)
		if (bits <= mainPrimeBits) return isPrime(n)
		if (bits > maxPrimeBits) return tooLarge('ISPRIME', maxPrimeBits)
		return integerJob<boolean>('integers.isPrime', [n], (prime) => prime)
	}),

	wholeFunction('FACTORINT(value)', 'A whole number as a product of primes, as 2^3 * 3^2 * 5.', ([n], _exactly, name) => {
		if (n === 0n) return err('#NUM!', `Function ${name} parameter 1 cannot be zero: 0 has no factorisation.`)
		const size = magnitude(n)
		if (size === 1n) return exact(n)
		return withFactors(size, name, (powers) => factorisationValue(n < 0n, powers))
	}),

	wholeFunction('NEXTPRIME(value)', 'The smallest prime greater than a number.', ([n], exactly) => {
		const bits = bitLength(n)
		if (bits <= mainSearchBits) return answerOf(nextPrime(n), exactly)
		if (bits > maxSearchBits) return tooLarge('NEXTPRIME', maxSearchBits)
		return integerJob<bigint>('integers.nextPrime', [n], (prime) => answerOf(prime, exactly))
	}),

	wholeFunction('PREVPRIME(value)', 'The largest prime less than a number.', ([n], exactly, name) => {
		if (n <= 2n) return err('#NUM!', `Function ${name} parameter 1 must be greater than 2: no prime is less than 2.`)
		const bits = bitLength(n)
		if (bits <= mainSearchBits) return answerOf(previousPrime(n) as bigint, exactly)
		if (bits > maxSearchBits) return tooLarge(name, maxSearchBits)
		return integerJob<bigint>('integers.previousPrime', [n], (prime) => answerOf(prime, exactly))
	}),

	wholeFunction('PRIMEPI(value)', 'How many primes are less than or equal to a number.', ([n], exactly, name) => {
		if (n > BigInt(maxPrimeCount)) return err('#NUM!', `Function ${name} counts primes up to 10^12; parameter 1 is larger.`)
		const bound = Number(n)
		if (bound <= mainPrimeCount) return answerOf(BigInt(primeCount(bound)), exactly)
		return integerJob<number>('integers.primeCount', [bound], (count) => answerOf(BigInt(count), exactly))
	}),

	wholeFunction(
		'MODPOW(base, exponent, modulus)',
		'A whole number to a whole power, modulo another, worked out without the full power.',
		([base, power, modulus], exactly, name) => {
			if (modulus === 0n) return err('#DIV/0!', `Function ${name} parameter 3 cannot be zero.`)
			const size = magnitude(modulus)
			const finish = (rest: bigint | null): Scalar =>
				rest === null
					? err('#NUM!', `Function ${name}: ${base} has no inverse modulo ${modulus}, so it has no negative power.`)
					: answerOf(signedAs(rest, modulus), exactly)
			const powerBits = bitLength(power)
			const modulusBits = bitLength(size)
			// Squarings cost about the square of the modulus's words, and never less than one word's.
			const cost = powerBits * Math.max(modulusBits, 64) ** 2
			const quick = powerBits <= mainPowerBits && cost <= mainPowerCost && modulusBits <= mainInverseBits
			if (quick) return finish(modularPower(base, power, size))
			if (cost > maxPowerCost || modulusBits > maxInverseBits) return err('#NUM!', `Function ${name}: an exponent and modulus this large would take too long.`)
			return integerJob<bigint | null>('integers.modularPower', [base, power, size], finish)
		}
	),

	wholeFunction('MODINV(value, modulus)', 'The whole number that multiplied by a value gives 1, modulo another.', ([value, modulus], exactly, name) => {
		if (modulus === 0n) return err('#DIV/0!', `Function ${name} parameter 2 cannot be zero.`)
		const size = magnitude(modulus)
		const finish = (inverse: bigint | null): Scalar =>
			inverse === null
				? err('#NUM!', `Function ${name}: ${value} and ${modulus} share a factor, so ${value} has no inverse modulo ${modulus}.`)
				: answerOf(signedAs(inverse, modulus), exactly)
		const bits = bitLength(size)
		if (bits <= mainInverseBits) return finish(modularInverse(value, size))
		if (bits > maxInverseBits) return tooLarge(name, maxInverseBits)
		return integerJob<bigint | null>('integers.modularInverse', [value, size], finish)
	}),

	wholeFunction('TOTIENT(value)', "Euler's totient: how many whole numbers from 1 to a number share no factor with it.", ([n], exactly, name) => {
		if (n < 1n) return err('#NUM!', `Function ${name} parameter 1 must be at least 1.`)
		if (n === 1n) return answerOf(1n, exactly)
		return withFactors(n, name, (powers) => answerOf(totient(powers), exactly))
	}),

	divisorsFunction(),

	wholeFunction('FIBONACCI(n)', 'The n-th Fibonacci number: 0, 1, 1, 2, 3, 5, 8…', ([n], exactly, name) => {
		const size = magnitude(n)
		if (!exactly) {
			// A decimal holds Fibonacci numbers up to F(1476); past it, as FACT(171), the answer is #NUM!.
			if (size > BigInt(maxDecimalFibonacci))
				return err('#NUM!', `Function ${name}: the answer is too large for a decimal. Inside EXACTLY it keeps every digit.`)
			return Number(fibonacci(n))
		}
		// F(n) has about 0.694·n bits.
		if (Number(size) * 0.6943 > maxExactBits) return err('#NUM!', `Function ${name}: the answer would have more than 60,000 digits, too many to show exactly.`)
		return exact(fibonacci(n))
	})
]

/**
 * DIVISORS, which answers a column for one number, so it doesn't work cell by cell: a range gives the
 * divisors of its first value, as Sheets' single-value functions read one.
 */
function divisorsFunction(): FunctionDefinition {
	const name = 'DIVISORS'
	const run =
		(exactMode: boolean) =>
		([arg]: Value[]): Value => {
			const whole = wholeOf(toScalar(arg), name, 1)
			if (isCellError(whole)) return whole
			if (whole.value === 0n) return err('#NUM!', `Function ${name} parameter 1 cannot be zero: every whole number divides 0.`)
			const exactly = exactMode || whole.exact
			const size = magnitude(whole.value)
			if (size === 1n) return answerOf(1n, exactly)
			return withFactors(size, name, (powers) => divisorList(powers, exactly))
		}
	return define('Math', 'DIVISORS(value)', 'Every positive divisor of a whole number, smallest first, as a column.', run(false), {
		exact: run(true),
		engine: 'worker'
	})
}

/** The number-theory functions' names, for whatever must recognise a call to one. */
export const numberTheoryNames: ReadonlySet<string> = new Set(numberTheoryFunctions.map((definition) => definition.name))
