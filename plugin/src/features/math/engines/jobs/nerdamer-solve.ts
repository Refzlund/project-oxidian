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
	  they make the count of its top's distinct roots (those of a written divisor left out), else its top's
	  numeric roots, refined, fill it. A root nerdamer writes with `cbrt` counts as its number (x³ + x + 1
	  comes out as three numbers). A list that can't be made complete is refused.
	→ NOTE: a periodic equation's family of roots (nerdamer's `_n`, `π/6 + 2nπ`) is given by its n = 0
	  member, one root per family nerdamer writes (`SOLVE(COS($x) == 0, $x)` is π/2 alone).
	→ GOTCHA: nerdamer's own `{all}` (every value solves it) and `{}` (none does) are read before anything
	  else, as no root can be checked for them.
*/

import nerdamer from 'nerdamer'
import { solve as numericRoot, solveSystem as numericSystem, solvesWithinRounding } from '../../../variables/solve'
import { answerOf, arrange, overOneDenominator } from '../../symbolic/arrange'
import { readNerdamer, unknownsOf, writeWithNames } from '../../symbolic/nerdamer-syntax'
import type { SymNode } from '../../symbolic/node'
import { numericScale, numericValue, size, type Parts } from '../../symbolic/numeric'
import { coefficientsIn, polynomialRoots, type Coefficients } from '../../symbolic/polynomial'
import { complex, exact, interval, isRich, reviveNode, solutions, type Interval, type Scalar, type Solutions } from '../../value'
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
const sampleValues = [1.3719, -0.8317, 2.2943, 0.6121, -1.7459, 3.1187, 0.4721, -2.5347]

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
const otherSampleValues = [-2.1767, 0.7309, 1.9381, -0.4157, 2.7143, -1.2923, 0.8951, 3.4729]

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

/**
 * Whether a divisor written in the sides (`divisorsOf`) is 0 here, within `noise` of the rounding it can carry:
 * the window `holds` allows the sides themselves, as near a pole they can differ by an enormous amount and still
 * hold (`1 / SIN($x) == 0` would hold at a multiple of π).
 * → GOTCHA: a root closer to a pole than that (`1 / ($x - 1) == 10^12` at 1 + 10⁻¹²) can't be told from the
 *   pole, so `checkedRoots` records it (`Checked.atPoles`), and the answer is refused unless a divisor is 0
 *   there exactly (`divisorVanishesAt`).
 */
function dividesByZero({ left, right }: Sides, values: ReadonlyMap<string, Parts>): boolean {
	return [...divisorsOf(left), ...divisorsOf(right)].some((divisor) => {
		const value = numericValue(divisor, values)
		return !value || size(value) <= noise * (numericScale(divisor, values) ?? 0)
	})
}

/**
 * Whether a divisor written in the sides is exactly 0 at nerdamer's root `written`: nerdamer puts the root in
 * and works the divisor out (`$x - LN(2)` at `log(2)` is 0). False where it can't tell (`sin(pi)` stays).
 */
function divisorVanishesAt(sides: Sides, names: readonly string[], variable: string, written: string): boolean {
	return [...divisorsOf(sides.left), ...divisorsOf(sides.right)].some((divisor) => {
		try {
			return (nerdamer(writeWithNames(divisor, names)) as unknown as { sub(name: string, value: string): { toString(): string } }).sub(variable, `(${written})`).toString() === '0'
		} catch {
			// nerdamer can't put it in: not known to be 0, so the root stays undecided.
			return false
		}
	})
}

/** A few float precisions: how much of its rounding bound (`numericScale`) a value's rounding is at most, with room. */
const floatRounding = 4 * Number.EPSILON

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

/** A candidate's root where it checked out, and whether its text can be shown for it. */
interface CheckedRoot {
	/** The root, refined. */
	readonly root: Parts
	/**
	 * Whether the candidate's value lies within 8 digits of the root. One that stands only on its own rounding
	 * (its text loses digits when worked out in floats) can't be told from a text a little off, so the root is
	 * shown as its number: `(100000000 - SQRT(9999999999999996)) / 2` works out to 0, not 1e-8.
	 */
	readonly faithful: boolean
}

/**
 * A candidate's root, checked: refined from the candidate's value (`refined`), and standing only where the
 * candidate lies within its own rounding of that root (8 digits, or more where working its text out loses
 * them, `numericScale` of the candidate). Null where it is no root at these values of the others.
 */
function checkedAt(tree: SymNode, sides: Sides, name: string, parameters: ReadonlyMap<string, Parts>): CheckedRoot | null {
	const start = numericValue(tree, parameters)
	const root = start && refined(sides, name, parameters, start)
	if (!start || !root) return null
	const close = 1e-8 * Math.max(size(start), size(root))
	const off = size(minus(start, root))
	if (off > close + noise * (numericScale(tree, parameters) ?? 0)) return null
	return { root, faithful: off <= close }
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
	if (exact.unchecked > 0) {
		const others = [...parameters.keys()].map((other) => `$${other}`).join(', ')
		throw new Error(`SOLVE can't check every solution for $${name} written in terms of ${others}: floats lose its digits.`)
	}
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
const everyValueSamples = [0.3719, -1.9127, 2.6351, -0.5843]

/** The candidates that check out, what couldn't be written, and how many hold for some values of the others only. */
interface Checked {
	/** The roots, each once (`checkedAt`, at both sets of values of any other unknown). */
	readonly roots: Root[]
	/** nerdamer's texts Oxidian can't write, even as a number. */
	readonly unwritten: string[]
	/** How many held at one set of values of the others but not at the other (`otherValues`). */
	readonly conditional: number
	/**
	 * Candidates that failed where a divisor written in the sides is 0 within its rounding (`dividesByZero`), at
	 * the sample values, but not exactly (`divisorVanishesAt`): a root there can't be told from a pole, so
	 * `rootList` refuses rather than leave it out.
	 */
	readonly atPoles: Parts[]
	/** How many held only on their text's own rounding while another unknown was at fixed values: not shown, as a number would hold for those values only. */
	readonly unchecked: number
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
	const atPoles: Parts[] = []
	let conditional = 0
	let unchecked = 0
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
		if (!here && !elsewhere) {
			const start = numericValue(tree, parameters)
			const atPole = start && dividesByZero(sides, withRoot(parameters, name, start))
			if (atPole && !divisorVanishesAt(sides, names, `v${names.indexOf(name)}`, written)) atPoles.push(start)
			continue
		}
		if (!here || !elsewhere) {
			conditional++
			continue
		}
		if (roots.some((root) => same(root.at, here.root))) continue
		if (parameters.size > 0 && (!here.faithful || !elsewhere.faithful)) {
			unchecked++
			continue
		}
		const numeric = !here.faithful || (unknownsOf(tree).size === 0 && holdsDecimal(tree))
		roots.push({ at: here.root, shown: numeric ? numberOf(tidied(here.root, sides, name, parameters)) : shownRoot(tree, here.root) })
	}
	return { roots, unwritten, conditional, atPoles, unchecked }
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
 * → GOTCHA: a whole number past 12 digits is held exactly (`wholeNumbersExact`), as a note shows a plain
 *   number to 12 significant digits: `2499999999999999` under a root would show, and be inserted, as
 *   `2500000000000000`, which works out to another root.
 * @param at - its value, with any other unknowns at their fixed values
 */
function shownRoot(tree: SymNode, at: Parts): Scalar {
	return unknownsOf(tree).size === 0 && holdsDecimal(tree) ? numberOf(at) : answerOf(wholeNumbersExact(tree))
}

/** A tree with each whole number too long for a note's 12 significant digits held as an exact value, which shows in full. */
function wholeNumbersExact(tree: SymNode): SymNode {
	switch (tree.type) {
		case 'value': {
			const long = typeof tree.value === 'number' && Number.isSafeInteger(tree.value) && Math.abs(tree.value) >= 1e12
			return long ? { type: 'value', value: exact(BigInt(tree.value as number)) } : tree
		}
		case 'symbol':
			return tree
		case 'unary':
			return { ...tree, operand: wholeNumbersExact(tree.operand) }
		case 'binary':
			return { ...tree, left: wholeNumbersExact(tree.left), right: wholeNumbersExact(tree.right) }
		case 'call':
			return { ...tree, args: tree.args.map(wholeNumbersExact) }
	}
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
 * others at their values) has as many as its top has distinct roots where no written divisor is 0
 * (`countedTop`): nerdamer's checked roots are the list when they make that count; with no other unknown,
 * the top's numeric roots, refined on the equation as written, fill it, each shown as a number
 * (`(1 + $x)^20 == 1.0000001`, whose roots nerdamer's decimals miss). Anything else is nerdamer's checked
 * roots, or one real root found numerically when nerdamer has none, which may not be every one.
 * → NOTE: a candidate that failed where a divisor is 0 within its rounding, but not exactly (`Checked.atPoles`),
 *   refuses the list: left out, a list that can't be counted would go out without a root.
 * @param exact - nerdamer's candidates, checked (`checkedRoots`)
 * @throws Error when the list can't be made complete, or nothing is found
 */
function rootList(sides: Sides, names: readonly string[], name: string, parameters: Map<string, Parts>, exact: Checked): Root[] {
	const counted = countedTop(sides, names, name, parameters)
	if (exact.atPoles.length > 0) throw new Error(`SOLVE couldn't find every solution for $${name}: one is too close to where a divisor is 0 to tell.`)
	if (!counted) {
		if (exact.unwritten.length > 0) throw new Error(`SOLVE can't write every solution for $${name}: nerdamer gave ${exact.unwritten.join(', ')}.`)
		if (exact.roots.length > 0) return exact.roots
		// nerdamer found nothing it could stand by: a real root by the numeric search, as bold equations find one.
		const found = parameters.size === 0 ? numericRealRoot(sides, name) : null
		if (found !== null) return [{ at: { re: found, im: 0 }, shown: found }]
		throw new Error(`SOLVE couldn't find a solution for $${name}.`)
	}

	// The top's roots, but where a written divisor is 0 exactly too: there the sides have no value.
	const tops = polynomialRoots(counted.top).filter((root) => !counted.excluded.some((point) => same(point, root)))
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

/** What a fraction's roots are counted by: its top with each root once, and the points outside its domain. */
interface CountedTop {
	/** The top's square-free part. */
	readonly top: Coefficients
	/**
	 * Roots of the top where a divisor written in the sides is 0 exactly, so the sides have no value there:
	 * a factor the bottom shares (`($x^2 - 1) / ($x - 1)` at 1), or one nerdamer cancelled before the top was
	 * formed (`$x / $x + $x == 1` at 0).
	 */
	readonly excluded: Parts[]
}

/**
 * The difference over one denominator, its top with each root once (`squareFree`), the other unknowns at
 * their values; and the top's roots that a written divisor shares exactly (nerdamer's gcd). Null when it
 * isn't a fraction of polynomials in `name`.
 */
function countedTop(sides: Sides, names: readonly string[], name: string, parameters: Map<string, Parts>): CountedTop | null {
	const variable = `v${names.indexOf(name)}`
	const expanded = (text: string) => run(`expand(${text})`)
	const coefficientsOf = (text: string) => {
		const tree = polynomialTree(text, names)
		return tree && coefficientsIn(substituted(tree, parameters), name)
	}
	try {
		const { numerator, denominator } = overOneDenominator(readNerdamer(run(writeWithNames(difference(sides), names)), names))
		const topText = expanded(writeWithNames(numerator, names))
		const top = coefficientsOf(/^0$/.test(topText) ? topText : squareFree(topText, variable))
		const bottom = coefficientsOf(expanded(writeWithNames(denominator, names)))
		if (!top || !bottom || bottom.length === 0) return null
		const excluded = divisorsOf(difference(sides)).flatMap((divisor) => {
			const shared = commonFactor(topText, expanded(writeWithNames(divisor, names)), variable)
			const coefficients = shared && coefficientsOf(shared)
			return coefficients ? polynomialRoots(coefficients) : []
		})
		return { top, excluded }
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
 * that is noise beside the other (`1e-17 + 2i`, never beside 1, so a root of 1e-15 stays), and the digits
 * past those floats fix (`uncertaintyOf`), or past 12. `$x^5 + $x + 1000000 == 1000000.0000012345` is
 * known to about 1e-10, as 1000000 + x rounds there: 0.0000012345.
 * @throws Error where floats don't fix even the root's first digits (`(1 + $x)^20 == 1.000000000000001`,
 *   whose root 5.55e-17 is lost in 1 + x): any number shown would be another
 */
function tidied(root: Parts, sides: Sides, name: string, parameters: ReadonlyMap<string, Parts>): Parts {
	const holdsAt = (z: Parts) => holds(sides, withRoot(parameters, name, z))
	let z = root
	if (z.im !== 0 && Math.abs(z.im) <= 1e-9 * Math.abs(z.re) && holdsAt({ re: z.re, im: 0 })) z = { re: z.re, im: 0 }
	if (z.re !== 0 && Math.abs(z.re) <= 1e-9 * Math.abs(z.im) && holdsAt({ re: 0, im: z.im })) z = { re: 0, im: z.im }
	const uncertainty = uncertaintyOf(z, sides, name, parameters)
	if (uncertainty >= 0.1 * size(z)) throw new Error(`SOLVE couldn't find every solution for $${name}: floats can't place one.`)
	const placed = (part: number) => {
		if (uncertainty === 0 || part === 0) return part
		const step = Math.min(10 ** Math.round(Math.log10(uncertainty)), 10 ** (Math.floor(Math.log10(Math.abs(part))) - 1))
		return Math.round(part / step) * step
	}
	const rounded = { re: Number(placed(z.re).toPrecision(12)), im: Number(placed(z.im).toPrecision(12)) }
	return holdsAt(rounded) ? rounded : z
}

/**
 * How far floats may put a refined root from the true one: the rounding its sides carry there (`numericScale`,
 * `floatRounding` of it) over their slope. 0 where the slope can't be read.
 */
function uncertaintyOf(root: Parts, sides: Sides, name: string, parameters: ReadonlyMap<string, Parts>): number {
	const at = withRoot(parameters, name, root)
	const bound = (numericScale(sides.left, at) ?? 0) + (numericScale(sides.right, at) ?? 0)
	const h = 1e-7 * Math.max(1, size(root))
	const ahead = differenceAt(sides, withRoot(parameters, name, { re: root.re + h, im: root.im }))
	const behind = differenceAt(sides, withRoot(parameters, name, { re: root.re - h, im: root.im }))
	const slope = ahead && behind ? size(minus(ahead, behind)) / (2 * h) : 0
	return slope > 0 ? (floatRounding * bound) / slope : 0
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
 *   equation's are (`rootList`, so a repeated root is one end and a cluster stays apart), and the poles:
 *   the real roots of the bottom over one denominator (`POWER($x, -1)`) and of every divisor written in the
 *   sides, where they have no value, though nerdamer cancelled it (`$x / $x`).
 * → KEY: the sign between two ends is the sides' difference as written, at a point between them, and only
 *   where it is clear of the rounding it can carry (`numericScale`): expanded, `($x - 1000) * ($x - 1000.001)`
 *   would be lost in the rounding of its coefficients.
 * @throws Error when it isn't one, holds another unknown, its ends can't all be found, or the sign between
 *   two of them is lost in rounding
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
	const fraction = fractionOf(difference(sides), names, name)
	if (!fraction) throw new Error('SOLVE solves an inequality only where both sides are polynomials or fractions of them.')
	const { bottom, flat } = fraction

	const roots = realRootsOf(sides, names, name)
	const poles = [bottom, ...divisorsOf(difference(sides))].flatMap((divisor) => realRootsOf({ left: divisor, right: zero }, names, name))
	// A root and a pole are never one end, however close: (1, 1.0000000001) is where `($x - 1) / ($x - 1.0000000001) < 0`.
	const poleEnds = distinct(poles.map((pole) => pole.at.re))
	const isPole = (x: number) => poleEnds.includes(x)
	const ends = [...new Set([...roots.map((root) => root.at.re), ...poleEnds])].sort((a, b) => a - b)
	const holdsAt = (x: number) => {
		// Sides equal wherever they have a value (`$x / $x >= 1`) are 0 apart, not lost in rounding.
		const sign = flat ? 0 : signOf(sides, name, x)
		if (sign === null) throw new Error(`SOLVE can't tell where this inequality holds: the sign of its sides is lost in rounding near $${name} = ${x}.`)
		return compare(op, sign)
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
		// Into an unbounded piece by its end's own size, as a point 1 past an end of 10⁸ is beside it.
		const inside = lo === Number.NEGATIVE_INFINITY ? (Number.isFinite(hi) ? hi - Math.max(1, Math.abs(hi)) : 0) : hi === Number.POSITIVE_INFINITY ? lo + Math.max(1, Math.abs(lo)) : (lo + hi) / 2
		if (holdsAt(inside)) add(lo, hi, true, true)
		// The end itself, a root of the sides where no divisor is 0, holds for `<=` and `>=`.
		if (Number.isFinite(hi) && !isPole(hi) && (op === '<=' || op === '>=')) add(hi, hi, false, false)
	}

	// An end nerdamer has as an exact number is one (`1/3`); any other end is its float.
	const endOf = (value: number): Scalar => {
		if (!Number.isFinite(value)) return value
		const match = [...roots, ...poles].find((root) => root.at.re === value)?.shown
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

/**
 * Whether two poles are one: within 9 digits of each other, beside their own size (never beside 1). The same
 * pole comes from the bottom and from a divisor written in the sides, each found apart, so their floats differ.
 */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))

/** Poles sorted, each once. */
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

/** The difference of an inequality's sides as a fraction of polynomials. */
interface FractionParts {
	/** The bottom over one denominator (`1` for a polynomial). */
	readonly bottom: SymNode
	/** Whether the top is 0: the sides are equal wherever they have a value. */
	readonly flat: boolean
}

/**
 * The difference as a fraction of polynomials in `name` with real coefficients, over one denominator; null
 * when it isn't one.
 */
function fractionOf(tree: SymNode, names: readonly string[], name: string): FractionParts | null {
	try {
		const { numerator, denominator } = overOneDenominator(readNerdamer(run(writeWithNames(tree, names)), names))
		const realCoefficients = (node: SymNode) => {
			const tree = polynomialTree(run(`expand(${writeWithNames(node, names)})`), names)
			const coefficients = tree && coefficientsIn(tree, name)
			return coefficients && coefficients.every((c) => c.im === 0) ? coefficients : null
		}
		// A top of 0 has no coefficients (`$x / $x - 1`); a bottom always has one.
		const top = realCoefficients(numerator)
		const bottom = realCoefficients(denominator)
		return top && bottom && bottom.length > 0 ? { bottom: denominator, flat: top.every((c) => c.re === 0) } : null
	} catch {
		// nerdamer can't work with it: not a fraction of polynomials (`intervalsOf` says so).
		return null
	}
}

/**
 * The sign of the sides' difference at x, as written; null where it has no value there, or where it is
 * within the rounding it can carry (`floatRounding` of `numericScale`), which could flip it.
 */
function signOf(sides: Sides, name: string, x: number): number | null {
	const at = new Map([[name, { re: x, im: 0 }]])
	const value = differenceAt(sides, at)
	if (!value || value.im !== 0) return null
	const bound = (numericScale(sides.left, at) ?? 0) + (numericScale(sides.right, at) ?? 0)
	return Math.abs(value.re) > floatRounding * bound ? Math.sign(value.re) : null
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

	const rows: Row[] = []
	// Two rows placed from nerdamer's decimals are one solution where the point between them solves the system
	// within rounding: an ill-conditioned one is placed a little apart from each (`SIN($x) + $y == 1` with
	// `$x + $y == 1.00000001` gave three rows differing in the 9th digit). Two exact rows are two solutions.
	const between = (a: Row, b: Row) => a.values.map((value, k) => (value.re + b.values[k].re) / 2)
	// Within 7 digits, as `solveSystem` places a point: further apart, two rows stay two however flat the way
	// between them (the circle and y = 0.99999999999999 cross 2.8e-7 apart).
	const close = (a: Row, b: Row) => a.values.every((value, k) => Math.abs(value.re - b.values[k].re) <= 1e-7 * Math.max(1, Math.abs(value.re)))
	const placedTwice = (a: Row, b: Row) =>
		square && (a.placed || b.placed) && [a, b].every((row) => row.values.every((value) => value.im === 0)) && close(a, b) && solvesWithinRounding(differences, names.length, between(a, b))
	// How far apart each unknown was placed, for each row placed more than once: its digits past that aren't known.
	const spreads = new Map<Row, number[]>()
	for (const trees of nerdamerSystemSolutions(equations, names, order)) {
		const row = checkedRow(trees, equations, names, samples, square ? differences : null)
		if (!row || rows.some((other) => other.values.every((value, k) => same(value, row.values[k])))) continue
		const twin = rows.find((other) => placedTwice(other, row))
		if (twin) {
			const spread = spreads.get(twin) ?? twin.values.map(() => 0)
			spreads.set(
				twin,
				spread.map((apart, k) => Math.max(apart, Math.abs(twin.values[k].re - row.values[k].re)))
			)
			continue
		}
		rows.push(row)
	}
	// nerdamer can leave a solution out (`{$x^2 == 10000000000001, $x + $y == 0}` gives one row of two, as its
	// solve drops a root): a real row with its values' signs flipped that solves the system and no row lists is
	// one, which joins the list where Newton's method places it there, and refuses the answer where it can't.
	if (square) {
		const listed = (point: number[]) => rows.some((row) => row.values.every((value, k) => Math.abs(value.re - point[k]) <= 1e-7 * Math.max(1, Math.abs(point[k]))))
		for (const row of [...rows]) {
			if (row.values.some((value) => value.im !== 0)) continue
			for (const start of signFlips(row.values.map((value) => value.re))) {
				if (listed(start) || !solvesWithinRounding(differences, names.length, start)) continue
				const found = numericSystem(differences, names.length, [start])
				const there = Array.isArray(found) && found.every((value, k) => Math.abs(value - start[k]) <= 1e-7 * Math.max(1, Math.abs(start[k])))
				if (!there) throw new Error(`SOLVE can't place every solution of this system for ${names.map((name) => `$${name}`).join(', ')}.`)
				rows.push({ values: found.map((re) => ({ re, im: 0 })), shown: found, placed: true })
			}
		}
	}
	const known = (row: Row): Scalar[] => {
		const spread = spreads.get(row)
		return spread ? row.shown.map((shown, k) => (typeof shown === 'number' && spread[k] > 0 ? roundedTo(shown, spread[k]) : shown)) : row.shown
	}
	// In order of the first unknown's value, then the next (real parts, then imaginary).
	const compared = (a: Parts[], b: Parts[]) => a.reduce((order, value, k) => order || value.re - b[k].re || value.im - b[k].im, 0)
	if (rows.length > 0) return rows.sort((a, b) => compared(a.values, b.values)).map(known)

	if (!square) throw new Error(`SOLVE couldn't solve this system for ${names.map((name) => `$${name}`).join(', ')}.`)
	if (contradicts(differences, names.length)) return []
	const found = numericSystem(differences, names.length)
	const unknowns = names.map((name) => `$${name}`).join(', ')
	if (found === 'unplaced') throw new Error(`SOLVE can't place every solution of this system for ${unknowns}.`)
	if (found) return [found]
	throw new Error(`SOLVE couldn't find a solution of this system for ${unknowns}.`)
}

/** A point with every value's sign flipped, and with each one's alone: where a dropped conjugate solution lies. */
function signFlips(point: readonly number[]): number[][] {
	const flips = [point.map((value) => -value), ...point.map((_, k) => point.map((value, i) => (i === k ? -value : value)))]
	return flips.filter((flip) => flip.some((value, i) => value !== point[i]))
}

/** A value rounded to the decimal place its uncertainty reaches: 0.000843432818855 placed 1.2e-10 apart is 0.000843433. */
function roundedTo(value: number, uncertainty: number): number {
	const step = 10 ** Math.ceil(Math.log10(uncertainty))
	return Number((Math.round(value / step) * step).toPrecision(12))
}

/** One solution of a system: each unknown's value, what the answer shows for it, and where it came from. */
interface Row {
	/** Each unknown's value, with any free unknown at its sample value. */
	readonly values: Parts[]
	/** What the answer holds for each unknown. */
	readonly shown: Scalar[]
	/** Whether it is a point Newton's method placed from nerdamer's decimals, not an exact row. */
	readonly placed: boolean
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
 * → NOTE: no test reaches a row that holds at one set of the free unknown's values only: nerdamer 2.1.0 gives
 *   rows with a free unknown for systems polynomial in their unknowns, whose rows hold at every value of it,
 *   and none for the rest found so far (`SQRT($x) == $y`). The check stands for an answer that would.
 * @throws Error when a decimal row can't be placed, or a row holds for some values of a free unknown only: left
 *   out, the list would claim to be every solution without it
 */
function checkedRow(trees: SymNode[], equations: readonly Sides[], names: readonly string[], samples: Map<string, Parts>, refine: ((x: number[]) => number[] | null) | null): Row | null {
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
			return { values: found.map((re) => ({ re, im: 0 })), shown: found, placed: true }
		}
		const allowed = (k: number) => 1e-8 * Math.max(Math.abs(start[k]), Math.abs(found![k])) + noise * (numericScale(trees[k], samples) ?? 0)
		// The row keeps its own values: refined, two exact rows closer than floats place a point can land on one.
		if (found && found.every((value, k) => Math.abs(value - start[k]) <= allowed(k))) {
			// Each value's text stands only within 8 digits of the point; past that it is shown as the point.
			const faithful = (k: number) => Math.abs(found[k] - start[k]) <= 1e-8 * Math.max(Math.abs(start[k]), Math.abs(found[k]))
			return { values: parts, shown: trees.map((tree, k) => (faithful(k) ? shownRoot(tree, parts[k]) : found[k])), placed: false }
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
	return { values: parts, shown: trees.map((tree, k) => shownRoot(tree, parts[k])), placed: false }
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
