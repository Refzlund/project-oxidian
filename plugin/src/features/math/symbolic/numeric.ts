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
import type { SymNode } from './node'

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
 * @description The size of the terms a tree adds up at these values, which is what a value that should be 0
 * is compared with: floats that cancel leave noise in proportion to the terms, not to the result
 * (`$x^2 - 100000 $x + 7` at its root near 100000 leaves about 1e-6). A sum's is its parts' added, a
 * product's their product, a quotient's the top's over the bottom's value, a whole power's its base's to
 * that power, and anything else its own size, at least 1 for a function (whose argument rounds too).
 * @returns the size, or null where the tree has no value there
 * @example numericScale(tree of `$x - 1`, new Map([['x', { re: 1, im: 0 }]])) // 2, though the value is 0
 */
export function numericScale(node: SymNode, values: ReadonlyMap<string, Parts>): number | null {
	switch (node.type) {
		case 'value':
		case 'symbol': {
			const value = numericValue(node, values)
			return value && size(value)
		}
		case 'unary':
			return numericScale(node.operand, values)
		case 'binary':
			return binaryScale(node, values)
		case 'call': {
			const value = numericValue(node, values)
			return value && Math.max(1, size(value))
		}
	}
}

/** `numericScale` of a binary node. */
function binaryScale(node: Extract<SymNode, { type: 'binary' }>, values: ReadonlyMap<string, Parts>): number | null {
	const left = numericScale(node.left, values)
	const right = left === null ? null : numericScale(node.right, values)
	if (left === null || right === null) return null
	switch (node.op) {
		case '+':
		case '-':
			return left + right
		case '*':
			return left * right
		case '/': {
			const below = numericValue(node.right, values)
			return below && size(below) > 0 ? left / size(below) : null
		}
		case '^': {
			const value = numericValue(node, values)
			if (!value) return null
			// A written whole power (`^2`, often an exact 2) of a sum is the sum's terms multiplied out.
			const power = node.right.type === 'value' ? numericValue(node.right, values) : null
			const exponent = power && power.im === 0 ? power.re : Number.NaN
			return Number.isInteger(exponent) && exponent > 0 ? Math.max(size(value), left ** exponent) : size(value)
		}
	}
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
