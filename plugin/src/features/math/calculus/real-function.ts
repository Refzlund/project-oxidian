/*
	──────────────────────────────
	   An expression as a real function
	──────────────────────────────
	Turns an expression tree (`SymNode`) into a plain function of numbers, compiled once and called
	thousands of times: by quadrature, by numeric derivatives and limits, and by the checks every symbolic
	answer of the calculus functions goes through (`calculus/checks.ts`). It imports no library, so it runs
	in the maths worker and in the tests alike.

	→ KEY: each function means what the spreadsheet's function of that name means, in real numbers: ACOT of
	  a negative number is negative (Sheets'), SQRT and LN of a negative number have no value. A point with
	  no value is NaN; a pole may be ±Infinity. Callers decide what either means for them.
	→ KEY: only the functions that cross to nerdamer can be compiled (`crossesToNerdamer`), plus the nested
	  definite INTEGRAL a multiple integral keeps (`isKeptIntegral` in `calculus/port.ts`), which is integrated
	  numerically at each point it is asked for, and FACT, which only an answer holds. Anything else throws:
	  the tree was checked before.
	→ NOTE: complex numbers aren't followed: a complex constant with an imaginary part is NaN, so a real
	  check never mistakes `2i` for a value.
*/

import type { Scalar } from '../value'
import type { SymNode } from '../symbolic/node'
import { integrate } from './quadrature'

/** A compiled expression: its value at the values of its variables, in the order the compile named them. */
export type RealFunction = (values: readonly number[]) => number

/**
 * What each definite integral kept inside a compiled tree saw, one entry per integral: whether any of its
 * quadratures saw a value other than 0. One that only ever saw zeros may have stepped over a peak at every
 * point it was asked for (`Quadrature.onlyZeros`), which its caller refuses; one that saw values somewhere
 * is taken to be 0 where it saw only zeros (the far tails of e^(-x² - y²) over a wide finite range: one
 * running to ∞ is refused before it is tried, `innerRunsToInfinity` in `integrals.ts`).
 */
export type InnerIntegrals = { sawValue: boolean }[]

/** Thrown for a tree holding something no real function can be made of; its message is for the person. */
export class NotReal extends Error {}

/**
 * @description An expression as a function of numbers.
 * @param node - the expression; its unknowns must all be among `names`
 * @param names - the unknowns' names (without `$`), in the order the function takes their values
 * @param inner - filled with what each kept inner integral saw as the function runs (see `InnerIntegrals`)
 * @returns the function; it returns NaN where the expression has no real value
 * @throws NotReal for a call that can't be compiled or an unknown not in `names`
 * @example compileReal(tree of `SIN($x) + $a`, ['x', 'a'])([0, 2]) // 2
 */
export function compileReal(node: SymNode, names: readonly string[], inner?: InnerIntegrals): RealFunction {
	const index = new Map(names.map((name, i) => [name, i]))
	return compiled(node, index, inner)
}

/** A tree's function, its unknowns read from the slots `index` gives. */
function compiled(node: SymNode, index: ReadonlyMap<string, number>, inner: InnerIntegrals | undefined): RealFunction {
	switch (node.type) {
		case 'value': {
			const value = constantValue(node.value)
			return () => value
		}
		case 'symbol': {
			const slot = index.get(node.name)
			if (slot === undefined) throw new NotReal(`$${node.name} has no value here.`)
			return (values) => values[slot]
		}
		case 'unary': {
			const operand = compiled(node.operand, index, inner)
			return (values) => -operand(values)
		}
		case 'binary': {
			const left = compiled(node.left, index, inner)
			const right = compiled(node.right, index, inner)
			switch (node.op) {
				case '+':
					return (values) => left(values) + right(values)
				case '-':
					return (values) => left(values) - right(values)
				case '*':
					return (values) => left(values) * right(values)
				case '/':
					return (values) => left(values) / right(values)
				case '^':
					return (values) => power(left(values), right(values))
			}
			break
		}
		case 'call':
			return compiledCall(node, index, inner)
	}
	throw new NotReal('That expression has no real value.')
}

/** A constant's real value: a number, an exact fraction, a complex number without an imaginary part; NaN otherwise. */
function constantValue(value: Scalar): number {
	if (value === null) return 0
	if (typeof value === 'number') return value
	if (typeof value === 'object' && 'kind' in value) {
		if (value.kind === 'exact') return exactFloat(value.num, value.den)
		if (value.kind === 'complex') return value.im === 0 ? value.re : Number.NaN
	}
	return Number.NaN
}

/**
 * num/den as the nearest float, also when either is past the float's range: Σ 1/k to 1000 is a fraction of
 * 433 digits over 432, whose two `Number`s are Infinity/Infinity. Both are cut to about 300 digits first.
 */
export function exactFloat(num: bigint, den: bigint): number {
	const digits = (n: bigint) => (n < 0n ? -n : n).toString().length
	const excess = Math.max(digits(num), digits(den)) - 300
	if (excess <= 0) return Number(num) / Number(den)
	const scale = 10n ** BigInt(excess)
	return Number(num / scale) / Number(den / scale)
}

/**
 * `a^b` as the spreadsheet's `^` reads it in real numbers: a negative base takes only a whole exponent
 * (`(-8)^(1/3)` has no real value here, as `POWER(-8, 1/3)` is `#NUM!`).
 */
function power(base: number, exponent: number): number {
	return Math.pow(base, exponent)
}

/** The real function of each one-argument function, with the spreadsheet's meaning. */
const unaryFunctions: Readonly<Record<string, (x: number) => number>> = {
	SIN: Math.sin,
	COS: Math.cos,
	TAN: Math.tan,
	COT: (x) => 1 / Math.tan(x),
	SEC: (x) => 1 / Math.cos(x),
	CSC: (x) => 1 / Math.sin(x),
	ASIN: Math.asin,
	ACOS: Math.acos,
	ATAN: Math.atan,
	// Sheets' ACOT: a negative number has a negative angle (`ACOT(-4)` is -0.245), and ACOT(0) is π/2.
	ACOT: (x) => (x === 0 ? Math.PI / 2 : Math.atan(1 / x)),
	SINH: Math.sinh,
	COSH: Math.cosh,
	TANH: Math.tanh,
	COTH: (x) => 1 / Math.tanh(x),
	SECH: (x) => 1 / Math.cosh(x),
	CSCH: (x) => 1 / Math.sinh(x),
	ASINH: Math.asinh,
	ACOSH: Math.acosh,
	ATANH: (x) => (Math.abs(x) < 1 ? Math.atanh(x) : Number.NaN),
	ACOTH: (x) => (Math.abs(x) > 1 ? Math.atanh(1 / x) : Number.NaN),
	LN: (x) => (x > 0 ? Math.log(x) : Number.NaN),
	EXP: Math.exp,
	SQRT: (x) => (x >= 0 ? Math.sqrt(x) : Number.NaN),
	ABS: Math.abs,
	SIGN: Math.sign,
	ERF: erf,
	LOG10: (x) => (x > 0 ? Math.log10(x) : Number.NaN),
	// Only ever in an answer (PRODUCTOF($k, $k, 1, $n) is FACT($n)), checked at whole numbers; Sheets' meaning.
	FACT: factorial
}

/** Sheets' FACT: the factorial of x truncated to a whole number; none for a negative x. */
function factorial(x: number): number {
	if (!(x >= 0)) return Number.NaN
	let product = 1
	for (let k = 2; k <= Math.floor(x) && product < Number.POSITIVE_INFINITY; k++) product *= k
	return product
}

/** A call's function. */
function compiledCall(node: Extract<SymNode, { type: 'call' }>, index: ReadonlyMap<string, number>, inner: InnerIntegrals | undefined): RealFunction {
	const unary = unaryFunctions[node.name]
	if (unary && node.args.length === 1) {
		const arg = compiled(node.args[0], index, inner)
		return (values) => unary(arg(values))
	}
	switch (node.name) {
		case 'PI':
			return () => Math.PI
		case 'POWER': {
			const [base, exponent] = node.args.map((arg) => compiled(arg, index, inner))
			return (values) => power(base(values), exponent(values))
		}
		case 'LOG': {
			const value = compiled(node.args[0], index, inner)
			const base = node.args[1] ? compiled(node.args[1], index, inner) : () => 10
			return (values) => logarithm(value(values), base(values))
		}
		case 'INTEGRAL':
			return compiledIntegral(node, index, inner)
	}
	throw new NotReal(`${node.name} can't be worked out numerically here.`)
}

/** LOG(value, base) in real numbers: a positive value and a positive base other than 1. */
function logarithm(value: number, base: number): number {
	if (!(value > 0) || !(base > 0) || base === 1) return Number.NaN
	return Math.log(value) / Math.log(base)
}

/**
 * A definite integral kept inside another (`INTEGRAL(INTEGRAL(f, $x, 0, 1), $y, 0, 2)`), integrated
 * numerically each time a value is asked for: its own variable takes one more slot, and its bounds may
 * read the outer variables (`INTEGRAL(f, $x, 0, $y)`).
 */
function compiledIntegral(node: Extract<SymNode, { type: 'call' }>, index: ReadonlyMap<string, number>, inner: InnerIntegrals | undefined): RealFunction {
	const [integrand, variable, from, to] = node.args
	if (node.args.length !== 4 || variable.type !== 'symbol') throw new NotReal('INTEGRAL needs a function, its unknown and two bounds here.')
	const slot = index.size
	const body = compiled(integrand, new Map([...index, [variable.name, slot]]), inner)
	const lower = compiled(from, index, inner)
	const upper = compiled(to, index, inner)
	const seen = { sawValue: false }
	inner?.push(seen)
	return (values) => {
		const point = [...values]
		while (point.length < slot) point.push(Number.NaN)
		const result = integrate(
			(x) => {
				point[slot] = x
				return body(point)
			},
			lower(values),
			upper(values),
			nestedTolerance
		)
		if (result.ok && !result.onlyZeros) seen.sawValue = true
		return result.ok ? result.value : Number.NaN
	}
}

/** How closely an integral inside another is worked out: looser than the outer one, which repeats it many times. */
const nestedTolerance = { relative: 1e-11, absolute: 1e-14, maxIntervals: 200, presplit: 1 }

/*
	──────────────────────────────
	      The error function
	──────────────────────────────
*/

/**
 * erf(x), to about 1e-15 relative: its Maclaurin series for |x| < 2.5 and a continued fraction for
 * erfc beyond, as `sheets/engine/functions/special-math.ts` works it out (that module isn't imported here
 * so the worker carries no spreadsheet code; `real-function.test.ts` holds the two to each other).
 */
export function erf(x: number): number {
	if (Number.isNaN(x)) return Number.NaN
	const size = Math.abs(x)
	if (size < 2.5) {
		// erf(x) = 2/√π Σ (-1)^n x^(2n+1) / (n! (2n+1))
		let term = x
		let sum = x
		const square = x * x
		for (let n = 1; n < 200; n++) {
			term *= -square / n
			const next = term / (2 * n + 1)
			sum += next
			if (Math.abs(next) < 1e-17 * Math.abs(sum)) break
		}
		return (2 / Math.sqrt(Math.PI)) * sum
	}
	const complement = erfcLarge(size)
	return x > 0 ? 1 - complement : complement - 1
}

/** erfc(x) for x ≥ 2.5, by Lentz's continued fraction: erfc(x) = e^(-x²)/√π · 1/(x + 1/2/(x + 1/(x + 3/2/(x + …)))). */
function erfcLarge(x: number): number {
	const tiny = 1e-300
	let f = x
	let c = x
	let d = 0
	for (let n = 1; n < 500; n++) {
		const a = n / 2
		d = x + a * d
		d = Math.abs(d) < tiny ? tiny : d
		c = x + a / c
		c = Math.abs(c) < tiny ? tiny : c
		d = 1 / d
		const delta = c * d
		f *= delta
		if (Math.abs(delta - 1) < 1e-16) break
	}
	return Math.exp(-x * x) / (Math.sqrt(Math.PI) * f)
}
