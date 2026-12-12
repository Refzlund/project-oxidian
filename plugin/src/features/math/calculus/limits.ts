/*
	──────────────────────────────
	           Limits
	──────────────────────────────
	What LIMIT works out in the maths worker: nerdamer's `limit`, confirmed numerically on every side it
	speaks for (`limit-check.ts`) at sample values of any other unknown.

	→ KEY: nerdamer's limits are refused unless the numbers confirm them: it answers 0 for `abs(x)/x` at 0
	  (no limit: -1 from the left, 1 from the right), 0 for `1/abs(x)` at 0 (∞), and ∞ for `(1 + a/x)^x` at ∞
	  (e^a). Those are pinned in `engines/jobs/nerdamer.test.ts`.
	→ KEY: a two-sided limit the numbers don't confirm is asked again side by side: when both sides are
	  confirmed and differ, there is no limit, and the answer (`#NUM!`) says what each side tends to.
	→ KEY: a side with no real values at all (`SQRT($x)` left of 0) doesn't count against a two-sided
	  limit: the limit is taken where the function has values, as on paper. Asked for alone, it is refused.
	→ NOTE: no numeric limit stands in where nerdamer finds none: values approaching a point can confirm a
	  claimed limit, but finding one from them alone guesses (`sin(1/x)` at 0 has none).
*/

import type { SymNode } from '../symbolic/node'
import { arrange } from '../symbolic/arrange'
import type { Expression, Scalar } from '../value'
import { valueKey } from '../value-key'
import { parameterSets, realOrNull } from './checks'
import { approachingPoints, confirmsLimit, type Approach } from './limit-check'
import { NerdamerFailed, Refused, freeUnknowns, kindOf, mathsFailure, messageText, namesOf, nerdamerName, readAnswer, textOf, valueAnswer, type CalculusAnswer, type NerdamerPort } from './port'

/** Which side LIMIT approaches from: both, or one. */
export type Side = 'both' | Approach

/** A limit nerdamer found: a tree, or ±∞; null when it found none. */
type Found = SymNode | number | null

/**
 * @description LIMIT's answer.
 * @param point - where the variable goes: a tree, or ±∞ as a value node holding ±Infinity
 * @param exactly - the call is inside EXACTLY (`valueAnswer`)
 * @returns the limit (±Infinity for ∞; the caller writes it in its dialect), or `#NUM!` when the two sides differ
 * @throws Refused when nerdamer finds no limit, or the numbers don't confirm the one it found
 */
export function limit(port: NerdamerPort, tree: SymNode, variable: string, point: SymNode, side: Side, exactly: boolean): CalculusAnswer {
	const names = namesOf([tree, point], variable)
	const infinite = point.type === 'value' && typeof point.value === 'number' && !Number.isFinite(point.value) ? point.value : null
	const check = checker(tree, variable, point, infinite, names)

	if (infinite !== null || side !== 'both') {
		const found = nerdamerLimit(port, tree, variable, point, infinite, infinite === null ? side : 'both', names)
		if (found === null) throw new Refused('Oxidian couldn’t find this limit. It may not exist.')
		if (check(found, infinite === null ? [side as Approach] : ['left']) !== 'confirmed') throw new Refused('The limit nerdamer found couldn’t be confirmed, so it isn’t shown.')
		return answer(found, port, exactly)
	}

	const both = nerdamerLimit(port, tree, variable, point, null, 'both', names)
	if (both !== null && check(both, ['left', 'right']) === 'confirmed') return answer(both, port, exactly)
	const left = nerdamerLimit(port, tree, variable, point, null, 'left', names)
	const right = nerdamerLimit(port, tree, variable, point, null, 'right', names)
	const leftOk = left !== null && check(left, ['left']) === 'confirmed'
	const rightOk = right !== null && check(right, ['right']) === 'confirmed'
	// Both sides agree where nerdamer's two-sided answer didn't (`1/abs(x)` at 0: it says 0, each side ∞).
	if (leftOk && rightOk && sameLimit(left, right)) return answer(left, port, exactly)
	if (leftOk && rightOk) {
		const shown = (found: Exclude<Found, null>) => limitText(answer(found, port, false))
		return mathsFailure(`There is no limit there: it tends to ${shown(left)} from the left and to ${shown(right)} from the right.`)
	}
	if (both === null) throw new Refused('Oxidian couldn’t find this limit. It may not exist.')
	throw new Refused('The limit nerdamer found couldn’t be confirmed, so it isn’t shown.')
}

/** nerdamer's limit: a tree, ±Infinity for `Inf`/`-Inf`, or null when it found none it can say. */
function nerdamerLimit(port: NerdamerPort, tree: SymNode, variable: string, point: SymNode, infinite: number | null, side: Side, names: readonly string[]): Found {
	const where = infinite === null ? `(${textOf(point, names)})` : infinite > 0 ? 'Infinity' : '-Infinity'
	let text: string
	try {
		text = port.run(`limit(${textOf(tree, names)},${nerdamerName(variable, names)},${where},${side})`)
	} catch (error) {
		// nerdamer fails on some limits (a division by zero on the way): it found none.
		if (error instanceof NerdamerFailed) return null
		throw error
	}
	if (text === 'Inf') return Number.POSITIVE_INFINITY
	if (text === '-Inf') return Number.NEGATIVE_INFINITY
	const found = readAnswer(text, names, 'limit')
	return found && !freeUnknowns(found).has(variable) ? found : null
}

/**
 * A check of a found limit on given sides, at every round of sample values: `confirmed`, or `unconfirmed`.
 * A side with no real values at all is skipped, and so is a round where no side has any (`SQRT($y)` with
 * $y at -5.2); at least one round must confirm. A claimed limit with no value where the function has
 * values is not confirmed.
 */
function checker(tree: SymNode, variable: string, point: SymNode, infinite: number | null, names: readonly string[]) {
	const f = realOrNull(tree, names)
	const at = infinite === null ? realOrNull(point, names) : () => infinite
	const slot = names.indexOf(variable)
	return (found: Exclude<Found, null>, sides: readonly Approach[]): 'confirmed' | 'unconfirmed' => {
		const target = typeof found === 'number' ? () => found : realOrNull(found, names)
		if (!f || !at || !target) return 'unconfirmed'
		let confirmed = 0
		for (const values of parameterSets(names, variable)) {
			const point = [...values]
			const along = (x: number) => {
				point[slot] = x
				return f(point)
			}
			const where = at(values)
			const withValues = sides.filter((side) => approachingPoints(where, side).some((x) => !Number.isNaN(along(x))))
			if (!withValues.length) continue
			if (!withValues.every((side) => confirmsLimit(along, where, side, target(values)))) return 'unconfirmed'
			confirmed++
		}
		return confirmed > 0 ? 'confirmed' : 'unconfirmed'
	}
}

/** Whether two limits found are the same (an exact value's bigints compared by `valueKey`, which JSON can't write). */
function sameLimit(a: Exclude<Found, null>, b: Exclude<Found, null>): boolean {
	if (typeof a === 'number' || typeof b === 'number') return a === b
	return valueKey(arrange(a)) === valueKey(arrange(b))
}

/** A limit's answer as text for a message: `∞`, `-1`, `1/2`, `$a`. */
function limitText(value: Scalar | Expression): string {
	return kindOf(value) === 'expression' ? messageText((value as Expression).node) : messageText({ type: 'value', value: value as Scalar })
}

/** A found limit as the answer: ±Infinity as itself, a tree as `valueAnswer` gives it. */
function answer(found: Exclude<Found, null>, port: NerdamerPort, exactly: boolean): Scalar | Expression {
	return typeof found === 'number' ? found : valueAnswer(found, port, exactly)
}
