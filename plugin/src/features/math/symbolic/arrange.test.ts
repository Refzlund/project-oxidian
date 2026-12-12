import { describe, expect, test } from 'bun:test'
import { exactText, noteText } from '../value-text'
import { complex, exact, expression, isRich, type Scalar } from '../value'
import { answerOf, arrange, collected, fractionsCleared, leadsNegative, overOneDenominator } from './arrange'
import { readNerdamer } from './nerdamer-syntax'
import type { SymNode } from './node'
import { noteSyntax } from './print'
import { readExpression } from './read'

/*
	Arranging answers as a person writes them, from nerdamer's own texts (as nerdamer 2.1.0 wrote them for
	the task's examples), and two properties over thousands of random trees: what `arrange` gives prints as
	text the note parser reads back as the very same tree, and means the same as what it was given.
*/

/** nerdamer's answer for the unknowns `names` (v0, v1…), arranged and shown as a note shows it. */
function shown(nerdamerText: string, names: string[] = ['x'], factored = false): string {
	const answer = answerOf(arrange(readNerdamer(nerdamerText, names), { factored }))
	return isRich(answer) ? noteText(answer) : String(answer)
}

describe('the order and shape a person writes', () => {
	test('a sum from the highest power down, constants last; several unknowns by total degree, then by name', () => {
		expect(shown('8+12*v0+6*v0^2+v0^3')).toBe('$x^3 + 6 * $x^2 + 12 * $x + 8')
		expect(shown('v0^2+2*v0*v1+v1^2', ['x', 'y'])).toBe('$x^2 + 2 * $x * $y + $y^2')
		expect(shown('v1^2+v0', ['x', 'y'])).toBe('$y^2 + $x')
		expect(shown('2+v0+v0^-1')).toBe('$x + 2 + 1 / $x')
		expect(shown('sin(v0)+v0*sin(v0)')).toBe('$x * SIN($x) + SIN($x)')
	})

	test('like terms added up, as nerdamer does, so arranging what `arrange` wrote changes nothing', () => {
		const arranged = (text: string) => noteSyntax(arrange(readExpression(text)!.node), plainStyle)
		expect(arranged('$x + $x + 1 + 2')).toBe('2 * $x + 3')
		expect(arranged('0.5 - PI() + PI()')).toBe('0.5')
		expect(arranged('3 / (2 * (0.5 - PI() + PI()))')).toBe('3')
		expect(arranged('$x * $y - $y * $x')).toBe('0')
	})

	test('a fraction’s coefficient split round its term, signs as subtraction or on the first part', () => {
		expect(shown('(5/6)*v0')).toBe('5 * $x / 6')
		expect(shown('-3/4+(3/4)*v0')).toBe('3 * $x / 4 - 3/4')
		expect(shown('-(-1+v0)')).toBe('-$x + 1')
		expect(shown('-v0^2-v0')).toBe('-$x^2 - $x')
		expect(shown('(-5/6)*v0+1')).toBe('-5 * $x / 6 + 1')
		expect(shown('1/2')).toBe('1/2')
		expect(shown('-1/2')).toBe('-1/2')
	})

	test('negative powers in the denominator, x^(1/2) as SQRT, e^x as EXP, pi as PI()', () => {
		expect(shown('(v1*v0)^-1*(v0+v1)', ['x', 'y'])).toBe('($x + $y) / ($x * $y)')
		expect(shown('((1+v0)*(2+v0))^-1')).toBe('1 / (($x + 1) * ($x + 2))')
		expect(shown('2*2^(1/2)')).toBe('2 * SQRT(2)')
		expect(shown('v0^(-1/2)')).toBe('1 / SQRT($x)')
		expect(shown('v0^(1/3)')).toBe('$x^(1/3)')
		expect(shown('e^(2*v0)')).toBe('EXP(2 * $x)')
		expect(shown('e')).toBe('EXP(1)')
		expect(shown('(1/2)*pi')).toBe('PI() / 2')
		expect(shown('2^(-v0)')).toBe('2^-$x')
	})

	test('FACTOR’s shape: brackets in order, a minus kept before them, whole numbers’ powers kept', () => {
		expect(shown('(-3+v0)*(-2+v0)', ['x'], true)).toBe('($x - 2) * ($x - 3)')
		expect(shown('(1+v0)*(-1+v0)*(1+v0+v0^2)*(1-v0+v0^2)', ['x'], true)).toBe('($x - 1) * ($x + 1) * ($x^2 - $x + 1) * ($x^2 + $x + 1)')
		expect(shown('-(-1+v0)', ['x'], true)).toBe('-($x - 1)')
		expect(shown('-(1+v0)*(-1+v0)', ['x'], true)).toBe('-($x - 1) * ($x + 1)')
		expect(shown('2^2*3', [], true)).toBe('2^2 * 3')
		expect(shown('2^2*3', [])).toBe('12')
		expect(shown('(1/4)*(-2+v0)*(2+v0)', ['x'], true)).toBe('($x - 2) * ($x + 2) / 4')
		expect(shown('a*((1+x)^2)'.replaceAll('a', 'v0').replaceAll('x', 'v1'), ['a', 'x'], true)).toBe('$a * ($x + 1)^2')
	})

	test('i: a multiple of i is written with its number (`1i`), its sign on the term', () => {
		expect(shown('2*i', [])).toBe('2i')
		expect(shown('-4+4*i*v0+v0^2')).toBe('$x^2 + 4i * $x - 4')
		expect(shown('-i*v0')).toBe('-1i * $x')
		expect(answerOf(arrange(readNerdamer('-2*i', [])))).toEqual(complex(-0, -2))
		// A complex number with both parts, as a factor beside another number (no answer of nerdamer's has
		// this shape, but a tree may): ordered by its text, as it is no single number.
		const leaf = (value: Scalar): SymNode => ({ type: 'value', value })
		const product: SymNode = { type: 'binary', op: '*', left: leaf(complex(1, 1)), right: leaf(complex(2, 3)) }
		expect(() => arrange(product)).not.toThrow()
		const square: SymNode = { type: 'binary', op: '^', left: leaf(2), right: leaf(2) }
		expect(() => arrange({ type: 'binary', op: '*', left: leaf(complex(1, 1)), right: square }, { factored: true })).not.toThrow()
	})

	test('an answer is a number when it is one: a float to 2^53, an exact fraction, a big integer', () => {
		expect(answerOf(arrange(readNerdamer('10', [])))).toBe(10)
		expect(answerOf(arrange(readNerdamer('5/6', [])))).toEqual(exact(5n, 6n))
		expect(answerOf(arrange(readNerdamer('1267650600228229401496703205376', [])))).toEqual(exact(2n ** 100n))
		expect(answerOf(arrange(readNerdamer('0.3', [])))).toBe(0.3)
		expect(answerOf(arrange(readNerdamer('0', [])))).toBe(0)
		expect(answerOf(arrange(readNerdamer('2^(1/2)', [])))).toEqual(expression({ type: 'call', name: 'SQRT', args: [{ type: 'value', value: 2 }] }))
	})
})

describe('COLLECT and CANCEL’s parts', () => {
	test('collected by one unknown’s power, its coefficients bracketed, the rest left as terms', () => {
		const tree = readNerdamer('v2+v0*v3+v1*v3+v3^2', ['a', 'b', 'c', 'x'])
		expect(noteSyntax(collected(tree, 'x'), plainStyle)).toBe('$x^2 + ($a + $b) * $x + $c')
		expect(noteSyntax(collected(readNerdamer('-v0*v1-v1+2', ['a', 'x']), 'x'), plainStyle)).toBe('(-$a - 1) * $x + 2')
		expect(noteSyntax(collected(readNerdamer('v0^-1+v0+sin(v0)', ['x']), 'x'), plainStyle)).toBe('$x + SIN($x) + 1 / $x')
		expect(noteSyntax(collected(readNerdamer('3*v0-v1', ['x', 'y']), 'x'), plainStyle)).toBe('3 * $x - $y')
		expect(noteSyntax(collected(readNerdamer('0', []), 'x'), plainStyle)).toBe('0')
	})

	test('over one denominator: fractions’ denominators multiplied, a coefficient’s denominator too', () => {
		const parts = (text: string, names: string[]) => {
			const { numerator, denominator } = overOneDenominator(readNerdamer(text, names))
			return `${noteSyntax(numerator, plainStyle)} | ${noteSyntax(denominator, plainStyle)}`
		}
		expect(parts('v0^-1+v1^-1', ['x', 'y'])).toBe('$x + $y | $x * $y')
		expect(parts('(1/2)*v0^-1', ['x'])).toBe('1 | 2 * $x')
		expect(parts('v0', ['x'])).toBe('$x | 1')
	})

	test('fractions cleared by the smallest whole number; a leading term’s sign', () => {
		expect(fractionsCleared(readNerdamer('(1/2)*v0+1/3', ['x']))).toBe(6n)
		expect(fractionsCleared(readNerdamer('v0+1', ['x']))).toBe(1n)
		expect(fractionsCleared(readNerdamer('0.5*v0+1/3', ['x']))).toBe(1n)
		expect(leadsNegative(readNerdamer('-4-4*v0', ['x']))).toBe(true)
		expect(leadsNegative(readNerdamer('4-v0^0+v0', ['x']))).toBe(false)
	})
})

/*
	──────────────────────────────
	    Properties over random trees
	──────────────────────────────
*/

/** How the tests print a tree with every digit. */
const plainStyle = {
	number: (value: number) => String(value),
	scalar: (value: Scalar) => (isRich(value) ? exactText(value) : String(value)),
	symbol: (name: string) => `$${name}`,
	spaced: false
}

/** A seeded random source (mulberry32), so a failing tree can be found again. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** A random tree of the shapes nerdamer answers with: sums, products, quotients, powers, a few functions. */
function randomTree(random: () => number, depth = 0): SymNode {
	const pick = <T>(options: readonly T[]) => options[Math.floor(random() * options.length)]
	const leaf = (): SymNode =>
		pick<SymNode>([
			{ type: 'value', value: pick([0, 1, 2, 3, 5, 12, -1, -3, 0.5, 2.25]) },
			{ type: 'value', value: exact(BigInt(pick([1, -2, 5, 7])), BigInt(pick([2, 3, 6]))) },
			{ type: 'value', value: exact(2n ** 60n + 1n) },
			{ type: 'symbol', name: pick(['x', 'y', 'a']) },
			{ type: 'symbol', name: 'x' },
			{ type: 'call', name: 'PI', args: [] }
		])
	if (depth > 3) return leaf()
	switch (Math.floor(random() * 9)) {
		case 0:
		case 1:
			return { type: 'binary', op: pick(['+', '-'] as const), left: randomTree(random, depth + 1), right: randomTree(random, depth + 1) }
		case 2:
		case 3:
			return { type: 'binary', op: pick(['*', '/'] as const), left: randomTree(random, depth + 1), right: randomTree(random, depth + 1) }
		case 4: {
			const power = pick<SymNode>([
				{ type: 'value', value: pick([2, 3, -1, -2]) },
				{ type: 'value', value: exact(1n, 2n) },
				{ type: 'value', value: exact(-1n, 2n) },
				{ type: 'value', value: exact(2n, 3n) }
			])
			return { type: 'binary', op: '^', left: randomTree(random, depth + 1), right: power }
		}
		case 5:
			return { type: 'unary', op: '-', operand: randomTree(random, depth + 1) }
		case 6:
			return { type: 'call', name: pick(['SIN', 'COS', 'ABS', 'LN', 'SQRT']), args: [randomTree(random, depth + 1)] }
		case 7:
			return { type: 'binary', op: '^', left: { type: 'call', name: 'EXP', args: [{ type: 'value', value: 1 }] }, right: randomTree(random, depth + 1) }
		default:
			return leaf()
	}
}

/**
 * A tree's value at a point, as plain floats: NaN where it has none, and where any part of it is huge (floats
 * can't tell `COS(3458764513820540931)` from its neighbours, so such trees grade nothing).
 */
function valueAt(node: SymNode, at: Record<string, number>): number {
	const value = rawValueAt(node, at)
	return Math.abs(value) > 1e5 ? Number.NaN : value
}

/** `valueAt` without the size guard. */
function rawValueAt(node: SymNode, at: Record<string, number>): number {
	switch (node.type) {
		case 'value': {
			const { value } = node
			if (typeof value === 'number') return value
			if (isRich(value) && value.kind === 'exact') return Number(value.num) / Number(value.den)
			return Number.NaN
		}
		case 'symbol':
			return at[node.name]
		case 'unary':
			return -valueAt(node.operand, at)
		case 'binary': {
			const [l, r] = [valueAt(node.left, at), valueAt(node.right, at)]
			return node.op === '+' ? l + r : node.op === '-' ? l - r : node.op === '*' ? l * r : node.op === '/' ? l / r : l ** r
		}
		case 'call': {
			const [arg] = node.args.map((part) => valueAt(part, at))
			const fns: Record<string, (v: number) => number> = { SIN: Math.sin, COS: Math.cos, ABS: Math.abs, LN: Math.log, SQRT: Math.sqrt, EXP: Math.exp, PI: () => Math.PI }
			return fns[node.name](arg)
		}
	}
}

/** Whether two floats agree to about 9 digits (or are both not finite). */
function agree(a: number, b: number): boolean {
	if (!Number.isFinite(a) || !Number.isFinite(b)) return true
	return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
}

describe('properties of every arranged tree', () => {
	const random = seeded(20261212)
	const trees = Array.from({ length: 4000 }, () => randomTree(random))

	test('its printed text reads back as the same tree, every digit (saved) and as a note shows it', () => {
		const failures: string[] = []
		for (const tree of trees) {
			for (const factored of [false, true]) {
				const arranged = arrangedOrNull(tree, { factored })
				if (!arranged) continue
				const saved = noteSyntax(arranged, plainStyle)
				const read = readExpression(saved)
				if (!read || !Bun.deepEquals(read.node, arranged, true)) failures.push(saved)
				// A note's 12 digits print the same tree whenever its floats have at most 12.
				const answer = answerOf(arranged)
				if (isRich(answer) && answer.kind === 'expression' && !hasLongFloat(arranged)) {
					const back = readExpression(noteText(answer))
					if (!back || !Bun.deepEquals(back.node, arranged, true)) failures.push(`shown: ${noteText(answer)}`)
				}
			}
			if (failures.length >= 10) break
		}
		expect(failures).toEqual([])
	})

	test('it means what it was given: the same value at random points', () => {
		const points = [
			{ x: 0.7, y: 1.9, a: -0.4 },
			{ x: 2.3, y: -0.6, a: 1.3 }
		]
		const failures: string[] = []
		for (const tree of trees) {
			for (const factored of [false, true]) {
				const arranged = arrangedOrNull(tree, { factored })
				if (!arranged) continue
				for (const at of points) {
					if (!agree(valueAt(tree, at), valueAt(arranged, at))) failures.push(`${noteSyntax(tree, plainStyle)} → ${noteSyntax(arranged, plainStyle)}`)
				}
			}
			if (failures.length >= 10) break
		}
		expect(failures).toEqual([])
	})

	test('arranging it again changes nothing', () => {
		const failures: string[] = []
		for (const tree of trees) {
			const arranged = arrangedOrNull(tree)
			if (arranged && !Bun.deepEquals(arrange(arranged), arranged, true)) failures.push(`${noteSyntax(tree, plainStyle)} → ${noteSyntax(arranged, plainStyle)}`)
			if (failures.length >= 10) break
		}
		expect(failures).toEqual([])
	})

	test('the oracle notices: a sign dropped, or a tree the reader reads differently, fails', () => {
		const tree = readNerdamer('-(-1+v0)', ['x'])
		const wrong: SymNode = { type: 'binary', op: '-', left: { type: 'symbol', name: 'x' }, right: { type: 'value', value: 1 } }
		expect(agree(valueAt(tree, { x: 0.7 }), valueAt(wrong, { x: 0.7 }))).toBe(false)
		// A sign on a number prints `-3 * $x`, which the reader reads as the number -3: a different tree.
		const signOnNumber: SymNode = { type: 'binary', op: '*', left: { type: 'unary', op: '-', operand: { type: 'value', value: 3 } }, right: { type: 'symbol', name: 'x' } }
		expect(noteSyntax(signOnNumber, plainStyle)).toBe('-3 * $x')
		expect(Bun.deepEquals(readExpression('-3 * $x')?.node, signOnNumber, true)).toBe(false)
	})
})

/**
 * A tree arranged, or null for one dividing by zero or whose floats overflow (random trees reach both;
 * nerdamer refuses the first and keeps big numbers exact, so its answers never do).
 */
function arrangedOrNull(tree: SymNode, options: { factored?: boolean } = {}): SymNode | null {
	try {
		return arrange(tree, options)
	} catch (error) {
		if (error instanceof Error && (error.message === 'Division by zero.' || error.message === 'A number in the answer is too large to write.')) return null
		throw error
	}
}

/** Whether a tree holds a float with more digits than a note shows. */
function hasLongFloat(node: SymNode): boolean {
	if (node.type === 'value') return typeof node.value === 'number' && String(node.value) !== String(Number(node.value.toPrecision(12)))
	if (node.type === 'unary') return hasLongFloat(node.operand)
	if (node.type === 'binary') return hasLongFloat(node.left) || hasLongFloat(node.right)
	if (node.type === 'call') return node.args.some(hasLongFloat)
	return false
}
