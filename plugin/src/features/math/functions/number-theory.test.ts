/*
	The number-theory functions as formulas see them: how they read whole numbers, when an answer is exact,
	their errors, which numbers are worked out while typing and which go to a job (answered here by the real
	job table, `engines/jobs/integers.ts`), FACT and COMBIN past their old limits, and every place the
	Math epic's "Works everywhere" table names.
*/

import { afterEach, describe, expect, test } from 'bun:test'
import { readCell } from '../../charts/resolve-data'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import { isBusy } from '../../sheets/model'
import { answerText } from '../../variables/render'
import { evaluateNote, type NoteContext } from '../../variables/evaluate'
import { evaluateFormula } from '../../variables/spreadsheet-functions'
import type { Resolver, Result } from '../../variables/expression'
import { nextVariables } from '../../variables/frontmatter'
import { scan } from '../../variables/scan'
import integerJobs from '../engines/jobs/integers'
import { factorial } from '../integers/sequences'
import { mathJobsFixture } from '../jobs-fixture'
import { exact, isRich } from '../value'
import { shownInCell } from '../value-text'
import {
	mainFactorBits,
	mainPowerBits,
	mainPowerCost,
	mainPrimeBits,
	mainPrimeCount,
	mainSearchBits,
	maxDivisors,
	maxInverseBits,
	maxPowerCost,
	maxPrimeBits,
	maxSearchBits
} from './number-theory'

const context: NoteContext = { external: () => ({ error: 'No such note' }), isThisNote: () => false }

/** Each calculation's result in a note: its value, or its error. */
function results(note: string): Result[] {
	return evaluateNote(scan(note), context).answers.map((answer) => answer.result)
}

/** One calculation's result. */
const result = (calculation: string): Result => results(`${calculation} =`)[0]

/** One calculation's answer as the note shows it, without the leading space. */
function shown(calculation: string): string | null {
	return answerText(evaluateNote(scan(`${calculation} =`), context).answers[0])?.trimStart() ?? null
}

/** The message of a note result's error, or null when it has a value (a note's result carries no code). */
const messageOf = (outcome: Result): string | null => ('error' in outcome ? outcome.error : null)

/** The error code a formula gives in a spreadsheet cell, or null when it has a value. */
function code(formula: string): string | null {
	const value = valueOf(workbookWith({ A1: `=${formula}` }), 'A1')
	return typeof value === 'object' && value !== null && 'error' in value ? value.error : null
}

let engine: ReturnType<typeof mathJobsFixture> | undefined
afterEach(() => {
	engine?.dispose()
	engine = undefined
})

/** Answers the job running now as the worker would: by running it from the real job table. */
async function answerFromTable(fn: keyof typeof integerJobs, ...args: unknown[]) {
	const job = integerJobs[fn] as (...args: unknown[]) => unknown
	await (engine as NonNullable<typeof engine>).answer(job(...args))
}

describe('the task note’s examples', () => {
	test('ISPRIME, FACTORINT, MODPOW and MODINV', () => {
		expect(shown('ISPRIME(EXACTLY(2^61 - 1))')).toBe('TRUE')
		expect(shown('FACTORINT(360)')).toBe('2^3 * 3^2 * 5')
		expect(shown('MODPOW(7, 128, 13)')).toBe('3')
		expect(shown('MODINV(3, 11)')).toBe('4')
	})

	test('the rest of the family', () => {
		expect(shown('NEXTPRIME(100)')).toBe('101')
		expect(shown('PREVPRIME(100)')).toBe('97')
		expect(shown('PRIMEPI(100)')).toBe('25')
		expect(shown('TOTIENT(36)')).toBe('12')
		expect(shown('DIVISORS(12)')).toBe('1, 2, 3, 4, 6, 12')
		expect(shown('FIBONACCI(10)')).toBe('55')
		expect(shown('EXACTLY(FIBONACCI(100))')).toBe('354224848179261915075')
	})

	test('every name is Oxidian’s own, declared as worker-backed', () => {
		for (const name of ['ISPRIME', 'FACTORINT', 'NEXTPRIME', 'PREVPRIME', 'PRIMEPI', 'MODPOW', 'MODINV', 'TOTIENT', 'DIVISORS', 'FIBONACCI']) {
			expect(functionDefinitions.get(name)).toMatchObject({ category: 'Math', engine: 'worker', call: 'values' })
		}
	})
})

describe('reading whole numbers', () => {
	test('a decimal is truncated toward zero, as Sheets’ FACT reads one', () => {
		expect(shown('NEXTPRIME(7.9)')).toBe('11')
		expect(shown('ISPRIME(7.5)')).toBe('TRUE')
		expect(shown('TOTIENT(-0.5 + 10)')).toBe('6')
	})

	test('a decimal past 2^53 has lost digits: #NUM!, pointing at EXACTLY', () => {
		expect(code('ISPRIME(2^61 - 1)')).toBe('#NUM!')
		expect(messageOf(result('ISPRIME(2^61 - 1)'))).toContain('EXACTLY')
		expect(code('FACTORINT(2^53)')).toBe('#NUM!')
		// 2^53 − 1 is the last whole number a decimal holds.
		expect(shown('FACTORINT(2^53 - 1)')).toBe('6361 * 69431 * 20394401')
		expect(code('ISPRIME(1/0)')).toBe('#DIV/0!')
	})

	test('text, TRUE and errors as Sheets coerces them', () => {
		expect(evaluateFormula('=ISPRIME("7")', { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) })).toEqual({ value: true })
		expect(evaluateFormula('=NEXTPRIME(TRUE)', { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) })).toEqual({ value: 2 })
		expect(code('ISPRIME("seven")')).toBe('#VALUE!')
		expect(code('ISPRIME(COMPLEX(3, 4))')).toBe('#VALUE!')
		expect(messageOf(result('ISPRIME(3 + 4i)'))).toContain('ISPRIME')
		expect(code('MODPOW(2, NA(), 5)')).toBe('#N/A')
	})

	test('ranges and arrays are read cell by cell', () => {
		expect(shown('ISPRIME({1, 2, 3, 4, 5})')).toBe('FALSE, TRUE, TRUE, FALSE, TRUE')
		expect(shown('MODPOW({2, 3}, 10, 7)')).toBe('2, 4')
	})
})

describe('exact or decimal', () => {
	test('a decimal argument gives a decimal answer; an exact one, or EXACTLY around it, an exact answer', () => {
		expect(result('NEXTPRIME(100)')).toEqual({ value: 101 })
		expect(result('NEXTPRIME(EXACTLY(100))')).toEqual({ value: exact(101n) })
		expect(result('EXACTLY(NEXTPRIME(100))')).toEqual({ value: exact(101n) })
		expect(results('**$n = EXACTLY(10^18)**\nNEXTPRIME($n) =')[0]).toEqual({ value: exact(10n ** 18n + 3n) })
		expect(result('FIBONACCI(100)')).toEqual({ value: 354224848179261915075 })
		expect(result('ISPRIME(EXACTLY(7))')).toEqual({ value: true })
	})

	test('FACTORINT shows every digit of its primes, exact or not', () => {
		expect(shown('FACTORINT(9007199254740881)')).toBe('9007199254740881')
		expect(shown('FACTORINT(2 * 4503599627370449)')).toBe('2 * 4503599627370449')
		expect(result('FACTORINT(9007199254740881)')).toEqual({ value: exact(9_007_199_254_740_881n) })
		expect(shown('FACTORINT(EXACTLY(2^100 - 1))')).toBe('3 * 5^3 * 11 * 31 * 41 * 101 * 251 * 601 * 1801 * 4051 * 8101 * 268501')
	})

	test('FACTORINT of a prime or 1 is that number; of a negative number, −1 leads', () => {
		expect(result('FACTORINT(7)')).toEqual({ value: exact(7n) })
		expect(result('FACTORINT(1)')).toEqual({ value: exact(1n) })
		expect(result('FACTORINT(-7)')).toEqual({ value: exact(-7n) })
		expect(shown('FACTORINT(-12)')).toBe('-1 * 2^2 * 3')
		expect(shown('FACTORINT(1024)')).toBe('2^10')
	})
})

describe('errors', () => {
	test('numbers a function has no answer for', () => {
		expect(code('FACTORINT(0)')).toBe('#NUM!')
		expect(code('PREVPRIME(2)')).toBe('#NUM!')
		expect(code('TOTIENT(0)')).toBe('#NUM!')
		expect(code('DIVISORS(0)')).toBe('#NUM!')
		expect(code('MODINV(6, 9)')).toBe('#NUM!')
		expect(code('MODPOW(6, -1, 9)')).toBe('#NUM!')
		expect(code('PRIMEPI(EXACTLY(10^12) + 1)')).toBe('#NUM!')
	})

	test('a zero modulus is #DIV/0!, as MOD’s', () => {
		expect(code('MODPOW(2, 3, 0)')).toBe('#DIV/0!')
		expect(code('MODINV(2, 0)')).toBe('#DIV/0!')
	})

	test('a remainder takes the sign of the modulus, as MOD’s; a negative power is of the inverse', () => {
		expect(shown('MODPOW(2, 10, -7)')).toBe('-5')
		expect(shown('MOD(2^10, -7)')).toBe('-5')
		expect(shown('MODPOW(-2, 3, 5)')).toBe('2')
		expect(shown('MODINV(3, -11)')).toBe('-7')
		expect(shown('MODPOW(3, -2, 11)')).toBe('5')
		expect(shown('MODPOW(5, 0, 1)')).toBe('0')
		expect(shown('MODINV(4, 1)')).toBe('0')
	})

	test('answers too large: FIBONACCI as a decimal past F(1476), exactly past 60,000 digits; too many divisors', () => {
		expect(result('FIBONACCI(1476)')).toMatchObject({ value: expect.any(Number) })
		expect(code('FIBONACCI(1477)')).toBe('#NUM!')
		expect(isRich((result('EXACTLY(FIBONACCI(250000))') as { value: unknown }).value)).toBe(true)
		expect(code('EXACTLY(FIBONACCI(300000))')).toBe('#NUM!')
		expect(shown('FIBONACCI(-8)')).toBe('-21')
		// 2^8·3^3·5^2·7^2·11·13·17·19·23·29·31 has 41,472 divisors, more than the limit.
		expect(maxDivisors).toBe(10_000)
		expect(code('DIVISORS(8086598962041600)')).toBe('#NUM!')
		// 735134400 has 1344 divisors, within the limit.
		expect((result('DIVISORS(735134400)') as { value: unknown[] }).value).toHaveLength(1344)
	})
})

describe('what runs while typing, and what is a job', () => {
	test('the limits of the main thread', () => {
		expect([mainPrimeBits, mainSearchBits, mainFactorBits, mainPrimeCount, mainPowerCost, mainPowerBits]).toEqual([512, 64, 128, 1e7, 2 ** 28, 1024])
	})

	test('a job is bounded too, as on the main-thread fallback nothing interrupts it: past its limit, #NUM! at once', () => {
		engine = mathJobsFixture()
		expect([maxPrimeBits, maxSearchBits, maxPowerCost, maxInverseBits]).toEqual([8192, 2048, 2 ** 38, 2 ** 17])
		expect(code('ISPRIME(EXACTLY(2^8192))')).toBe('#NUM!')
		expect(code('FACTORINT(EXACTLY(2^8192))')).toBe('#NUM!')
		expect(code('TOTIENT(EXACTLY(2^8192))')).toBe('#NUM!')
		expect(code('DIVISORS(EXACTLY(2^8192))')).toBe('#NUM!')
		expect(code('NEXTPRIME(EXACTLY(2^2048))')).toBe('#NUM!')
		expect(code('PREVPRIME(EXACTLY(2^2048))')).toBe('#NUM!')
		expect(code('MODPOW(3, EXACTLY(2^20000), EXACTLY(2^8000 + 1))')).toBe('#NUM!')
		expect(code('MODINV(3, EXACTLY(2^131072 + 1))')).toBe('#NUM!')
		expect(engine.sent()).toEqual([])
		// One below each limit is a job.
		expect(result('ISPRIME(EXACTLY(2^8191 - 1))')).toMatchObject({ job: { state: 'working' } })
		expect(result('NEXTPRIME(EXACTLY(2^2047))')).toMatchObject({ job: { state: 'working' } })
	})

	test('a factorisation the job gives up on, its rho budget spent, is #NUM! saying why', async () => {
		engine = mathJobsFixture()
		expect(result('FACTORINT(EXACTLY(2^130 + 3))')).toMatchObject({ job: { state: 'working' } })
		await (engine as NonNullable<typeof engine>).answer(null)
		expect(code('FACTORINT(EXACTLY(2^130 + 3))')).toBe('#NUM!')
		expect(messageOf(result('FACTORINT(EXACTLY(2^130 + 3))'))).toContain('no factor')
	})

	test('MODPOW with a long exponent is a job even for a small modulus: each bit is a squaring', () => {
		engine = mathJobsFixture()
		expect(result('MODPOW(3, EXACTLY(2^1023), 1000003)')).toEqual({ value: exact(534537n) })
		expect(result('MODPOW(3, EXACTLY(2^1024), 1000003)')).toMatchObject({ job: { state: 'working' } })
	})

	test('without a maths engine, small numbers still answer and large ones say the engine isn’t running', () => {
		expect(shown('ISPRIME(EXACTLY(2^521 - 1))')).toBeNull()
		expect(code('ISPRIME(EXACTLY(2^521 - 1))')).toBe('#N/A')
		expect(messageOf(result('ISPRIME(EXACTLY(2^521 - 1))'))).toBe('The maths engine isn’t running.')
		expect(shown('ISPRIME(EXACTLY(2^127 - 1))')).toBe('TRUE')
	})

	test('ISPRIME past 512 bits is a job; its answer arrives', async () => {
		engine = mathJobsFixture()
		expect(result('ISPRIME(EXACTLY(2^607 - 1))')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.isPrime', 2n ** 607n - 1n)
		expect(result('ISPRIME(EXACTLY(2^607 - 1))')).toEqual({ value: true })
	})

	test('NEXTPRIME and PREVPRIME past 64 bits are jobs', async () => {
		engine = mathJobsFixture()
		expect(result('NEXTPRIME(EXACTLY(2^64 - 1))')).toEqual({ value: exact(18_446_744_073_709_551_629n) })
		expect(engine.sent()).toEqual([])
		expect(result('NEXTPRIME(EXACTLY(2^65))')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.nextPrime', 2n ** 65n)
		expect(result('NEXTPRIME(EXACTLY(2^65))')).toEqual({ value: exact(2n ** 65n + 131n) })
		expect(result('PREVPRIME(EXACTLY(2^65))')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.previousPrime', 2n ** 65n)
		expect(result('PREVPRIME(EXACTLY(2^65))')).toEqual({ value: exact(2n ** 65n - 49n) })
	})

	test('a factorisation rho can’t finish quickly is a job, which FACTORINT, TOTIENT and DIVISORS share', async () => {
		engine = mathJobsFixture()
		const hard = 1_000_000_007n * 1_000_000_009n
		const written = 'EXACTLY(1000000007 * 1000000009)'
		expect(result(`FACTORINT(${written})`)).toMatchObject({ job: { state: 'working' } })
		expect(result(`TOTIENT(${written})`)).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.factorize', hard)
		// One answer serves all three: none of them is pending again.
		expect(shown(`FACTORINT(${written})`)).toBe('1000000007 * 1000000009')
		expect(result(`TOTIENT(${written})`)).toEqual({ value: exact(1_000_000_014_000_000_048n) })
		expect(result(`DIVISORS(${written})`)).toEqual({ value: [[exact(1n)], [exact(1_000_000_007n)], [exact(1_000_000_009n)], [exact(hard)]] })
	})

	test('a number past 128 bits is factored by a job even when it is quick', async () => {
		engine = mathJobsFixture()
		expect(result('FACTORINT(EXACTLY(2^200))')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.factorize', 2n ** 200n)
		expect(shown('FACTORINT(EXACTLY(2^200))')).toBe('2^200')
	})

	test('PRIMEPI above 10^7 is a job', async () => {
		engine = mathJobsFixture()
		expect(result('PRIMEPI(10^7)')).toEqual({ value: 664_579 })
		expect(result('PRIMEPI(10^8)')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.primeCount', 1e8)
		expect(result('PRIMEPI(10^8)')).toEqual({ value: 5_761_455 })
	})

	test('MODPOW with a costly exponent and modulus, and MODINV of a huge modulus, are jobs', async () => {
		engine = mathJobsFixture()
		const modulus = 2n ** 1024n - 105n
		expect(result('MODPOW(3, EXACTLY(2^1024 - 5), EXACTLY(2^1024 - 105))')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.modularPower', 3n, 2n ** 1024n - 5n, modulus)
		const power = result('MODPOW(3, EXACTLY(2^1024 - 5), EXACTLY(2^1024 - 105))') as { value: unknown }
		expect(power.value).toEqual(exact(integerJobs['integers.modularPower'](3n, 2n ** 1024n - 5n, modulus) as bigint))
		expect(result('MODINV(3, EXACTLY(2^5000 + 1))')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.modularInverse', 3n, 2n ** 5000n + 1n)
		const inverse = (result('MODINV(3, EXACTLY(2^5000 + 1))') as { value: { num: bigint } }).value.num
		expect((3n * inverse) % (2n ** 5000n + 1n)).toBe(1n)
	})
})

describe('FACT and COMBIN past their old limits', () => {
	test('FACT past 5000 inside EXACTLY is a job, not #NUM!; past 60,000 digits it is still #NUM!', async () => {
		engine = mathJobsFixture()
		expect(result('EXACTLY(FACT(5000))')).toMatchObject({ value: expect.anything() })
		expect(engine.sent()).toEqual([])
		expect(result('EXACTLY(FACT(6000))')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.factorial', 6000n)
		const answer = result('EXACTLY(FACT(6000))') as { value: { num: bigint } }
		expect(answer.value.num).toBe(factorial(6000n))
		expect(code('EXACTLY(FACT(20000))')).toBe('#NUM!')
		// Outside EXACTLY it is Sheets' FACT, a decimal that overflows.
		expect(code('FACT(6000)')).toBe('#NUM!')
	})

	test('COMBIN whose quick bound fails but whose answer fits is a job', async () => {
		engine = mathJobsFixture()
		// 20,000 · 18 bits fails the quick bound; the answer itself has about 84,000 bits.
		expect(result('EXACTLY(COMBIN(200000, 20000))')).toMatchObject({ job: { state: 'working' } })
		await answerFromTable('integers.binomial', 200000n, 20000n)
		const answer = result('EXACTLY(COMBIN(200000, 20000))') as { value: { num: bigint } }
		expect(answer.value.num).toBe(integerJobs['integers.binomial'](200000n, 20000n))
		expect(result('EXACTLY(COMBIN(200000, 180000))')).toEqual(result('EXACTLY(COMBIN(200000, 20000))'))
		expect(code('EXACTLY(COMBIN(2^40, 10000))')).toBe('#NUM!')
	})
})

describe('everywhere', () => {
	test('in a note’s `=` formulas', () => {
		const resolver: Resolver = { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=FACTORINT(360)', resolver)).toMatchObject({ value: { kind: 'expression' } })
		expect(evaluateFormula('=ISPRIME(EXACTLY(2^61 - 1))', resolver)).toEqual({ value: true })
		expect(evaluateFormula('=MODPOW(7, 128, 13) + 1', resolver)).toEqual({ value: 4 })
		expect(answerText(evaluateNote(scan('=FACTORINT(360)'), context).answers[0])).toBe(' = 2^3 * 3^2 * 5')
	})

	test('in a drawing’s text boxes, sharing the note’s variables', () => {
		const box = (id: string, y: number, text: string): BoxElement => ({ id, type: 'text', x: 0, y, w: 100, h: 20, text })
		const note = `**$n = EXACTLY(2^61 - 1)**\n\n${drawingBlock({ version: 1, elements: [box('a', 0, 'ISPRIME($n) ='), box('b', 50, 'FACTORINT(360) =')] })}\n`
		const found = scan(note)
		const values = drawingValues(found.drawings?.[0] as NonNullable<typeof found.drawings>[number], evaluateNote(found, context))
		expect(answerText(values.answers.get('a')?.[0] as never)).toBe(' TRUE')
		expect(answerText(values.answers.get('b')?.[0] as never)).toBe(' 2^3 * 3^2 * 5')
	})

	test('in spreadsheet cells: answers, a spilled column, an exact answer and a job', async () => {
		const book = workbookWith({
			A1: '=ISPRIME(A2)',
			A2: '7',
			B1: '=DIVISORS(12)',
			C1: '=FACTORINT(360)',
			D1: '=NEXTPRIME(EXACTLY(10^18))',
			E1: '=SUM(DIVISORS(12))'
		})
		expect(valueOf(book, 'A1')).toBe(true)
		expect([1, 2, 3, 4, 5, 6].map((row) => valueOf(book, `B${row}`))).toEqual([1, 2, 3, 4, 6, 12])
		expect(shownInCell(valueOf(book, 'C1'), undefined, 'en-US').text).toBe('2^3 * 3^2 * 5')
		expect(shownInCell(valueOf(book, 'D1'), undefined, 'en-US').text).toBe('1000000000000000003')
		expect(valueOf(book, 'E1')).toBe(28)

		engine = mathJobsFixture()
		const slow = workbookWith({ A1: '=ISPRIME(EXACTLY(2^607 - 1))' })
		expect(isBusy(valueOf(slow, 'A1'))).toBe(true)
		await answerFromTable('integers.isPrime', 2n ** 607n - 1n)
		slow.refreshExternal()
		expect(valueOf(slow, 'A1')).toBe(true)
	})

	test('in a chart, through a variable: a whole-number answer is its number; a factorisation is a gap', () => {
		// A chart works out variables and operators on them (`charts/resolve-data.ts`), not calls: a function's
		// answer reaches it through a variable, as every function's does.
		const assigned: Record<string, Result> = { p: result('NEXTPRIME(EXACTLY(100))'), t: result('TOTIENT(36)'), f: result('FACTORINT(360)') }
		const resolver: Resolver = { variable: (name) => assigned[name] ?? { error: 'none' }, reference: () => ({ error: 'none' }) }
		expect(readCell('$p', resolver).value).toBe(101)
		expect(readCell('$t * 2', resolver).value).toBe(24)
		expect(readCell('$f', resolver)).toMatchObject({ value: null, problem: expect.any(String) })
	})

	test('saved for other notes: an exact answer and a factorisation keep every digit in `variables exact`', () => {
		const final = evaluateNote(scan('**$p = NEXTPRIME(EXACTLY(10^18))**\n**$f = FACTORINT(360)**\n**$q = ISPRIME(97)**'), context).finalValues
		const saved = nextVariables({ variables: undefined, exact: undefined }, final)
		expect(saved?.exact?.$p).toBe('1000000000000000003')
		expect(saved?.exact?.$f).toBe('2^3 * 3^2 * 5')
		expect(saved?.variables?.$q).toBe(true)
	})
})
