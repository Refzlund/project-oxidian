/*
	──────────────────────────────
	   Steps for an antiderivative (INTEGRAL)
	──────────────────────────────
	INTEGRAL's working (without bounds): from `∫ f d$x`, each pass applies the rule that fits every integral
	still written, until none is left; then the result is worked out and written as INTEGRAL's answer.

	| rule                  | ∫ … d$x becomes                                     |
	|-----------------------|-----------------------------------------------------|
	| constant              | c $x                                                |
	| sum                   | ∫ u ± ∫ v                                           |
	| constant factor       | c ∫ u, (∫ u) / c                                    |
	| power                 | uⁿ⁺¹ / ((n + 1) a) for u = a $x + b; LN(ABS(u)) / a for n = -1 |
	| standard forms        | SIN, COS, EXP, SINH, COSH, SQRT, SEC², cᵘ of a $x + b; 1/(1 + $x²) |
	| substitution          | k f(g) g′ (k a number): k F(g), with u = g          |

	→ KEY: an antiderivative is fixed only up to a constant, so a step holding one is checked by its slope:
	  d/dx of both sides must agree at every sample point, `∫ f d$x` counting as f (`numeric.ts`
	  `sameSlope`). The last step, INTEGRAL's answer, is checked by value when it equals the step before, and
	  else by slope, and its rule then says the two differ by a constant.
	→ KEY: no rule here guesses. Anything else (integration by parts, partial fractions, a substitution
	  whose factor isn't a constant) has no steps.
	→ NOTE: ∫ 1/$x d$x is LN(ABS($x)), true on both sides of 0. INTEGRAL answers LN($x), whose slope is
	  1/$x only where $x > 0, so that answer gets no steps: the last step's slope check refuses it.
*/

import { arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { exact, type Exact } from '../value'
import { derivativeTree } from './derivative'
import { newSteps } from './expand'
import { exactRatio, sameValue, unknownsOf } from './numeric'
import { holds, integralOf, statementNames } from './statements'
import { combined, constantNode, exactOf, isOne, isZero, keyOf, plus, powersKey, termsOf } from './terms'
import type { Rule, Steps } from './working'

const value = (n: number): SymNode => ({ type: 'value', value: n })
const times = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '*', left, right })
const over = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '/', left, right })
const power = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '^', left, right })
const call = (name: string, ...args: SymNode[]): SymNode => ({ type: 'call', name, args })
const negated = (operand: SymNode): SymNode => ({ type: 'unary', op: '-', operand })

/** Whether a tree changes with the variable. */
const varies = (node: SymNode, variable: string): boolean => unknownsOf(node).includes(variable)

/** A tree divided by an exact number, left as it is when the number is 1. */
const dividedBy = (node: SymNode, divisor: Exact): SymNode => (isOne(divisor) ? node : over(node, constantNode(divisor)))

/**
 * The slope a of `a $x + b` (a and b exact numbers, a not 0), or null when the tree isn't that.
 */
function linearSlope(node: SymNode, variable: string): Exact | null {
	const terms = termsOf(node)
	const collected = terms && combined(terms)
	if (!collected) return null
	let slope: Exact | null = null
	for (const term of collected) {
		if (term.powers.length === 0) continue
		const [only] = term.powers
		if (term.powers.length > 1 || only.exponent !== 1 || only.base.type !== 'symbol' || only.base.name !== variable) return null
		slope = term.coefficient
	}
	return slope && !isZero(slope) ? slope : null
}

/** Each function's antiderivative at u (for u = $x; a linear u divides it by its slope). */
const standardForms: Record<string, (u: SymNode) => SymNode> = {
	SIN: (u) => negated(call('COS', u)),
	COS: (u) => call('SIN', u),
	EXP: (u) => call('EXP', u),
	SINH: (u) => call('COSH', u),
	COSH: (u) => call('SINH', u),
	// √u = u^(1/2), by the power rule: u^(3/2) / (3/2).
	SQRT: (u) => over(power(u, constantNode(exact(3n, 2n))), constantNode(exact(3n, 2n)))
}

/** One integral rewritten by its rule: what it becomes and the rule. */
interface Rewrite {
	node: SymNode
	rule: Rule
}

/** The antiderivative of uⁿ in u (n a number): uⁿ⁺¹/(n + 1), or LN(ABS(u)) for n = -1; null otherwise. */
function powerForm(u: SymNode, exponent: SymNode): SymNode | null {
	const n = exponent.type === 'value' ? exactOf(exponent.value) : null
	if (!n) return null
	const raised = plus(n, exact(1n))
	if (isZero(raised)) return call('LN', call('ABS', u))
	return over(power(u, constantNode(raised)), constantNode(raised))
}

/** Whether a tree is 1 + $x² (in either order). */
function isOnePlusSquare(node: SymNode, variable: string): boolean {
	const terms = termsOf(node)
	const collected = terms && combined(terms)
	if (!collected || collected.length !== 2) return false
	const square = collected.find((term) => term.powers.length === 1)
	const constant = collected.find((term) => term.powers.length === 0)
	const base = square?.powers[0]
	return (
		!!square &&
		!!constant &&
		isOne(square.coefficient) &&
		isOne(constant.coefficient) &&
		base?.exponent === 2 &&
		base.base.type === 'symbol' &&
		base.base.name === variable
	)
}

/** A standard form of u, divided by u's slope when u is a $x + b; null when u isn't linear or f has no form. */
function standardOf(form: SymNode | null, u: SymNode, variable: string, name: string): Rewrite | null {
	if (!form) return null
	const slope = linearSlope(u, variable)
	if (!slope) return null
	const plain = u.type === 'symbol' && u.name === variable
	return {
		node: dividedBy(form, slope),
		rule: plain
			? [`Standard integral of ${name}`]
			: [`Standard integral of ${name}, with u = `, u, ', so du = ', constantNode(slope), ' d', { type: 'symbol', name: variable }]
	}
}

/**
 * The substitution u = g for a product k·f(g)·g′: one factor a function (or a power) of g, the other
 * factors together a number k times g′.
 */
function substitution(u: SymNode, variable: string): Rewrite | null {
	const factors: SymNode[] = []
	const collect = (node: SymNode): void => {
		if (node.type === 'binary' && node.op === '*') {
			collect(node.left)
			collect(node.right)
		} else factors.push(node)
	}
	collect(u)
	for (let i = 0; i < factors.length; i++) {
		const outer = factors[i]
		const inner = outer.type === 'call' && outer.args.length === 1 ? outer.args[0] : outer.type === 'binary' && outer.op === '^' ? outer.left : null
		if (!inner || !varies(inner, variable) || linearSlope(inner, variable)) continue
		const form =
			outer.type === 'call'
				? standardForms[outer.name]?.({ type: 'symbol', name: '\u0000u' })
				: powerForm({ type: 'symbol', name: '\u0000u' }, (outer as { right: SymNode }).right)
		if (!form || (outer.type === 'binary' && varies(outer.right, variable))) continue
		const rest = factors.filter((_, k) => k !== i)
		const restNode = rest.length === 0 ? value(1) : rest.reduce(times)
		const slope = derivativeTree(inner, variable)
		if (!slope) continue
		const k = keyOf(arrange(restNode)) === keyOf(slope) ? exact(1n) : exactRatio(restNode, slope)
		if (!k || !sameTerms(restNode, { type: 'binary', op: '*', left: constantNode(k), right: slope })) continue
		const antiderivative = replaced(form, inner)
		return {
			node: isOne(k) ? antiderivative : times(constantNode(k), antiderivative),
			rule: ['Substitute u = ', inner, ', so du = ', slope, ' d', { type: 'symbol', name: variable }]
		}
	}
	return null
}

/**
 * Whether two trees multiply out to the same terms, exactly. `exactRatio` finds the factor k from the very
 * sample points a step is then checked at, so an integrand built to match k·g′ at those points alone would
 * pass both; this confirms k·g′ is the rest of the product as algebra, not as numbers.
 * @returns false as well when either can't be multiplied out
 */
function sameTerms(a: SymNode, b: SymNode): boolean {
	const termKeys = (node: SymNode): string[] | null => {
		const read = termsOf(node)
		const terms = read && combined(read)
		return terms && terms.map((term) => `${powersKey(term)}|${term.coefficient.num}/${term.coefficient.den}`).sort()
	}
	const left = termKeys(a)
	const right = termKeys(b)
	return !!left && !!right && left.join(' + ') === right.join(' + ')
}

/** A form written in the placeholder u with u replaced by a tree. */
function replaced(node: SymNode, by: SymNode): SymNode {
	switch (node.type) {
		case 'symbol':
			return node.name === '\u0000u' ? by : node
		case 'unary':
			return { ...node, operand: replaced(node.operand, by) }
		case 'binary':
			return { ...node, left: replaced(node.left, by), right: replaced(node.right, by) }
		case 'call':
			return { ...node, args: node.args.map((arg) => replaced(arg, by)) }
		default:
			return node
	}
}

/**
 * @description The rule that fits `∫ u d$x`, and what it becomes.
 * @returns the rewrite, or null when no rule here fits
 */
function rewrite(u: SymNode, variable: string): Rewrite | null {
	const x: SymNode = { type: 'symbol', name: variable }
	const integral = (node: SymNode) => integralOf(node, variable)
	if (!varies(u, variable)) return { node: times(u, x), rule: ['Constant rule'] }
	switch (u.type) {
		case 'symbol':
			return { node: over(power(u, value(2)), value(2)), rule: ['Power rule'] }
		case 'unary':
			return { node: negated(integral(u.operand)), rule: ['Constant factor rule'] }
		case 'binary': {
			const { left, right } = u
			if (u.op === '+' || u.op === '-') return { node: { type: 'binary', op: u.op, left: integral(left), right: integral(right) }, rule: ['Sum rule'] }
			if (u.op === '*' && !varies(left, variable)) return { node: times(left, integral(right)), rule: ['Constant factor rule'] }
			if (u.op === '*' && !varies(right, variable)) return { node: times(integral(left), right), rule: ['Constant factor rule'] }
			if (u.op === '*') return substitution(u, variable)
			if (u.op === '/' && !varies(right, variable)) return { node: over(integral(left), right), rule: ['Constant factor rule'] }
			if (u.op === '/' && !varies(left, variable)) {
				// c / uⁿ is c uⁿ times ⁻¹; c / (1 + $x²) is c ATAN($x).
				if (isOnePlusSquare(right, variable)) return { node: times(left, call('ATAN', x)), rule: ['Standard integral of 1 / (1 + ', power(x, value(2)), ')'] }
				const base = right.type === 'binary' && right.op === '^' ? right.left : right
				const exponent = right.type === 'binary' && right.op === '^' ? right.right : value(1)
				const n = exponent.type === 'value' ? exactOf(exponent.value) : null
				if (!n || varies(exponent, variable)) return null
				const found = standardOf(powerForm(base, constantNode(exact(-n.num, n.den))), base, variable, 'a power')
				const one = left.type === 'value' && left.value === 1
				const reciprocal = n.num === 1n && n.den === 1n
				return (
					found && {
						node: one ? found.node : times(left, found.node),
						rule: [reciprocal ? 'Write it as a power; the power -1 gives LN' : 'Write it as a power, then the power rule']
					}
				)
			}
			if (u.op === '^') {
				if (!varies(right, variable)) {
					const two = right.type === 'value' ? exactOf(right.value) : null
					if (left.type === 'call' && left.name === 'SEC' && left.args.length === 1 && two?.num === 2n && two.den === 1n) {
						return standardOf(call('TAN', left.args[0]), left.args[0], variable, 'SEC²')
					}
					const found = standardOf(powerForm(left, right), left, variable, 'a power')
					return found && { ...found, rule: left.type === 'symbol' ? ['Power rule'] : ['Power rule, with u = ', left] }
				}
				if (!varies(left, variable)) return standardOf(over(u, call('LN', left)), right, variable, 'an exponential')
			}
			return null
		}
		case 'call': {
			const form = u.args.length === 1 ? standardForms[u.name] : undefined
			return form ? standardOf(form(u.args[0]), u.args[0], variable, u.name) : null
		}
		default:
			return null
	}
}

/** The tree with every integral rewritten by its rule (rules gathered), or null when one has none. */
function pass(node: SymNode, rules: Rule[]): SymNode | null {
	if (node.type === 'call' && node.name === statementNames.integral) {
		const [inner, variable] = node.args
		if (variable?.type !== 'symbol') return null
		const found = rewrite(inner, variable.name)
		if (!found) return null
		if (!rules.some((rule) => keyOfRule(rule) === keyOfRule(found.rule))) rules.push(found.rule)
		return found.node
	}
	switch (node.type) {
		case 'unary': {
			const operand = pass(node.operand, rules)
			return operand && { ...node, operand }
		}
		case 'binary': {
			const left = pass(node.left, rules)
			const right = left && pass(node.right, rules)
			return right && { ...node, left, right }
		}
		case 'call': {
			const args = node.args.map((arg) => pass(arg, rules))
			return args.every((arg) => arg !== null) ? { ...node, args: args as SymNode[] } : null
		}
		default:
			return node
	}
}

/** A rule's text for telling two apart. */
const keyOfRule = (rule: Rule): string => rule.map((part) => (typeof part === 'string' ? part : keyOf(part))).join('')

/** Rules joined into one: `Sum rule; Power rule`. */
function joined(rules: readonly Rule[]): Rule {
	const out: (string | SymNode)[] = []
	rules.forEach((rule, index) => {
		if (index > 0) out.push('; ')
		out.push(...rule)
	})
	return out
}

/** The most passes an integral's working takes. */
const mostPasses = 30

/**
 * @description INTEGRAL's working for an antiderivative.
 * @param answer - INTEGRAL's answer tree, which the working ends at
 * @returns the steps, or null when a rule doesn't fit
 */
export function integralSteps(tree: SymNode, variable: string, answer: SymNode): Steps | null {
	const steps = newSteps(integralOf(tree, variable))
	const slope = { kind: 'slope', variable } as const
	for (let round = 0; round < mostPasses && holds(steps.current, statementNames.integral); round++) {
		const rules: Rule[] = []
		const next = pass(steps.current, rules)
		if (!next) return null
		steps.add(joined(rules), next, slope)
	}
	if (holds(steps.current, statementNames.integral)) return null
	steps.add(['Work it out'], arrange(steps.current))
	if (sameValue(steps.current, answer) === 'equal') steps.finish(['Simplify'], answer)
	else steps.finish(['Simplify; the two differ by a constant, as antiderivatives may'], answer, slope)
	return steps
}
