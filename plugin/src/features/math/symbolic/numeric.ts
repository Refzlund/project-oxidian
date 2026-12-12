/*
	──────────────────────────────
	   Expression trees as numbers
	──────────────────────────────
	A tree worked out in complex floating point at given values of its unknowns: how SOLVE checks a root by
	putting it back in (`engines/jobs/nerdamer-solve.ts`), whatever nerdamer said. Every function a tree may
	hold (`nerdamer-syntax.ts` `crossesToNerdamer`) is here with its principal value, as nerdamer and
	Sheets' IM functions take it, so a complex root is checked as surely as a real one.

	→ KEY: nothing here rounds or decides: a value that isn't finite, a division by zero, a logarithm of 0
	  or a function it doesn't know is no value (null). The caller compares sizes.
	→ NOTE: the inverse functions use their logarithm forms (asin z = -i ln(iz + √(1 - z²)) and kin),
	  which agree with Math.asin and the rest on their real domains.
*/

import { complexExp, complexLn, complexOperate, complexSqrt, complexTrigonometry, type ComplexTrigonometry } from '../kinds/complex'
import { exactToNumber } from '../kinds/exact'
import { complex, isRich, type Complex } from '../value'
import type { SymBinaryOperator, SymNode } from './node'

/** A complex number as plain parts, which is all the arithmetic here needs. */
export interface Parts {
	/** The real part. */
	readonly re: number
	/** The imaginary part. */
	readonly im: number
}

/**
 * @description A tree's value at the given values of its unknowns, in complex floating point.
 * @param values - each unknown's value by its name (without `$`); an unknown missing here makes the tree no value
 * @returns the value, or null where the tree has none there (a pole, a logarithm of 0, overflow, an unknown
 *   function or a constant that is no number)
 * @example numericValue(tree of `$x^2 + 1`, new Map([['x', { re: 0, im: 1 }]])) // { re: 0, im: 0 }
 */
export function numericValue(node: SymNode, values: ReadonlyMap<string, Parts>): Parts | null {
	const value = valueOf(node, values)
	return value && Number.isFinite(value.re) && Number.isFinite(value.im) ? { re: value.re, im: value.im } : null
}

/** The magnitude |z|. */
export const size = (value: Parts): number => Math.hypot(value.re, value.im)

/**
 * @description How much rounding a tree's value can carry at these values: a first-order bound, in units of
 * the float precision (a running error bound, after Wilkinson). Each input and each result rounds in
 * proportion to its own size, and a part's rounding reaches the whole through the slope of what is done to
 * it: |b|·e(a) + |a|·e(b) for a product, |f′(u)|·e(u) for a function. SOLVE takes a value within 1e-10 of
 * this as 0 (about 450,000 times the rounding it bounds), so a root among large terms that cancel
 * (`$x^2 - 100000 $x + 7` near 100000) counts, while a product of small factors (`($x - 1000)($x - 1000.001)`)
 * is held to its own small size.
 * @returns the bound, or null where the tree has no value there
 * @example numericScale(tree of `$x - 1`, new Map([['x', { re: 1, im: 0 }]])) // 1, x's own rounding, though the value is 0
 */
export function numericScale(node: SymNode, values: ReadonlyMap<string, Parts>): number | null {
	return bounded(node, values)?.error ?? null
}

/** A node's value with the rounding it can carry (`numericScale`). */
interface Bounded {
	/** The value. */
	readonly value: Complex
	/** Its rounding bound, in units of the float precision. */
	readonly error: number
}

/** One node's value and rounding bound, or null where it has no value. */
function bounded(node: SymNode, values: ReadonlyMap<string, Parts>): Bounded | null {
	switch (node.type) {
		case 'value': {
			// A whole constant (`2` in `$x^2`) is exact in floats; any other rounds as it is read.
			const value = valueOf(node, values)
			const whole = value !== null && value.im === 0 && Number.isSafeInteger(value.re)
			return value && { value, error: whole ? 0 : size(value) }
		}
		case 'symbol': {
			const value = valueOf(node, values)
			return value && { value, error: size(value) }
		}
		case 'unary': {
			const operand = bounded(node.operand, values)
			return operand && { value: complex(-operand.value.re, -operand.value.im), error: operand.error }
		}
		case 'binary': {
			const left = bounded(node.left, values)
			const right = left && bounded(node.right, values)
			const value = right && finite(complexOperate(node.op, left!.value, right.value))
			return value && { value, error: binaryError(node.op, left!, right!, value) }
		}
		case 'call': {
			const args: Bounded[] = []
			for (const arg of node.args) {
				const part = bounded(arg, values)
				if (!part) return null
				args.push(part)
			}
			const value = finite(
				callOf(
					node.name,
					args.map((arg) => arg.value)
				)
			)
			if (!value) return null
			// Each argument's rounding through the function's slope in it; a slope that can't be read counts as 1.
			const passed = args.reduce(
				(total, arg, k) =>
					total +
					(slopeIn(
						node.name,
						args.map((other) => other.value),
						k
					) ?? 1) *
						arg.error,
				0
			)
			return { value, error: passed + size(value) }
		}
	}
}

/** A binary node's rounding bound from its operands' (`numericScale`). */
function binaryError(op: SymBinaryOperator, left: Bounded, right: Bounded, value: Complex): number {
	const [a, b, own] = [size(left.value), size(right.value), size(value)]
	switch (op) {
		case '+':
		case '-':
			return left.error + right.error + own
		case '*':
			return b * left.error + a * right.error + own
		case '/':
			return (left.error + own * right.error) / b + own
		case '^': {
			// d(aᵇ) = b·aᵇ⁻¹·da + ln a·aᵇ·db, in sizes.
			if (a === 0) return own + right.error
			const base = (size(right.value) * own) / a
			const exponent = Math.hypot(Math.log(a), Math.atan2(left.value.im, left.value.re)) * own
			return base * left.error + exponent * right.error + own
		}
	}
}

/** The size of a function's slope in argument `k` at these arguments, by a central difference; null where it has none. */
function slopeIn(name: string, args: readonly Complex[], k: number): number | null {
	const h = 1e-6 * Math.max(1, size(args[k]))
	const moved = (by: number) =>
		finite(
			callOf(
				name,
				args.map((arg, i) => (i === k ? complex(arg.re + by, arg.im) : arg))
			)
		)
	const ahead = moved(h)
	const behind = moved(-h)
	if (!ahead || !behind) return null
	return Math.hypot(ahead.re - behind.re, ahead.im - behind.im) / (2 * h)
}

/** A constant's value as a complex number, null for one that is no number (text, TRUE, a quantity). */
function constantOf(value: unknown): Complex | null {
	if (typeof value === 'number') return complex(value, 0)
	if (value === null) return complex(0, 0)
	if (!isRich(value)) return null
	if (value.kind === 'exact') return complex(exactToNumber(value), 0)
	if (value.kind === 'complex') return value
	return null
}

/** One node's value, or null. */
function valueOf(node: SymNode, values: ReadonlyMap<string, Parts>): Complex | null {
	switch (node.type) {
		case 'value':
			return constantOf(node.value)
		case 'symbol': {
			const value = values.get(node.name)
			return value ? complex(value.re, value.im) : null
		}
		case 'unary': {
			const operand = valueOf(node.operand, values)
			return operand && complex(-operand.re, -operand.im)
		}
		case 'binary': {
			const left = valueOf(node.left, values)
			const right = left && valueOf(node.right, values)
			return right && finite(complexOperate(node.op, left!, right))
		}
		case 'call': {
			const args: Complex[] = []
			for (const arg of node.args) {
				const value = valueOf(arg, values)
				if (!value) return null
				args.push(value)
			}
			return finite(callOf(node.name, args))
		}
	}
}

/** An answer that is a finite complex number, or null (an error, or an overflow). */
function finite(value: Complex | { error: string } | null): Complex | null {
	if (!value || 'error' in value) return null
	return Number.isFinite(value.re) && Number.isFinite(value.im) ? value : null
}

/** Sheets' IM name of each trigonometric and hyperbolic function `complexTrigonometry` works out. */
const trigonometry: Readonly<Record<string, ComplexTrigonometry>> = {
	SIN: 'IMSIN',
	COS: 'IMCOS',
	TAN: 'IMTAN',
	SEC: 'IMSEC',
	CSC: 'IMCSC',
	COT: 'IMCOT',
	SINH: 'IMSINH',
	COSH: 'IMCOSH',
	TANH: 'IMTANH',
	SECH: 'IMSECH',
	CSCH: 'IMCSCH',
	COTH: 'IMCOTH'
}

/** The functions whose value is another's at 1/z (acot z = atan(1/z), and kin). */
const ofReciprocal: Readonly<Record<string, string>> = { ACOT: 'ATAN', ACOTH: 'ATANH' }

/** A function's principal value at its arguments; null for one that isn't here. */
function callOf(name: string, args: readonly Complex[]): Complex | { error: string } | null {
	const [z, base] = args
	const op = (operator: '+' | '-' | '*' | '/' | '^', a: Complex, b: Complex) => complexOperate(operator, a, b)
	const one = complex(1, 0)
	const i = complex(0, 1)
	if (name in trigonometry) return complexTrigonometry(trigonometry[name], z)
	if (name in ofReciprocal) {
		const reciprocal = op('/', one, z)
		return 'error' in reciprocal ? reciprocal : callOf(ofReciprocal[name], [reciprocal])
	}
	switch (name) {
		case 'PI':
			return complex(Math.PI, 0)
		case 'EXP':
			return complexExp(z)
		case 'LN':
			return complexLn(z)
		case 'LOG10':
			return logBase(z, complex(10, 0))
		case 'LOG':
			return logBase(z, base ?? complex(10, 0))
		case 'SQRT':
			return complexSqrt(z)
		case 'ABS':
			return complex(Math.hypot(z.re, z.im), 0)
		case 'POWER':
			return op('^', z, base)
		case 'ASIN':
			// -i ln(iz + √(1 - z²))
			return chain(
				z,
				(w) => op('*', i, w),
				(iz) => sum(iz, complexSqrt(minus(one, square(z)))),
				complexLn,
				(w) => op('*', complex(0, -1), w)
			)
		case 'ACOS': {
			const asin = callOf('ASIN', [z])
			return !asin || 'error' in asin ? asin : minus(complex(Math.PI / 2, 0), asin)
		}
		case 'ATAN':
			// (i/2) ln((i + z) / (i - z))
			return chain(op('/', sum(i, z), minus(i, z)), complexLn, (w) => op('*', complex(0, 0.5), w))
		case 'ASINH':
			// ln(z + √(z² + 1))
			return complexLn(sum(z, complexSqrt(sum(square(z), one))))
		case 'ACOSH': {
			// ln(z + √(z + 1) √(z - 1))
			const roots = op('*', complexSqrt(sum(z, one)), complexSqrt(minus(z, one)))
			return 'error' in roots ? roots : complexLn(sum(z, roots))
		}
		case 'ATANH':
			// ½ ln((1 + z) / (1 - z))
			return chain(op('/', sum(one, z), minus(one, z)), complexLn, (w) => op('*', complex(0.5, 0), w))
		default:
			return null
	}
}

/** Steps applied in turn, stopping at the first error. */
function chain(start: Complex | { error: string }, ...steps: ((value: Complex) => Complex | { error: string })[]): Complex | { error: string } {
	let value = start
	for (const step of steps) {
		if ('error' in value) return value
		value = step(value)
	}
	return value
}

/** a + b. */
const sum = (a: Complex, b: Complex): Complex => complex(a.re + b.re, a.im + b.im)

/** a - b. */
const minus = (a: Complex, b: Complex): Complex => complex(a.re - b.re, a.im - b.im)

/** z². */
const square = (z: Complex): Complex => complex(z.re * z.re - z.im * z.im, 2 * z.re * z.im)

/** log_b z = ln z / ln b. */
function logBase(z: Complex, base: Complex): Complex | { error: string } {
	return chain(complexLn(z), (top) => {
		const bottom = complexLn(base)
		return 'error' in bottom ? bottom : complexOperate('/', top, bottom)
	})
}
