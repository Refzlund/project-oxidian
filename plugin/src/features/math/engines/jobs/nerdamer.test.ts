import { describe, expect, test } from 'bun:test'
import nerdamer from 'nerdamer'
import { exactLiterals } from '../../functions/exactly'
import { symbolic } from '../../symbolic/from-tree'
import type { SymNode } from '../../symbolic/node'
import { complex, exact, isRich } from '../../value'
import { noteText } from '../../value-text'
import type { Binder } from '../../../sheets/engine/functions/definition'
import { parseStrict } from '../../../variables/expression'
import jobs from './nerdamer'

/*
	The symbolic jobs run in the worker; here they run on the test's thread against the real nerdamer, from
	trees as the symbolic functions make them (literals exact, every `$name` an unknown). The second half
	pins nerdamer 2.1.0's own defects and quirks that these jobs work around, so an upgrade that changes one
	is noticed.
*/

/** A binder where every `$name` is an unknown, as for a note that assigns none. */
const unknowns: Binder = {
	variable: () => undefined,
	value: () => {
		throw new Error('nothing to work out')
	},
	exactly: () => {
		throw new Error('nothing to work out')
	}
}

/** The tree a symbolic function sends for note maths `text`. */
function tree(text: string): SymNode {
	const node = parseStrict(text)
	if (!node) throw new Error(`Not note maths: ${text}`)
	const converted = symbolic(exactLiterals(node), unknowns)
	if ('error' in converted) throw new Error(converted.error)
	return converted
}

/** A job's answer for `text` as a note shows it. */
function run(job: keyof typeof jobs, text: string, ...more: string[]): string {
	const answer = (jobs[job] as (...args: unknown[]) => unknown)(tree(text), ...more)
	return isRich(answer) ? noteText(answer) : String(answer)
}

describe('the task’s examples', () => {
	test('SIMPLIFY, EXPAND, FACTOR and SUBS answer as the task note shows (with `*` until Maths notation lands)', () => {
		expect(run('nerdamer.simplify', '($x^2 - 1) / ($x - 1)')).toBe('$x + 1')
		expect(run('nerdamer.simplify', '$x/2 + $x/3')).toBe('5 * $x / 6')
		expect(run('nerdamer.expand', '($x + 2)^3')).toBe('$x^3 + 6 * $x^2 + 12 * $x + 8')
		expect(run('nerdamer.factor', '$x^2 - 5 * $x + 6')).toBe('($x - 2) * ($x - 3)')
		expect(run('nerdamer.subs', '3^2 + 1')).toBe('10')
	})
})

describe('each job', () => {
	test('SIMPLIFY: identities, roots, signs, several unknowns', () => {
		expect(run('nerdamer.simplify', 'SIN($x)^2 + COS($x)^2')).toBe('1')
		expect(run('nerdamer.simplify', 'SQRT(8)')).toBe('2 * SQRT(2)')
		expect(run('nerdamer.simplify', 'SQRT($x^2)')).toBe('ABS($x)')
		expect(run('nerdamer.simplify', '-$x + 1')).toBe('-$x + 1')
		expect(run('nerdamer.simplify', '1/$x + 1/$y')).toBe('($x + $y) / ($x * $y)')
		expect(run('nerdamer.simplify', '($x^3 - $y^3) / ($x - $y)')).toBe('$x^2 + $x * $y + $y^2')
		expect(run('nerdamer.simplify', 'PI() / 4 * 2')).toBe('PI() / 2')
		expect(run('nerdamer.simplify', 'SQRT(-4)')).toBe('2i')
	})

	test('a written decimal is exact: 0.5 is 1/2, as EXACTLY reads it', () => {
		expect(run('nerdamer.simplify', '0.5 * $x + $x')).toBe('3 * $x / 2')
		expect(run('nerdamer.factor', '0.5 * $x^2 - 0.5')).toBe('($x - 1) * ($x + 1) / 2')
	})

	test('EXPAND: products, powers, fractions term by term, complex numbers', () => {
		expect(run('nerdamer.expand', '($x + $y)^2')).toBe('$x^2 + 2 * $x * $y + $y^2')
		expect(run('nerdamer.expand', '($a - $b) * ($a + $b)')).toBe('$a^2 - $b^2')
		expect(run('nerdamer.expand', '-($x - 1)^2')).toBe('-$x^2 + 2 * $x - 1')
		expect(run('nerdamer.expand', '3 * ($x - 1) / 4')).toBe('3 * $x / 4 - 3/4')
		expect(run('nerdamer.expand', '($x + 1) / ($x - 1)')).toBe('$x / ($x - 1) + 1 / ($x - 1)')
		expect(run('nerdamer.expand', '($x + 3i)^2')).toBe('$x^2 + 6i * $x - 9')
	})

	test('FACTOR: brackets in order, a common factor first, a minus kept before a bracket', () => {
		expect(run('nerdamer.factor', '2 * $x^2 - 2')).toBe('2 * ($x - 1) * ($x + 1)')
		expect(run('nerdamer.factor', '$x^3 - 1')).toBe('($x - 1) * ($x^2 + $x + 1)')
		expect(run('nerdamer.factor', '1 - $x^2')).toBe('-($x - 1) * ($x + 1)')
		expect(run('nerdamer.factor', '$a * $x^2 + 2 * $a * $x + $a')).toBe('$a * ($x + 1)^2')
		expect(run('nerdamer.factor', '$x^2 + 1')).toBe('$x^2 + 1')
		expect(run('nerdamer.factor', '12')).toBe('2^2 * 3')
	})

	test('CANCEL: one fraction, what top and bottom share cancelled, the bottom’s leading term positive', () => {
		expect(run('nerdamer.cancel', '($x^2 + 2 * $x + 1) / ($x^2 - 1)')).toBe('($x + 1) / ($x - 1)')
		expect(run('nerdamer.cancel', '1/$x + 1/$y')).toBe('($x + $y) / ($x * $y)')
		expect(run('nerdamer.cancel', '($x / 2 + 1) / $x')).toBe('($x + 2) / (2 * $x)')
		expect(run('nerdamer.cancel', '(6 * $x + 6) / (4 * $x)')).toBe('(3 * $x + 3) / (2 * $x)')
		expect(run('nerdamer.cancel', '(1 - $x) / ($x^2 - 1)')).toBe('-1 / ($x + 1)')
		expect(run('nerdamer.cancel', '1 / (1 - $x)')).toBe('-1 / ($x - 1)')
		expect(run('nerdamer.cancel', '(2 * $x + 2) / (-4 * $x - 4)')).toBe('-1/2')
		expect(run('nerdamer.cancel', 'SIN($x) / $x')).toBe('SIN($x) / $x')
		expect(run('nerdamer.cancel', '$x^2 + 1')).toBe('$x^2 + 1')
		// A number at the bottom stays there.
		expect(run('nerdamer.cancel', '$x / 2 + 1/2')).toBe('($x + 1) / 2')
		expect(run('nerdamer.cancel', '(2 * $x + 4) / 6')).toBe('($x + 2) / 3')
	})

	test('CANCEL: a root or EXP in the top or bottom gives the fraction back uncancelled (nerdamer’s gcd only takes polynomials)', () => {
		expect(run('nerdamer.cancel', 'EXP($x) / (EXP($x) + 1)')).toBe('EXP($x) / (EXP($x) + 1)')
		expect(run('nerdamer.cancel', '(SQRT($x) + 1) / ($x + 1)')).toBe('(SQRT($x) + 1) / ($x + 1)')
		// What nerdamer's own reading already cancels stays cancelled.
		expect(run('nerdamer.cancel', 'SQRT($x) / $x')).toBe('1 / SQRT($x)')
	})

	test('COLLECT: terms grouped by the unknown’s power, a negative power kept (nerdamer’s coeffs would drop it)', () => {
		expect(run('nerdamer.collect', '$a * $x + $b * $x + $x^2 + $c', 'x')).toBe('$x^2 + ($a + $b) * $x + $c')
		expect(run('nerdamer.collect', '($x + $a)^2', 'x')).toBe('$x^2 + 2 * $a * $x + $a^2')
		expect(run('nerdamer.collect', '1/$x + $x', 'x')).toBe('$x + 1 / $x')
		expect(run('nerdamer.collect', 'SIN($x) + $x', 'x')).toBe('$x + SIN($x)')
		expect(run('nerdamer.collect', '$a * $y + $b', 'x')).toBe('$a * $y + $b')
	})

	test('an answer without an unknown is a number where it is one: a float, an exact fraction, i', () => {
		expect(jobs['nerdamer.subs'](tree('3^2 + 1'))).toBe(10)
		expect(jobs['nerdamer.simplify'](tree('1/3 + 1/6'))).toEqual(exact(1n, 2n))
		expect(jobs['nerdamer.simplify'](tree('2^100'))).toEqual(exact(2n ** 100n))
		expect(jobs['nerdamer.simplify'](tree('SQRT(-4)'))).toEqual(complex(0, 2))
	})

	test('nerdamer’s own errors fail the job with its reason', () => {
		expect(() => run('nerdamer.simplify', '1 / ($x - $x)')).toThrow('Division by zero is not defined!')
		expect(() => run('nerdamer.simplify', '0^0')).toThrow('0^0 is undefined.')
	})
})

describe('nerdamer 2.1.0’s defects and quirks, pinned (reported; worked around in Oxidian)', () => {
	const said = (text: string) => nerdamer(text).toString()

	test('coeffs drops a negative power without a word, and throws an unrelated error on a root (COLLECT doesn’t use it)', () => {
		expect(said('coeffs(x^-1+x, x)')).toBe('[0, 1]')
		expect(() => said('coeffs(x^(1/2)+x, x)')).toThrow('Cannot create array from NaN!')
	})

	test('gcd of anything but polynomials is left unworked, as the call itself (CANCEL reads it as nothing shared)', () => {
		expect(said('gcd(x^(1/2),x)')).toBe('gcd(x^(1/2), x)')
		expect(said('gcd(e^x,1+e^x)')).toBe('gcd(e^x, 1+e^x)')
	})

	test('gcd answers the decimal 1.0 for coprime parts when one has a decimal, and an Expression turned to text by `+` writes decimals', () => {
		expect(said('gcd(3*x, 0.5)')).toBe('1.0')
		// (The typings call this a `ParserEntity`; the Expression it is has both methods.)
		const e = nerdamer('(x+1)/2') as unknown as { numerator(): { toString(): string }; denominator(): { toString(): string } }
		expect(said(`gcd(${e.numerator().toString()},${e.denominator().toString()})`)).toBe('1')
		// biome-ignore lint/style/useTemplate: the `+` is the quirk being pinned (it reads the Expression's valueOf)
		expect(said('gcd(' + e.numerator() + ',' + e.denominator() + ')')).toBe('1.0')
	})

	test('decimals: simplify keeps them, factor turns them into fractions (so the jobs only ever get exact literals)', () => {
		expect(said('simplify(0.5*x+x)')).toBe('1.5*x')
		expect(said('factor(0.5*x^2-0.5)')).toBe('(1/2)*(1+x)*(-1+x)')
	})

	test('simplify leaves e^log(x) though it simplifies log(e^x); abs keeps a factor inside', () => {
		expect(said('simplify(exp(log(x)))')).toBe('e^log(x)')
		expect(said('simplify(log(e^x))')).toBe('x')
		expect(said('abs(-3*x)')).toBe('abs(3*x)')
	})

	test('its own shapes, which `arrange` rewrites: a minus outside a bracket, roots as powers, log base 10 as a quotient', () => {
		expect(said('simplify(-x+1)')).toBe('-(-1+x)')
		expect(said('sqrt(8)')).toBe('2*2^(1/2)')
		expect(said('log10(x)')).toBe('log(x)*log(10)^-1')
		expect(said('(x+1)/(x-1)')).toBe('(1+x)*((-1+x)^-1)')
		expect(said('factor(x^2-5*x+6)')).toBe('(-3+x)*(-2+x)')
	})
})
