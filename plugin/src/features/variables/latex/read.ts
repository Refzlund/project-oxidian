/*
	──────────────────────────────
	       LaTeX maths: reader
	──────────────────────────────
	Reads the LaTeX of a maths region into the same tree note maths parses (`sheets/engine/parse.ts`'s
	`Node`, with note maths' own nodes), so it is worked out by the very rules a calculation typed as text
	is: `\frac{1}{2}` is `1/2`, `\sqrt{x}` is `√$x`, `5\,\mathrm{km}` is `5 km` ([[Calculate LaTeX formulas]]).

	→ KEY: letters are maths letters (Math Q3). A single letter, with its subscript (`x_1`, `v_{max}`), is the
	  note's variable of that name; a word variable is `\mathit{budget}` ([[Maths editor (design)]]), or
	  `\$budget`, the note's own spelling with the `\` that keeps `$` from closing the maths. `e`, `i` and
	  `\pi` are always the constants.
	→ KEY: factors side by side multiply at the same level as `\cdot` and `/`, left to right, as note maths
	  reads `1/2 $x` (Math Q16: both calculate the same way), so `1/2x` is x/2. A function without
	  brackets takes the factors that follow it, each with its unit, up to the next operator or function:
	  `\sin 2x \cos x` is sin(2x)·cos(x), `\sin 30°` the sine of 30°.
	→ KEY: integrals, sums, products, limits and derivatives are the calculus functions (INTEGRAL, SUMOF,
	  PRODUCTOF, LIMIT, D; see *Calculus* below). The variable they bind (`dx`, `\sum_{k=1}`, `x \to 0`)
	  never takes the note's value, written `x` or `\$x` (Math Q3). A differential is read however the maths
	  editor writes it: `dx`, `d x`, `\mathrm{d}x`, `\mathrm{d}{x}`, `\mathrm{d}\mathrm{x}`, and `\mathrm{dx}`,
	  which MathLive writes once a template's box is filled (it gives a typed letter the upright style before it).
	→ KEY: what the maths editor writes is a contract with this reader ([[Maths editor (design)]]):
	  `\operatorname{NAME}(…)` is a call; `=` (or `==`) directly in an argument of a function that reads trees
	  (SOLVE, DSOLVE, ODE…) is an equation, as F4 has `==`, and anywhere else an error (a system isn't read);
	  a `\mathrm{…}` unit after a number or a bracket is a quantity; `\text{ in }`, `\text{ to }`,
	  `\mathrm{in}` and `\operatorname{in}` before a unit convert. `variables/latex/contract.test.ts` holds
	  every form, worked out by the real engine.
	→ GOTCHA: `sin` written without `\` is the sine only as a whole run of letters (`sin(x)`, `sin x`),
	  never inside a longer one: `cost` stays c·o·s·t, not cos t.
*/

import { greekLetters } from '../../math/notation-symbols'
import { isUnitProblem, parseUnit } from '../../math/units/unit'
import { complex, dateValue } from '../../math/value'
import type { BinaryOperator, Node } from '../../sheets/engine/parse'
import { braceTarget } from '../brace'
import { fractionNode, type FractionPart, type WrittenFraction } from '../note-syntax/fractions'
import { isFunction, readsTrees } from '../spreadsheet-functions'
import { LatexError, latexTokens, type LatexToken } from './tokens'

/** A LaTeX formula read as note maths, or why it can't be. */
/**
 * A formula read: its tree and `locals`, the variables its calculus works over (an integral's, a sum's, a
 * product's, a limit's, a derivative's), which are the calculus' own (`calculate.ts` `withLocals`). A name the
 * formula also writes as `\$name` is none of them, so a `\$x` outside the calculus keeps the note's value (inside
 * it, the calculus function takes it as its own all the same). Or why it can't be read.
 */
export type LatexReading = { node: Node; locals: ReadonlySet<string> } | { error: string }

/** LaTeX function commands, and the spreadsheet function each is. `\log` is base 10 unless `\log_b`. */
const functionCommands = new Map<string, string>([
	['sin', 'SIN'],
	['cos', 'COS'],
	['tan', 'TAN'],
	['sec', 'SEC'],
	['csc', 'CSC'],
	['cot', 'COT'],
	['arcsin', 'ASIN'],
	['arccos', 'ACOS'],
	['arctan', 'ATAN'],
	['arccot', 'ACOT'],
	['sinh', 'SINH'],
	['cosh', 'COSH'],
	['tanh', 'TANH'],
	['coth', 'COTH'],
	['sech', 'SECH'],
	['csch', 'CSCH'],
	['arsinh', 'ASINH'],
	['arcosh', 'ACOSH'],
	['artanh', 'ATANH'],
	['ln', 'LN'],
	['log', 'LOG'],
	['lg', 'LOG10'],
	['exp', 'EXP'],
	['max', 'MAX'],
	['min', 'MIN'],
	['gcd', 'GCD'],
	['det', 'MDETERM']
])
/** Function names also read without their `\` (`sin(x)`), as a whole run of letters only (see the GOTCHA). */
const plainFunctionNames = new Set(['sin', 'cos', 'tan', 'sinh', 'cosh', 'tanh', 'arcsin', 'arccos', 'arctan', 'ln', 'log', 'exp'])
const longestFunctionName = Math.max(...[...plainFunctionNames].map((name) => name.length))
/** A name note maths' functions could have, in capitals: `EXACTLY` (`capitalsCallAt`). Two letters at least, so `X(…)` stays x times. */
const capitalsName = /^[A-Z]{2,}$/
/** A function's name written upright in any case, `\mathrm{solve}` or `\text{EXACTLY}`: two letters at least, as above. */
const uprightName = /^[A-Za-z]{2,}$/
/** Longer than any function's name: a run of capitals past it is letters, however long it goes on. */
const longestCapitalsName = 32
/** What `^{-1}` after a function makes of it: its inverse (`\sin^{-1} x` is arcsin x, not 1/sin x). */
const inverses = new Map([
	['SIN', 'ASIN'],
	['COS', 'ACOS'],
	['TAN', 'ATAN'],
	['COT', 'ACOT'],
	['SINH', 'ASINH'],
	['COSH', 'ACOSH'],
	['TANH', 'ATANH']
])

/** Greek letter commands and their letters (the maths editor's table), with the `\var…` forms. */
const greek = new Map<string, string>([
	...greekLetters.map(({ typed, symbol }): [string, string] => [typed, symbol]),
	['varepsilon', 'ε'],
	['vartheta', 'ϑ'],
	['varphi', 'φ'],
	['varrho', 'ϱ'],
	['varsigma', 'ς'],
	['varpi', 'ϖ'],
	['varkappa', 'ϰ']
])
const pi = 'π'
const infinity = '∞'
/** Root symbols written straight into the maths, and the root each takes (`notation.ts`'s). */
const rootSymbols = new Map([
	['√', 2],
	['∛', 3],
	['∜', 4]
])

/** Commands that write a fraction, and the comparison and product commands, by what they mean in note maths. */
const fractionCommands = new Set(['frac', 'dfrac', 'tfrac', 'cfrac'])
const binomialCommands = new Set(['binom', 'dbinom', 'tbinom'])
const comparisons = new Map<string, BinaryOperator>([
	['<', '<'],
	['>', '>'],
	['≤', '<='],
	['≥', '>='],
	['≠', '<>'],
	['\\lt', '<'],
	['\\gt', '>'],
	['\\le', '<='],
	['\\leq', '<='],
	['\\leqslant', '<='],
	['\\ge', '>='],
	['\\geq', '>='],
	['\\geqslant', '>='],
	['\\ne', '<>'],
	['\\neq', '<>']
])
const products = new Map<string, '*' | '/'>([
	['*', '*'],
	['·', '*'],
	['×', '*'],
	['⋅', '*'],
	['∙', '*'],
	['÷', '/'],
	['/', '/'],
	['\\cdot', '*'],
	['\\times', '*'],
	['\\ast', '*'],
	['\\div', '/']
])
/** The error for an `=` inside a formula, where it joins no equation (`relation`, `treeArgument`). */
const ownEquals = 'The formula holds an = of its own: only the = after the maths asks for the answer'
/** Text commands: holding a unit after a number, `e` or `i`, or else words, which aren't maths. */
const textCommands = new Set(['mathrm', 'text', 'textrm', 'textup', 'mathup', 'operatorname'])
/** Font commands that change how a letter looks, not what it is: `\mathbf{v}` is v. */
const fontCommands = new Set(['mathbf', 'boldsymbol', 'bm', 'mathbfit', 'mathsf', 'mathtt'])
/** Matrix environments; `vmatrix` is the determinant. */
const matrixEnvironments = new Set(['matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'smallmatrix'])
/** Environments writing a system of equations, one a row, in an argument of SOLVE and its kin (`equationList`). */
const equationEnvironments = new Set(['cases', 'aligned', 'gathered'])

/** Calculus commands this reader reads (see *Calculus*), and those it can't, by what to write instead. */
const calculusCommands = new Set(['int', 'sum', 'prod', 'lim'])
const notCalculated = new Map<string, string>([
	['iint', 'Write a double integral as one \\int inside another: \\int_0^1 \\int_0^1 f \\, dx \\, dy'],
	['iiint', 'Write a triple integral as one \\int inside another: \\int \\int \\int f \\, dx \\, dy \\, dz'],
	['oint', "A contour integral isn't calculated"],
	['partial', '\\partial writes a derivative as a fraction: \\frac{\\partial}{\\partial x} f'],
	['nabla', 'Write a gradient as \\operatorname{GRADIENT}(f, \\begin{pmatrix} x & y \\end{pmatrix})']
])
/** The calculus symbols typed straight into the maths, by the command each is. */
const calculusSymbols = new Map([
	['∫', 'int'],
	['∑', 'sum'],
	['∏', 'prod'],
	['∂', 'partial']
])
/**
 * What a bound variable is renamed to where the answer is a value (see `boundTo`): `x·`, a name no note can
 * assign (a variable's name is letters, digits and `_`), so it is always an unknown there.
 */
const boundName = (name: string) => `${name}·`

/**
 * Reads the LaTeX of a maths region (without its `$` delimiters) as note maths.
 * @example readLatex('\\frac{1}{2} + \\frac{1}{3}') // { node: 1/2 + 1/3 as a tree }
 * @example readLatex('\\int_0^1 x^2 \\, dx') // { node: INTEGRAL($x·^2, $x·, 0, 1) as a tree }
 * @example readLatex('\\int_0^1 x^2') // { error: 'An integral needs its variable: end it with dx, …' }
 */
export function readLatex(source: string): LatexReading {
	try {
		const tokens = latexTokens(source)
		if (tokens.length === 0) return { error: 'The formula is empty' }
		const reader = new LatexReader(source, tokens)
		const node = reader.formula()
		return { node, locals: reader.localNames() }
	} catch (error) {
		if (error instanceof LatexError) return { error: error.message }
		throw error
	}
}

/** A unit found after a factor (`LatexReader.unitAhead`): its text, the token after it, and what is left of a number its power split. */
interface UnitAhead {
	text: string
	next: number
	/** The rest of the number token at `next` once its first digit went to the power (`\mathrm{m}^23`), if any. */
	rest?: LatexToken | null
}

/** A recursive-descent reader over one formula's tokens. Each method reads one level of precedence. */
class LatexReader {
	private at = 0
	/** How many `|…|` bars are open: inside one, a `|` closes it rather than starting a factor. */
	private bars = 0
	/** How many integrands are being read: inside one, `dx` ends it rather than multiplying (`differentialAhead`). */
	private integrands = 0
	/** The names of variables written `\$name` (`localNames` leaves them out). */
	private readonly writtenNames = new Set<string>()
	/** The variables the calculus read so far works over (`localNames`). */
	private readonly locals = new Set<string>()

	constructor(
		private readonly source: string,
		private readonly tokens: LatexToken[]
	) {}

	/** The variables the formula's calculus works over, but any it also writes as `\$name` (see `LatexReading`). */
	localNames(): Set<string> {
		return new Set([...this.locals].filter((name) => !this.writtenNames.has(name)))
	}

	/** The whole formula; anything left over is an error. */
	formula(): Node {
		const node = this.conversion()
		const left = this.peek()
		if (left) throw new LatexError(`Can't read ${this.describe(left)} here`)
		return trailingPercentage(node, this.tokens)
	}

	/*
		──────────────────────────────
		   Precedence levels
		──────────────────────────────
	*/

	/**
	 * `5\,\mathrm{km} \to \mathrm{mi}` and `… \text{ in } \mathrm{mi}`: the loosest, as `to` is in note maths.
	 * @param beforeEquation - stop before an `=`, which joins two of them into an equation (`treeArgument`)
	 */
	private conversion(beforeEquation = false): Node {
		let node = this.relation(beforeEquation)
		while (this.conversionAhead()) {
			if (this.isCommand(this.peek(), 'to', 'rightarrow')) this.at++
			else this.at = this.groupText(this.at + 1).next
			const unit = this.unitAhead()
			if (!unit) throw new LatexError('A conversion needs the unit to convert to, as in \\to \\mathrm{mi}')
			this.takeUnit(unit)
			node = { type: 'convert', operand: node, unit: unit.text, start: node.start, end: this.lastEnd() }
		}
		return node
	}

	/**
	 * One comparison: `a \le b`. An `=` is an error, but where it joins an equation (`treeArgument`).
	 * @param beforeEquation - stop before an `=` rather than refuse it
	 */
	private relation(beforeEquation = false): Node {
		const left = this.sum()
		const token = this.peek()
		if (token?.kind === 'symbol' && token.text === '=') {
			if (beforeEquation) return left
			throw new LatexError(ownEquals)
		}
		const op = token && comparisons.get(this.spelling(token))
		if (!op) return left
		this.at++
		const right = this.sum()
		return { type: 'binary', op, left, right, start: left.start, end: right.end }
	}

	/** `+`, `-` and `\pm`. */
	private sum(): Node {
		let left = this.product()
		for (;;) {
			const token = this.peek()
			const spelling = token ? this.spelling(token) : ''
			if (spelling === '+' || spelling === '-' || spelling === '−') {
				this.at++
				const right = this.product()
				left = { type: 'binary', op: spelling === '+' ? '+' : '-', left, right, start: left.start, end: right.end }
			} else if (spelling === '\\pm' || spelling === '±' || spelling === '\\mp' || spelling === '∓') {
				this.at++
				const right = this.product()
				const first = spelling === '\\mp' || spelling === '∓' ? -1 : 1
				left = { type: 'binary', op: '+', left, right: bothSigns(right, first, token!), start: left.start, end: right.end }
			} else {
				return left
			}
		}
	}

	/**
	 * Products: `\cdot`, `\times`, `*`, `/`, `\div`, and factors written side by side (`2\pi r`), all at one
	 * level, left to right, as note maths reads `1/2 $x` (half of $x): `1/2x` is x/2.
	 */
	private product(): Node {
		let left = this.withUnits(this.signed())
		for (;;) {
			const token = this.peek()
			if (!token || this.conversionAhead()) return left
			const op = products.get(this.spelling(token))
			if (op) {
				this.at++
				const right = this.withUnits(this.signed())
				left = { type: 'binary', op, left, right, start: left.start, end: right.end }
				continue
			}
			if (!this.startsFactor(token)) return left
			const right = this.nextFactor()
			left = { type: 'binary', op: '*', left, right, start: left.start, end: right.end }
		}
	}

	/** The factor written straight after another, which multiplies it, with its unit. */
	private nextFactor(): Node {
		const token = this.peek()!
		if ((token.kind === 'number' || token.kind === 'fraction') && this.followsNumber()) throw new LatexError(`Two numbers in a row: ${this.describe(this.tokens[this.at - 1])} and ${this.describe(token)}`)
		return this.withUnits(this.power())
	}

	/**
	 * A factor with the unit written after it, if any: `5\,\mathrm{km}`, `30°` (not a conversion's unit). In an
	 * integrand, `\mathrm{dy}` is its differential, never a unit (`uprightDifferentialAt`).
	 */
	private withUnits(node: Node): Node {
		if (this.conversionAhead() || (this.integrands > 0 && this.uprightDifferentialAt(this.at))) return node
		const token = this.peek()
		if (token?.kind === 'symbol' && token.text === '°') {
			this.at++
			return { type: 'unit', operand: node, unit: '°', start: node.start, end: token.end }
		}
		const unit = this.unitAhead()
		if (!unit) return node
		this.takeUnit(unit)
		return { type: 'unit', operand: node, unit: unit.text, start: node.start, end: this.lastEnd() }
	}

	/** A sign before a factor: `-x^2` is -(x²). */
	private signed(): Node {
		const token = this.peek()
		if (token?.kind === 'symbol' && (token.text === '-' || token.text === '−' || token.text === '+')) {
			this.at++
			const operand = this.signed()
			return { type: 'unary', op: token.text === '+' ? '+' : '-', operand, start: token.start, end: operand.end }
		}
		return this.power()
	}

	/** A factor and what follows it: `^`, `!`, `\%`. */
	private power(): Node {
		let node = this.mixedNumber(this.primary())
		// The power just read on this factor, if the last thing read was one: a second `^` straight after it is TeX's
		// "double superscript" (One maths language, rule 17), which TeX refuses rather than guess a meaning.
		let powered: Node | null = null
		for (;;) {
			const token = this.peek()
			if (token?.kind === 'symbol' && token.text === '^') {
				this.at++
				if (powered && node.type === 'binary') {
					const written = (part: Node) => this.source.slice(part.start, part.end)
					const second = this.argument()
					throw new LatexError(`A power can't take a second power: write ${written(node.left)}^{${written(powered).replace(/^\{(.*)\}$/s, '$1')}^${written(second)}}`)
				}
				if (this.degreesAhead()) {
					node = { type: 'unit', operand: node, unit: '°', start: node.start, end: this.lastEnd() }
					powered = null
					continue
				}
				// `e^{x}` stays EXP(1)^x, as note maths reads `e^x`: EXP takes no complex number, and `e^{i\pi}` is -1.
				const exponent = this.argument()
				node = { type: 'binary', op: '^', left: node, right: exponent, start: node.start, end: exponent.end }
				powered = exponent
				continue
			} else if (token?.kind === 'symbol' && token.text === '!') {
				this.at++
				node = { type: 'postfix', op: '!', operand: node, start: node.start, end: token.end }
			} else if (this.isCommand(token, '%')) {
				this.at++
				node = { type: 'postfix', op: '%', operand: node, start: node.start, end: token!.end }
				node = this.percentageOf(node) ?? node
				this.refuseRemainder(node)
			} else if (token?.kind === 'symbol' && (token.text === "'" || token.text === '′')) {
				node = this.primed(node)
			} else {
				return node
			}
			powered = null
		}
	}

	/**
	 * `20\% \text{ of } 150`: the percentage times the factor after `of`, as a calculation reads `20% of 150`
	 * (`percentages.ts`); null when no `\text{ of }` (or `\mathrm{of}`) follows the percentage just read.
	 * @param percentage - the `\%` just read, with what it is a percentage of
	 */
	private percentageOf(percentage: Node): Node | null {
		const word = this.peek()
		if (word?.kind !== 'command' || !textCommands.has(word.name) || !this.isSymbol(this.tokens[this.at + 1], '{')) return null
		const group = this.groupText(this.at + 1)
		if (group.text.trim() !== 'of') return null
		this.at = group.next
		const operand = this.withUnits(this.power())
		const of: Node = { type: 'postfix', op: 'of', operand, start: operand.start, end: operand.end }
		return { type: 'binary', op: '*', left: percentage, right: of, start: percentage.start, end: operand.end }
	}

	/**
	 * Refuses a factor written straight after `\%` (`10\%3`, `50\% a`): `%` is a percentage, and the remainder it
	 * once was is MOD, as for `10 % 3` in a calculation (One maths language, rule 3).
	 * @param percentage - the `\%` just read (its postfix node)
	 * @throws LatexError naming MOD, when a factor follows
	 */
	private refuseRemainder(percentage: Node): void {
		const next = this.peek()
		if (percentage.type !== 'postfix' || !next || !this.startsFactor(next)) return
		const divisor = this.withUnits(this.power())
		const written = (part: Node) => this.source.slice(part.start, part.end).trim()
		throw new LatexError(`% is a percentage (50% is 0.5). For the remainder, write MOD(${written(percentage.operand)}, ${written(divisor)})`)
	}

	/*
		──────────────────────────────
		   Factors
		──────────────────────────────
	*/

	/** One factor: a number, a letter, a bracket, a command. */
	private primary(): Node {
		const token = this.next()
		switch (token.kind) {
			case 'number':
				return { type: 'number', value: Number(token.text), start: token.start, end: token.end }
			case 'fraction':
				return fractionNode(token.fraction)
			case 'date':
				return { type: 'value', value: dateValue(token.serial, 'date'), start: token.start, end: token.end }
			case 'variable': {
				this.writtenNames.add(token.name)
				return { type: 'variable', name: token.name, start: token.start, end: token.end }
			}
			case 'reference': {
				const target = braceTarget(token.raw)
				if (!target) throw new LatexError(`Can't read the reference {{${token.raw}}}`)
				return { type: 'external', raw: token.raw, target, start: token.start, end: token.end }
			}
			case 'letter':
				return this.letter(token)
			case 'symbol':
				return this.symbol(token)
			case 'command':
				return this.command(token)
		}
	}

	/** A letter: a function name written without `\`, a constant (`e`, `i`, `π`), else a variable with its subscript. */
	private letter(token: Extract<LatexToken, { kind: 'letter' }>): Node {
		const capitals = this.capitalsCallAt(this.at - 1)
		if (capitals) {
			this.at = capitals.next
			return this.functionCall(capitals.name, token)
		}
		const run = this.letterRun(token)
		if (plainFunctionNames.has(run.text)) {
			this.at = run.next
			return this.functionCall(functionCommands.get(run.text)!, token)
		}
		const spelled = this.functionSpelledAt(this.at - 1)
		if (spelled) throw new LatexError(`${spelled} is letters in maths, each a variable: write ${spelled.toUpperCase()} in capitals, or \\operatorname{${spelled}}, for the function`)
		if (token.text === pi) return constant('PI', token)
		const subscript = this.subscript()
		if (subscript === null && token.text === 'e') return constant('EXP', token)
		if (subscript === null && token.text === 'i') return { type: 'value', value: complex(0, 1), start: token.start, end: token.end }
		return this.variable(token.text + (subscript === null ? '' : `_${subscript}`), token)
	}

	/** A symbol starting a factor: a bracket, `|…|`, a root, `π`, `∞`. */
	private symbol(token: Extract<LatexToken, { kind: 'symbol' }>): Node {
		switch (token.text) {
			case '(':
				return this.bracketed(token, ')')
			case '[':
				return this.bracketed(token, ']')
			case '{':
				return this.bracketed(token, '}')
			case '|':
				return this.absolute(token, (t) => t.kind === 'symbol' && t.text === '|', '|')
			case infinity:
				return { type: 'value', value: Number.POSITIVE_INFINITY, start: token.start, end: token.end }
		}
		const degree = rootSymbols.get(token.text)
		if (degree !== undefined) {
			const operand = this.power()
			return { type: 'prefix', op: token.text, operand, start: token.start, end: operand.end }
		}
		const calculus = calculusSymbols.get(token.text)
		if (calculus) return this.calculus(calculus, token)
		throw new LatexError(`Can't read ${this.describe(token)} here`)
	}

	/** A command starting a factor. */
	private command(token: Extract<LatexToken, { kind: 'command' }>): Node {
		const { name } = token
		const fn = functionCommands.get(name)
		if (fn) return this.functionCall(fn, token)
		if (fractionCommands.has(name)) return this.fraction(token)
		if (binomialCommands.has(name)) {
			const n = this.argument()
			const k = this.argument()
			return { type: 'call', name: 'COMBIN', args: [n, k], start: token.start, end: k.end }
		}
		if (name === 'sqrt') return this.root(token)
		if (name === 'pi') return constant('PI', token)
		if (name === 'infty') return { type: 'value', value: Number.POSITIVE_INFINITY, start: token.start, end: token.end }
		const letter = greek.get(name)
		if (letter) {
			const subscript = this.subscript()
			return this.variable(letter + (subscript === null ? '' : `_${subscript}`), token)
		}
		if (name === 'mathit') {
			const { text, next } = this.groupText(this.at)
			this.at = next
			const subscript = this.subscript()
			return this.variable(text.trim() + (subscript === null ? '' : `_${subscript}`), token)
		}
		if (name === 'operatorname') return this.namedFunction(token)
		if (textCommands.has(name)) return this.text(token)
		if (fontCommands.has(name)) return this.argument()
		if (name === 'left') return this.leftRight(token)
		if (name === 'lvert' || name === 'vert') return this.absolute(token, (t) => this.isCommand(t, 'rvert', 'vert'), '\\rvert')
		if (name === 'lfloor') return this.rounded(token, 'FLOOR', 'rfloor')
		if (name === 'lceil') return this.rounded(token, 'CEILING', 'rceil')
		if (name === 'begin') return this.matrix(token)
		if (calculusCommands.has(name) || notCalculated.has(name)) return this.calculus(name, token)
		if (name === '$') throw new LatexError('\\$ needs a variable name after it, as in \\$budget')
		if (name === '%') throw new LatexError('A percentage needs a number before it, as in 20\\%')
		throw new LatexError(`\\${name} isn't calculated`)
	}

	/**
	 * A whole number just read, and the fraction of whole numbers written straight after it, as one mixed number:
	 * `1\frac{1}{2}` is 1½, as it is drawn and as `1½` reads. Multiplying is written with an operator
	 * (`1 \cdot \frac12`), or with a letter or bracket between; a fraction of anything else multiplies
	 * (`2\frac{x}{3}`). The number as it was for anything else.
	 * @param node - the factor just read
	 */
	private mixedNumber(node: Node): Node {
		const written = this.tokens[this.at - 1]
		const whole = node.type === 'number' && written?.kind === 'number' && /^\d+$/.test(written.text)
		if (!whole || !this.wholeFractionAhead()) return node
		const fraction = this.fraction(this.next())
		return { type: 'binary', op: '+', left: node, right: fraction, start: node.start, end: fraction.end }
	}

	/**
	 * Whether a `\frac` (or `\tfrac`, `\dfrac`, `\cfrac`) comes next whose numerator and denominator are both whole
	 * numbers, as LaTeX takes its arguments: `\frac{1}{2}`, `\frac12`, `\frac1{2}`. Reads nothing.
	 */
	private wholeFractionAhead(): boolean {
		const command = this.peek()
		if (command?.kind !== 'command' || !fractionCommands.has(command.name)) return false
		let index = this.at + 1
		// The digits of a number token the numerator took only the first of (`\frac12`), for the denominator.
		let rest = ''
		const wholeArgument = (): boolean => {
			if (rest) {
				rest = rest.slice(1)
				return true
			}
			const token = this.tokens[index]
			if (this.isSymbol(token, '{')) {
				const group = this.groupText(index)
				index = group.next
				return /^\s*\d+\s*$/.test(group.text)
			}
			if (token?.kind !== 'number' || !/^\d+$/.test(token.text)) return false
			index++
			rest = token.text.slice(1)
			return true
		}
		return wholeArgument() && wholeArgument()
	}

	/** `\frac{a}{b}` (and `\frac12`); `\frac{d}{dx}` is a derivative. */
	private fraction(token: LatexToken): Node {
		if (this.writesDerivative()) return this.derivative(token)
		const numerator = this.argument()
		const denominator = this.argument()
		return { type: 'binary', op: '/', left: numerator, right: denominator, start: token.start, end: denominator.end }
	}

	/** `\sqrt{x}`, `\sqrt[3]{x}`: the note's `√`, `∛` and `∜` where there is one, else a power of 1/n. */
	private root(token: LatexToken): Node {
		let index: Node | null = null
		if (this.isSymbol(this.peek(), '[')) {
			this.at++
			index = this.conversion()
			this.expectSymbol(']')
		}
		const radicand = this.argument()
		const span = { start: token.start, end: radicand.end }
		const degree = index === null ? 2 : index.type === 'number' ? index.value : null
		const symbol = [...rootSymbols].find(([, n]) => n === degree)?.[0]
		if (symbol) return { type: 'prefix', op: symbol, operand: radicand, ...span }
		const reciprocal: Node = { type: 'binary', op: '/', left: { type: 'number', value: 1, ...span }, right: index!, ...span }
		return { type: 'binary', op: '^', left: radicand, right: reciprocal, ...span }
	}

	/**
	 * A function and its argument: in brackets, `\sin(x)` and `\max(a, b)`, or else the factors that follow
	 * it (see the KEY above). `\sin^2 x` is (sin x)², `\sin^{-1} x` is arcsin x, `\log_2 8` is LOG(8, 2).
	 */
	private functionCall(name: string, token: LatexToken): Node {
		let power: Node | null = null
		let base: Node | null = null
		for (;;) {
			if (this.isSymbol(this.peek(), '^')) {
				this.at++
				power = this.argument()
			} else if (this.isSymbol(this.peek(), '_') && name === 'LOG') {
				this.at++
				base = this.argument()
			} else {
				break
			}
		}
		const inverse = inverses.get(name)
		if (power && inverse && isMinusOne(power)) {
			name = inverse
			power = null
		}

		const args = this.functionArguments(name)
		if (base) args.push(base)
		const call: Node = { type: 'call', name, args, start: token.start, end: this.lastEnd() }
		return power ? { type: 'binary', op: '^', left: call, right: power, start: call.start, end: call.end } : call
	}

	/**
	 * A function's arguments: a bracketed list, or the factors that follow it.
	 * @param name - the function's name, upper case: one that reads trees takes equations (`treeArgument`)
	 */
	private functionArguments(name: string): Node[] {
		const open = this.peek()
		if (this.isSymbol(open, '(') || (this.isCommand(open, 'left') && this.isSymbol(this.tokens[this.at + 1], '('))) {
			const sized = this.isCommand(open, 'left')
			this.at += sized ? 2 : 1
			const args: Node[] = []
			const argument = readsTrees(name) ? () => this.treeArgument() : () => this.conversion()
			// `\operatorname{NOW}()`: a function of nothing.
			const empty = sized ? this.isCommand(this.peek(), 'right') : this.isSymbol(this.peek(), ')')
			if (!empty) args.push(argument())
			while (!empty && this.isSymbol(this.peek(), ',')) {
				this.at++
				args.push(argument())
			}
			if (sized) this.expectCommand('right')
			this.expectSymbol(')')
			return args
		}
		if (!open || !this.startsFactor(open) || this.startsFunction()) throw new LatexError('A function needs something to work on')
		// Each factor takes its own unit: `\sin 30°` is the sine of 30°.
		let operand = this.withUnits(this.signed())
		for (let token = this.peek(); token && !this.conversionAhead() && this.startsFactor(token) && !this.startsFunction(); token = this.peek()) {
			const right = this.nextFactor()
			operand = { type: 'binary', op: '*', left: operand, right, start: operand.start, end: right.end }
		}
		return [operand]
	}

	/**
	 * One argument of a function that reads trees (`call: 'nodes'`: SOLVE, DSOLVE, ODE…): an expression, or two
	 * joined by `=` (or `==`, as note maths writes it) into an equation: `\operatorname{SOLVE}(x^2=4, x)`. Only
	 * directly in such an argument, as F4 has `==` in the other parsers: anywhere else an `=` is an error
	 * (`relation`). A system is a list of them in one argument (`equationList`).
	 * Comparisons (`\ge`, `<`) need nothing more: they are what SOLVE takes for an inequality.
	 */
	private treeArgument(): Node {
		const list = this.equationList()
		if (list) return list
		const left = this.conversion(true)
		if (!this.isSymbol(this.peek(), '=')) return left
		this.at++
		// (`==`, written together as note maths writes it.)
		if (this.isSymbol(this.peek(), '=') && this.peek()!.start === this.tokens[this.at - 1].end) this.at++
		if (this.isSymbol(this.peek(), '=')) throw new LatexError(ownEquals)
		const right = this.conversion()
		return { type: 'equation', left, right, start: left.start, end: right.end }
	}

	/**
	 * A list in an argument of a function that reads trees, as note maths writes `{…}`: the equations of a system
	 * or its unknowns, `\{x+y=10, x-y=2\}` (or `\left\{ … \right\}`), or a `cases` or `aligned` environment, one
	 * equation a row, where `&` only lines them up. Null when no list starts here.
	 * @example \operatorname{SOLVE}(\{x+y=10, x-y=2\}, \{x, y\}) // SOLVE({$x+$y == 10, $x-$y == 2}, {$x, $y})
	 */
	private equationList(): Node | null {
		const open = this.peek()
		if (!open) return null
		const sized = this.isCommand(open, 'left') && this.isCommand(this.tokens[this.at + 1], '{')
		if (sized || this.isCommand(open, '{')) {
			this.at += sized ? 2 : 1
			const items = [this.treeArgument()]
			while (this.isSymbol(this.peek(), ',')) {
				this.at++
				items.push(this.treeArgument())
			}
			if (sized) this.expectCommand('right')
			const close = this.expectCommand('}')
			return { type: 'array', rows: [items], start: open.start, end: close.end }
		}
		if (!this.isCommand(open, 'begin') || !this.isSymbol(this.tokens[this.at + 1], '{')) return null
		const environment = this.groupText(this.at + 1)
		if (!equationEnvironments.has(environment.text.trim())) return null
		this.at = environment.next
		this.dropAlignment()
		const items: Node[] = []
		for (;;) {
			items.push(this.treeArgument())
			// A comma or a full stop ending a row is punctuation, as people write a system.
			if (this.isSymbol(this.peek(), ',') || this.isSymbol(this.peek(), '.')) this.at++
			const token = this.next()
			if (this.isCommand(token, '\\') && !this.isCommand(this.peek(), 'end')) continue
			if (this.isCommand(token, '\\')) this.at++
			else if (!this.isCommand(token, 'end')) throw new LatexError(`Can't read ${this.describe(token)} in a system of equations`)
			break
		}
		const end = this.groupText(this.at)
		if (end.text.trim() !== environment.text.trim()) throw new LatexError(`\\begin{${environment.text.trim()}} ends with \\end{${environment.text.trim()}}`)
		this.at = end.next
		return { type: 'array', rows: [items], start: open.start, end: this.lastEnd() }
	}

	/** Drops the `&` that line up the rows of the environment being read, up to its own `\end`. */
	private dropAlignment() {
		let depth = 0
		for (let i = this.at; i < this.tokens.length; i++) {
			const token = this.tokens[i]
			if (this.isCommand(token, 'begin')) depth++
			else if (this.isCommand(token, 'end') && depth-- === 0) return
			else if (depth === 0 && this.isSymbol(token, '&')) this.tokens.splice(i--, 1)
		}
	}

	/** `\operatorname{name}(…)`: any function note maths has, by its name in any case. */
	private namedFunction(token: LatexToken): Node {
		const { text, next } = this.groupText(this.at)
		const name = text.trim().toUpperCase()
		if (!isFunction(name)) throw new LatexError(`There is no function ${text.trim()}`)
		this.at = next
		return this.functionCall(name, token)
	}

	/** `\mathrm{e}` and `\mathrm{i}`, the constants upright; other text is words, not maths. */
	private text(token: Extract<LatexToken, { kind: 'command' }>): Node {
		const { text, next } = this.groupText(this.at)
		this.at = next
		const content = text.trim()
		// `\mathrm{EXACTLY}(…)`, `\text{SOLVE}(…)` and `\mathrm{solve}(…)`: a function's name upright, in any case, as
		// `\operatorname{solve}` is, before its bracket. Upright, a run of letters is a word, never a product.
		const upright = content.toUpperCase()
		if (uprightName.test(content) && isFunction(upright) && this.bracketAhead(this.at)) return this.functionCall(upright, token)
		if (content === 'e') return constant('EXP', token)
		if (content === 'i') return { type: 'value', value: complex(0, 1), start: token.start, end: this.lastEnd() }
		if (content === 'd')
			throw new LatexError('\\mathrm{d} is a differential: it ends an integral, \\int f \\, \\mathrm{d}x, or writes a derivative, \\frac{\\mathrm{d}}{\\mathrm{d}x} f')
		if (readsAsUnit(content)) throw new LatexError(`${content} is a unit: write the number before it, as in 5\\,\\mathrm{${content}}`)
		throw new LatexError(`\\${token.name}{${content}} isn't maths`)
	}

	/** `\left( … \right)` and its kin: brackets, `|…|`, floor and ceiling. */
	private leftRight(token: LatexToken): Node {
		const open = this.next()
		const opening = this.spelling(open)
		const closing: Record<string, [string, string | null]> = {
			'(': [')', null],
			'[': [']', null],
			'\\{': ['\\}', null],
			'|': ['|', 'ABS'],
			'\\vert': ['\\vert', 'ABS'],
			'\\lvert': ['\\rvert', 'ABS'],
			'\\lfloor': ['\\rfloor', 'FLOOR'],
			'\\lceil': ['\\rceil', 'CEILING']
		}
		const pair = closing[opening]
		if (!pair) throw new LatexError(`Can't read \\left${opening}`)
		const inner = this.conversion()
		this.expectCommand('right')
		const close = this.next()
		if (this.spelling(close) !== pair[0]) throw new LatexError(`\\left${opening} closes with \\right${pair[0]}`)
		const span = { start: token.start, end: close.end }
		return pair[1] ? { type: 'call', name: pair[1], args: [inner], ...span } : { ...inner, ...span }
	}

	/** `(…)`, `[…]` and `{…}`: grouping only. */
	private bracketed(token: LatexToken, close: string): Node {
		const bars = this.bars
		this.bars = 0
		const inner = this.conversion()
		this.bars = bars
		const end = this.expectSymbol(close)
		return { ...inner, start: token.start, end: end.end }
	}

	/** `|x|` and `\lvert x \rvert`: ABS. */
	private absolute(token: LatexToken, closes: (token: LatexToken) => boolean, closer: string): Node {
		this.bars++
		const inner = this.conversion()
		this.bars--
		const close = this.peek()
		if (!close || !closes(close)) throw new LatexError(`|${this.source.slice(inner.start, inner.end)} is never closed with ${closer}`)
		this.at++
		return { type: 'call', name: 'ABS', args: [inner], start: token.start, end: close.end }
	}

	/** `\lfloor x \rfloor` and `\lceil x \rceil`. */
	private rounded(token: LatexToken, name: string, closer: string): Node {
		const inner = this.conversion()
		const close = this.expectCommand(closer)
		return { type: 'call', name, args: [inner], start: token.start, end: close.end }
	}

	/** `\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`: an array, as `{1, 2; 3, 4}`; `vmatrix` its determinant. */
	private matrix(token: LatexToken): Node {
		const { text: environment, next } = this.groupText(this.at)
		if (!matrixEnvironments.has(environment)) throw new LatexError(`The ${environment} environment isn't calculated`)
		this.at = next
		const rows: Node[][] = [[]]
		for (;;) {
			rows[rows.length - 1].push(this.conversion())
			const token = this.next()
			if (this.isSymbol(token, '&')) continue
			if (this.isCommand(token, '\\')) {
				// A `\\` before `\end` ends the last row; it starts none.
				if (this.isCommand(this.peek(), 'end')) {
					this.at++
					break
				}
				rows.push([])
				continue
			}
			if (this.isCommand(token, 'end')) break
			throw new LatexError(`Can't read ${this.describe(token)} in a matrix`)
		}
		const end = this.groupText(this.at)
		if (end.text !== environment) throw new LatexError(`\\begin{${environment}} ends with \\end{${environment}}`)
		this.at = end.next
		if (rows.some((row) => row.length !== rows[0].length)) throw new LatexError('Each row of a matrix needs as many entries')
		const span = { start: token.start, end: this.lastEnd() }
		const array: Node = { type: 'array', rows, ...span }
		return environment === 'vmatrix' ? { type: 'call', name: 'MDETERM', args: [array], ...span } : array
	}

	/*
		──────────────────────────────
		   Calculus
		──────────────────────────────
		Integrals, sums, products, limits and derivatives, read as the calculus functions
		(`math/functions/calculus.ts`):

		  \int_a^b f \, dx        INTEGRAL(f, x, a, b)      \int f \, dx   INTEGRAL(f, x)
		  \sum_{k=a}^{b} f        SUMOF(f, k, a, b)         \prod          PRODUCTOF(f, k, a, b)
		  \lim_{x \to a^+} f      LIMIT(f, x, a, "+")       \frac{d^n}{dx^n} f, f'(x)   D(f, x, n)

		→ KEY: one rule, as for a function written by name (`D($x^3, $x)` below `$x = 2` is `3 $x^2`,
		  `formula-of.ts` `argumentBinder`): the variable a construct binds is its own, written `x` or `\$x`,
		  both where it is named (`dx`, `d\$x`, `\sum_{\$k=1}`) and in the expression it binds. Its bounds and
		  every other letter are the note's. Where the answer is a value (a definite integral, a sum, a product,
		  a limit), the bound variable is renamed (`boundName`) in the expression it binds, so it never takes
		  the note's value (Math Q3). An antiderivative and a derivative answer an expression in that variable,
		  so it keeps its name; D and INTEGRAL take it as their own unknown, and it is in `locals` too: below
		  `$x = 2`, `\frac{d}{dx} x^3` and `\frac{d}{dx} \$x^3` are both 3x². A call written by name
		  (`\operatorname{D}(x^3, x)`) is as `D($x^3, $x)` in note maths: no locals.
		→ NOTE: an integrand reaches as far as its `dx`, a sum's, product's or limit's terms as far as a
		  product does (`\sum_{k=1}^{3} 2k + 1` is (Σ 2k) + 1), and a derivative written `\frac{d}{dx}` takes
		  the product after it.
	*/

	/** A calculus command or symbol, read as its function; one this reader can't read says what to write. */
	private calculus(name: string, token: LatexToken): Node {
		const refused = notCalculated.get(name)
		if (refused) throw new LatexError(refused)
		if (name === 'int') return this.integral(token)
		if (name === 'sum') return this.accumulation(token, 'SUMOF', 'sum')
		if (name === 'prod') return this.accumulation(token, 'PRODUCTOF', 'product')
		return this.limit(token)
	}

	/** `\int_a^b f \, dx` (the bounds in either order) and `\int f \, dx`; the variable must be stated. */
	private integral(token: LatexToken): Node {
		const { below: from, above: to } = this.limits()
		if ((from === null) !== (to === null)) throw new LatexError('An integral takes both bounds, or neither: \\int_0^1 f \\, dx')
		this.integrands++
		// `\int dx` integrates 1.
		const integrand: Node = this.differentialAhead() ? { type: 'number', value: 1, start: token.end, end: token.end } : this.sum()
		this.integrands--
		if (!this.differentialAhead()) throw new LatexError('An integral needs its variable: end it with dx, as in \\int_0^1 x^2 \\, dx')
		const variable = this.takeDifferential()
		// `\int x \, dy \, dx`: a second differential with no integral of its own would multiply as d·x.
		if (this.integrands === 0 && this.differentialAhead()) throw new LatexError('Each dx needs its own \\int: \\int \\int f \\, dy \\, dx')
		const span = { start: token.start, end: this.lastEnd() }
		if (from === null || to === null) {
			this.locals.add(variable.name)
			return { type: 'call', name: 'INTEGRAL', args: [integrand, variable], ...span }
		}
		return { type: 'call', name: 'INTEGRAL', args: [this.boundTo(integrand, variable.name), this.bound(variable), from, to], ...span }
	}

	/** `\sum_{k=a}^{b} f` and `\prod_{k=a}^{b} f`: SUMOF and PRODUCTOF. */
	private accumulation(token: LatexToken, name: 'SUMOF' | 'PRODUCTOF', what: string): Node {
		const example = name === 'SUMOF' ? '\\sum_{k=1}^{10} k' : '\\prod_{k=1}^{5} k'
		if (!this.isSymbol(this.peek(), '_') || !this.isSymbol(this.tokens[this.at + 1], '{')) throw new LatexError(`A ${what} needs its index and start below it, as in ${example}`)
		this.at += 2
		const index = this.boundVariableName()
		if (!this.isSymbol(this.peek(), '=')) throw new LatexError(`A ${what} needs its index and start below it, as in ${example}`)
		this.at++
		const from = this.conversion()
		this.expectSymbol('}')
		if (!this.isSymbol(this.peek(), '^')) throw new LatexError(`A ${what} needs its end above it, as in ${example}`)
		this.at++
		const to = this.argument()
		const terms = this.product()
		return { type: 'call', name, args: [this.boundTo(terms, index.name), this.bound(index), from, to], start: token.start, end: terms.end }
	}

	/** `\lim_{x \to a} f`, from one side with `a^+` or `a^-`; `a` may be `\infty`. */
	private limit(token: LatexToken): Node {
		const example = '\\lim_{x \\to 0} \\frac{\\sin x}{x}'
		if (!this.isSymbol(this.peek(), '_') || !this.isSymbol(this.tokens[this.at + 1], '{')) throw new LatexError(`A limit needs what it approaches below it, as in ${example}`)
		const side = this.takeSide(this.groupText(this.at + 1).next - 1)
		this.at += 2
		const variable = this.boundVariableName()
		if (!this.isCommand(this.peek(), 'to', 'rightarrow')) throw new LatexError(`A limit needs what it approaches below it, as in ${example}`)
		this.at++
		const point = this.conversion()
		this.expectSymbol('}')
		const expression = this.product()
		const span = { start: token.start, end: expression.end }
		const args = [this.boundTo(expression, variable.name), this.bound(variable), point]
		if (side) args.push({ type: 'string', value: side, ...span })
		return { type: 'call', name: 'LIMIT', args, ...span }
	}

	/**
	 * The side a limit's point is approached from, `^+` or `^-` (or `^{+}`) just before the `}` at `close`,
	 * taken out of the tokens so the point reads without it; null for both sides.
	 */
	private takeSide(close: number): '+' | '-' | null {
		const sign = (token: LatexToken | undefined) => (token?.kind === 'symbol' && ['+', '-', '−'].includes(token.text) ? (token.text === '+' ? '+' : '-') : null)
		const braced = this.isSymbol(this.tokens[close - 1], '}') && this.isSymbol(this.tokens[close - 3], '{') && this.isSymbol(this.tokens[close - 4], '^')
		if (braced && sign(this.tokens[close - 2])) {
			const side = sign(this.tokens[close - 2])
			this.tokens.splice(close - 4, 4)
			return side
		}
		if (this.isSymbol(this.tokens[close - 2], '^') && sign(this.tokens[close - 1])) {
			const side = sign(this.tokens[close - 1])
			this.tokens.splice(close - 2, 2)
			return side
		}
		// The point in a box of its own, as the maths editor writes it: `\lim_{{x}\to{0^+}}`.
		return this.isSymbol(this.tokens[close - 1], '}') ? this.takeSide(close - 1) : null
	}

	/**
	 * A derivative written as a fraction (`writesDerivative`): `\frac{d}{dx} f`, `\frac{d^2 f}{dx^2}`,
	 * `\frac{\partial^2 f}{\partial x \partial y}` (each variable in turn, the last one first). The order above,
	 * if written, must be the orders below added up.
	 */
	private derivative(token: LatexToken): Node {
		this.expectSymbol('{')
		const order = this.takeDifferentialMark()
		const written = this.isSymbol(this.peek(), '}') ? null : this.conversion()
		this.expectSymbol('}')

		this.expectSymbol('{')
		const variables: { variable: Node & { type: 'variable' }; order: number }[] = []
		while (!this.isSymbol(this.peek(), '}')) {
			if (variables.length > 0 && !this.differentialMarkAhead()) throw new LatexError('Below a derivative, each variable needs its own d: dx\\,dy')
			this.takeDifferentialMark(false)
			const variable = this.boundVariableName()
			const power = this.isSymbol(this.peek(), '^') ? (this.at++, this.argument()) : null
			if (power && (power.type !== 'number' || !Number.isInteger(power.value) || power.value < 1)) throw new LatexError('A derivative’s order is a whole number, as in dx^2')
			variables.push({ variable, order: power?.type === 'number' ? power.value : 1 })
		}
		this.expectSymbol('}')
		const total = variables.reduce((sum, { order }) => sum + order, 0)
		if (order !== null && order !== total) throw new LatexError(`The derivative’s order above is ${order}, below ${total}: they must be the same`)

		if (!written && !this.peek()) throw new LatexError('A derivative needs what it differentiates after it, as in \\frac{d}{dx} x^2')
		let node = written ?? this.product()
		for (const { variable, order: n } of variables.reverse()) {
			this.locals.add(variable.name)
			const args: Node[] = [node, variable]
			if (n !== 1) args.push({ type: 'number', value: n, start: token.start, end: node.end })
			node = { type: 'call', name: 'D', args, start: token.start, end: node.end }
		}
		return node
	}

	/** Whether `d`, `\mathrm{d}`, `\mathrm{dx}` (`uprightDifferentialAt`) or `\partial` comes next. */
	private differentialMarkAhead(): boolean {
		const token = this.peek()
		if (token?.kind === 'letter' && token.text === 'd') return true
		if (this.isCommand(token, 'partial') || (token?.kind === 'symbol' && token.text === '∂')) return true
		if (this.uprightDifferentialAt(this.at)) return true
		return this.isCommand(token, 'mathrm') && this.isSymbol(this.tokens[this.at + 1], '{') && this.groupText(this.at + 1).text.trim() === 'd'
	}

	/**
	 * Whether the tokens at `index` are `\mathrm{dx}`: a d and one variable (a letter or a Greek letter) in one
	 * upright group. MathLive writes that once a template's `\mathrm{d}{x}` is filled in, as it gives a typed
	 * letter the style of the one before it. Only where a differential is due (an integral's end, a derivative's
	 * fraction), so `5\,\mathrm{dm}` stays decimetres.
	 */
	private uprightDifferentialAt(index: number): boolean {
		const [command, open, mark, variable, close] = this.tokens.slice(index, index + 5)
		if (!this.isCommand(command, 'mathrm') || !this.isSymbol(open, '{') || mark?.kind !== 'letter' || mark.text !== 'd' || !this.isSymbol(close, '}')) return false
		return variable?.kind === 'letter' || (variable?.kind === 'command' && greek.has(variable.name) && variable.name !== 'pi')
	}

	/** `\mathrm{dx}` (`uprightDifferentialAt`) read as `\mathrm{d}{x}`, the template's own spelling, from here on. */
	private splitUprightDifferential() {
		if (!this.uprightDifferentialAt(this.at)) return
		const mark = this.tokens[this.at + 2]
		const at = { start: mark.end, end: mark.end }
		this.tokens.splice(this.at + 3, 0, { kind: 'symbol', text: '}', ...at }, { kind: 'symbol', text: '{', ...at })
	}

	/**
	 * Takes `d`, `\mathrm{d}`, `\mathrm{dx}`'s d or `\partial`, and the order after it (`d^2`) when `withOrder`.
	 * @returns the order written, or null for none
	 */
	private takeDifferentialMark(withOrder = true): number | null {
		if (!this.differentialMarkAhead()) throw new LatexError('Expected d or \\partial')
		this.splitUprightDifferential()
		this.at = this.isCommand(this.peek(), 'mathrm') ? this.groupText(this.at + 1).next : this.at + 1
		if (!withOrder || !this.isSymbol(this.peek(), '^')) return null
		this.at++
		const order = this.argument()
		if (order.type !== 'number' || !Number.isInteger(order.value) || order.value < 1) throw new LatexError('A derivative’s order is a whole number, as in d^2')
		return order.value
	}

	/**
	 * Whether an integral's differential comes next: `dx`, `d x`, `\mathrm{d}x`, `\mathrm{d}{x}`, `\mathrm{dx}`
	 * (as the maths editor writes it filled in), `\mathrm{d}\mathrm{x}` or `d\$x`, a d and then a variable. A plain `d`
	 * reaches its variable over spaces alone, so in `\int_0^1 d\,dt` the first d is a factor (a variable
	 * called d) and `dt` the differential.
	 */
	private differentialAhead(): boolean {
		const mark = this.peek()
		if (!mark || !this.differentialMarkAhead() || this.isCommand(mark, 'partial') || this.isSymbol(mark, '∂')) return false
		if (this.uprightDifferentialAt(this.at)) return true
		const upright = this.isCommand(mark, 'mathrm')
		let after = upright ? this.groupText(this.at + 1).next : this.at + 1
		if (!upright && (!this.tokens[after] || this.source.slice(mark.end, this.tokens[after].start).trim() !== '')) return false
		if (this.isSymbol(this.tokens[after], '{')) after++
		const variable = this.tokens[after]
		if (variable?.kind === 'letter' || variable?.kind === 'variable') return true
		if (variable?.kind !== 'command') return false
		return greek.has(variable.name) || variable.name === 'mathit' || (variable.name === 'mathrm' && this.uprightLetterAt(after))
	}

	/** Whether the tokens at `index` are `\mathrm{x}`: one letter, upright, as a variable after `\mathrm{d}`. */
	private uprightLetterAt(index: number): boolean {
		const [command, open, letter, close] = this.tokens.slice(index, index + 4)
		return this.isCommand(command, 'mathrm') && this.isSymbol(open, '{') && letter?.kind === 'letter' && this.isSymbol(close, '}')
	}

	/** Takes an integral's differential, `dx`, and returns its variable. */
	private takeDifferential(): Node & { type: 'variable' } {
		this.takeDifferentialMark(false)
		return this.boundVariableName()
	}

	/**
	 * A variable a calculus construct binds: a letter, a Greek letter or `\mathit{name}`, with its subscript, or
	 * `\$name`, which binds the same variable as the letter does (`\sum_{\$k=1}^{3} k` is 6).
	 */
	private boundVariableName(): Node & { type: 'variable' } {
		// In a box of its own, as the maths editor writes it: `\mathrm{d}{x}`, `\lim_{{x}\to{0}}`.
		if (this.isSymbol(this.peek(), '{')) {
			this.at++
			const inner = this.boundVariableName()
			this.expectSymbol('}')
			return inner
		}
		const token = this.next()
		if (token.kind === 'variable') return { type: 'variable', name: token.name, start: token.start, end: token.end }
		let name: string | null = null
		if (token.kind === 'letter' && token.text !== pi) name = token.text
		else if (token.kind === 'command' && greek.has(token.name) && token.name !== 'pi') name = greek.get(token.name)!
		// `\mathrm{x}` after `\mathrm{d}`: a letter MathLive gave the upright style of the d before it.
		else if (this.isCommand(token, 'mathit') || (this.isCommand(token, 'mathrm') && this.uprightLetterAt(this.at - 1))) {
			const group = this.groupText(this.at)
			this.at = group.next
			name = group.text.trim()
		}
		if (name === null) throw new LatexError(`${this.describe(token)} can't be the variable here: write a letter, such as x`)
		const subscript = this.subscript()
		const node = this.variable(name + (subscript === null ? '' : `_${subscript}`), token)
		return node as Node & { type: 'variable' }
	}

	/** The bound variable's node as its function takes it, renamed (see the KEY above), and one of `locals`. */
	private bound(variable: Node & { type: 'variable' }): Node {
		this.locals.add(boundName(variable.name))
		return { ...variable, name: boundName(variable.name) }
	}

	/** `expression` with each `name`, written as a letter or as `\$name`, renamed to the bound variable's name. */
	private boundTo(expression: Node, name: string): Node {
		return renamed(expression, name, boundName(name))
	}

	/**
	 * `f'(x)` and `f''(x)`: the derivative of the expression `f` holds with respect to the variable in the
	 * brackets. A prime says nothing else about which variable, so without them it is an error.
	 */
	private primed(node: Node): Node {
		let order = 0
		while (this.isSymbol(this.peek(), "'") || this.isSymbol(this.peek(), '′')) {
			this.at++
			order++
		}
		const open = this.peek()
		const close = this.tokens[this.at + 2]
		const variable = this.tokens[this.at + 1]
		// (`f'(\$x)` is `f'(x)`: the variable a derivative binds is its own however it is written.)
		const name = variable?.kind === 'letter' ? variable.text : variable?.kind === 'variable' ? variable.name : null
		const named = this.isSymbol(open, '(') && this.isSymbol(close, ')') && name !== null
		if (node.type !== 'variable' || !named) throw new LatexError("A prime needs its variable in brackets, as in f'(x); or write \\frac{d}{dx} f")
		this.at += 3
		const unknown: Node = { type: 'variable', name: name!, start: variable!.start, end: variable!.end }
		this.locals.add(name!)
		const args: Node[] = [node, unknown]
		if (order !== 1) args.push({ type: 'number', value: order, start: node.start, end: close!.end })
		return { type: 'call', name: 'D', args, start: node.start, end: close!.end }
	}

	/**
	 * Below and above an integral sign: `_a` and `^b`, in either order, each null when left out or left
	 * empty (`\int_{}^{}`, the maths editor's template with its bounds not filled in).
	 */
	private limits(): { below: Node | null; above: Node | null } {
		const bounds: Record<'_' | '^', Node | null | undefined> = { _: undefined, '^': undefined }
		for (let mark = this.peek(); mark?.kind === 'symbol' && (mark.text === '_' || mark.text === '^'); mark = this.peek()) {
			const side = mark.text as '_' | '^'
			if (bounds[side] !== undefined) break
			this.at++
			const empty = this.isSymbol(this.peek(), '{') && this.isSymbol(this.tokens[this.at + 1], '}')
			if (empty) this.at += 2
			bounds[side] = empty ? null : this.argument()
		}
		return { below: bounds._ ?? null, above: bounds['^'] ?? null }
	}

	/*
		──────────────────────────────
		   Arguments, names and units
		──────────────────────────────
	*/

	/**
	 * A command's argument as LaTeX takes it: a `{…}` group, else one token, so `\frac12` is ½ and `x^23` is
	 * x² times 3. A sign and its number count as one (`x^-1`), as people write it.
	 */
	private argument(): Node {
		const token = this.peek()
		if (!token) throw new LatexError('Something is missing at the end')
		if (this.isSymbol(token, '{')) {
			this.at++
			const inner = this.conversion()
			const close = this.expectSymbol('}')
			return { ...inner, start: token.start, end: close.end }
		}
		// `x^.5` sets only the point as the power; braces make it `x^{.5}`.
		if (token.kind === 'number' && token.text.startsWith('.')) throw new LatexError(`Write {${token.text}} in braces`)
		if (token.kind === 'number' && token.text.length > 1) {
			// Only the first digit: the rest stays for what follows.
			this.tokens[this.at] = { ...token, text: token.text.slice(1), start: token.start + 1 }
			return { type: 'number', value: Number(token.text[0]), start: token.start, end: token.start + 1 }
		}
		// A mixed number is digits and then a fraction, as TeX sets it: `10^2½` is 10²·½, not 10^2.5.
		if (token.kind === 'fraction' && token.fraction.whole) return this.firstDigitOf(token, token.fraction.whole)
		if (token.kind === 'symbol' && (token.text === '-' || token.text === '−')) {
			this.at++
			const operand = this.argument()
			return { type: 'unary', op: '-', operand, start: token.start, end: operand.end }
		}
		if (token.kind === 'letter') {
			this.at++
			if (token.text === pi) return constant('PI', token)
			if (token.text === 'e') return constant('EXP', token)
			if (token.text === 'i') return { type: 'value', value: complex(0, 1), start: token.start, end: token.end }
			return this.variable(token.text, token)
		}
		return this.primary()
	}

	/**
	 * The first digit of a mixed number's whole part (`2` of `2½`, as a one-token argument takes it), leaving the
	 * rest in its place: the other digits with the fraction, or the fraction alone.
	 */
	private firstDigitOf(token: Extract<LatexToken, { kind: 'fraction' }>, whole: FractionPart): Node {
		const { num, den, end } = token.fraction
		const digits = this.source.slice(whole.start, whole.end)
		const rest: WrittenFraction =
			digits.length > 1
				? { whole: { value: Number(digits.slice(1)), start: whole.start + 1, end: whole.end }, num, den, start: whole.start + 1, end }
				: { num, den, start: num.start, end }
		this.tokens[this.at] = { ...token, fraction: rest, start: rest.start }
		return { type: 'number', value: Number(digits[0]), start: whole.start, end: whole.start + 1 }
	}

	/** A subscript making part of a name (`x_1`, `v_{max}`, `v_{\text{max}}`), or null when none follows. */
	private subscript(): string | null {
		if (!this.isSymbol(this.peek(), '_')) return null
		this.at++
		const token = this.peek()
		if (!token) throw new LatexError('A _ needs a subscript after it')
		if (token.kind === 'letter' || token.kind === 'number') {
			this.at++
			if (token.kind === 'number' && token.text.length > 1) {
				this.tokens.splice(this.at, 0, { ...token, text: token.text.slice(1), start: token.start + 1 })
				return token.text[0]
			}
			return token.text
		}
		const { text, next } = this.groupText(this.at)
		const name = /^\s*(?:\\(?:text|mathrm|mathit)\s*\{\s*([\p{L}\p{N}]+)\s*\}|([\p{L}\p{N}]+))\s*$/u.exec(text)
		if (!name) throw new LatexError(`The subscript ${text} isn't part of a name: a variable's subscript is letters and digits`)
		this.at = next
		return name[1] ?? name[2]
	}

	/** The note's variable `name`, or an error for a name no variable can have. */
	private variable(name: string, token: LatexToken): Node {
		if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) throw new LatexError(`${name} isn't a variable name`)
		return { type: 'variable', name, start: token.start, end: this.lastEnd() }
	}

	/** The adjacent Latin letters from `token` on (no space between), as one word, and the token after them. */
	private letterRun(token: LatexToken): { text: string; next: number } {
		let text = ''
		let index = this.at - 1
		// A run longer than every function name is none, however long it goes on: reading on would make a
		// long run of letters quadratic, as each of its letters asks again.
		for (let end = token.start; index < this.tokens.length && text.length <= longestFunctionName; index++) {
			const t = this.tokens[index]
			if (t.kind !== 'letter' || !/^[a-z]$/.test(t.text) || t.start !== end) break
			text += t.text
			end = t.end
		}
		return { text, next: index }
	}

	/**
	 * A function's name written in capitals at token `index`, as note maths writes it (`EXACTLY(…)`): a whole run of
	 * two or more adjacent capital letters, nothing adjacent before it or after it but its bracket, `(` or
	 * `\left(`, that is a function note maths has. Null for anything else, which stays letters: `AB(x)` is A·B·x.
	 * @returns the name and the token after it, its bracket
	 */
	private capitalsCallAt(index: number): { name: string; next: number } | null {
		const first = this.tokens[index]
		if (first?.kind !== 'letter' || !/^[A-Z]$/.test(first.text)) return null
		const before = this.tokens[index - 1]
		if (before?.kind === 'letter' && before.end === first.start) return null
		let name = ''
		let next = index
		// Capped, as `letterRun` is: a run longer than any name is none, and reading on would be quadratic.
		for (let end = first.start; next < this.tokens.length && name.length <= longestCapitalsName; next++) {
			const t = this.tokens[next]
			if (t.kind !== 'letter' || t.start !== end) break
			if (!/^[A-Z]$/.test(t.text)) return null
			name += t.text
			end = t.end
		}
		const after = this.tokens[next]
		if (name.length < 2 || name.length > longestCapitalsName || (after?.kind === 'letter' && after.start === this.tokens[next - 1].end)) return null
		return isFunction(name) && this.bracketAhead(next) ? { name, next } : null
	}

	/**
	 * A function's name written as italic letters not all capitals, before its bracket (`solve(…)`, `Round(…)`):
	 * maths letters, each a variable (Math Q3), so it is refused with how to write the function. A whole run of two or
	 * more adjacent letters; null for anything else (`ab(x)` is a·b·x, `x(2)` x times 2).
	 * @returns the name as written
	 */
	private functionSpelledAt(index: number): string | null {
		const first = this.tokens[index]
		if (first?.kind !== 'letter' || !/^[A-Za-z]$/.test(first.text)) return null
		const before = this.tokens[index - 1]
		if (before?.kind === 'letter' && before.end === first.start) return null
		let name = ''
		let next = index
		for (let end = first.start; next < this.tokens.length && name.length <= longestCapitalsName; next++) {
			const t = this.tokens[next]
			if (t.kind !== 'letter' || t.start !== end || !/^[A-Za-z]$/.test(t.text)) break
			name += t.text
			end = t.end
		}
		const after = this.tokens[next]
		if (name.length < 2 || capitalsName.test(name) || (after?.kind === 'letter' && after.start === this.tokens[next - 1].end)) return null
		return isFunction(name.toUpperCase()) && this.bracketAhead(next) ? name : null
	}

	/** Whether a function's bracket opens at token `index`: `(`, or `\left(`. */
	private bracketAhead(index: number): boolean {
		const token = this.tokens[index]
		return this.isSymbol(token, '(') || (this.isCommand(token, 'left') && this.isSymbol(this.tokens[index + 1], '('))
	}

	/**
	 * A unit after a factor, `\mathrm{km}` or `\text{km}` (with its power, `\mathrm{m}^2`), units joined by `/`
	 * (`\mathrm{km}/\mathrm{h}`), or a fraction of units (`\frac{\mathrm{km}}{\mathrm{h}}`), and the token after
	 * it; null when no unit follows.
	 */
	private unitAhead(): UnitAhead | null {
		const fraction = this.unitFractionAt(this.at)
		if (fraction) return fraction
		const first = this.unitGroupAt(this.at)
		if (!first) return null
		// `\mathrm{km}/\mathrm{h}` and `\mathrm{J}/\mathrm{kg}/\mathrm{K}`, as the maths editor writes a unit with a
		// `/`: one unit, so the quantity is 100 km/h, never 100 km divided by an hour with no number before it.
		let unit = first
		while (!unit.rest && this.isSymbol(this.tokens[unit.next], '/')) {
			const below = this.unitGroupAt(unit.next + 1)
			if (!below || !readsAsUnit(`${unit.text}/${below.text}`)) break
			unit = { ...below, text: `${unit.text}/${below.text}` }
		}
		return unit
	}

	/**
	 * `\frac{\mathrm{km}}{\mathrm{h}}` at token `index`: a unit written as a fraction of two units, each upright
	 * (with its power, `\mathrm{s}^2`), as hand-written LaTeX puts km/h. Null for any other fraction.
	 */
	private unitFractionAt(index: number): UnitAhead | null {
		const token = this.tokens[index]
		if (token?.kind !== 'command' || !fractionCommands.has(token.name) || !this.isSymbol(this.tokens[index + 1], '{')) return null
		const top = this.groupText(index + 1)
		if (!this.isSymbol(this.tokens[top.next], '{')) return null
		const bottom = this.groupText(top.next)
		const above = uprightUnit(top.text)
		const below = uprightUnit(bottom.text)
		if (above === null || below === null || !readsAsUnit(`${above}/${below}`)) return null
		return { text: `${above}/${below}`, next: bottom.next }
	}

	/**
	 * One upright unit at token `index`, `\mathrm{km}` or `\text{km}`, with its power (`\mathrm{m}^2`), and the
	 * token after it; null when there is none. `e`, `i` and `d` are the constants and the differential, never units.
	 */
	private unitGroupAt(index: number): UnitAhead | null {
		const token = this.tokens[index]
		if (!token || token.kind !== 'command' || !textCommands.has(token.name) || token.name === 'operatorname') return null
		if (!this.isSymbol(this.tokens[index + 1], '{')) return null
		const { text, next } = this.groupText(index + 1)
		const unit = text.trim()
		if (['e', 'i', 'd'].includes(unit) || !readsAsUnit(unit)) return null
		// `\mathrm{m}^2` and `\mathrm{m}^{-1}`: the power is the unit's.
		if (!this.isSymbol(this.tokens[next], '^')) return { text: unit, next }
		const exponent = this.tokens[next + 1]
		if (this.isSymbol(exponent, '{')) {
			const group = this.groupText(next + 1)
			const power = /^\s*(-?\d+)\s*$/.exec(group.text)
			return power ? { text: `${unit}^${power[1]}`, next: group.next } : { text: unit, next }
		}
		if (exponent?.kind !== 'number' || !/^\d/.test(exponent.text)) return { text: unit, next }
		// One digit, as LaTeX takes it: `\mathrm{m}^23` is m² and then 3, as it is typeset.
		const digit = exponent.text[0]
		const rest = exponent.text.length > 1 ? { ...exponent, text: exponent.text.slice(1), start: exponent.start + 1 } : null
		return { text: `${unit}^${digit}`, next: rest ? next + 1 : next + 2, rest }
	}

	/** Takes a unit `unitAhead` found, leaving what is left of a number its power took a digit from. */
	private takeUnit(unit: UnitAhead) {
		if (unit.rest) this.tokens[unit.next] = unit.rest
		this.at = unit.next
	}

	/**
	 * Whether a conversion comes next: `\to`, `\rightarrow`, or `\text{in}`/`\text{to}` (`\mathrm`,
	 * `\operatorname` too) with a unit after it. Without one, `\mathrm{in}` is the inch; and one whose unit
	 * is itself the keyword of a conversion is the inch too: `2\,\mathrm{in}\text{ in }\mathrm{cm}`.
	 */
	private conversionAhead(): boolean {
		return this.isCommand(this.peek(), 'to', 'rightarrow') || this.conversionWordAt(this.at)
	}

	/** Whether the tokens at `index` are a conversion's word (`\text{in}`) with a unit after it that isn't another one. */
	private conversionWordAt(index: number): boolean {
		const token = this.tokens[index]
		if (!token || token.kind !== 'command' || !textCommands.has(token.name) || !this.isSymbol(this.tokens[index + 1], '{')) return false
		const { text, next } = this.groupText(index + 1)
		if (!['in', 'to'].includes(text.trim())) return false
		const saved = this.at
		this.at = next
		const unit = this.unitAhead()
		this.at = saved
		return unit !== null && !this.conversionWordAt(next)
	}

	/** After `^`: `\circ` or `{\circ}`, degrees (`30^\circ`); taken when there. */
	private degreesAhead(): boolean {
		if (this.isCommand(this.peek(), 'circ')) {
			this.at++
			return true
		}
		if (this.isSymbol(this.peek(), '{') && this.isCommand(this.tokens[this.at + 1], 'circ') && this.isSymbol(this.tokens[this.at + 2], '}')) {
			this.at += 3
			return true
		}
		return false
	}

	/**
	 * Whether `\frac` (just read) writes a derivative: `\frac{d}{dx}`, `\frac{dy}{dx}`, `\frac{d^2y}{dx^2}`,
	 * `\frac{\partial f}{\partial x}`, `\frac{d(x^2)}{dx}`. Its denominator must be a differential of a letter,
	 * so `\frac{d}{2}` is $d halved.
	 */
	private writesDerivative(): boolean {
		if (!this.isSymbol(this.peek(), '{')) return false
		const numerator = this.groupText(this.at)
		if (!this.isSymbol(this.tokens[numerator.next], '{')) return false
		const denominator = this.groupText(numerator.next).text
		const differential = String.raw`\s*(?:d|\\mathrm\s*\{\s*d\s*\}|\\partial|∂)`
		// `\mathrm{dx}`: the differential with its variable in one group, as MathLive writes a filled-in template.
		const upright = String.raw`\s*\\mathrm\s*\{\s*d\s*(?:[a-zA-Z]|\\[a-zA-Z]+)\s*\}`
		// Below: a differential and its variable, `dx`, `\mathrm{d}{x}` (the template's box) or `\mathrm{dx}`.
		// Above: the differential alone (the expression follows the fraction), before one letter or command
		// (dy, \partial f), or before one bracketed expression (d(x^2)). Anything else is an ordinary fraction:
		// `\frac{d+1}{dx}` and `\frac{d_1}{dx}` divide.
		const top = new RegExp(String.raw`^${differential}\s*(?:\^\s*(?:\d|\{\s*\d+\s*\}))?\s*(?:[a-zA-Z]|\\[a-zA-Z]+|\(.*\)|\\left\s*\(.*\\right\s*\)|\|.*\|)?\s*$`)
		// (`\frac{d}{d\$x}` too: the variable binds the same written as `\$x`.)
		const bottom = new RegExp(String.raw`^(?:${differential}\s*\{?\s*(?:[a-zA-Z]|\\[a-zA-Z]+|\\\$(?!\d))|${upright})`)
		return top.test(numerator.text) && bottom.test(denominator)
	}

	/** Whether a token starts a factor, so that written straight after another factor it multiplies it. */
	private startsFactor(token: LatexToken): boolean {
		// Inside an integrand, `dx` ends it.
		if (this.integrands > 0 && this.differentialAhead()) return false
		switch (token.kind) {
			case 'number':
			case 'fraction':
			case 'date':
			case 'letter':
			case 'variable':
			case 'reference':
				return true
			case 'symbol':
				return ['(', '[', '{', pi, infinity, ...rootSymbols.keys(), ...calculusSymbols.keys()].includes(token.text) || (token.text === '|' && this.bars === 0)
			case 'command': {
				const { name } = token
				if (name === 'vert') return this.bars === 0
				return (
					functionCommands.has(name) ||
					fractionCommands.has(name) ||
					binomialCommands.has(name) ||
					greek.has(name) ||
					textCommands.has(name) ||
					fontCommands.has(name) ||
					calculusCommands.has(name) ||
					notCalculated.has(name) ||
					['sqrt', 'pi', 'infty', 'mathit', 'left', 'lvert', 'lfloor', 'lceil', 'begin'].includes(name)
				)
			}
		}
	}

	/**
	 * Whether the token just read is a number (or a set fraction, `½`) that isn't a superscript or subscript, so a
	 * number straight after it would be typeset as one number (`2 3` shows as 23) and can't be read as a product.
	 */
	private followsNumber(): boolean {
		const before = this.tokens[this.at - 2]
		const kind = this.tokens[this.at - 1]?.kind
		return (kind === 'number' || kind === 'fraction') && !this.isSymbol(before, '^') && !this.isSymbol(before, '_')
	}

	/** Whether the next token starts a function, which ends the factors a function without brackets takes. */
	private startsFunction(): boolean {
		const token = this.peek()
		if (token?.kind === 'command') return functionCommands.has(token.name) || token.name === 'operatorname'
		if (token?.kind !== 'letter') return false
		if (this.capitalsCallAt(this.at)) return true
		this.at++
		const run = this.letterRun(token).text
		this.at--
		return plainFunctionNames.has(run)
	}

	/*
		──────────────────────────────
		   Token helpers
		──────────────────────────────
	*/

	/**
	 * The source between the `{` at token `open` and its matching `}`, and the token after the `}`.
	 * @throws LatexError when there is no `{` there, or it is never closed
	 */
	private groupText(open: number): { text: string; next: number } {
		const first = this.tokens[open]
		if (!this.isSymbol(first, '{')) throw new LatexError(`Expected a {…} group${first ? ` before ${this.describe(first)}` : ' at the end'}`)
		let depth = 0
		for (let i = open; i < this.tokens.length; i++) {
			if (this.isSymbol(this.tokens[i], '{')) depth++
			else if (this.isSymbol(this.tokens[i], '}') && --depth === 0) return { text: this.source.slice(first.end, this.tokens[i].start), next: i + 1 }
		}
		throw new LatexError('A { is never closed')
	}

	private peek(): LatexToken | undefined {
		return this.tokens[this.at]
	}

	private next(): LatexToken {
		const token = this.tokens[this.at++]
		if (!token) throw new LatexError('Something is missing at the end')
		return token
	}

	/** Where the last token read ends. */
	private lastEnd(): number {
		return this.tokens[this.at - 1]?.end ?? 0
	}

	/** A token as written, for errors and for tables keyed by spelling (`\cdot`, `·`, `+`). */
	private spelling(token: LatexToken): string {
		return this.source.slice(token.start, token.end)
	}

	private describe(token: LatexToken): string {
		return this.spelling(token)
	}

	private isSymbol(token: LatexToken | undefined, text: string): boolean {
		return token?.kind === 'symbol' && token.text === text
	}

	private isCommand(token: LatexToken | undefined, ...names: string[]): boolean {
		return token?.kind === 'command' && names.includes(token.name)
	}

	/** The next token, which must be the symbol `text`. */
	private expectSymbol(text: string): LatexToken {
		const token = this.peek()
		if (!this.isSymbol(token, text)) throw new LatexError(token ? `Expected ${text} before ${this.describe(token)}` : `A ${text} is missing at the end`)
		this.at++
		return token!
	}

	/** The next token, which must be the command `\name`. */
	private expectCommand(name: string): LatexToken {
		const token = this.peek()
		if (!this.isCommand(token, name)) throw new LatexError(token ? `Expected \\${name} before ${this.describe(token)}` : `A \\${name} is missing at the end`)
		this.at++
		return token!
	}
}

/*
	──────────────────────────────
	   Pieces of tree
	──────────────────────────────
*/

/** A constant as the call that gives it (`PI()`, `EXP(1)`), as note maths writes it, so symbolic maths keeps it exact. */
function constant(name: 'PI' | 'EXP', token: LatexToken): Node {
	const span = { start: token.start, end: token.end }
	return { type: 'call', name, args: name === 'EXP' ? [{ type: 'number', value: 1, ...span }] : [], ...span }
}

/** Whether a node is `-1` as written. */
function isMinusOne(node: Node): boolean {
	return node.type === 'unary' && node.op === '-' && node.operand.type === 'number' && node.operand.value === 1
}

/**
 * `node` with each variable `from` renamed `to`, written `x` or `\$x` alike (the bound variable is the calculus'
 * own either way). Returns the same node where nothing changes.
 */
function renamed(node: Node, from: string, to: string): Node {
	if (node.type === 'variable') return node.name === from ? { ...node, name: to } : node
	const swap = (child: Node) => renamed(child, from, to)
	switch (node.type) {
		case 'call':
			return { ...node, args: node.args.map(swap) }
		case 'array':
			return { ...node, rows: node.rows.map((row) => row.map(swap)) }
		case 'unary':
		case 'percent':
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			return { ...node, operand: swap(node.operand) }
		case 'binary':
		case 'range':
		case 'equation':
			return { ...node, left: swap(node.left), right: swap(node.right) }
		default:
			return node
	}
}

/** `operand` times both signs, `{1, -1}` (or `{-1, 1}` for `\mp`): note maths' `±` (`notation.ts`). */
function bothSigns(operand: Node, first: 1 | -1, token: LatexToken): Node {
	const at = { start: token.start, end: token.end }
	const signs: Node = {
		type: 'array',
		rows: [
			[
				{ type: 'number', value: first, ...at },
				{ type: 'number', value: -first, ...at }
			]
		],
		...at
	}
	return { type: 'binary', op: '*', left: operand, right: signs, start: operand.start, end: operand.end }
}

/**
 * The unit a fraction's numerator or denominator writes upright, `\mathrm{km}`, or `\text{s}^2` as `s^2`; null for
 * anything else.
 */
function uprightUnit(latex: string): string | null {
	const unit = /^\s*\\(?:mathrm|text|textrm|textup|mathup)\s*\{\s*([^{}]+?)\s*\}\s*(?:\^\s*(?:\{\s*(-?\d+)\s*\}|(\d)))?\s*$/.exec(latex)
	if (!unit || ['e', 'i', 'd'].includes(unit[1])) return null
	const power = unit[2] ?? unit[3]
	return power === undefined ? unit[1] : `${unit[1]}^${power}`
}

/** Whether text reads as a unit (`km`, `km/h`, `m^2`). */
function readsAsUnit(text: string): boolean {
	const unit = parseUnit(text)
	return unit !== null && !isUnitProblem(unit) && text !== ''
}

/**
 * `150 + 20\%` at the very end is 180, as note maths reads `150 + 20%` (`percentages.ts`, rule 4): the
 * percentage of what comes before it, added or taken away. Only where its `\%` is the formula's last token, so not
 * in brackets (`(150 + 20\%)` and `150 + (20\%)` are 150.2). As in a calculation, the sum may be the right side of a
 * comparison or `&` (`170 < 150 + 20\%`), or the whole of EXACTLY's argument. Anywhere else `20\%` is 0.2.
 * @param tokens - the formula's tokens
 */
function trailingPercentage(node: Node, tokens: readonly LatexToken[]): Node {
	const percentEnds = new Set(tokens.filter((token) => token.kind === 'command' && token.name === '%').map((token) => token.end))
	return withTrailingPercentage(node, node.end, percentEnds)
}

/** The comparisons and `&`, which a trailing percentage ends the right side of (`170 < 150 + 20\%`). */
const looserThanAdding = new Set(['=', '<>', '<', '>', '<=', '>=', '&'])

/**
 * `trailingPercentage` on a tree whose percentage must end at `end`, a `\%` token's end: the formula's end, or
 * inside an EXACTLY that is the whole formula, its argument's.
 * @param percentEnds - where each `\%` of the formula ends
 */
function withTrailingPercentage(node: Node, end: number, percentEnds: ReadonlySet<number>): Node {
	if (node.type === 'call' && node.name === 'EXACTLY' && node.args.length === 1 && node.end === end) {
		const [arg] = node.args
		const read = withTrailingPercentage(arg, arg.end, percentEnds)
		return read === arg ? node : { ...node, args: [read] }
	}
	if (!percentEnds.has(end)) return node
	if (node.type === 'binary' && looserThanAdding.has(node.op) && node.right.end === end) {
		const right = withTrailingPercentage(node.right, end, percentEnds)
		return right === node.right ? node : { ...node, right }
	}
	if (node.type !== 'binary' || (node.op !== '+' && node.op !== '-')) return node
	const { right } = node
	if (right.type !== 'postfix' || right.op !== '%') return node
	const operand = right.operand
	if (operand.type !== 'number' && operand.type !== 'variable' && operand.type !== 'external') return node
	const base: Node = { type: 'postfix', op: 'of', operand: node.left, start: node.left.start, end: node.left.end }
	const factor: Node = { type: 'postfix', op: `${node.op}%`, operand, start: right.start, end: right.end }
	return { type: 'binary', op: '*', left: base, right: factor, start: node.start, end: node.end }
}
