/*
	──────────────────────────────
	   SOLVE's jobs (nerdamer)
	──────────────────────────────
	Every root of an equation, the intervals where an inequality holds, and the solutions of a system. Runs
	only inside the maths worker, as `nerdamer.ts` does.

	→ KEY: nothing nerdamer answers is shown unchecked. Each root is put back into the equation in complex
	  floating point (`symbolic/numeric.ts`), other unknowns at fixed values, and dropped unless both sides
	  agree. A root that can't be checked is no root.
	→ KEY: a polynomial's roots are also found numerically (`symbolic/polynomial.ts`, on its square-free
	  part), and the answer is that list: each numeric root shown as nerdamer's exact root where one
	  matches it, as a number where none does. So an answer never misses a root nerdamer didn't find
	  (x³ + x + 1, whose exact roots nerdamer writes with `cbrt`, comes out as three numbers).
	→ NOTE: a periodic equation's family of roots (nerdamer's `_n`, `π/6 + 2nπ`) is given by its n = 0
	  member, one root per family nerdamer writes (`SOLVE(COS($x) == 0, $x)` is π/2 alone).
	→ GOTCHA: nerdamer's own `{all}` (every value solves it) and `{}` (none does) are read before anything
	  else, as no root can be checked for them.
*/

import nerdamer from 'nerdamer'
import { solve as numericRoot, solveSystem as numericSystem } from '../../../variables/solve'
import { answerOf, arrange, overOneDenominator } from '../../symbolic/arrange'
import { readNerdamer, unknownsOf, writeWithNames } from '../../symbolic/nerdamer-syntax'
import type { SymNode } from '../../symbolic/node'
import { numericScale, numericValue, size, type Parts } from '../../symbolic/numeric'
import { coefficientsIn, polynomialRoots, residual, type Coefficients } from '../../symbolic/polynomial'
import { complex, interval, isRich, reviveNode, solutions, type Interval, type Scalar, type Solutions } from '../../value'
import type { JobTable } from '../../worker/serve'

/** nerdamer's text for its answer to `text`. */
const run = (text: string): string => nerdamer(text).toString()

/** The two sides of an equation or inequality, as trees. */
export interface Sides {
	/** The left side. */
	readonly left: SymNode
	/** The right side. */
	readonly right: SymNode
}

/** An inequality's operator. */
export type InequalityOperator = '<' | '<=' | '>' | '>='

/*
	──────────────────────────────
	        Checking a root
	──────────────────────────────
*/

/**
 * Fixed values the other unknowns take while a root is checked (`SOLVE($a $x + $b == 0, $x)`): unlikely to
 * make anything vanish by chance, and real, so a real function stays in its domain where it can.
 */
const sampleValues = [1.37, -0.83, 2.29, 0.61, -1.74, 3.11, 0.47, -2.53]

/** Each unknown but the solved ones at its fixed value (`sampleValues`). */
function parameterValues(names: Iterable<string>, solved: readonly string[]): Map<string, Parts> {
	const values = new Map<string, Parts>()
	let k = 0
	for (const name of [...names].sort()) {
		if (!solved.includes(name)) values.set(name, { re: sampleValues[k++ % sampleValues.length], im: 0 })
	}
	return values
}

/** Other fixed values, unrelated to `sampleValues`: a root holding another unknown is checked at both. */
const otherSampleValues = [-2.17, 0.73, 1.93, -0.41, 2.71, -1.29, 0.89, 3.47]

/**
 * The same unknowns at other fixed values (`otherSampleValues`). A root such as `-$a^(1/3)` that is wrong
 * could still hold at one point by chance; at two unrelated points it can't.
 */
function otherValues(parameters: ReadonlyMap<string, Parts>): Map<string, Parts> {
	return new Map([...parameters.keys()].map((name, k) => [name, { re: otherSampleValues[k % otherSampleValues.length], im: 0 }] as const))
}

/** How close both sides must be, beside the size of their terms, for a root to count. */
const tolerance = 1e-8

/**
 * Whether both sides have a value at these values of the unknowns, and the same one: their difference within
 * `tolerance` of the size of the terms they add up (`numericScale`), so a root among large terms that cancel
 * counts, and a tiny equation (`0.000000001 * ABS($x) == 0.000000001 * $x`) is held to its own size.
 */
function holds({ left, right }: Sides, values: ReadonlyMap<string, Parts>): boolean {
	const a = numericValue(left, values)
	const b = a && numericValue(right, values)
	if (!a || !b) return false
	const scale = (numericScale(left, values) ?? size(a)) + (numericScale(right, values) ?? size(b))
	return size({ re: a.re - b.re, im: a.im - b.im }) <= tolerance * scale
}

/*
	──────────────────────────────
	      One equation's roots
	──────────────────────────────
*/

/** A root found: its value at the sample point, and what the answer shows for it. */
export interface Root {
	/** Its value with the other unknowns at their fixed values (`parameterValues`). */
	readonly at: Parts
	/** What the answer holds: an exact number, an expression, or a float. */
	readonly shown: Scalar
}

/**
 * @description Every root of `left == right` in `name`, each checked; see the header.
 * @returns the roots in order (real ones from the smallest, then by real and imaginary part)
 * @throws Error saying why there is no list to give: every value solves it, or no root could be found
 */
export function rootsOf(sides: Sides, name: string): Solutions {
	const names = [...unknownsOf(sides.right, unknownsOf(sides.left, new Set([name])))].sort()
	const parameters = parameterValues(names, [name])
	const difference: SymNode = { type: 'binary', op: '-', left: sides.left, right: sides.right }
	const variable = `v${names.indexOf(name)}`

	const exact = checkedRoots(nerdamerRoots(writeWithNames(difference, names), variable) ?? [], names, sides, name, parameters)
	if (exact === 'all') throw new Error(`Every value of $${name} solves it.`)
	// A list without such a root is every solution for some values of the others only, so none is given.
	const others = [...parameters.keys()].map((other) => `$${other}`).join(', ')
	if (exact.conditional > 0) throw new Error(`SOLVE's solutions for $${name} hold only for some values of ${others}, so none is given.`)

	// A polynomial's own numeric roots are the whole list, so a root nerdamer wrote unreadably is in it anyway.
	const polynomial = numericPolynomialRoots(difference, names, name, parameters, sides)
	if (polynomial) {
		const roots = withExact(polynomial, exact.roots)
		// With another unknown, a numeric root holds only at the value that unknown took to find it, so every root
		// must be one nerdamer wrote in terms of it, or the list would be one value's roots passed off as all.
		const numericOnly = parameters.size > 0 && roots.some((root) => !exact.roots.includes(root))
		if (numericOnly) throw new Error(`SOLVE can't write every solution for $${name} in terms of ${others}.`)
		return solutions(ordered(roots).map((root) => root.shown))
	}
	if (exact.unwritten.length > 0) throw new Error(`SOLVE can't write every solution for $${name}: nerdamer gave ${exact.unwritten.join(', ')}.`)
	if (exact.roots.length > 0) return solutions(ordered(exact.roots).map((root) => root.shown))

	// nerdamer found nothing it could stand by: a real root by the numeric search, as bold equations find one.
	const found = parameters.size === 0 ? numericRealRoot(sides, name) : null
	if (found !== null) return solutions([found])
	throw new Error(`SOLVE couldn't find a solution for $${name}.`)
}

/** nerdamer's roots of `text` = 0 in `variable`, as its texts; null when it has no method for the equation. */
function nerdamerRoots(text: string, variable: string): string[] | null {
	try {
		const answer = (nerdamer as unknown as { solve(text: string, variable: string): { elements?: { toString(): string }[] } }).solve(text, variable)
		return (answer.elements ?? []).map((element) => element.toString())
	} catch {
		// nerdamer throws for what it has no method for: the numeric roots answer instead (`rootsOf`).
		return null
	}
}

/** Fixed points where nerdamer's "every value solves it" is put to the test. */
const everyValueSamples = [0.37, -1.91, 2.63, -0.58]

/**
 * @description The candidates nerdamer gave that check out (see the header), each once; or `all` when it said
 * every value solves it and that holds at every sample point.
 * @param candidates - nerdamer's texts for the roots (`2^(1/2)`, `(1/6)*pi+2*_n*pi`, `all`)
 * @returns the roots; the candidates Oxidian can't write even as a number (`unwritten`); and how many held with
 *   the other unknowns at one set of values but not at another (`conditional`), as `$a^2` solves `SQRT($x) ==
 *   $a` only for `$a >= 0`
 * @throws Error when nerdamer's `all` doesn't hold (`abs(x) - x` gives `{all, 0}`): the solutions are then
 *   more than a list can hold
 */
export function checkedRoots(
	candidates: readonly string[],
	names: readonly string[],
	sides: Sides,
	name: string,
	parameters: Map<string, Parts>
): { roots: Root[]; unwritten: string[]; conditional: number } | 'all' {
	if (candidates.includes('all')) {
		const holdsEverywhere = everyValueSamples.every((x) => holds(sides, new Map([...parameters, [name, { re: x, im: 0 }]])))
		if (holdsEverywhere) return 'all'
		throw new Error(`SOLVE can't list the solutions for $${name}: nerdamer says every value solves it, which doesn't hold.`)
	}
	const roots: Root[] = []
	const unwritten: string[] = []
	let conditional = 0
	for (const candidate of candidates) {
		// A periodic family `π/6 + 2nπ` in one period: n = 0.
		const written = candidate.replace(/\b_n\b/g, '0')
		const tree = readTree(written, names) ?? numberTree(written, names)
		if (!tree) {
			unwritten.push(written)
			continue
		}
		const at = numericValue(tree, parameters)
		if (!at || !holds(sides, new Map([...parameters, [name, at]]))) continue
		if (parameters.size > 0 && !holdsElsewhere(tree, sides, name, parameters)) {
			conditional++
			continue
		}
		if (roots.some((root) => same(root.at, at))) continue
		roots.push({ at, shown: shownRoot(tree, at) })
	}
	return { roots, unwritten, conditional }
}

/** Whether a root holding other unknowns also holds with them at other values (`otherValues`). */
function holdsElsewhere(tree: SymNode, sides: Sides, name: string, parameters: ReadonlyMap<string, Parts>): boolean {
	const elsewhere = otherValues(parameters)
	const at = numericValue(tree, elsewhere)
	return at !== null && holds(sides, new Map([...elsewhere, [name, at]]))
}

/** nerdamer's text read as a tree Oxidian writes; null when it holds what Oxidian has no function for (`cbrt`). */
function readTree(text: string, names: readonly string[]): SymNode | null {
	try {
		return arrange(readNerdamer(text, names))
	} catch {
		// Not readable as written: `numberTree` tries its value instead.
		return null
	}
}

/** nerdamer's text as the number it works out to (`cbrt(2)` is 1.2599…); null when it has none (an unknown in it). */
function numberTree(text: string, names: readonly string[]): SymNode | null {
	try {
		return readTree((nerdamer(text).evaluate() as unknown as { text(style: string): string }).text('decimals'), names)
	} catch {
		// nerdamer can't work it out to a number: the candidate stays unwritten.
		return null
	}
}

/**
 * What a root nerdamer gave shows as: a number where it is one, an expression otherwise (`SQRT(2)`,
 * `1 - $y`). A root nerdamer only had decimals for (a quintic's) is no exact root, so it shows as the
 * number it is, a complex one included, rather than as a sum of decimals.
 * @param at - its value, with any other unknowns at their fixed values
 */
function shownRoot(tree: SymNode, at: Parts): Scalar {
	return unknownsOf(tree).size === 0 && holdsDecimal(tree) ? numberOf(at) : answerOf(tree)
}

/** Whether a tree holds a number that isn't whole: a decimal nerdamer wrote, which is no exact value. */
function holdsDecimal(tree: SymNode): boolean {
	switch (tree.type) {
		case 'value':
			return typeof tree.value === 'number' && !Number.isInteger(tree.value)
		case 'symbol':
			return false
		case 'unary':
			return holdsDecimal(tree.operand)
		case 'binary':
			return holdsDecimal(tree.left) || holdsDecimal(tree.right)
		case 'call':
			return tree.args.some(holdsDecimal)
	}
}

/** Whether two roots are the same, within what floating point can tell apart. */
const same = (a: Parts, b: Parts): boolean => size({ re: a.re - b.re, im: a.im - b.im }) <= 1e-7 * Math.max(1, size(a), size(b))

/**
 * Every root of the equation when its difference is a polynomial (over one denominator) once the other
 * unknowns take their fixed values: the distinct roots of the top that the equation itself holds at (a
 * root of the bottom too is no root). Null when it isn't a polynomial.
 */
function numericPolynomialRoots(difference: SymNode, names: readonly string[], name: string, parameters: Map<string, Parts>, sides: Sides): Root[] | null {
	const coefficients = squareFreeCoefficients(difference, names, name, parameters)
	if (!coefficients) return null
	const realCoefficients = coefficients.every((c) => c.im === 0)
	const roots: Root[] = []
	for (const raw of polynomialRoots(coefficients)) {
		const at = tidied(raw, coefficients, realCoefficients)
		if (!holds(sides, new Map([...parameters, [name, at]]))) continue
		if (roots.some((root) => same(root.at, at))) continue
		roots.push({ at, shown: numberOf(at) })
	}
	return roots
}

/**
 * The coefficients of the difference's top as a polynomial in `name`, each root once (its square-free
 * part, which nerdamer works out exactly with `gcd` and `divide`), the other unknowns at their values.
 * Null when it isn't a polynomial.
 */
function squareFreeCoefficients(difference: SymNode, names: readonly string[], name: string, parameters: Map<string, Parts>): Coefficients | null {
	let top: string
	try {
		const { numerator } = overOneDenominator(readNerdamer(run(writeWithNames(difference, names)), names))
		top = squareFree(run(`expand(${writeWithNames(numerator, names)})`), `v${names.indexOf(name)}`)
	} catch {
		return null
	}
	const tree = polynomialTree(top, names)
	return tree && coefficientsIn(substituted(tree, parameters), name)
}

/**
 * A polynomial's text with each root once: divided by its gcd with its derivative, which nerdamer works out
 * exactly. nerdamer leaves `gcd(…)` unworked for what isn't a polynomial; then the text stands as it is.
 * @throws whatever nerdamer throws for text it can't work with
 */
function squareFree(text: string, variable: string): string {
	const shared = run(`gcd(${text},diff(${text},${variable}))`)
	if (shared.includes('gcd(') || /^-?1(\.0*)?$/.test(shared)) return text
	return run(`expand(divide(${text},${shared}))`)
}

/** nerdamer's text for a polynomial read as an arranged tree; null when Oxidian can't read it. */
function polynomialTree(text: string, names: readonly string[]): SymNode | null {
	try {
		return arrange(readNerdamer(text, names))
	} catch {
		// Not readable: the caller has no polynomial to work with.
		return null
	}
}

/** A tree with each unknown in `values` replaced by its value (a constant). */
function substituted(tree: SymNode, values: ReadonlyMap<string, Parts>): SymNode {
	switch (tree.type) {
		case 'value':
			return tree
		case 'symbol': {
			const value = values.get(tree.name)
			return value ? { type: 'value', value: value.re } : tree
		}
		case 'unary':
			return { ...tree, operand: substituted(tree.operand, values) }
		case 'binary':
			return { ...tree, left: substituted(tree.left, values), right: substituted(tree.right, values) }
		case 'call':
			return { ...tree, args: tree.args.map((arg) => substituted(arg, values)) }
	}
}

/**
 * A numeric root with its float noise taken off: an imaginary part that is noise (with real coefficients)
 * or a real part that is (`1i`), and digits past 12 where the rounded root fits as well.
 */
function tidied(root: Parts, coefficients: Coefficients, realCoefficients: boolean): Parts {
	const magnitude = Math.max(1, size(root))
	let re = Math.abs(root.re) <= 1e-12 * magnitude ? 0 : root.re
	let im = Math.abs(root.im) <= 1e-12 * magnitude ? 0 : root.im
	if (realCoefficients && Math.abs(im) <= 1e-9 * magnitude) {
		const real = residual(coefficients, { re, im: 0 })
		if (size(real.value) <= 1e-9 * real.scale) im = 0
	}
	const rounded = { re: Number(re.toPrecision(12)), im: Number(im.toPrecision(12)) }
	const before = residual(coefficients, { re, im })
	const after = residual(coefficients, rounded)
	if (size(after.value) <= Math.max(size(before.value), 1e-14 * after.scale)) {
		re = rounded.re
		im = rounded.im
	}
	return { re, im }
}

/** A numeric root as an answer holds it: a number, or a complex number. */
const numberOf = (value: Parts): Scalar => (value.im === 0 ? value.re : complex(value.re, value.im))

/**
 * The numeric roots, each shown as nerdamer's exact root where one matches it. An exact root that
 * matches none is left out: the numeric list is the whole list.
 */
function withExact(numeric: Root[], exact: Root[]): Root[] {
	return numeric.map((root) => exact.find((candidate) => same(candidate.at, root.at)) ?? root)
}

/** Roots from the smallest real part up, then the smaller imaginary part first (`-1i, 1i`). */
function ordered(roots: Root[]): Root[] {
	return [...roots].sort((a, b) => a.at.re - b.at.re || a.at.im - b.at.im)
}

/** One real root by the bold equations' numeric search (`variables/solve.ts`), checked as any root is. */
function numericRealRoot(sides: Sides, name: string): number | null {
	const at = (x: number) => new Map([[name, { re: x, im: 0 }]])
	const root = numericRoot((x) => {
		const left = numericValue(sides.left, at(x))
		const right = left && numericValue(sides.right, at(x))
		if (!left || !right || left.im !== 0 || right.im !== 0) return null
		return left.re - right.re
	})
	return root !== null && holds(sides, at(root)) ? root : null
}

/*
	──────────────────────────────
	          Inequalities
	──────────────────────────────
*/

/**
 * @description Where `left op right` holds for a real `name`: an interval, a list of intervals, or `{}`.
 * Both sides' difference must be a polynomial or a fraction of two.
 *
 * → KEY: the ends are where the sign can change: the top's real roots and the poles, each once (the
 *   square-free parts': a double root found as two near floats would open a sliver between them). Every
 *   divisor written in the sides adds its roots as poles, though nerdamer cancelled it (`$x / $x`), as
 *   the sides have no value there. The sign is tested between the ends, on the whole top and bottom.
 * @throws Error when it isn't one, or holds another unknown
 */
export function intervalsOf(sides: Sides, op: InequalityOperator, name: string): Interval | Solutions {
	const names = [...unknownsOf(sides.right, unknownsOf(sides.left, new Set([name])))].sort()
	if (names.length > 1)
		throw new Error(
			`SOLVE solves an inequality in one unknown; this one also has ${names
				.filter((other) => other !== name)
				.map((other) => `$${other}`)
				.join(', ')}.`
		)
	const difference: SymNode = { type: 'binary', op: '-', left: sides.left, right: sides.right }
	const parts = fractionCoefficients(difference, names, name)
	if (!parts) throw new Error('SOLVE solves an inequality only where both sides are polynomials or fractions of them.')

	const divisors = divisorsOf(difference)
	const poles = distinct([...realRoots(parts.bottomOnce), ...divisors.flatMap((divisor) => divisorRoots(divisor, names, name))])
	const isPole = (x: number) => poles.some((pole) => near(pole, x))
	const ends = distinct([...realRoots(parts.topOnce), ...poles])
	const holdsAt = (x: number) => {
		const sign = signAt(parts, x)
		return sign !== null && compare(op, sign)
	}
	const pieces: { lo: number; hi: number; loOpen: boolean; hiOpen: boolean }[] = []
	const add = (lo: number, hi: number, loOpen: boolean, hiOpen: boolean) => {
		const last = pieces.at(-1)
		// A piece that starts where the last one ends, with the end itself in one of them, joins it.
		if (last && last.hi === lo && (!last.hiOpen || !loOpen)) {
			last.hi = hi
			last.hiOpen = hiOpen
		} else {
			pieces.push({ lo, hi, loOpen, hiOpen })
		}
	}
	const points = [Number.NEGATIVE_INFINITY, ...ends, Number.POSITIVE_INFINITY]
	for (let k = 0; k < points.length - 1; k++) {
		const lo = points[k]
		const hi = points[k + 1]
		const inside = lo === Number.NEGATIVE_INFINITY ? (Number.isFinite(hi) ? hi - 1 : 0) : hi === Number.POSITIVE_INFINITY ? lo + 1 : (lo + hi) / 2
		if (holdsAt(inside)) add(lo, hi, true, true)
		// The end itself, a root of the top where no divisor is 0, holds for `<=` and `>=`.
		if (Number.isFinite(hi) && !isPole(hi) && (op === '<=' || op === '>=')) add(hi, hi, false, false)
	}

	// An end nerdamer has as an exact number is one (`1/3`); any other end is its float.
	const exact = [...exactRoots(difference, sides, names, name), ...divisors.flatMap((divisor) => exactRoots(divisor, { left: divisor, right: zero }, names, name))]
	const endOf = (value: number): Scalar => {
		if (!Number.isFinite(value)) return value
		const match = exact.find((root) => same(root.at, { re: value, im: 0 }))?.shown
		return match !== undefined && (typeof match === 'number' || (isRich(match) && match.kind === 'exact')) ? match : value
	}
	const intervals = pieces.map((piece) => interval(endOf(piece.lo), endOf(piece.hi), piece.loOpen, piece.hiOpen))
	return intervals.length === 1 ? intervals[0] : solutions(intervals)
}

/** The tree of 0. */
const zero: SymNode = { type: 'value', value: 0 }

/** Whether two ends are one, within what floats can tell apart. */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))

/** Ends sorted, each once. */
function distinct(ends: readonly number[]): number[] {
	const found: number[] = []
	for (const end of [...ends].sort((a, b) => a - b)) if (!found.some((other) => near(other, end))) found.push(end)
	return found
}

/** Every divisor written in a tree: the bottom of a `/`, the base of a negative power, at any depth. */
function divisorsOf(tree: SymNode): SymNode[] {
	switch (tree.type) {
		case 'binary': {
			const inner = [...divisorsOf(tree.left), ...divisorsOf(tree.right)]
			const exponent = tree.op === '^' ? numericValue(tree.right, new Map()) : null
			if (tree.op === '/' || (exponent && exponent.im === 0 && exponent.re < 0)) return [tree.op === '/' ? tree.right : tree.left, ...inner]
			return inner
		}
		case 'unary':
			return divisorsOf(tree.operand)
		case 'call':
			return tree.args.flatMap(divisorsOf)
		default:
			return []
	}
}

/** A divisor's real roots, where the sides have no value; none when it isn't a polynomial in `name`. */
function divisorRoots(divisor: SymNode, names: readonly string[], name: string): number[] {
	try {
		const coefficients = realCoefficients(squareFree(run(`expand(${writeWithNames(divisor, names)})`), `v${names.indexOf(name)}`), names, name)
		return coefficients ? realRoots(coefficients) : []
	} catch {
		// nerdamer can't expand it: a divisor that isn't a polynomial left the whole inequality refused already
		// (`fractionCoefficients`), so this one has no roots to add.
		return []
	}
}

/** The roots nerdamer writes exactly for `sides`, checked (`checkedRoots`); none where it has none to stand by. */
function exactRoots(tree: SymNode, sides: Sides, names: readonly string[], name: string): Root[] {
	try {
		const checked = checkedRoots(nerdamerRoots(writeWithNames(tree, names), `v${names.indexOf(name)}`) ?? [], names, sides, name, new Map())
		return checked === 'all' ? [] : checked.roots
	} catch {
		// nerdamer's `all` didn't hold: no exact ends, and each end stays its float.
		return []
	}
}

/** Whether a sign (−1, 0, 1) satisfies the operator against 0. */
function compare(op: InequalityOperator, sign: number): boolean {
	switch (op) {
		case '<':
			return sign < 0
		case '<=':
			return sign <= 0
		case '>':
			return sign > 0
		case '>=':
			return sign >= 0
	}
}

/** A fraction's top and bottom, each a polynomial with real coefficients, and their square-free parts. */
interface Fraction {
	/** The top's coefficients. */
	readonly top: number[]
	/** The bottom's coefficients (`[1]` for a polynomial). */
	readonly bottom: number[]
	/** The top's square-free part (`squareFree`): its roots, each once. */
	readonly topOnce: number[]
	/** The bottom's square-free part. */
	readonly bottomOnce: number[]
}

/** The difference as a fraction of two polynomials with real coefficients, or null. */
function fractionCoefficients(difference: SymNode, names: readonly string[], name: string): Fraction | null {
	const variable = `v${names.indexOf(name)}`
	// The zero polynomial has no square-free part to divide out.
	const once = (text: string) => (/^0$/.test(text) ? text : squareFree(text, variable))
	try {
		const { numerator, denominator } = overOneDenominator(readNerdamer(run(writeWithNames(difference, names)), names))
		const topText = run(`expand(${writeWithNames(numerator, names)})`)
		const bottomText = run(`expand(${writeWithNames(denominator, names)})`)
		const [top, bottom, topOnce, bottomOnce] = [topText, bottomText, once(topText), once(bottomText)].map((text) => realCoefficients(text, names, name))
		if (!top || !bottom || !topOnce || !bottomOnce || bottom.length === 0) return null
		return { top, bottom, topOnce, bottomOnce }
	} catch {
		// nerdamer can't work with it: not a fraction of polynomials (`intervalsOf` says so).
		return null
	}
}

/** A polynomial's real coefficients in `name`, from nerdamer's text; null when it isn't one, or has a complex one. */
function realCoefficients(text: string, names: readonly string[], name: string): number[] | null {
	const tree = polynomialTree(text, names)
	const coefficients = tree && coefficientsIn(tree, name)
	if (!coefficients || coefficients.some((c) => c.im !== 0)) return null
	return coefficients.map((c) => c.re)
}

/** The distinct real roots of a polynomial with real coefficients, from the smallest. */
function realRoots(coefficients: number[]): number[] {
	const parts = coefficients.map((re) => ({ re, im: 0 }))
	const found: number[] = []
	for (const root of polynomialRoots(parts)) {
		const at = tidied(root, parts, true)
		if (at.im !== 0) continue
		if (!found.some((other) => Math.abs(other - at.re) <= 1e-9 * Math.max(1, Math.abs(at.re)))) found.push(at.re)
	}
	return found.sort((a, b) => a - b)
}

/** The sign of top / bottom at x; null where the bottom is 0 there. */
function signAt({ top, bottom }: Fraction, x: number): number | null {
	const value = (coefficients: number[]) => coefficients.reduceRight((total, c) => total * x + c, 0)
	const below = value(bottom)
	if (below === 0) return null
	return Math.sign(value(top) * below)
}

/*
	──────────────────────────────
	            Systems
	──────────────────────────────
*/

/**
 * @description Every solution of a system, each checked in every equation: one row per solution, each
 * unknown's value in the order of `names`. nerdamer's solutions first; a value may hold an unknown the
 * system leaves free (`{x => 1 - y, y => y}`). When nerdamer has none, a linear system is checked to have
 * none (its equations contradict each other), and any other is searched numerically for one.
 * @returns the rows; none only when the system certainly has no solution
 * @throws Error when no solution is found and none can be ruled out
 */
export function systemSolutions(equations: readonly Sides[], names: readonly string[]): Scalar[][] {
	const all = new Set<string>(names)
	for (const { left, right } of equations) unknownsOf(right, unknownsOf(left, all))
	const order = [...all].sort()
	// Every unknown at a fixed value: an unknown the system leaves free keeps it, the solved ones are replaced.
	const samples = parameterValues(order, [])

	const square = equations.length === names.length && order.length === names.length
	const differences = (x: number[]): number[] | null => {
		const point = new Map(names.map((name, k) => [name, { re: x[k], im: 0 }] as const))
		const values: number[] = []
		for (const { left, right } of equations) {
			const a = numericValue(left, point)
			const b = a && numericValue(right, point)
			if (!a || !b || a.im !== 0 || b.im !== 0) return null
			values.push(a.re - b.re)
		}
		return values
	}

	const rows: { values: Parts[]; shown: Scalar[] }[] = []
	for (const trees of nerdamerSystemSolutions(equations, names, order)) {
		const row = checkedRow(trees, equations, names, samples, square ? differences : null)
		if (!row || rows.some((other) => other.values.every((value, k) => same(value, row.values[k])))) continue
		rows.push(row)
	}
	// In order of the first unknown's value, then the next (real parts, then imaginary).
	const compared = (a: Parts[], b: Parts[]) => a.reduce((order, value, k) => order || value.re - b[k].re || value.im - b[k].im, 0)
	if (rows.length > 0) return rows.sort((a, b) => compared(a.values, b.values)).map((row) => row.shown)

	if (!square) throw new Error(`SOLVE couldn't solve this system for ${names.map((name) => `$${name}`).join(', ')}.`)
	if (contradicts(differences, names.length)) return []
	const found = numericSystem(differences, names.length)
	if (found) return [found]
	throw new Error(`SOLVE couldn't find a solution of this system for ${names.map((name) => `$${name}`).join(', ')}.`)
}

/**
 * One of nerdamer's solutions, checked: its values at the sample point, where every equation must hold, and
 * at other values of any unknown it leaves free (`otherValues`). A row nerdamer only had decimals for is
 * refined by Newton's method from where it is, when the system is square and real (`refine`): a decimal row
 * can sit beside a solution of a flat system without being one (sin x + y = 1, x + y = 1 gave four rows
 * near x = 0), and refined, those that are one solution meet. Null when the row isn't a solution.
 */
function checkedRow(
	trees: SymNode[],
	equations: readonly Sides[],
	names: readonly string[],
	samples: Map<string, Parts>,
	refine: ((x: number[]) => number[] | null) | null
): { values: Parts[]; shown: Scalar[] } | null {
	const values = trees.map((tree) => numericValue(tree, samples))
	if (values.some((value) => !value)) return null
	const parts = values as Parts[]
	// A complex decimal row isn't refined (Newton's method here is real): it is checked as any row is.
	const decimal = trees.every((tree) => unknownsOf(tree).size === 0) && trees.some(holdsDecimal) && parts.every((value) => value.im === 0)
	if (decimal && refine) {
		const refined = numericSystem(refine, names.length, [parts.map((value) => value.re)])
		return refined && { values: refined.map((re) => ({ re, im: 0 })), shown: refined }
	}
	const point = new Map([...samples, ...names.map((name, k) => [name, parts[k]] as const)])
	if (!equations.every((sides) => holds(sides, point))) return null
	const free = new Map([...samples].filter(([name]) => !names.includes(name)))
	if (free.size > 0) {
		const elsewhere = otherValues(free)
		const moved = trees.map((tree) => numericValue(tree, elsewhere))
		if (moved.some((value) => !value)) return null
		const movedPoint = new Map([...elsewhere, ...names.map((name, k) => [name, moved[k]!] as const)])
		if (!equations.every((sides) => holds(sides, movedPoint))) return null
	}
	return { values: parts, shown: trees.map((tree, k) => shownRoot(tree, parts[k])) }
}

/** nerdamer's solutions of a system, each as one tree per unknown in `names`; none when it has none or fails. */
function nerdamerSystemSolutions(equations: readonly Sides[], names: readonly string[], order: readonly string[]): SymNode[][] {
	const texts = equations.map(({ left, right }) => `${writeWithNames(left, order)}=${writeWithNames(right, order)}`)
	const variables = names.map((name) => `v${order.indexOf(name)}`)
	let answer: { elements?: { _entries?: Map<string, { toString(): string }> }[] }
	try {
		answer = (nerdamer as unknown as { solveEquations(equations: string[], variables: string[]): typeof answer }).solveEquations(texts, variables)
	} catch {
		// nerdamer has no method for it: the numeric search answers instead (`systemSolutions`).
		return []
	}
	const solved: SymNode[][] = []
	for (const solution of answer.elements ?? []) {
		const entries = solution._entries
		// A solution that leaves out an unknown, or that Oxidian can't read, fails SOLVE: left out, the list
		// would claim to be every solution without it.
		solved.push(
			variables.map((variable) => {
				const text = entries?.get(variable)?.toString()
				if (text === undefined) throw new Error("SOLVE couldn't read nerdamer's answer for this system.")
				return arrange(readNerdamer(text.replace(/\b_n\b/g, '0'), order))
			})
		)
	}
	return solved
}

/**
 * Whether the equations, linear in the unknowns, contradict each other (`$x + $y = 1`, `$x + $y = 2`):
 * the rank of their coefficients is below that of the coefficients with the constants. False for a system
 * that isn't linear, which this can't tell.
 */
function contradicts(differences: (x: number[]) => number[] | null, size: number): boolean {
	const origin = differences(new Array(size).fill(0))
	if (!origin) return false
	const columns: number[][] = []
	for (let j = 0; j < size; j++) {
		const unit = differences(Array.from({ length: size }, (_, k) => (k === j ? 1 : 0)))
		if (!unit) return false
		columns.push(unit.map((value, i) => value - origin[i]))
	}
	// Linear: at another point the equations are what the coefficients say.
	const probe = Array.from({ length: size }, (_, k) => sampleValues[k % sampleValues.length])
	const atProbe = differences(probe)
	if (!atProbe) return false
	const predicted = origin.map((value, i) => value + columns.reduce((total, column, j) => total + column[i] * probe[j], 0))
	if (predicted.some((value, i) => Math.abs(value - atProbe[i]) > 1e-9 * Math.max(1, Math.abs(value)))) return false
	const coefficients = origin.map((_, i) => columns.map((column) => column[i]))
	const augmented = coefficients.map((row, i) => [...row, -origin[i]])
	return rankOf(coefficients) < rankOf(augmented)
}

/** A matrix's rank, by elimination with a tolerance beside its largest entry. */
function rankOf(matrix: number[][]): number {
	const rows = matrix.map((row) => [...row])
	const largest = Math.max(1, ...rows.flat().map(Math.abs))
	let rank = 0
	for (let column = 0; column < (rows[0]?.length ?? 0) && rank < rows.length; column++) {
		let pivot = rank
		for (let row = rank + 1; row < rows.length; row++) if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row
		if (Math.abs(rows[pivot][column]) <= 1e-10 * largest) continue
		;[rows[rank], rows[pivot]] = [rows[pivot], rows[rank]]
		for (let row = rank + 1; row < rows.length; row++) {
			const factor = rows[row][column] / rows[rank][column]
			for (let k = column; k < rows[row].length; k++) rows[row][k] -= factor * rows[rank][k]
		}
		rank++
	}
	return rank
}

/**
 * Two sides as a job is sent them, their constants' marks restored: structured clone drops them, and an exact
 * value without one is no number to `numericValue` (`isRich`).
 */
const revived = (left: SymNode, right: SymNode): Sides => ({ left: reviveNode(left), right: reviveNode(right) })

export default {
	/**
	 * @description SOLVE of one equation: every root of `left == right` in `name` (see `rootsOf`).
	 * @param left - the left side, values bound (`functions/solve.ts`)
	 * @param right - the right side
	 * @param name - the unknown solved for, without `$`
	 * @returns a list of solutions
	 * @throws Error when every value solves it or no root is found, and nerdamer's own errors
	 */
	'nerdamer.solve': (left: SymNode, right: SymNode, name: string) => rootsOf(revived(left, right), name),
	/**
	 * @description SOLVE of an inequality: where `left op right` holds (see `intervalsOf`).
	 * @param op - `<`, `<=`, `>` or `>=`
	 */
	'nerdamer.solveInequality': (left: SymNode, op: InequalityOperator, right: SymNode, name: string) => intervalsOf(revived(left, right), op, name),
	/**
	 * @description SOLVE of a system: each solution a row (see `systemSolutions`), or `{}` for none.
	 * @param equations - each equation's two sides
	 * @param names - the unknowns solved for, in the order the answer gives them
	 */
	'nerdamer.solveSystem': (equations: [SymNode, SymNode][], names: string[]) => {
		const rows = systemSolutions(
			equations.map(([left, right]) => revived(left, right)),
			names
		)
		return rows.length === 0 ? solutions([]) : rows
	}
} satisfies JobTable
