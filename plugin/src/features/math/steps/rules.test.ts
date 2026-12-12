import { describe, expect, test } from 'bun:test'
import nerdamerJobs from '../engines/jobs/nerdamer'
import { readExpression } from '../symbolic/read'
import type { SymNode } from '../symbolic/node'
import { noteText } from '../value-text'
import { expression } from '../value'
import { jobWorking, stepRules } from './answer-steps'
import { sameValue } from './numeric'
import { ruleText } from './print'
import { checked, type Working } from './working'

/*
	Each job's rules over the examples a person writes, against nerdamer's own answers (the real jobs, run on
	this thread): which steps they show, that each is a true equality, and that a working that doesn't end at
	the answer, or has a wrong step, is never shown.
*/

/** A tree from note maths, failing the test when it doesn't read. */
function tree(text: string): SymNode {
	const read = readExpression(text)
	if (!read) throw new Error(`Unreadable: ${text}`)
	return read.node
}

const jobs = nerdamerJobs as Record<string, (...args: unknown[]) => unknown>

/** A job's working for its arguments, its answer taken from the real job. */
function working(fn: string, ...args: unknown[]): Working | null {
	const answer = jobs[fn](...args)
	return jobWorking({ fn, args, answer })
}

/** A working as `= step   (rule)` lines after its start. */
function lines(fn: string, text: string, ...more: unknown[]): string[] | null {
	const found = working(fn, tree(text), ...more)
	return found && [noteText(expression(found.start)), ...found.steps.map((step) => `= ${noteText(expression(step.result))}   (${ruleText(step.rule)})`)]
}

describe('multiplying out (EXPAND)', () => {
	test('a power of a bracket by its formula, then each term worked out', () => {
		expect(lines('nerdamer.expand', '($x + 2)^2')).toEqual([
			'($x + 2)^2',
			'= $x^2 + 2 $x * 2 + 2^2   (Square of a sum: (a + b)² = a² + 2ab + b²)',
			'= $x^2 + 4 $x + 4   (Work out each term)'
		])
		expect(lines('nerdamer.expand', '($x - 3)^2')?.[1]).toBe('= $x^2 - 2 $x * 3 + 3^2   (Square of a difference: (a - b)² = a² - 2ab + b²)')
		expect(lines('nerdamer.expand', '($x + $y)^3')?.[1]).toBe('= $x^3 + 3 $x^2 $y + 3 $x $y^2 + $y^3   (Cube of a sum: (a + b)³ = a³ + 3a²b + 3ab² + b³)')
		expect(lines('nerdamer.expand', '($x + 1)^5')?.[1]).toContain('(Binomial theorem')
	})

	test('brackets multiplied out, then like terms collected', () => {
		expect(lines('nerdamer.expand', '(2 * $x + 3) * ($x - 4)')).toEqual([
			'(2 $x + 3)($x - 4)',
			'= 2 $x $x - 2 $x * 4 + 3 $x - 3 * 4   (Multiply out the brackets)',
			'= 2 $x^2 - 8 $x + 3 $x - 12   (Work out each term)',
			'= 2 $x^2 - 5 $x - 12   (Collect like terms)'
		])
	})

	test('innermost brackets first; like terms inside a bracket collected before it is multiplied out', () => {
		const found = lines('nerdamer.expand', '(($x + 1)^2 + 1)^2')!
		expect(found.slice(1, 4)).toEqual([
			'= ($x^2 + 2 $x * 1 + 1^2 + 1)^2   (Square of a sum: (a + b)² = a² + 2ab + b²)',
			'= ($x^2 + 2 $x + 1 + 1)^2   (Work out each term)',
			'= ($x^2 + 2 $x + 2)^2   (Collect like terms in the brackets)'
		])
		expect(found.at(-1)).toBe('= $x^4 + 4 $x^3 + 8 $x^2 + 8 $x + 4   (Collect like terms)')
	})

	test('a minus before a bracket, a bracket divided, and parts the rules leave as they are', () => {
		expect(lines('nerdamer.expand', '2 * ($x + 1) - 3 * ($x - 1)')?.at(-1)).toBe('= -$x + 5   (Collect like terms)')
		expect(lines('nerdamer.expand', '($x + 1) / ($x - 1)')).toEqual(['($x + 1) / ($x - 1)', '= $x / ($x - 1) + 1 / ($x - 1)   (Multiply out the brackets)'])
		expect(lines('nerdamer.expand', 'SIN($x) * ($x + 1)')?.at(-1)).toBe('= $x * SIN($x) + SIN($x)   (Work out each term)')
	})

	test('no steps where multiplying out would drop a point where the expression has no value', () => {
		// $x / $x is 1 except at 0, $x^0 is 1 except at 0, 1/$x - 1/$x is 0 except at 0.
		expect(working('nerdamer.expand', tree('$x / $x + $y'))).toBeNull()
		expect(working('nerdamer.expand', tree('$x * (1 / $x + 1)'))).toBeNull()
		expect(working('nerdamer.simplify', tree('$x^0 + 1'))).toBeNull()
		expect(working('nerdamer.simplify', tree('1 / $x - 1 / $x + $y'))).toBeNull()
		expect(working('nerdamer.cancel', tree('($x^3 / $x - 1) / ($x - 1)'))).toBeNull()
		// (1/$x)^-1 is $x except at 0; 0 times 1/$x is 0 except at 0.
		expect(working('nerdamer.expand', tree('(1 / $x)^(-1) + $y'))).toBeNull()
		expect(working('nerdamer.expand', tree('0 * (1 / $x) + $y'))).toBeNull()
		// A denominator that stays one is kept: no point is lost.
		expect(working('nerdamer.expand', tree('($x + 1) / ($x - 1)'))).not.toBeNull()
		expect(working('nerdamer.expand', tree('$x^2 / $x^3 + 1'))).not.toBeNull()
	})

	test('nothing to multiply out, or a power too high to show, has no steps', () => {
		expect(lines('nerdamer.expand', '$x^2 + 1')).toBeNull()
		expect(lines('nerdamer.expand', '($x + 1)^13')).toBeNull()
		expect(lines('nerdamer.expand', '($a + $b + $c)^5')).toBeNull()
	})
})

describe('factoring (FACTOR)', () => {
	test('a quadratic: two numbers, or its roots', () => {
		expect(lines('nerdamer.factor', '$x^2 - 5 * $x + 6')).toEqual([
			'$x^2 - 5 $x + 6',
			'= ($x - 2)($x - 3)   (Two numbers that multiply to 6 and add to -5: -2 and -3)'
		])
		expect(lines('nerdamer.factor', '2 * $x^2 + 5 * $x - 3')?.[1]).toBe('= ($x + 3)(2 $x - 1)   (Its roots are $x = -3 and 1/2 (quadratic formula))')
	})

	test('a common factor, a minus sign, squares', () => {
		expect(lines('nerdamer.factor', '6 * $x^3 + 9 * $x^2')?.[1]).toBe('= 3 $x^2 * (2 $x + 3)   (Take out the common factor 3 $x^2)')
		expect(lines('nerdamer.factor', '-$x^2 + 1')).toEqual([
			'-$x^2 + 1',
			'= -($x^2 - 1)   (Take out the minus sign)',
			'= -($x - 1)($x + 1)   (Difference of two squares: a² - b² = (a - b)(a + b))'
		])
		expect(lines('nerdamer.factor', '4 * $x^2 + 12 * $x + 9')?.[1]).toBe('= (2 $x + 3)^2   (Perfect square: a² + 2ab + b² = (a + b)²)')
		expect(lines('nerdamer.factor', '$x^2 - $y^2')?.[1]).toBe('= ($x - $y)($x + $y)   (Difference of two squares: a² - b² = (a - b)(a + b))')
	})

	test('a root found by the rational root theorem, then the quotient factored', () => {
		expect(lines('nerdamer.factor', '$x^3 - 6 * $x^2 + 11 * $x - 6')).toEqual([
			'$x^3 - 6 $x^2 + 11 $x - 6',
			'= ($x - 1)($x^2 - 5 $x + 6)   ($x = 1 makes it 0, so $x - 1 is a factor: divide by it)',
			'= ($x - 1)($x - 2)($x - 3)   (Two numbers that multiply to 6 and add to -5: -2 and -3)'
		])
	})

	test('candidates that aren’t roots are passed over', () => {
		// ($x - 2)($x - 3)($x + 4): ±1 come first and aren't roots.
		expect(lines('nerdamer.factor', '$x^3 - $x^2 - 14 * $x + 24')?.[1]).toBe(
			'= ($x - 2)($x^2 + $x - 12)   ($x = 2 makes it 0, so $x - 2 is a factor: divide by it)'
		)
	})

	test('a whole number into primes', () => {
		expect(lines('nerdamer.factor', '12')).toEqual([
			'12',
			'= 2 * 6   (Divide by the smallest prime factor, 2)',
			'= 2 * 2 * 3   (Divide by the smallest prime factor, 2)',
			'= 2^2 * 3   (Write repeated factors as powers)'
		])
	})

	test('what can’t be factored further has no steps', () => {
		expect(lines('nerdamer.factor', '$x^2 + 1')).toBeNull()
		expect(lines('nerdamer.factor', '$x^2 - 2')).toBeNull()
		expect(lines('nerdamer.factor', '$x^3 + $x + 1')).toBeNull()
	})
})

describe('SIMPLIFY, CANCEL and COLLECT', () => {
	test('a fraction: top and bottom factored, the common factor cancelled where it isn’t 0', () => {
		expect(lines('nerdamer.simplify', '($x^2 - 1) / ($x - 1)')).toEqual([
			'($x^2 - 1) / ($x - 1)',
			'= ($x - 1)($x + 1) / ($x - 1)   (Factor the top)',
			'= $x + 1   (Cancel the common factor $x - 1, where it isn’t 0)'
		])
		expect(lines('nerdamer.cancel', '($x^2 - 4) / ($x^2 + 4 * $x + 4)')).toEqual([
			'($x^2 - 4) / ($x^2 + 4 $x + 4)',
			'= ($x - 2)($x + 2) / ($x^2 + 4 $x + 4)   (Factor the top)',
			'= ($x - 2)($x + 2) / ($x + 2)^2   (Factor the bottom)',
			'= ($x - 2) / ($x + 2)   (Cancel the common factor $x + 2, where it isn’t 0)'
		])
		expect(lines('nerdamer.cancel', '(2 * $x + 2) / (4 * $x + 4)')?.slice(-2)).toEqual([
			'= 1 / 2   (Cancel the common factors 2 and $x + 1, where they aren’t 0)',
			'= 1/2   (Work out the number)'
		])
		// The 1/2 in front of the top isn't common to both: it moves to the bottom, and only $x - 1 is named.
		expect(lines('nerdamer.cancel', '($x^2 / 2 - 1 / 2) / ($x - 1)')?.find((line) => line.includes('Cancel'))).toBe(
			'= ($x + 1) / 2   (Cancel the common factor $x - 1, where it isn’t 0)'
		)
		// Cancelling $x itself says where it holds.
		expect(lines('nerdamer.simplify', '$x / $x')).toEqual(['$x / $x', '= 1   (Cancel the common factor $x, where it isn’t 0)'])
	})

	test('what is left kept factored when the answer keeps it so', () => {
		expect(lines('nerdamer.simplify', '(($x + 1)^2 * ($x - 2)) / (($x + 1) * ($x - 3))')?.at(-1)).toBe(
			'= ($x + 1)($x - 2) / ($x - 3)   (Cancel the common factor $x + 1, where it isn’t 0)'
		)
		expect(lines('nerdamer.simplify', '2 * $x + 2 + (4 * $x + 4)')?.slice(-2)).toEqual([
			'= 6 $x + 6   (Collect like terms)',
			'= 6($x + 1)   (Take out the common factor 6)'
		])
	})

	test('like terms collected; terms grouped by an unknown’s powers', () => {
		expect(lines('nerdamer.simplify', '$x + $x')).toEqual(['$x + $x', '= 2 $x   (Collect like terms)'])
		expect(lines('nerdamer.collect', '$x^2 + $a * $x + $b * $x + 1', 'x')?.at(-1)).toBe('= $x^2 + ($a + $b) $x + 1   (Group the terms by powers of $x)')
	})

	test('what SIMPLIFY does beyond these rules has no steps', () => {
		expect(lines('nerdamer.simplify', 'SIN($x)^2 + COS($x)^2')).toBeNull()
		expect(lines('nerdamer.simplify', 'LN(EXP($x))')).toBeNull()
	})

	test('every job with rules: the symbolic functions, D, INTEGRAL and SOLVE', () => {
		expect(Object.keys(stepRules).sort()).toEqual([
			'calculus.antiderivative',
			'calculus.derivative',
			'nerdamer.cancel',
			'nerdamer.collect',
			'nerdamer.expand',
			'nerdamer.factor',
			'nerdamer.simplify',
			'nerdamer.solve',
			'nerdamer.solveSystem'
		])
	})
})

describe('a working is shown only when every step is true and it ends at the answer', () => {
	const expand = (text: string) => {
		const start = tree(text)
		const answer = jobs['nerdamer.expand'](start)
		return { start, answer, found: working('nerdamer.expand', start)! }
	}

	test('a step changed to something untrue fails the check', () => {
		const { answer, found } = expand('($x + 2)^2')
		const wrong: Working = { ...found, steps: [{ ...found.steps[0], result: tree('$x^2 + 2 * $x + 4') }, ...found.steps.slice(1)] }
		expect(checked(found, answer)).not.toBeNull()
		expect(checked(wrong, answer)).toBeNull()
	})

	test('a working whose last step isn’t the answer as written fails, though it is equal', () => {
		const { found } = expand('($x + 2)^2')
		expect(checked(found, expression(tree('4 + 4 * $x + $x^2')))).toBeNull()
	})

	test('a working with no steps is no working', () => {
		const start = tree('$x + 1')
		expect(checked({ start, steps: [] }, expression(start))).toBeNull()
	})
})

describe('checking a step with numbers', () => {
	test('equal trees, different ones, and ones that differ only off the line of real numbers', () => {
		expect(sameValue(tree('($x + 1)^2'), tree('$x^2 + 2 * $x + 1'))).toBe('equal')
		expect(sameValue(tree('($x + 1)^2'), tree('$x^2 + 1'))).toBe('different')
		expect(sameValue(tree('$x * $y'), tree('$y * $x'))).toBe('equal')
		expect(sameValue(tree('$x - $y'), tree('$y - $x'))).toBe('different')
		// True only where $x >= 0: one side has no value at the negative sample points.
		expect(sameValue(tree('SQRT($x)^2'), tree('$x'))).toBe('different')
	})

	test('a difference far below what a step could show still counts', () => {
		expect(sameValue(tree('$x'), tree('$x * 1.00001'))).toBe('different')
		expect(sameValue(tree('$x + 1'), tree('$x + 1.000001'))).toBe('different')
		// Worked out exactly: off by one in about 10^12 is still off.
		expect(sameValue(tree('($x + 1000)^4'), tree('($x + 1000)^4 + 1'))).toBe('different')
		expect(sameValue(tree('($x + 1000)^4'), tree('$x^4 + 4000 * $x^3 + 6000000 * $x^2 + 4000000000 * $x + 1000000000000'))).toBe('equal')
		// A function is worked out in floats, within 1E-9.
		expect(sameValue(tree('SIN($x) * 2'), tree('2 * SIN($x)'))).toBe('equal')
		expect(sameValue(tree('SIN($x)'), tree('SIN($x) + 0.000001'))).toBe('different')
	})

	test('what it can’t work out is unknown, never equal', () => {
		expect(sameValue(tree('GAMMA($x)'), tree('GAMMA($x)'))).toBe('unknown')
		expect(sameValue(tree('LN(-1 - $x^2)'), tree('LN(-1 - $x^2)'))).toBe('unknown')
	})

	test('a tree a step can’t be checked on makes the working go', () => {
		const start = tree('ACOT($x) * ($x + 1)')
		expect(working('nerdamer.expand', start)).toBeNull()
	})
})

describe('cost', () => {
	test('a polynomial with many possible rational roots is not searched while an answer is drawn', () => {
		const start = tree('720720 * $x^60 + $x + 720720')
		const began = performance.now()
		jobWorking({ fn: 'nerdamer.factor', args: [start], answer: expression(start) })
		expect(performance.now() - began).toBeLessThan(1000)
	})
})

describe('a sweep over many polynomials', () => {
	/** Small polynomials and products of them, as a person might write them. */
	function corpus(): string[] {
		const out: string[] = []
		const linear = ['$x + 1', '$x - 2', '2 * $x + 3', '3 * $x - 1', '$x + $y', '$x / 2 + 1']
		for (const a of linear) {
			out.push(`(${a})^2`, `(${a})^3`)
			for (const b of linear) out.push(`(${a}) * (${b})`, `(${a}) * (${b}) - $x^2`)
		}
		return out
	}

	test('EXPAND: every one gets a working, every step true, each ending at the answer', () => {
		let shown = 0
		for (const text of corpus()) {
			const start = tree(text)
			const found = working('nerdamer.expand', start)
			if (!found) continue
			shown++
			let before = found.start
			for (const step of found.steps) {
				expect(sameValue(before, step.result)).toBe('equal')
				before = step.result
			}
		}
		expect(shown).toBe(corpus().length)
	})

	test('FACTOR of their products: every one gets a working', () => {
		const roots = [-3, -2, -1, 1, 2, 5]
		let shown = 0
		let total = 0
		for (const a of roots) {
			for (const b of roots) {
				for (const c of [1, 2, 3]) {
					total++
					const text = `${c} * $x^2 + ${-c * (a + b)} * $x + ${c * a * b}`
					if (working('nerdamer.factor', tree(text))) shown++
				}
			}
		}
		expect(shown).toBe(total)
	})
})
