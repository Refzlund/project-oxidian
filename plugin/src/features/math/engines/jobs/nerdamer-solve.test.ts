import { describe, expect, spyOn, test } from 'bun:test'
import nerdamer from 'nerdamer'
import type { Binder } from '../../../sheets/engine/functions/definition'
import { formatAnswer, parseStrict } from '../../../variables/expression'
import { exactLiterals } from '../../functions/exactly'
import { symbolic } from '../../symbolic/from-tree'
import type { SymNode } from '../../symbolic/node'
import { isRich, type Interval, type Solutions } from '../../value'
import { noteText } from '../../value-text'
import jobs, { checkedRoots } from './nerdamer-solve'

/*
	SOLVE's jobs on the test's thread against the real nerdamer, from trees as SOLVE makes them (literals
	exact, every `$name` an unknown). The last part pins nerdamer 2.1.0's own answers these jobs rely on or
	work around, so an upgrade that changes one is noticed.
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

/** The tree SOLVE sends for note maths `text`. */
function tree(text: string): SymNode {
	const converted = symbolic(exactLiterals(parseStrict(text)!), unknowns)
	if ('error' in converted) throw new Error(converted.error)
	return converted
}

/** An answer as a note shows it. */
const shown = (answer: unknown): string => (isRich(answer) ? noteText(answer) : formatAnswer(answer))

/** The roots of `left == right` in `name`, as shown. */
const roots = (left: string, right = '0', name = 'x') => shown(jobs['nerdamer.solve'](tree(left), tree(right), name))

/** Where `left op 0` holds, as shown. */
const where = (left: string, op: '<' | '<=' | '>' | '>=') => shown(jobs['nerdamer.solveInequality'](tree(left), op, tree('0'), 'x'))

/** A system's solutions, as shown. */
const system = (equations: string[], names: string[]) =>
	shown(
		jobs['nerdamer.solveSystem'](
			equations.map((equation) => [tree(equation), tree('0')]),
			names
		)
	)

describe('every root of one equation', () => {
	test('the task’s examples', () => {
		expect(roots('$r^2', '49', 'r')).toBe('-7, 7')
		expect(roots('$x^3 - 6 $x^2 + 11 $x - 6')).toBe('1, 2, 3')
		expect(roots('$x^2 + 1')).toBe('-1i, 1i')
	})

	test('exact where nerdamer has an exact root: roots, fractions, cosines of π, a logarithm', () => {
		expect(roots('$x^2 - 2')).toBe('-SQRT(2), SQRT(2)')
		expect(roots('$x^3 - 3 $x + 1')).toBe('2 * COS(10 * PI() / 9), 2 * COS(4 * PI() / 9), 2 * COS(2 * PI() / 9)')
		expect(roots('1/$x - 2')).toBe('1/2')
		expect(roots('EXP($x)', '2')).toBe('LN(2)')
		expect(roots('0.5 $x - 1')).toBe('2')
	})

	test('every root of a polynomial, as a number where nerdamer has no exact one to write', () => {
		// nerdamer writes x³ = 2's roots with cbrt, which Oxidian has no function for.
		expect(roots('$x^3', '2')).toBe('-0.629960524947 - 1.09112363597i, -0.629960524947 + 1.09112363597i, 1.25992104989')
		// A quintic nerdamer only has decimals for: complex numbers, not sums of decimals.
		expect(roots('$x^5 - $x - 1')).toBe('-0.764884433601 - 0.352471546032i, -0.764884433601 + 0.352471546032i, 0.18123244447 - 1.08395410132i, 0.18123244447 + 1.08395410132i, 1.16730397826')
		expect(roots('$x^3 + $x + 1')).toBe('-0.682327803828, 0.341163901914 - 1.1615414i, 0.341163901914 + 1.1615414i')
	})

	test('each root once; a root of the bottom is no root; none is an empty list', () => {
		expect(roots('($x - 1)^2')).toBe('1')
		expect(roots('($x^2 - 1) / ($x - 1)')).toBe('-1')
		expect(roots('$x^2 + 1', '$x^2')).toBe('{}')
		expect(roots('3')).toBe('{}')
	})

	test('other unknowns stay in the roots, and each is checked with them at fixed values', () => {
		expect(roots('$x^2 + $a $x + $b')).toBe('(-$a - SQRT($a^2 - 4 $b)) / 2, (-$a + SQRT($a^2 - 4 $b)) / 2')
		expect(roots('$a $x + $b')).toBe('-$b / $a')
	})

	test('with another unknown, only roots written in terms of it: a numeric root holds for one value of it alone', () => {
		// nerdamer writes x³ = -a with cbrt, so the roots are numeric, found with $a at a fixed value: refused.
		expect(() => roots('$x^3 + $a')).toThrow("SOLVE can't write every solution for $x in terms of $a.")
		expect(() => roots('$x^3 + $a $x + 1')).toThrow("SOLVE can't write every solution for $x in terms of $a.")
		expect(roots('$x^2 + $a')).toBe('-SQRT(-$a), SQRT(-$a)')
	})

	test('a root that holds for some values of another unknown only is refused, not listed or dropped', () => {
		// $a^2 solves SQRT($x) = $a only where $a >= 0: at $a = 1.3719 it holds, at -2.1767 it doesn't.
		expect(() => roots('SQRT($x)', '$a')).toThrow("SOLVE's solutions for $x hold only for some values of $a, so none is given.")
	})

	test('a root among large terms that cancel still counts: each is checked beside the size of its terms', () => {
		// The small root's text loses its digits worked out in floats, so it is shown as the number that was checked.
		expect(roots('$x^2 - 100000 $x + 7')).toBe('0.000070000000049, (100000 + 6 * SQRT(277777777)) / 2')
		expect(roots('$x^4 - 10000 $x^2 + 1').split(', ')).toHaveLength(4)
		expect(roots('$x^5 - 1000 $x^4 + 2').split(', ')).toHaveLength(5)
		// …and the same equation written the other way round gives the same roots.
		expect(roots('$x^2', '100000 $x - 7')).toBe(roots('$x^2 - 100000 $x + 7'))
	})

	test('a tiny equation is held to its own size: 0.000000001 |x| = 0.000000001 x is not true for every x', () => {
		expect(() => roots('0.000000001 * ABS($x) - 0.000000001 * $x')).toThrow("SOLVE can't list the solutions for $x")
		// Its sides differ by 4e-12 at x = -1.9127: never beside 1, where that would pass for 0.
		expect(() => roots('0.000000000001 * ABS($x) - 0.000000000001 * $x')).toThrow("SOLVE can't list the solutions for $x")
	})

	test('beyond polynomials: what nerdamer finds, checked; a periodic family in one period', () => {
		expect(roots('SIN($x)', '1/2')).toBe('PI() / 6, 5 * PI() / 6')
		expect(roots('ABS($x)', '2')).toBe('-2, 2')
		expect(roots('SQRT($x)', '3')).toBe('9')
		expect(roots('EXP($x) + 1')).toBe('1i * PI()')
		expect(roots('SQRT($x + 5) - $x + 1')).toBe('4')
	})

	test('every value, or none it can find, is said rather than listed', () => {
		expect(() => roots('$x - $x')).toThrow('Every value of $x solves it.')
		expect(() => roots('SQRT($x) + 3')).toThrow("SOLVE couldn't find a solution for $x.")
	})
})

describe('every root, judged by its own rounding: none merged, none lost, none made up', () => {
	test('many roots whose terms cancel hugely are all kept: Wilkinson’s polynomial', () => {
		const factors = Array.from({ length: 20 }, (_, k) => `($x - ${k + 1})`).join(' * ')
		expect(roots(factors)).toBe(Array.from({ length: 20 }, (_, k) => k + 1).join(', '))
	})

	test('roots 1e-8 apart are two roots, a repeated one beside them included', () => {
		expect(roots('($x - 1) * ($x - 1.00000001)')).toBe('1, 100000001/100000000')
		expect(roots('($x - 1)^3 * ($x - 1.00000001)')).toBe('1, 100000001/100000000')
		expect(roots('($x - 0.000001) * ($x + 0.000001)')).toBe('-1/1000000, 1/1000000')
	})

	test('a tiny root is a root, not a part dropped beside 1: none goes missing from the list', () => {
		expect(roots('$t * 300000000', '0.000001', 't')).toBe('1/300000000000000')
		expect(roots('$x^2 - 0.000000001')).toBe('-SQRT(10) / 100000, SQRT(10) / 100000')
		expect(roots('$x * ($x - 0.000000001)')).toBe('0, 1/1000000000')
		expect(roots('$x^2 + 0.0000000000000001')).toBe('-1i / 100000000, 1i / 100000000')
	})

	test('a root inside a function is checked through the function’s slope, so an exact one stands', () => {
		expect(roots('EXP($x / 2) - 1')).toBe('0')
		expect(roots('SIN($x / 3)')).toBe('0')
	})

	test('a root that holds for some values of another unknown only is refused, whichever values those are', () => {
		// 5 solves (|x| + a)(x - 5) = 0 for every a, but nerdamer's -a and a hold only for a ≤ 0 and a ≥ 0.
		expect(() => roots('(ABS($x) + $a) * ($x - 5)')).toThrow("SOLVE's solutions for $x hold only for some values of $a, so none is given.")
		expect(() => roots('SQRT($x + $a)', '$x')).toThrow("SOLVE's solutions for $x hold only for some values of $a, so none is given.")
	})

	test('a root of a divisor is no root, whether nerdamer cancels it or not', () => {
		expect(roots('($x - 1) / ($x^2 - 1)')).toBe('{}')
		expect(roots('$x / $x + $x', '1')).toBe('{}')
	})

	test('near a pole: a root clear of it stands; one within the window its sides may differ by there is refused', () => {
		expect(roots('1 / ($x - 1)', '10000000000')).toBe('10000000001/10000000000')
		// At 1 + 1e-12 the divisor is within 1e-10 of its rounding: such a point is never taken for a root, nor left out.
		expect(() => roots('1 / ($x - 1)', '1000000000000')).toThrow("SOLVE couldn't find every solution for $x: one is too close to where a divisor is 0 to tell.")
		expect(() => roots('1 / ($x^2 - 100000 $x + 7)', '1000000000000')).toThrow("SOLVE couldn't find every solution for $x.")
	})

	test('…and so where the equation is no polynomial, whose roots can’t be counted: none left out unsaid, no pole given', () => {
		expect(roots('(EXP($x) - 2) * ($x - 5) / ($x - 0.69314)')).toBe('0.69314718056, 5')
		// ln 2 is 6e-11 from the pole: within the window, refused rather than dropped.
		expect(() => roots('(EXP($x) - 2) * ($x - 5) / ($x - 0.6931471805)')).toThrow("SOLVE couldn't find every solution for $x: one is too close to where a divisor is 0 to tell.")
		// The numeric search ends at a pole, where the sides differ by millions; that is no root.
		expect(() => roots('1 / SIN($x)')).toThrow("SOLVE couldn't find a solution for $x.")
		expect(() => roots('EXP($x) / SIN($x)')).toThrow("SOLVE couldn't find a solution for $x.")
	})

	test('a pole nerdamer’s root makes exactly 0 is no root, decided rather than refused', () => {
		expect(roots('(49 $x - 1) / (49 $x - 1) + $x', '1 + 1/49')).toBe('{}')
		// nerdamer leaves cbrt(2)^3 - 2 as it is; a polynomial's top shares the divisor's roots, which decides it.
		expect(roots('($x^3 - 2) / ($x^3 - 2) * ($x^3 - 2)')).toBe('{}')
		// nerdamer puts the root in for the unknown solved for, not another (here $x is its v1).
		const atZero = checkedRoots(['0'], ['a', 'x'], { left: tree('SIN($x) / $x + $a'), right: tree('$a') }, 'x', new Map([['a', { re: 1.3719, im: 0 }]]))
		expect(atZero !== 'all' && { atPoles: atZero.atPoles.length, roots: atZero.roots.length }).toEqual({ atPoles: 0, roots: 0 })
	})

	test('a candidate stands within 8 digits of the root it refines to, and no further', () => {
		const check = (candidate: string) => checkedRoots([candidate], ['x'], { left: tree('$x^2'), right: tree('4') }, 'x', new Map())
		const found = (candidate: string) => {
			const checked = check(candidate)
			return checked === 'all' ? 'all' : checked.roots.map((root) => root.shown)
		}
		expect(found('2.00000001')).toEqual([2])
		expect(found('2.0000001')).toEqual([])
		expect(found('2.000001')).toEqual([])
	})

	test('a root in terms of another unknown whose digits floats lose stands where nerdamer works the equation out to 0 with it', () => {
		// At $a = 1.3719 the small root's text loses most of its digits: a number would fit that value alone.
		expect(roots('$x^2 - 200000 $x + $a')).toBe('(-SQRT(-4 $a + 40000000000) + 200000) / 2, (SQRT(-4 $a + 40000000000) + 200000) / 2')
		// At the other sample value, $a = -2.1767, the root is 0, beside which no text keeps 8 digits.
		expect(roots('$x / 3 - $a', '2.1767')).toBe('(30000 $a + 65301) / 10000')
	})

	test('…and is refused where it doesn’t, as its number would fit one value of the other alone', () => {
		const sides = { left: tree('$x^2 - 200000 $x + $a'), right: tree('0') }
		const small = '(1/2)*(200000-(40000000000-4*v0)^(1/2))'
		// 10⁻²⁰ off: within what floats can tell of the text, but no root.
		const checked = checkedRoots([`${small}+1/100000000000000000000`, small], ['a', 'x'], sides, 'x', new Map([['a', { re: 1.3719, im: 0 }]]))
		expect(checked !== 'all' && { unchecked: checked.unchecked, roots: checked.roots.map((root) => shown(root.shown)) }).toEqual({ unchecked: 1, roots: ['(-SQRT(-4 $a + 40000000000) + 200000) / 2'] })
		const offered = spyOn(nerdamer as unknown as { solve(): unknown }, 'solve').mockImplementation(() => ({ elements: [{ toString: () => `${small}+1/100000000000000000000` }] }))
		try {
			expect(() => roots('$x^2 - 200000 $x + $a')).toThrow("SOLVE can't check every solution for $x written in terms of $a: floats lose its digits.")
		} finally {
			offered.mockRestore()
		}
	})

	test('a numeric root has the digits floats fix, at least two, and none is given where floats fix none', () => {
		// 1000000 + x rounds there: the root is placed to about 2e-9.
		expect(roots('$x^5 + $x + 1000000', '1000000.0000012345').split(', ')).toContain('0.000001235')
		// Placed to about 5e-7, a root near 1e-5 keeps two digits.
		expect(roots('$x^5 + $x + 300000000', '300000000.0000095').split(', ')).toContain('0.0000095')
		// 1 + x loses a root of 5e-17 altogether.
		expect(() => roots('(1 + $x)^20', '1.000000000000001')).toThrow("SOLVE couldn't find every solution for $x: floats can't place one.")
		// A root of exactly 0, with no rounding to carry, stands beside one floats place roughly.
		expect(roots('$x * ($x^5 + $x + 1000000 - 1000000.0000012345)').split(', ')).toContain('0')
	})

	test('a whole number past 12 digits is shown in full, so the root shown is the root checked', () => {
		expect(roots('$x - 10000000000001')).toBe('10000000000001')
		expect(roots('$x^2 - 100000000 $x + 1')).toBe('1e-8, (100000000 + 2 * SQRT(2499999999999999)) / 2')
	})

	test('a list nerdamer leaves short is filled with the top’s numeric roots, refined and checked', () => {
		// nerdamer gives only -SQRT(10000000000001) (pinned below); x^20 = 1.0000001 has 20 roots its decimals miss.
		expect(roots('$x^2 - 10000000000001')).toBe('-SQRT(10000000000001), 3162277.66017')
		const twenty = jobs['nerdamer.solve'](tree('(1 + $x)^20'), tree('1.0000001'), 'x') as Solutions
		expect(twenty.items).toHaveLength(20)
		// Real roots as plain numbers, each to the digits floats fix: 1 + x rounds to 1e-16, so 5e-9, not 4.99999981801e-9.
		expect(twenty.items.filter((root) => typeof root === 'number')).toEqual([-2.000000005, 5e-9])
	})

	test('a sample value is no number a reader types: the roots of ($x - $a)($x - 1.37) are two', () => {
		expect(roots('($x - $a) * ($x - 1.37)').split(', ')).toHaveLength(2)
	})

	test('where a divisor is 0 within the rounding of a float, there is no value, though floats give 1 for 0/0', () => {
		// 49 times the float nearest 1/49 is not 1, so the fraction is a float divided by itself there.
		expect(roots('(49 $x - 1) / (49 $x - 1) + $x', '1 + 1/49')).toBe('{}')
	})
})

describe('checking a root: nerdamer’s answer is never shown unchecked', () => {
	const sides = { left: tree('$x^2'), right: tree('4') }
	const check = (candidates: string[]) => checkedRoots(candidates, ['x'], sides, 'x', new Map())

	test('a wrong root is left out, a right one kept, a repeat kept once', () => {
		const checked = check(['5', '2', '-2', '2'])
		expect(checked !== 'all' && checked.roots.map((root) => root.shown)).toEqual([2, -2])
	})

	test('a root Oxidian can’t write is kept as its number, or reported when it has none', () => {
		const cube = checkedRoots(['cbrt(2)'], ['x'], { left: tree('$x^3'), right: tree('2') }, 'x', new Map())
		expect(cube !== 'all' && cube.roots.map((root) => root.at.re.toFixed(9))).toEqual(['1.259921050'])
		const unwritten = check(['foo(v0)'])
		expect(unwritten !== 'all' && unwritten.unwritten).toEqual(['foo(v0)'])
	})

	test('nerdamer’s `all` stands only where every sample point holds', () => {
		expect(checkedRoots(['all'], ['x'], { left: tree('$x / $x'), right: tree('1') }, 'x', new Map())).toBe('all')
		expect(() => checkedRoots(['all', '0'], ['x'], { left: tree('ABS($x)'), right: tree('$x') }, 'x', new Map())).toThrow("SOLVE can't list the solutions for $x")
	})
})

describe('where an inequality holds', () => {
	test('one interval, open or closed at its ends; ∞ where it runs on', () => {
		expect(where('$x^2 - 4', '<')).toBe('INTERVAL(-2, 2, TRUE, TRUE)')
		expect(where('$x^2 - 4', '<=')).toBe('INTERVAL(-2, 2)')
		expect(where('$x^2 + 1', '>')).toBe('INTERVAL(-∞, ∞, TRUE, TRUE)')
		expect(where('$x^2', '<=')).toBe('INTERVAL(0, 0)')
	})

	test('several pieces as a list; none as an empty list', () => {
		expect(where('$x^2 - 4', '>')).toBe('INTERVAL(-∞, -2, TRUE, TRUE), INTERVAL(2, ∞, TRUE, TRUE)')
		expect(where('$x^3 - $x', '>')).toBe('INTERVAL(-1, 0, TRUE, TRUE), INTERVAL(1, ∞, TRUE, TRUE)')
		expect(where('$x^2 + 1', '<')).toBe('{}')
	})

	test('a fraction: never at a pole, its zero included where `>=` asks', () => {
		expect(where('($x - 1) / ($x + 2)', '>=')).toBe('INTERVAL(-∞, -2, TRUE, TRUE), INTERVAL(1, ∞, FALSE, TRUE)')
		expect(where('1 / $x', '<')).toBe('INTERVAL(-∞, 0, TRUE, TRUE)')
	})

	test('a repeated root is one end, not two near floats with a sliver between', () => {
		expect(where('($x - 1)^3', '<=')).toBe('INTERVAL(-∞, 1, TRUE, FALSE)')
		expect(where('($x - 1)^2 * ($x - 3)', '>=')).toBe('INTERVAL(1, 1), INTERVAL(3, ∞, FALSE, TRUE)')
	})

	test('an unbounded piece is tested well past its end, as a point 1 past an end of 10¹³ is beside it', () => {
		expect(where('$x / ($x + 1) - 0.9999999999999', '<')).toBe('INTERVAL(-1, 9999999999999, TRUE, TRUE)')
		expect(where('$x / ($x - 1) - 0.9999999999999', '<')).toBe('INTERVAL(-9999999999999, 1, TRUE, TRUE)')
	})

	test('poles however written: POWER with a negative exponent is a divisor too', () => {
		expect(where('POWER($x, -1)', '>')).toBe('INTERVAL(0, ∞, TRUE, TRUE)')
		expect(where('POWER($x - 2, -1)', '<')).toBe('INTERVAL(-∞, 2, TRUE, TRUE)')
		expect(shown(jobs['nerdamer.solveInequality'](tree('$x + POWER($x, -1)'), '>', tree('2'), 'x'))).toBe('INTERVAL(0, 1, TRUE, TRUE), INTERVAL(1, ∞, TRUE, TRUE)')
	})

	test('the sign between two ends is the sides as written, where it is clear of their rounding', () => {
		// Expanded, these products' coefficients round past the values between their roots.
		expect(where('($x - 1000) * ($x - 1000.001) * ($x - 999.999)', '<')).toBe('INTERVAL(-∞, 999999/1000, TRUE, TRUE), INTERVAL(1000, 1000001/1000, TRUE, TRUE)')
		expect(where('($x - 10) * ($x - 10.0001) * ($x - 10.0002) * ($x - 10.0003)', '<')).toBe('INTERVAL(10, 100001/10000, TRUE, TRUE), INTERVAL(50001/5000, 100003/10000, TRUE, TRUE)')
		// A root and a pole are two ends however close; 1e-10 apart, the root is within the pole's window.
		expect(where('($x - 1) / ($x - 1.001)', '<')).toBe('INTERVAL(1, 1001/1000, TRUE, TRUE)')
		expect(() => where('($x - 1) / ($x - 1.0000000001)', '<')).toThrow("SOLVE couldn't find every solution for $x: one is too close to where a divisor is 0 to tell.")
		// Values far smaller than the terms, but far larger than their rounding, decide the sign.
		expect(shown(jobs['nerdamer.solveInequality'](tree('$x / ($x + 1)'), '<', tree('0.99999'), 'x'))).toBe('INTERVAL(-1, 99999, TRUE, TRUE)')
		expect(where('$x^2 - 2000.01 $x + 1000010', '<')).toBe('INTERVAL(1000, 100001/100, TRUE, TRUE)')
		expect(where('$x^3 - 3000 $x^2 + 3000000 $x - 999999999.999', '>')).toBe('INTERVAL(9999/10, ∞, TRUE, TRUE)')
	})

	test('two poles 1e-8 apart are two ends', () => {
		expect(where('1 / (($x - 1) * ($x - 1.00000001))', '<')).toBe('INTERVAL(1, 100000001/100000000, TRUE, TRUE)')
	})

	test('two ends close together are two ends: the sliver between them is kept', () => {
		expect(where('($x - 1) * ($x - 1.00000005)', '<')).toBe('INTERVAL(1, 20000001/20000000, TRUE, TRUE)')
		expect(where('($x - 1) * ($x - 2) * ($x - 3)', '<')).toBe('INTERVAL(-∞, 1, TRUE, TRUE), INTERVAL(2, 3, TRUE, TRUE)')
	})

	test('a divisor written in the sides is a pole, though nerdamer cancels it', () => {
		expect(shown(jobs['nerdamer.solveInequality'](tree('($x^2 - 1) / ($x - 1)'), '<=', tree('2'), 'x'))).toBe('INTERVAL(-∞, 1, TRUE, TRUE)')
		expect(shown(jobs['nerdamer.solveInequality'](tree('$x / $x'), '>=', tree('1'), 'x'))).toBe('INTERVAL(-∞, 0, TRUE, TRUE), INTERVAL(0, ∞, TRUE, TRUE)')
		expect(where('1 / (3 $x - 1)', '>')).toBe('INTERVAL(1/3, ∞, TRUE, TRUE)')
	})

	test('an exact fraction stays one at an end; an irrational end is its float', () => {
		const third = jobs['nerdamer.solveInequality'](tree('3 $x - 1'), '<', tree('0'), 'x') as Interval
		expect(noteText(third)).toBe('INTERVAL(-∞, 1/3, TRUE, TRUE)')
		const root = jobs['nerdamer.solveInequality'](tree('$x^2 - 2'), '<', tree('0'), 'x') as Interval
		expect(Math.abs((root.hi as number) - Math.SQRT2)).toBeLessThan(1e-15)
	})

	test('only polynomials and fractions of them, in one unknown', () => {
		expect(() => where('SIN($x)', '<')).toThrow('SOLVE solves an inequality only where both sides are polynomials or fractions of them.')
		expect(() => jobs['nerdamer.solveInequality'](tree('$x + $a'), '<', tree('0'), 'x')).toThrow('SOLVE solves an inequality in one unknown; this one also has $a.')
	})
})

describe('a system', () => {
	test('one row per solution, each unknown in the order given, the rows in order', () => {
		expect(system(['$a + $b - 10', '$a - $b - 2'], ['a', 'b'])).toBe('6, 4')
		expect(system(['$a + $b - 10', '$a - $b - 2'], ['b', 'a'])).toBe('4, 6')
		expect(system(['$x^2 + $y^2 - 25', '$x + $y - 7'], ['x', 'y'])).toBe('{3, 4; 4, 3}')
		expect(system(['$x + 2 $y + 3 $z - 14', '2 $x - $y + $z - 3', '$x + $y - $z'], ['x', 'y', 'z'])).toBe('1, 2, 3')
	})

	test('an unknown the system leaves free stays in the answer; contradicting equations have no solution', () => {
		expect(system(['$x + $y - 1', '2 $x + 2 $y - 2'], ['x', 'y'])).toBe('-$y + 1, $y')
		expect(system(['$x + $y - 1', '$x + $y - 2'], ['x', 'y'])).toBe('{}')
	})

	test('rows nerdamer has only as decimals are refined, and those that are one solution meet', () => {
		// sin x = x only at 0, a flat contact: nerdamer gave four decimal rows near it.
		expect(system(['SIN($x) + $y - 1', '$x + $y - 1'], ['x', 'y'])).toBe('0, 1')
		expect(system(['SIN($x) + $y - 1.5', '$x + $y - 1.5'], ['x', 'y'])).toBe('0, 1.5')
	})

	test('a contact floats can’t place is refused, not given as a rough row', () => {
		expect(() => system(['SIN($x - 1/3) + $y - 1', '$x + $y - 4/3'], ['x', 'y'])).toThrow("SOLVE can't place every solution of this system for $x, $y.")
		expect(() => system(['EXP($x - 1/3) + $y - 2', '$x + $y - 4/3'], ['x', 'y'])).toThrow("SOLVE can't place every solution of this system for $x, $y.")
	})

	test('where nerdamer has no method for a system, the search finds one solution, and one it can’t place is refused, not called none', () => {
		// nerdamer has rows for every system found so far that has a solution, so its failure is stood in for here.
		const noMethod = spyOn(nerdamer as unknown as { solveEquations(): unknown }, 'solveEquations').mockImplementation(() => {
			throw new Error('no method')
		})
		try {
			expect(system(['SIN($x) + $y - 1.5', '$x + $y - 1.5'], ['x', 'y'])).toBe('0, 1.5')
			expect(() => system(['SIN($x - 1/3) + $y - 1', '$x + $y - 4/3'], ['x', 'y'])).toThrow("SOLVE can't place every solution of this system for $x, $y.")
			expect(() => system(['$x^2 + $y^2 + 1', '$x - $y'], ['x', 'y'])).toThrow("SOLVE couldn't find a solution of this system for $x, $y.")
		} finally {
			noMethod.mockRestore()
		}
	})

	test('two close crossings are two rows; one solution placed apart from nerdamer’s decimals is one row, to the digits they agree on', () => {
		expect(system(['$x^2 + $y^2 - 1', '$y - 0.9999999999'], ['x', 'y'])).toBe('{-0.0000141421356234, 0.9999999999; 0.0000141421356234, 0.9999999999}')
		// sin x = x - 1e-10 at one point only, where the equations are nearly flat: nerdamer gave three decimal rows.
		expect(system(['SIN($x) + $y - 1', '$x + $y - 1.0000000001'], ['x', 'y'])).toBe('0.000843433, 0.999156567')
	})

	test('a solution nerdamer leaves out is seen, and the answer refused rather than given without it', () => {
		const refused = "SOLVE couldn't find every solution of this system for "
		// nerdamer's solve drops a root of x^2 = 10000000000001 (pinned below), and with it a row, however the system is written.
		expect(() => system(['$x^2 - 10000000000001', '$x + $y'], ['x', 'y'])).toThrow(`${refused}$x, $y.`)
		expect(() => system(['$x + $y', '$x * $y + 10000000000001'], ['x', 'y'])).toThrow(`${refused}$x, $y.`)
		expect(() => system(['$x^2 - 1000000007', '$y^2 - 1000000007', '$z - 1'], ['x', 'y', 'z'])).toThrow(`${refused}$x, $y, $z.`)
		expect(() => system(['$x^2 - 10000000000001', '$x + $y', '$y^2 - 10000000000001'], ['x', 'y'])).toThrow(`${refused}$x, $y.`)
		// Two solutions 2.8e-6 apart, which floats don't place apart: nerdamer gave one.
		expect(() => system(['$x^2 + $y^2 - 1', '$y - 0.999999999999'], ['x', 'y'])).toThrow(`${refused}$x, $y.`)
		// Every value each unknown takes has a row: complex ones, and every pairing.
		expect(system(['$x^2 - 4', '$y^2 - 9'], ['x', 'y'])).toBe('{-2, -3; -2, 3; 2, -3; 2, 3}')
		expect(system(['$x^2 + 1', '$y - $x'], ['x', 'y'])).toBe('{-1i, -1i; 1i, 1i}')
		// A row's mirror solves the system within the rounding at 5e7, but is no solution (x - y is -1e-8 there).
		expect(system(['$x^2 - $y^2 - 1', '$x - $y - 0.00000001'], ['x', 'y'])).toBe('10000000000000001/200000000, 9999999999999999/200000000')
	})

	test('where a value an unknown takes can’t all be found, nor can every solution', () => {
		// Its roots beside 1 are 1e-11 apart, which floats can't place, as for the equation alone.
		expect(() => roots('($x - 1)^2 * ($x^3 + $x + 7) - 0.0000000000000000000001')).toThrow("SOLVE couldn't find every solution for $x.")
		expect(() => system(['($x - 1)^2 * ($x^3 + $x + 7) - 0.0000000000000000000001', '$y - $x'], ['x', 'y'])).toThrow("SOLVE couldn't find every solution of this system for $x, $y.")
	})

	test('a system that isn’t polynomial gives the solutions nerdamer finds, which may not be every one', () => {
		// sin x = 1/2 has two families; nerdamer's search lands on four points, π/6 among them but not 5π/6.
		expect(system(['SIN($x) - $y', '$y - 1/2'], ['x', 'y'])).toContain('0.523598775598, 0.5')
	})

	test('a row nerdamer gives that is no solution is left out, not taken for a solution at a pole', () => {
		const wrongRow = {
			elements: [
				{
					_entries: new Map([
						['v0', { toString: () => '5' }],
						['v1', { toString: () => '2' }]
					])
				}
			]
		}
		const offered = spyOn(nerdamer as unknown as { solveEquations(): unknown }, 'solveEquations').mockImplementation(() => wrongRow)
		try {
			expect(system(['$x - 3', '$y - 2'], ['x', 'y'])).toBe('3, 2')
		} finally {
			offered.mockRestore()
		}
	})

	test('a polynomial system’s one solution the search found is refused where it has others', () => {
		const noMethod = spyOn(nerdamer as unknown as { solveEquations(): unknown }, 'solveEquations').mockImplementation(() => {
			throw new Error('no method')
		})
		try {
			expect(() => system(['$x^2 + $y^2 - 25', '$x + $y - 7'], ['x', 'y'])).toThrow("SOLVE couldn't find every solution of this system for $x, $y.")
		} finally {
			noMethod.mockRestore()
		}
	})

	test('a solution too close to a pole to tell is refused, not left out; one at a pole exactly is none', () => {
		const tooClose = "SOLVE couldn't find every solution of this system for $x, $y: one is too close to where a divisor is 0 to tell."
		// As `1 / ($x - 1) == 10^12` alone is refused; its other solution, 5, isn't the list.
		expect(() => system(['(1 / ($x - 1) - 10^12) * ($x - 5)', '$y - 2'], ['x', 'y'])).toThrow(tooClose)
		expect(() => system(['(1 / ($x - 1000000) - 100000) * ($x - 5)', '$y^2 + 1'], ['x', 'y'])).toThrow(tooClose)
		// At 1/49 the divisor is 0 exactly, though floats give 1 for 0/0 there: no solution, and none to list.
		expect(() => system(['(49 $x - 1) / (49 $x - 1) + $x - 1 - 1/49', '$y - 2'], ['y', 'x'])).toThrow("SOLVE couldn't find a solution of this system for $y, $x.")
		expect(system(['($x - 1) / ($x - 1) * ($x^2 - 1)', '$y - $x - 5'], ['y', 'x'])).toBe('4, -1')
	})

	test('equations that just miss each other have no solution, not a near miss', () => {
		// e^x - x reaches 1 at its lowest, so e^x + y = 2 and x + y = 1.0000000001 never meet.
		expect(() => system(['EXP($x) + $y - 2', '$x + $y - 1.0000000001'], ['x', 'y'])).toThrow("SOLVE couldn't find a solution of this system for $x, $y.")
		// → NOTE: proving there is no solution searches every start, about 4 s alone and 6–7 s on a busy
		// machine, past bun's 5 s default. The budget is for that, not for a hang.
	}, 30_000)

	test('an exact row stands; a value whose text works out to another number in floats is shown as the point checked', () => {
		// 1/2 - SQRT(24999999999999999999) / 10000000000 works out to 0, not 1e-20.
		expect(system(['$x * $y - 0.00000000000000000001', '$x + $y - 1'], ['x', 'y'])).toBe(
			'{1e-20, (100000000000000000000 + 20000000000 * SQRT(24999999999999999999)) / 200000000000000000000; 1/2 + SQRT(24999999999999999999) / 10000000000, 1e-20}'
		)
		expect(system(['$x + $y - 100000000', '$x * $y - 1'], ['x', 'y'])).toBe('{1e-8, (100000000 + 2 * SQRT(2499999999999999)) / 2; 50000000 + SQRT(2499999999999999), 1e-8}')
	})
})

describe('nerdamer 2.1.0’s answers SOLVE relies on, pinned', () => {
	const solved = (text: string) => (nerdamer as unknown as { solve(a: string, b: string): { toString(): string } }).solve(text, 'x').toString()

	test('roots it writes with cbrt, a periodic family with _n, every value as all', () => {
		expect(solved('x^3-2')).toStartWith('{cbrt(2), ')
		expect(solved('sin(x)-1/2')).toBe('{(1/6)*pi+2*_n*pi, (5/6)*pi+2*_n*pi}')
		expect(solved('x/x-1')).toBe('{all}')
	})

	test('a defect: `all` beside a root where only some values solve it (|x| = x holds for x ≥ 0 alone)', () => {
		expect(solved('abs(x)-x')).toBe('{all, 0}')
	})

	test('a defect: one root of x^2 = 10000000000001 only, the negative one, and in a system one row', () => {
		expect(solved('x^2-10000000000001')).toBe('{-10000000000001^(1/2)}')
		const rows = (nerdamer as unknown as { solveEquations(e: string[], v: string[]): { toString(): string } }).solveEquations(['x+y=0', 'x*y=-10000000000001'], ['x', 'y'])
		expect(rows.toString()).toBe('[{x => 10000000000001^(1/2), y => -10000000000001^(1/2)}]')
	})

	test('groebner, lexicographic with the last variable last, ends in a polynomial in it alone', () => {
		const basis = (nerdamer as unknown as { groebner(p: string[], v: string[]): { toString(): string } }).groebner(['x+y', 'x*y+10000000000001'], ['y', 'x'])
		expect(basis.toString()).toBe('[y+x, -10000000000001+x^2]')
	})

	test('cbrt(2)^3 - 2 stays as it is when multiplied out', () => {
		expect((nerdamer('x^3-2') as unknown as { sub(a: string, b: string): { expand(): { toString(): string } } }).sub('x', '(cbrt(2))').expand().toString()).toBe('-2+cbrt(2)^3')
	})

	test('only decimals for a quintic, and gcd left unworked for what isn’t a polynomial', () => {
		expect(solved('x^5-x-1')).toStartWith('{1.1673039782614186843, ')
		expect(nerdamer('gcd(x^(1/2),x)').toString()).toBe('gcd(x^(1/2), x)')
	})

	test('solveEquations answers a Vector of Dictionaries, one per solution', () => {
		const answer = (nerdamer as unknown as { solveEquations(e: string[], v: string[]): { elements: { _entries: Map<string, unknown> }[] } }).solveEquations(['x+y=7', 'x^2+y^2=25'], ['x', 'y'])
		expect(answer.elements.map((solution) => [...solution._entries].map(([name, value]) => `${name}=${value}`))).toEqual([
			['x=4', 'y=3'],
			['x=3', 'y=4']
		])
	})
})
