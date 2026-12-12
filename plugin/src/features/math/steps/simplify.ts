/*
	──────────────────────────────
	  Steps for SIMPLIFY, CANCEL and COLLECT
	──────────────────────────────
	- SIMPLIFY of an expression without a fraction: it multiplied out and its like terms collected.
	- SIMPLIFY and CANCEL of one fraction: the top factored, the bottom factored, what they share
	  cancelled, and (when the bottom cancels away entirely) what is left multiplied out.
	- COLLECT: multiplied out, then the terms grouped by their power of the unknown.

	→ KEY: as for every working, it is shown only if it ends at nerdamer's own answer (`checked`).
	  SIMPLIFY does much more than this (trigonometric identities, logarithms…); for those there are no
	  steps, rather than steps that end somewhere else.
	→ KEY: cancelling a factor holds only where that factor isn't 0, so the rule says so. The numeric check
	  passes it because the sample points never land on that one value.
*/

import { arrange, collected } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { isSum, multipliedOut, newSteps } from './expand'
import { factorization, productNode, type Product } from './factor'
import { exact, gcd } from '../value'
import { unknownsOf } from './numeric'
import { combined, constantNode, keyOf, one, reciprocal, sumNode, termsOf, times, type Term } from './terms'
import type { Steps } from './working'

/** The top and bottom of a tree that is one fraction, or null. */
function fractionOf(node: SymNode): { top: SymNode; bottom: SymNode } | null {
	return node.type === 'binary' && node.op === '/' ? { top: node.left, bottom: node.right } : null
}

/** A tree's factored product, or null when it isn't a polynomial the factor rules read. */
function productOf(node: SymNode): Product | null {
	const found = factorization(newSteps(node))
	if (!found) return null
	return found.product ?? { front: { coefficient: one, powers: [] }, brackets: [] }
}

/** A tree written as a fraction, the bottom left out when it is 1. */
const over = (top: SymNode, bottom: SymNode): SymNode =>
	bottom.type === 'value' && bottom.value === 1 ? top : { type: 'binary', op: '/', left: top, right: bottom }

/** What cancelling the shared factors of a top and a bottom leaves, and what was cancelled. */
interface Cancelled {
	top: Product
	bottom: Product
	/** The cancelled brackets and powers, for the rule's words. */
	shared: SymNode[]
}

/**
 * The factors a top and a bottom share, cancelled: each bracket as often as both have it, each power of an
 * unknown as far as both have it, and the front numbers divided by their ratio's whole part.
 */
function cancelled(top: Product, bottom: Product): Cancelled {
	const shared: SymNode[] = []
	const remaining = [...bottom.brackets]
	const topBrackets: Term[][] = []
	for (const bracket of top.brackets) {
		const key = keyOf(sumNode(bracket))
		const at = remaining.findIndex((other) => keyOf(sumNode(other)) === key)
		if (at < 0) {
			topBrackets.push(bracket)
			continue
		}
		remaining.splice(at, 1)
		shared.push(sumNode(bracket))
	}

	// The fronts: the ratio of the numbers, and each unknown's power moved to the side that keeps it.
	const ratio = times(top.front.coefficient, reciprocal(bottom.front.coefficient))
	const powers = new Map<string, Term['powers'][number]>()
	for (const power of top.front.powers) powers.set(power.key, power)
	for (const power of bottom.front.powers) {
		const known = powers.get(power.key)
		if (known) shared.push(termNodeOf({ coefficient: one, powers: [{ ...power, exponent: Math.min(known.exponent, power.exponent) }] }))
		powers.set(power.key, { ...power, exponent: (known?.exponent ?? 0) - power.exponent })
	}
	const topPowers = [...powers.values()].filter((p) => p.exponent > 0)
	const bottomPowers = [...powers.values()].filter((p) => p.exponent < 0).map((p) => ({ ...p, exponent: -p.exponent }))
	const topNumber = exact(ratio.num)
	// A number is named only when it divides both whole numbers in front: a fraction in front of the top
	// (`1/2 ($x - 1)`) moves to the bottom rather than being cancelled.
	const topWhole = top.front.coefficient
	const bottomWhole = bottom.front.coefficient
	const sharedNumber = topWhole.den === 1n && bottomWhole.den === 1n ? gcd(topWhole.num, bottomWhole.num) : 1n
	if (sharedNumber > 1n) shared.unshift(constantNode(exact(sharedNumber)))
	return {
		top: { front: { coefficient: topNumber, powers: topPowers }, brackets: topBrackets },
		bottom: { front: { coefficient: exact(ratio.den), powers: bottomPowers }, brackets: remaining },
		shared
	}
}

/** A single term as a tree (via an otherwise empty product). */
const termNodeOf = (term: Term): SymNode => productNode({ front: term, brackets: [] })

/**
 * @description The steps that cancel a fraction: factor its top, factor its bottom, cancel what they share.
 * @returns the steps, or null when the tree isn't one fraction of polynomials or nothing cancels
 */
export function cancelSteps(start: SymNode): Steps | null {
	const fraction = fractionOf(start)
	if (!fraction) return null
	const top = productOf(fraction.top)
	const bottom = productOf(fraction.bottom)
	if (!top || !bottom) return null

	const steps = newSteps(start)
	const factoredTop = productNode(top)
	steps.add(['Factor the top'], over(factoredTop, fraction.bottom))
	const factoredBottom = productNode(bottom)
	steps.add(['Factor the bottom'], over(factoredTop, factoredBottom))

	const left = cancelled(top, bottom)
	if (left.shared.length === 0) return null
	const rule: (string | SymNode)[] = ['Cancel the common factor', left.shared.length > 1 ? 's ' : ' ']
	left.shared.forEach((factor, index) => {
		if (index > 0) rule.push(index === left.shared.length - 1 ? ' and ' : ', ')
		rule.push(factor)
	})
	rule.push(', where ', left.shared.length > 1 ? 'they aren’t' : 'it isn’t', ' 0')
	steps.add(rule, over(productNode(left.top), productNode(left.bottom)))
	return steps
}

/** A tree multiplied out and its like terms collected, in order, or the tree itself when it can't be. */
function expandedNode(node: SymNode): SymNode {
	const collected = combined(termsOf(node) ?? [])
	return collected ? arrange(sumNode(collected)) : node
}

/**
 * The end of a cancelled fraction's working: with nothing left on the bottom, what is left multiplied out;
 * else the top and bottom each multiplied out (as CANCEL and SIMPLIFY write them), and a fraction of plain
 * numbers worked out.
 */
function finishedFraction(steps: Steps): Steps | null {
	const last = fractionOf(steps.current)
	if (!last) return multipliedOut(steps)
	steps.add(['Multiply out the top and the bottom'], over(expandedNode(last.top), expandedNode(last.bottom)))
	if (unknownsOf(steps.current).length === 0) steps.add(['Work out the number'], arrange(steps.current))
	return steps
}

/**
 * The end of a cancelled fraction's working with what is left kept factored: its factors in the order FACTOR
 * writes them (`($x + 1)($x - 2) / ($x - 3)`).
 */
function factoredFraction(steps: Steps): Steps {
	const last = fractionOf(steps.current)
	const written = last ? over(arrange(last.top, { factored: true }), arrange(last.bottom, { factored: true })) : arrange(steps.current, { factored: true })
	steps.add(['Write the factors in order'], written)
	return steps
}

/**
 * @description SIMPLIFY's candidate workings, one for each form its answer may take: a fraction cancelled
 * and then multiplied out or kept factored; anything else multiplied out with its like terms collected, or
 * that factored. The one that ends at the answer is shown (`answer-steps.ts`).
 */
export function simplifySteps(start: SymNode): Steps[] {
	const cancelledOut = cancelSteps(start)
	if (cancelledOut) return [finishedFraction(cancelledOut), factoredFraction(cancelSteps(start)!)].filter((steps) => steps !== null)
	return [multipliedOut(newSteps(start)), factorization(newSteps(start))?.steps ?? null].filter((steps) => steps !== null)
}

/** @description CANCEL's candidate workings: the fraction cancelled, then multiplied out or kept factored. */
export function cancelWorking(start: SymNode): Steps[] {
	const cancelledOut = cancelSteps(start)
	if (!cancelledOut) return []
	return [finishedFraction(cancelledOut), factoredFraction(cancelSteps(start)!)].filter((steps) => steps !== null)
}

/**
 * @description COLLECT's steps: multiplied out, then grouped by the unknown's powers.
 * @param name - the unknown, without `$`
 */
export function collectSteps(start: SymNode, name: string): Steps | null {
	const steps = multipliedOut(newSteps(start))
	if (!steps || isSum(steps.current) === false) return steps
	steps.add(['Group the terms by powers of ', { type: 'symbol', name }], collected(steps.current, name))
	return steps
}
