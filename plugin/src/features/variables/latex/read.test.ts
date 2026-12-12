import { describe, expect, test } from 'bun:test'
import { evaluate, type Resolver, type Result } from '../expression'
import { readLatex } from './read'

/** The note's variables these tests read, as `$a = 3` and so on above the formula. */
const variables: Record<string, unknown> = { a: 3, b: 4, x: 2, r: 1, d: 8, budget: 100, x_1: 5, v_max: 7, α: 0.5, y: 10, c: 1, o: 1, s: 1, t: 1 }

const resolver: Resolver = {
	variable: (name) => (name in variables ? { value: variables[name] } : { error: `$${name} isn't assigned` }),
	reference: (target) => (target.kind === 'variable' && target.name === 'total' ? { value: 1200 } : { error: 'No such reference' })
}

/** A formula's answer: its value, or its error (the reader's or the evaluation's). */
function answer(latex: string): unknown {
	const reading = readLatex(latex)
	if ('error' in reading) return { error: reading.error }
	const result: Result = evaluate(reading.node, resolver)
	return 'value' in result ? result.value : { error: result.error }
}

const close = (latex: string, value: number) => {
	const got = answer(latex)
	expect(typeof got).toBe('number')
	expect(got as number).toBeCloseTo(value, 10)
}

describe('LaTeX formulas calculate as note maths', () => {
	test("the task's examples", () => {
		close(String.raw`\frac{1}{2} + \frac{1}{3}`, 5 / 6)
		expect(answer(String.raw`\sqrt{a^2 + b^2}`)).toBe(5)
		// The integral is INTEGRAL, worked out by the engine (`calculus.test.ts`).
		expect(readLatex(String.raw`\int_0^1 x^2 \, dx`)).toMatchObject({ node: { type: 'call', name: 'INTEGRAL' } })
	})

	test('fractions, roots and binomials, with single-token arguments as LaTeX takes them', () => {
		expect(answer(String.raw`\frac12`)).toBe(0.5)
		expect(answer(String.raw`\dfrac{3}{4} + \tfrac{1}{4}`)).toBe(1)
		expect(answer(String.raw`\sqrt[3]{27}`)).toBe(3)
		close(String.raw`\sqrt[5]{32}`, 2)
		expect(answer(String.raw`\binom{5}{2}`)).toBe(10)
		// `x^23` is x² times 3, as it is typeset; `x^2 3` too.
		expect(answer('x^23')).toBe(12)
		expect(answer('x^2 3')).toBe(12)
		expect(answer('2^{10}')).toBe(1024)
		expect(answer('x^-1')).toBe(0.5)
	})

	test('products: explicit and side by side at one level, left to right, as note maths reads them (Math Q16)', () => {
		expect(answer(String.raw`a \cdot b`)).toBe(12)
		expect(answer(String.raw`a \times b \div 2`)).toBe(6)
		close(String.raw`2\pi r`, 2 * Math.PI)
		// As note maths reads `1/2 $x`: half of $x.
		expect(answer('1/2x')).toBe(1)
		expect(answer('8/2x y')).toBe(80)
		expect(answer('2(3+4)')).toBe(14)
		expect(answer(String.raw`\frac{x}{2}y`)).toBe(10)
		expect(answer('ab')).toBe(12)
		expect(answer('-x^2')).toBe(-4)
	})

	test('two numbers side by side are typeset as one, so they are no product', () => {
		expect(answer('2 3')).toEqual({ error: 'Two numbers in a row: 2 and 3' })
	})

	test('brackets of every kind, absolute values, floor and ceiling', () => {
		expect(answer(String.raw`\left( 1 + 2 \right) \cdot 3`)).toBe(9)
		expect(answer('[1 + 2] \\cdot {3}')).toBe(9)
		expect(answer('|-3| + |x - 5|')).toBe(6)
		expect(answer(String.raw`\left| -2 \right| + \lvert -1 \rvert`)).toBe(3)
		expect(answer(String.raw`\lfloor 2.7 \rfloor + \lceil 2.1 \rceil`)).toBe(5)
		expect(answer(String.raw`\left\lfloor -2.5 \right\rfloor`)).toBe(-3)
		expect(answer(String.raw`\bigl( 2 \bigr)^2`)).toBe(4)
	})

	test('functions, with brackets or taking the factors after them', () => {
		expect(answer(String.raw`\sin(\pi/2)`)).toBe(1)
		close(String.raw`\sin^2 x + \cos^2 x`, 1)
		close(String.raw`\sin^{-1} 1`, Math.PI / 2)
		close(String.raw`\sin x \cos x`, Math.sin(2) * Math.cos(2))
		close(String.raw`\sin 2x`, Math.sin(4))
		close(String.raw`\ln e`, 1)
		expect(answer(String.raw`\log_2 8`)).toBe(3)
		expect(answer(String.raw`\log 1000`)).toBe(3)
		expect(answer(String.raw`\max(1, 5, 3)`)).toBe(5)
		expect(answer(String.raw`\operatorname{round}(2.567, 2)`)).toBe(2.57)
		expect(answer(String.raw`\operatorname{nosuch}(1)`)).toEqual({ error: 'There is no function nosuch' })
		expect(answer(String.raw`\operatorname{PI}()`)).toBe(Math.PI)
		expect(answer(String.raw`\operatorname{PI}\left(\right)`)).toBe(Math.PI)
	})

	test('a function name written without its backslash is one only as a whole word', () => {
		expect(answer('sin(0)')).toBe(0)
		// `cost` is c·o·s·t (all 1 here), never cos t.
		expect(answer('cost')).toBe(1)
	})

	test('letters are the note variables; e, i and π are always the constants', () => {
		expect(answer('y')).toBe(10)
		expect(answer('z')).toEqual({ error: "$z isn't assigned" })
		expect(answer(String.raw`x_1 + v_{max} + v_{\text{max}}`)).toBe(19)
		expect(answer(String.raw`\alpha \cdot 2`)).toBe(1)
		expect(answer('α + 1')).toBe(1.5)
		expect(answer(String.raw`\mathit{budget} \times 2`)).toBe(200)
		expect(answer(String.raw`\$budget / 4`)).toBe(25)
		close('e^{2}', Math.exp(2))
		// `e^{i\pi}` is -1: `e` is EXP(1), raised as note maths raises `e^x`.
		const euler = answer(String.raw`e^{i\pi}`) as { re: number; im: number }
		expect(euler.re).toBeCloseTo(-1, 12)
		expect(euler.im).toBeCloseTo(0, 12)
		close(String.raw`\mathrm{e}`, Math.E)
		expect(answer('i^2')).toMatchObject({ kind: 'complex', re: -1, im: 0 })
		close(String.raw`\pi`, Math.PI)
	})

	test('a reference written inside maths reads the note it points at', () => {
		expect(answer(String.raw`\{\{Budget\$total\}\} / 12`)).toBe(100)
	})

	test('units, conversions and degrees, as note maths reads them', () => {
		expect(answer(String.raw`5\,\mathrm{km} \to \mathrm{mi}`)).toMatchObject({ kind: 'quantity', unit: 'mi' })
		expect(answer(String.raw`5\,\text{km} \text{ in } \mathrm{mi}`)).toMatchObject({ kind: 'quantity', unit: 'mi' })
		// Without a unit after it, `\text{in}` is the inch.
		expect(answer(String.raw`2\,\text{in}`)).toMatchObject({ kind: 'quantity', value: 2, unit: 'in' })
		expect(answer(String.raw`3\,\mathrm{m}^2`)).toMatchObject({ kind: 'quantity', value: 3, unit: 'm^2' })
		close(String.raw`\sin 30^{\circ}`, 0.5)
		// A function without brackets takes each factor with its unit: the sine of 30°, not 30 radians in degrees.
		// (Plain strings: Bun's transpiler turns a non-ASCII character in a String.raw template into `\u00B0`.)
		close('\\sin 30°', 0.5)
		close('2\\sin 30°', 1)
		close(String.raw`\cos 2\,\mathrm{rad}`, Math.cos(2))
		// A unit's one-digit power leaves the rest of the number: m² and then 3.
		expect(answer(String.raw`5\,\mathrm{m}^23`)).toMatchObject({ kind: 'quantity', value: 15, unit: 'm^2' })
		expect(answer('30°')).toMatchObject({ kind: 'quantity', value: 30, unit: '°' })
	})

	test('percentages: 50\\% is 0.5, and a trailing one adds a share as note maths does (Math Q11)', () => {
		expect(answer('50\\%')).toBe(0.5)
		expect(answer('150 + 20\\%')).toBe(180)
		expect(answer('150 - 20\\%')).toBe(120)
	})

	test('matrices, and vmatrix as the determinant', () => {
		expect(answer(String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`)).toEqual([
			[1, 2],
			[3, 4]
		])
		expect(answer(String.raw`\begin{bmatrix} 1 & 2 \\ 3 & 4 \\ \end{bmatrix}`)).toEqual([
			[1, 2],
			[3, 4]
		])
		expect(answer(String.raw`\det \begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`)).toBe(-2)
		expect(answer(String.raw`\begin{vmatrix} 1 & 2 \\ 3 & 4 \end{vmatrix}`)).toBe(-2)
		expect(answer(String.raw`\begin{pmatrix} 1 & 2 \\ 3 \end{pmatrix}`)).toEqual({ error: 'Each row of a matrix needs as many entries' })
	})

	test('comparisons, factorials and ±', () => {
		expect(answer(String.raw`a \le b`)).toBe(true)
		expect(answer(String.raw`a \neq 3`)).toBe(false)
		expect(answer('5!')).toBe(120)
		expect(answer(String.raw`3 \pm 1`)).toEqual([[4, 2]])
	})

	test('what binds a variable is read as a calculus function (worked out in `calculus.test.ts`)', () => {
		const called = (latex: string) => {
			const reading = readLatex(latex)
			return 'node' in reading && reading.node.type === 'call' ? reading.node.name : reading
		}
		expect(called(String.raw`\sum_{k=1}^{10} k`)).toBe('SUMOF')
		expect(called(String.raw`\prod_{k=1}^{10} k`)).toBe('PRODUCTOF')
		expect(called(String.raw`\lim_{x \to 0} x`)).toBe('LIMIT')
		expect(called(String.raw`\frac{d}{dx} x^2`)).toBe('D')
		expect(called(String.raw`\frac{\mathrm{d}y}{\mathrm{d}x}`)).toBe('D')
		// An upright d is the differential, never the day unit: outside an integral or a derivative it says so.
		expect(answer(String.raw`2\,\mathrm{d}x`)).toEqual({
			error: '\\mathrm{d} is a differential: it ends an integral, \\int f \\, \\mathrm{d}x, or writes a derivative, \\frac{\\mathrm{d}}{\\mathrm{d}x} f'
		})
		// A d over a number, or over d, is no derivative: below it there must be a differential of a letter.
		expect(answer(String.raw`\frac{d}{d}`)).toBe(1)
		expect(answer(String.raw`\frac{d}{2}`)).toBe(4)
	})

	test("what isn't maths says why", () => {
		expect(answer(String.raw`\text{apples}`)).toEqual({ error: "\\text{apples} isn't maths" })
		expect(answer(String.raw`\mathrm{km}`)).toEqual({ error: 'km is a unit: write the number before it, as in 5\\,\\mathrm{km}' })
		expect(answer('x = 3')).toEqual({ error: 'The formula holds an = of its own: only the = after the maths asks for the answer' })
		expect(answer(String.raw`\frac{1}{2`)).toEqual({ error: 'A { is never closed' })
		expect(answer('|x')).toEqual({ error: '|x is never closed with |' })
		expect(answer(String.raw`\foo`)).toEqual({ error: "\\foo isn't calculated" })
		expect(answer('  ')).toEqual({ error: 'The formula is empty' })
		expect(answer('x^.5')).toEqual({ error: 'Write {.5} in braces' })
	})
})
