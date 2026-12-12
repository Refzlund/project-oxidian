/*
	──────────────────────────────
	   SOLVE's jobs (nerdamer)
	──────────────────────────────
	Every root of an equation, the intervals where an inequality holds, and the solutions of a system. Runs
	only inside the maths worker, as `nerdamer.ts` does.

	→ KEY: nothing nerdamer answers is shown unchecked. Each root is found again by Newton's method on the
	  equation as written, in complex floating point (`symbolic/numeric.ts`), other unknowns at fixed values
	  and then at other ones, and kept only where nerdamer's root is that root (see *Checking a root*).
	→ KEY: a polynomial's roots can be counted, so its list is known complete: nerdamer's checked roots when
	  they make the count, else its top's numeric roots, refined, fill it (x³ + x + 1, whose roots nerdamer
	  writes with `cbrt`, comes out as three numbers). A list that can't be made complete is refused.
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
	→ KEY: a root is checked where the floats put it, not where its own text happens to round: from a
	  candidate, Newton's method on the equation as written finds the root nearby (`refined`), and the
	  candidate stands only where it lies within its own rounding of that root (`checkedAt`). The equation
	  must hold there to a few float precisions of its rounding bound (`holds`, `numericScale`), so a root
	  among large terms that cancel counts and a near miss among small ones doesn't.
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
 * The same unknowns at other fixed values (`otherSampleValues`). A wrong root could hold at one point by
 * chance; at two unrelated points it can't, and a root that holds at only one of them holds for some values
 * of the others only (`$a^2` solves `SQRT($x) == $a` where `$a >= 0`).
 */
function otherValues(parameters: ReadonlyMap<string, Parts>): Map<string, Parts> {
	return new Map([...parameters.keys()].map((name, k) => [name, { re: otherSampleValues[k % otherSampleValues.length], im: 0 }] as const))
}

/** How many of its rounding bound (`numericScale`, in float precisions) a value that should be 0 may be: about 4.5·10⁵ float precisions. */
const noise = 1e-10

/**
 * Whether both sides have a value at these values of the unknowns, and the same one: their difference
 * within `noise` of the rounding both sides can carry there (`numericScale`).
 * → GOTCHA: next to a pole that rounding is enormous, so a point where a divisor written in the sides is 0
 *   within its own rounding is no root at all (`dividesByZero`): `($x^2 - 1) / ($x - 1)` at 1 is 0/0, not 0.
 */
function holds(sides: Sides, values: ReadonlyMap<string, Parts>): boolean {
	const { left, right } = sides
	const a = numericValue(left, values)
	const b = a && numericValue(right, values)
	if (!a || !b || dividesByZero(sides, values)) return false
	const bound = (numericScale(left, values) ?? size(a)) + (numericScale(right, values) ?? size(b))
	return size(minus(a, b)) <= noise * bound
}

/** Whether a divisor written in the sides (`divisorsOf`) is 0 here, within the rounding it can carry. */
function dividesByZero({ left, right }: Sides, values: ReadonlyMap<string, Parts>): boolean {
	return [...divisorsOf(left), ...divisorsOf(right)].some((divisor) => {
		const value = numericValue(divisor, values)
		return !value || size(value) <= noise * (numericScale(divisor, values) ?? 0)
	})
}

/** a − b. */
const minus = (a: Parts, b: Parts): Parts => ({ re: a.re - b.re, im: a.im - b.im })

/** a / b; the caller makes sure b isn't 0. */
function over(a: Parts, b: Parts): Parts {
	const denominator = b.re * b.re + b.im * b.im
	return { re: (a.re * b.re + a.im * b.im) / denominator, im: (a.im * b.re - a.re * b.im) / denominator }
}

/** The unknowns' values with `name` at `z`. */
const withRoot = (parameters: ReadonlyMap<string, Parts>, name: string, z: Parts) => new Map([...parameters, [name, z]])

/** Left minus right at these values; null where either side has no value. */
function differenceAt({ left, right }: Sides, values: ReadonlyMap<string, Parts>): Parts | null {
	const a = numericValue(left, values)
	const b = a && numericValue(right, values)
	return a && b ? minus(a, b) : null
}

/**
 * @description The root near `start`: Newton's method on the equation as written (its slope by a central
 * difference along the real axis), the other unknowns at `parameters`, until a step no longer brings the
 * equation closer to 0 or no longer moves the point.
 * @returns where it ends, when the equation holds there (`holds`); null otherwise
 */
function refined(sides: Sides, name: string, parameters: ReadonlyMap<string, Parts>, start: Parts): Parts | null {
	let z = start
	let value = differenceAt(sides, withRoot(parameters, name, z))
	for (let step = 0; step < 60 && value && size(value) > 0; step++) {
		const h = 1e-7 * Math.max(1, size(z))
		const ahead = differenceAt(sides, withRoot(parameters, name, { re: z.re + h, im: z.im }))
		const behind = differenceAt(sides, withRoot(parameters, name, { re: z.re - h, im: z.im }))
		if (!ahead || !behind) break
		const slope = { re: (ahead.re - behind.re) / (2 * h), im: (ahead.im - behind.im) / (2 * h) }
		if (size(slope) === 0) break
		const next = minus(z, over(value, slope))
		const nextValue = differenceAt(sides, withRoot(parameters, name, next))
		// Never a worse point: at a flat or multiple root the steps stop helping, and z is where floats put it.
		if (!nextValue || size(nextValue) > size(value)) break
		const settled = size(minus(next, z)) <= 1e-15 * size(next)
		z = next
		value = nextValue
		if (settled) break
	}
	return value && holds(sides, withRoot(parameters, name, z)) ? z : null
}

/**
 * A candidate's root, checked: refined from the candidate's value (`refined`), and standing only where the
 * candidate lies within its own rounding of that root (8 digits, or more where working its text out loses
 * them, `numericScale` of the candidate). Null where it is no root at these values of the others.
 */
function checkedAt(tree: SymNode, sides: Sides, name: string, parameters: ReadonlyMap<string, Parts>): Parts | null {
	const start = numericValue(tree, parameters)
	const root = start && refined(sides, name, parameters, start)
	if (!start || !root) return null
	const allowed = 1e-8 * Math.max(size(start), size(root)) + noise * (numericScale(tree, parameters) ?? 0)
	return size(minus(start, root)) <= allowed ? root : null
}

/*
	──────────────────────────────
	      One equation's roots
	──────────────────────────────
*/

/** A root found: its value at the sample point, and what the answer shows for it. */
export interface Root {
	/** Its value with the other unknowns at their fixed values (`parameterValues`), where the floats put it. */
	readonly at: Parts
	/** What the answer holds: an exact number, an expression, or a float. */
	readonly shown: Scalar
}

/**
 * @description Every root of `left == right` in `name`, each checked; see the header.
 * @returns the roots in order (real ones from the smallest, then by real and imaginary part)
 * @throws Error saying why there is no list to give: every value solves it, a root holds for some values of
 *   the others only, the list can't be known complete, or no root could be found
 */
export function rootsOf(sides: Sides, name: string): Solutions {
	const names = [...unknownsOf(sides.right, unknownsOf(sides.left, new Set([name])))].sort()
	const parameters = parameterValues(names, [name])
	const exact = checkedRoots(nerdamerRoots(writeWithNames(difference(sides), names), `v${names.indexOf(name)}`) ?? [], names, sides, name, parameters)
	if (exact === 'all') throw new Error(`Every value of $${name} solves it.`)
	if (exact.conditional > 0) {
		const others = [...parameters.keys()].map((other) => `$${other}`).join(', ')
		throw new Error(`SOLVE's solutions for $${name} hold only for some values of ${others}, so none is given.`)
	}
	return solutions(ordered(rootList(sides, names, name, parameters, exact)).map((root) => root.shown))
}

/** Left minus right, as one tree. */
const difference = ({ left, right }: Sides): SymNode => ({ type: 'binary', op: '-', left, right })

/** nerdamer's roots of `text` = 0 in `variable`, as its texts; null when it has no method for the equation. */
function nerdamerRoots(text: string, variable: string): string[] | null {
	try {
		const answer = (nerdamer as unknown as { solve(text: string, variable: string): { elements?: { toString(): string }[] } }).solve(text, variable)
		return (answer.elements ?? []).map((element) => element.toString())
	} catch {
		// nerdamer throws for what it has no method for: the numeric roots answer instead (`rootList`).
		return null
	}
}

/** Fixed points where nerdamer's "every value solves it" is put to the test. */
const everyValueSamples = [0.37, -1.91, 2.63, -0.58]

/** The candidates that check out, what couldn't be written, and how many hold for some values of the others only. */
interface Checked {
	/** The roots, each once (`checkedAt`, at both sets of values of any other unknown). */
	readonly roots: Root[]
	/** nerdamer's texts Oxidian can't write, even as a number. */
	readonly unwritten: string[]
	/** How many held at one set of values of the others but not at the other (`otherValues`). */
	readonly conditional: number
}

/**
 * @description The candidates nerdamer gave that check out (see the header), each once; or `all` when it said
 * every value solves it and that holds at every sample point.
 * @param candidates - nerdamer's texts for the roots (`2^(1/2)`, `(1/6)*pi+2*_n*pi`, `all`)
 * @param parameters - the other unknowns' fixed values (`parameterValues`)
 * @throws Error when nerdamer's `all` doesn't hold (`abs(x) - x` gives `{all, 0}`): the solutions are then
 *   more than a list can hold
 */
export function checkedRoots(candidates: readonly string[], names: readonly string[], sides: Sides, name: string, parameters: Map<string, Parts>): Checked | 'all' {
	if (candidates.includes('all')) {
		const holdsEverywhere = everyValueSamples.every((x) => holds(sides, withRoot(parameters, name, { re: x, im: 0 })))
		if (holdsEverywhere) return 'all'
		throw new Error(`SOLVE can't list the solutions for $${name}: nerdamer says every value solves it, which doesn't hold.`)
	}
	const roots: Root[] = []
	const unwritten: string[] = []
	let conditional = 0
	for (const candidate of candidates) {
		// A periodic family `π/6 + 2nπ` by its n = 0 member.
		const written = candidate.replace(/\b_n\b/g, '0')
		const tree = readTree(written, names) ?? numberTree(written, names)
		if (!tree) {
			unwritten.push(written)
			continue
		}
		const here = checkedAt(tree, sides, name, parameters)
		const elsewhere = parameters.size > 0 ? checkedAt(tree, sides, name, otherValues(parameters)) : here
		if (!here && !elsewhere) continue
		if (!here || !elsewhere) {
			conditional++
			continue
		}
		if (roots.some((root) => same(root.at, here))) continue
		roots.push({ at: here, shown: shownRoot(tree, here) })
	}
	return { roots, unwritten, conditional }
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

/**
 * Whether two refined roots are one: within 9 digits of each other, beside their own size (never beside 1,
 * so 0 and 1e-9 are two roots, as are 1 and 1.00000005). Refined roots sit within a few float precisions of
 * where the floats put them, so the same root found twice lands far closer.
 */
const same = (a: Parts, b: Parts): boolean => size(minus(a, b)) <= 1e-9 * Math.max(size(a), size(b))

/**
 * @description Every root, where the list can be known complete. A polynomial (over one denominator, the
 * others at their values) has as many as its top has distinct roots the bottom doesn't share: nerdamer's
 * checked roots are the list when they make that count; with no other unknown, the top's numeric roots,
 * refined on the equation as written, fill it, each shown as a number. Anything else is nerdamer's checked
 * roots, or one real root found numerically when nerdamer has none.
 * @param exact - nerdamer's candidates, checked (`checkedRoots`)
 * @throws Error when the list can't be made complete, or nothing is found
 */
function rootList(sides: Sides, names: readonly string[], name: string, parameters: Map<string, Parts>, exact: Checked): Root[] {
	const fraction = squareFreeFraction(sides, names, name, parameters)
	if (!fraction) {
		if (exact.unwritten.length > 0) throw new Error(`SOLVE can't write every solution for $${name}: nerdamer gave ${exact.unwritten.join(', ')}.`)
		if (exact.roots.length > 0) return exact.roots
		// nerdamer found nothing it could stand by: a real root by the numeric search, as bold equations find one.
		const found = parameters.size === 0 ? numericRealRoot(sides, name) : null
		if (found !== null) return [{ at: { re: found, im: 0 }, shown: found }]
		throw new Error(`SOLVE couldn't find a solution for $${name}.`)
	}

	// The top's roots, but where a written divisor is 0 exactly too. One the bottom still shares to 8 digits, or
	// where a divisor is 0 within its rounding, sits closer to a pole than floats can tell apart: the list can't
	// be known complete there.
	const tops = polynomialRoots(fraction.top).filter((root) => !fraction.excluded.some((point) => same(point, root)))
	const nearPole = (root: Parts) => sharedWith(fraction.bottom, root) || dividesByZero(sides, withRoot(parameters, name, root))
	if (tops.some(nearPole)) throw new Error(`SOLVE couldn't find every solution for $${name}.`)
	const roots = [...exact.roots]
	if (roots.length !== tops.length && parameters.size === 0) {
		for (const start of tops) {
			const root = refined(sides, name, parameters, start)
			if (!root || roots.some((other) => same(other.at, root))) continue
			const at = tidied(root, sides, name, parameters)
			roots.push({ at, shown: numberOf(at) })
		}
	}
	if (roots.length === tops.length) return roots
	const others = [...parameters.keys()].map((other) => `$${other}`).join(', ')
	if (parameters.size > 0) throw new Error(`SOLVE can't write every solution for $${name} in terms of ${others}.`)
	if (exact.unwritten.length > 0) throw new Error(`SOLVE can't write every solution for $${name}: nerdamer gave ${exact.unwritten.join(', ')}.`)
	throw new Error(`SOLVE couldn't find every solution for $${name}.`)
}

/** Whether a polynomial (the bottom) is 0 at a root of the top, to 8 digits of the size of its terms. */
function sharedWith(bottom: Coefficients, root: Parts): boolean {
	const { value, scale } = residual(bottom, root)
	return size(value) <= 1e-8 * scale
}

/** A fraction's top and bottom, each as a polynomial with each root once, and the points outside its domain. */
interface SquareFreeFraction {
	/** The top's square-free part, with any factor the bottom shares cancelled. */
	readonly top: Coefficients
	/** The bottom's square-free part, likewise (`[1]` for a polynomial). */
	readonly bottom: Coefficients
	/** Roots of the top where a divisor written in the sides is 0 exactly, so the sides have no value there. */
	readonly excluded: Parts[]
}

/**
 * The difference over one denominator, any factor its top and bottom share cancelled exactly (nerdamer's
 * gcd: `($x^2 - 1) / ($x - 1)` is `$x + 1` over 1), top and bottom each with each root once
 * (`squareFree`), the other unknowns at their values; and the top's roots that a written divisor shares
 * exactly (`$x / $x + $x == 1` at 0). Null when it isn't a fraction of polynomials in `name`.
 */
function squareFreeFraction(sides: Sides, names: readonly string[], name: string, parameters: Map<string, Parts>): SquareFreeFraction | null {
	const variable = `v${names.indexOf(name)}`
	const expanded = (text: string) => run(`expand(${text})`)
	const coefficientsOf = (text: string) => {
		const tree = polynomialTree(text, names)
		return tree && coefficientsIn(substituted(tree, parameters), name)
	}
	try {
		const { numerator, denominator } = overOneDenominator(readNerdamer(run(writeWithNames(difference(sides), names)), names))
		let topText = expanded(writeWithNames(numerator, names))
		let bottomText = expanded(writeWithNames(denominator, names))
		const cancelled = commonFactor(topText, bottomText, variable)
		if (cancelled) {
			topText = expanded(`divide(${topText},${cancelled})`)
			bottomText = expanded(`divide(${bottomText},${cancelled})`)
		}
		const once = (text: string) => (/^0$/.test(text) ? text : squareFree(text, variable))
		const top = coefficientsOf(once(topText))
		const bottom = coefficientsOf(once(bottomText))
		if (!top || !bottom || bottom.length === 0) return null
		const excluded = divisorsOf(difference(sides)).flatMap((divisor) => {
			const shared = commonFactor(topText, expanded(writeWithNames(divisor, names)), variable)
			const coefficients = shared && coefficientsOf(shared)
			return coefficients ? polynomialRoots(coefficients) : []
		})
		return { top, bottom, excluded }
	} catch {
		// nerdamer can't work with it: no polynomial to count roots by (`rootList` takes nerdamer's roots alone).
		return null
	}
}

/** The factor two polynomials' texts share in `variable` (nerdamer's gcd), as text; null when they share none. */
function commonFactor(a: string, b: string, variable: string): string | null {
	const shared = run(`gcd(${a},${b})`)
	// Unworked (not polynomials), or a constant: nothing shared in the variable.
	return shared.includes('gcd(') || !new RegExp(`\\b${variable}\\b`).test(shared) ? null : shared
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
 * A refined numeric root with its float noise taken off, where the equation still holds without it: a part
 * that is noise beside the other (`1e-17 + 2i`, never beside 1, so a root of 1e-15 stays), and digits past 12.
 */
function tidied(root: Parts, sides: Sides, name: string, parameters: ReadonlyMap<string, Parts>): Parts {
	const holdsAt = (z: Parts) => holds(sides, withRoot(parameters, name, z))
	let z = root
	if (z.im !== 0 && Math.abs(z.im) <= 1e-9 * Math.abs(z.re) && holdsAt({ re: z.re, im: 0 })) z = { re: z.re, im: 0 }
	if (z.re !== 0 && Math.abs(z.re) <= 1e-9 * Math.abs(z.im) && holdsAt({ re: 0, im: z.im })) z = { re: 0, im: z.im }
	const rounded = { re: Number(z.re.toPrecision(12)), im: Number(z.im.toPrecision(12)) }
	return holdsAt(rounded) ? rounded : z
}

/** A numeric root as an answer holds it: a number, or a complex number. */
const numberOf = (value: Parts): Scalar => (value.im === 0 ? value.re : complex(value.re, value.im))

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
 * → KEY: the ends are where the sign can change: the real roots of the sides, checked and complete as an
 *   equation's are (`rootList`, so a repeated root is one end and a cluster stays apart), and the real
 *   roots of every divisor written in the sides, where they have no value, though nerdamer cancelled it
 *   (`$x / $x`). The sign is tested between the ends, on the whole top and bottom.
 * @throws Error when it isn't one, holds another unknown, or its ends can't all be found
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
	const parts = fractionCoefficients(difference(sides), names, name)
	if (!parts) throw new Error('SOLVE solves an inequality only where both sides are polynomials or fractions of them.')

	const roots = realRootsOf(sides, names, name)
	const poles = divisorsOf(difference(sides)).flatMap((divisor) => realRootsOf({ left: divisor, right: zero }, names, name))
	const isPole = (x: number) => poles.some((pole) => near(pole.at.re, x))
	const ends = distinct([...roots, ...poles].map((root) => root.at.re))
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
		// The end itself, a root of the sides where no divisor is 0, holds for `<=` and `>=`.
		if (Number.isFinite(hi) && !isPole(hi) && (op === '<=' || op === '>=')) add(hi, hi, false, false)
	}

	// An end nerdamer has as an exact number is one (`1/3`); any other end is its float.
	const endOf = (value: number): Scalar => {
		if (!Number.isFinite(value)) return value
		const match = [...roots, ...poles].find((root) => near(root.at.re, value))?.shown
		return match !== undefined && (typeof match === 'number' || (isRich(match) && match.kind === 'exact')) ? match : value
	}
	const intervals = pieces.map((piece) => interval(endOf(piece.lo), endOf(piece.hi), piece.loOpen, piece.hiOpen))
	return intervals.length === 1 ? intervals[0] : solutions(intervals)
}

/** The tree of 0. */
const zero: SymNode = { type: 'value', value: 0 }

/**
 * The real roots of `left == right` in `name`, its only unknown: each checked, the list complete
 * (`rootList`); none where it holds wherever it has a value (nerdamer's `all`, `$x / $x == 1`).
 * @throws Error when the list can't be made complete
 */
function realRootsOf(sides: Sides, names: readonly string[], name: string): Root[] {
	const exact = checkedRoots(nerdamerRoots(writeWithNames(difference(sides), names), `v${names.indexOf(name)}`) ?? [], names, sides, name, new Map())
	if (exact === 'all') return []
	return rootList(sides, names, name, new Map(), exact).filter((root) => root.at.im === 0)
}

/** Whether two ends are one: within 9 digits of each other, beside their own size (never beside 1). */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))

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

/** A fraction's top and bottom, each a polynomial with real coefficients. */
interface Fraction {
	/** The top's coefficients. */
	readonly top: number[]
	/** The bottom's coefficients (`[1]` for a polynomial). */
	readonly bottom: number[]
}

/** The difference as a fraction of two polynomials with real coefficients, or null. */
function fractionCoefficients(tree: SymNode, names: readonly string[], name: string): Fraction | null {
	try {
		const { numerator, denominator } = overOneDenominator(readNerdamer(run(writeWithNames(tree, names)), names))
		const top = realCoefficients(run(`expand(${writeWithNames(numerator, names)})`), names, name)
		const bottom = realCoefficients(run(`expand(${writeWithNames(denominator, names)})`), names, name)
		return top && bottom && bottom.length > 0 ? { top, bottom } : null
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
	const unknowns = names.map((name) => `$${name}`).join(', ')
	if (found === 'unplaced') throw new Error(`SOLVE can't place every solution of this system for ${unknowns}.`)
	if (found) return [found]
	throw new Error(`SOLVE couldn't find a solution of this system for ${unknowns}.`)
}

/**
 * @description One of nerdamer's solutions, checked; null when it is no solution.
 * - A real row of a square system is found again by Newton's method from where it is (`refine`,
 *   `variables/solve.ts` `solveSystem`). A row nerdamer only had decimals for is that point: a decimal row
 *   can sit beside a solution of a flat system without being one (sin x + y = 1, x + y = 1 gave four rows near
 *   x = 0), and placed, those that are one solution meet. An exact row stands when it lies within its own
 *   rounding of that point, as its text can lose its digits in floats (`(1 - SQRT(1 - 4e-20)) / 2` is 0).
 * - Any other row must hold at the sample point (`holds`); one keeping an unknown free, at other values of
 *   that unknown too (`otherValues`).
 * @throws Error when a decimal row can't be placed, or a row holds for some values of a free unknown only: left
 *   out, the list would claim to be every solution without it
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
	const unknowns = names.map((name) => `$${name}`).join(', ')
	const decimal = trees.every((tree) => unknownsOf(tree).size === 0) && trees.some(holdsDecimal)
	// Newton's method here is real: a complex row is checked as any row is.
	if (refine && parts.every((value) => value.im === 0)) {
		const start = parts.map((value) => value.re)
		const search = numericSystem(refine, names.length, [start])
		const found = Array.isArray(search) ? search : null
		if (decimal) {
			if (!found) throw new Error(`SOLVE can't place every solution of this system for ${unknowns}.`)
			return { values: found.map((re) => ({ re, im: 0 })), shown: found }
		}
		const allowed = (k: number) => 1e-8 * Math.max(Math.abs(start[k]), Math.abs(found![k])) + noise * (numericScale(trees[k], samples) ?? 0)
		if (found && found.every((value, k) => Math.abs(value - start[k]) <= allowed(k))) {
			return { values: found.map((re) => ({ re, im: 0 })), shown: trees.map((tree, k) => shownRoot(tree, { re: found[k], im: 0 })) }
		}
	}
	const holdsAt = (values: ReadonlyMap<string, Parts>) => {
		const moved = trees.map((tree) => numericValue(tree, values))
		if (moved.some((value) => !value)) return false
		const point = new Map([...values, ...names.map((name, k) => [name, moved[k]!] as const)])
		return equations.every((sides) => holds(sides, point))
	}
	const free = new Map([...samples].filter(([name]) => !names.includes(name)))
	const here = holdsAt(samples)
	const elsewhere = free.size > 0 ? holdsAt(new Map([...samples, ...otherValues(free)])) : here
	if (!here && !elsewhere) return null
	if (here !== elsewhere) {
		const others = [...free.keys()].map((name) => `$${name}`).join(', ')
		throw new Error(`SOLVE's solutions for ${unknowns} hold only for some values of ${others}, so none is given.`)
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
