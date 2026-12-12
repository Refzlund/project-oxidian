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
	→ NOTE: sums, products, integrals, limits and derivatives bind a variable (`\sum_{k=1}`, `dx`) that never
	  takes the note's value. They need the calculus functions ([[Integrals]], [[Derivatives]], [[Limits,
	  series and sums]]), which aren't there yet, so each says so as its answer's error for now.
	→ GOTCHA: `sin` written without `\` is the sine only as a whole run of letters (`sin(x)`, `sin x`),
	  never inside a longer one: `cost` stays c·o·s·t, not cos t.
*/

import { greekLetters } from '../../math/notation-symbols'
import { isUnitProblem, parseUnit } from '../../math/units/unit'
import { complex } from '../../math/value'
import type { BinaryOperator, Node } from '../../sheets/engine/parse'
import { braceTarget } from '../brace'
import { isFunction } from '../spreadsheet-functions'
import { LatexError, latexTokens, type LatexToken } from './tokens'

/** A LaTeX formula read as note maths, or why it can't be. */
export type LatexReading = { node: Node } | { error: string }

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
/** Text commands: holding a unit after a number, `e` or `i`, or else words, which aren't maths. */
const textCommands = new Set(['mathrm', 'text', 'textrm', 'textup', 'mathup', 'operatorname'])
/** Font commands that change how a letter looks, not what it is: `\mathbf{v}` is v. */
const fontCommands = new Set(['mathbf', 'boldsymbol', 'bm', 'mathbfit', 'mathsf', 'mathtt'])
/** Matrix environments; `vmatrix` is the determinant. */
const matrixEnvironments = new Set(['matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'smallmatrix'])

/** Commands that bind a variable and wait on the calculus functions (see the NOTE above), by what to say. */
const waitsOnCalculus = new Map<string, string>([
	['sum', 'A sum isn\'t calculated yet: it comes with "Limits, series and sums"'],
	['prod', 'A product isn\'t calculated yet: it comes with "Limits, series and sums"'],
	['lim', 'A limit isn\'t calculated yet: it comes with "Limits, series and sums"'],
	['int', 'An integral isn\'t calculated yet: it comes with "Integrals"'],
	['iint', 'An integral isn\'t calculated yet: it comes with "Integrals"'],
	['iiint', 'An integral isn\'t calculated yet: it comes with "Integrals"'],
	['oint', 'An integral isn\'t calculated yet: it comes with "Integrals"'],
	['partial', 'A derivative isn\'t calculated yet: it comes with "Derivatives"'],
	['nabla', 'A derivative isn\'t calculated yet: it comes with "Derivatives"']
])
const derivativeError = 'A derivative isn\'t calculated yet: it comes with "Derivatives"'
const integralSymbols = new Map([
	['∫', 'int'],
	['∑', 'sum'],
	['∏', 'prod'],
	['∂', 'partial']
])

/**
 * Reads the LaTeX of a maths region (without its `$` delimiters) as note maths.
 * @example readLatex('\\frac{1}{2} + \\frac{1}{3}') // { node: 1/2 + 1/3 as a tree }
 * @example readLatex('\\int_0^1 x^2 \\, dx') // { error: "An integral isn't calculated yet: …" }
 */
export function readLatex(source: string): LatexReading {
	try {
		const tokens = latexTokens(source)
		if (tokens.length === 0) return { error: 'The formula is empty' }
		return { node: new LatexReader(source, tokens).formula() }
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

	constructor(
		private readonly source: string,
		private readonly tokens: LatexToken[]
	) {}

	/** The whole formula; anything left over is an error. */
	formula(): Node {
		const node = this.conversion()
		const left = this.peek()
		if (left) throw new LatexError(`Can't read ${this.describe(left)} here`)
		return trailingPercentage(node)
	}

	/*
		──────────────────────────────
		   Precedence levels
		──────────────────────────────
	*/

	/** `5\,\mathrm{km} \to \mathrm{mi}` and `… \text{ in } \mathrm{mi}`: the loosest, as `to` is in note maths. */
	private conversion(): Node {
		let node = this.relation()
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

	/** One comparison: `a \le b`. */
	private relation(): Node {
		const left = this.sum()
		const token = this.peek()
		if (token?.kind === 'symbol' && token.text === '=') throw new LatexError('The formula holds an = of its own: only the = after the maths asks for the answer')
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
		if (token.kind === 'number' && this.followsNumber()) throw new LatexError(`Two numbers in a row: ${this.describe(this.tokens[this.at - 1])} and ${this.describe(token)}`)
		return this.withUnits(this.power())
	}

	/** A factor with the unit written after it, if any: `5\,\mathrm{km}`, `30°` (not a conversion's unit). */
	private withUnits(node: Node): Node {
		if (this.conversionAhead()) return node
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
		let node = this.primary()
		for (;;) {
			const token = this.peek()
			if (token?.kind === 'symbol' && token.text === '^') {
				this.at++
				if (this.degreesAhead()) {
					node = { type: 'unit', operand: node, unit: '°', start: node.start, end: this.lastEnd() }
					continue
				}
				// `e^{x}` stays EXP(1)^x, as note maths reads `e^x`: EXP takes no complex number, and `e^{i\pi}` is -1.
				const exponent = this.argument()
				node = { type: 'binary', op: '^', left: node, right: exponent, start: node.start, end: exponent.end }
			} else if (token?.kind === 'symbol' && token.text === '!') {
				this.at++
				node = { type: 'postfix', op: '!', operand: node, start: node.start, end: token.end }
			} else if (this.isCommand(token, '%')) {
				this.at++
				node = { type: 'postfix', op: '%', operand: node, start: node.start, end: token!.end }
			} else if (token?.kind === 'symbol' && (token.text === "'" || token.text === '′')) {
				throw new LatexError(derivativeError)
			} else {
				return node
			}
		}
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
			case 'variable':
				return { type: 'variable', name: token.name, start: token.start, end: token.end }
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
		const run = this.letterRun(token)
		if (plainFunctionNames.has(run.text)) {
			this.at = run.next
			return this.functionCall(functionCommands.get(run.text)!, token)
		}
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
		const calculus = integralSymbols.get(token.text)
		if (calculus) throw new LatexError(waitsOnCalculus.get(calculus)!)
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
		const calculus = waitsOnCalculus.get(name)
		if (calculus) throw new LatexError(calculus)
		if (name === '$') throw new LatexError('\\$ needs a variable name after it, as in \\$budget')
		if (name === '%') throw new LatexError('A percentage needs a number before it, as in 20\\%')
		throw new LatexError(`\\${name} isn't calculated`)
	}

	/** `\frac{a}{b}` (and `\frac12`); `\frac{d}{dx}` is a derivative. */
	private fraction(token: LatexToken): Node {
		if (this.writesDerivative()) throw new LatexError(derivativeError)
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

		const args = this.functionArguments()
		if (base) args.push(base)
		const call: Node = { type: 'call', name, args, start: token.start, end: this.lastEnd() }
		return power ? { type: 'binary', op: '^', left: call, right: power, start: call.start, end: call.end } : call
	}

	/** A function's arguments: a bracketed list, or the factors that follow it. */
	private functionArguments(): Node[] {
		const open = this.peek()
		if (this.isSymbol(open, '(') || (this.isCommand(open, 'left') && this.isSymbol(this.tokens[this.at + 1], '('))) {
			const sized = this.isCommand(open, 'left')
			this.at += sized ? 2 : 1
			const args: Node[] = []
			// `\operatorname{NOW}()`: a function of nothing.
			const empty = sized ? this.isCommand(this.peek(), 'right') : this.isSymbol(this.peek(), ')')
			if (!empty) args.push(this.conversion())
			while (!empty && this.isSymbol(this.peek(), ',')) {
				this.at++
				args.push(this.conversion())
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
		if (content === 'e') return constant('EXP', token)
		if (content === 'i') return { type: 'value', value: complex(0, 1), start: token.start, end: this.lastEnd() }
		if (content === 'd') throw new LatexError(derivativeError)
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
	 * A unit after a factor, `\mathrm{km}` or `\text{km}` (with its power, `\mathrm{m}^2`), and the token
	 * after it; null when no unit follows. `e`, `i` and `d` are the constants and the differential, never units.
	 */
	private unitAhead(): UnitAhead | null {
		const token = this.peek()
		if (!token || token.kind !== 'command' || !textCommands.has(token.name) || token.name === 'operatorname') return null
		if (!this.isSymbol(this.tokens[this.at + 1], '{')) return null
		const { text, next } = this.groupText(this.at + 1)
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
	 * Whether a conversion comes next: `\to`, `\rightarrow`, or `\text{in}`/`\text{to}` with a unit after
	 * it (without one, `\text{in}` is the inch).
	 */
	private conversionAhead(): boolean {
		const token = this.peek()
		if (this.isCommand(token, 'to', 'rightarrow')) return true
		if (!token || token.kind !== 'command' || !textCommands.has(token.name) || !this.isSymbol(this.tokens[this.at + 1], '{')) return false
		const { text, next } = this.groupText(this.at + 1)
		if (!['in', 'to'].includes(text.trim())) return false
		const saved = this.at
		this.at = next
		const unit = this.unitAhead()
		this.at = saved
		return unit !== null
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
	 * `\frac{\partial f}{\partial x}`. Its denominator must be a differential of a letter, so `\frac{d}{2}` is
	 * $d halved.
	 */
	private writesDerivative(): boolean {
		if (!this.isSymbol(this.peek(), '{')) return false
		const numerator = this.groupText(this.at)
		if (!this.isSymbol(this.tokens[numerator.next], '{')) return false
		const denominator = this.groupText(numerator.next).text
		const differential = String.raw`\s*(?:d|\\mathrm\s*\{\s*d\s*\}|\\partial)`
		const top = new RegExp(String.raw`^${differential}\s*(?:\^\s*(?:\d|\{\s*\d+\s*\}))?\s*(?:[a-zA-Z]|\\[a-zA-Z]+)?\s*$`)
		const bottom = new RegExp(String.raw`^${differential}\s*(?:[a-zA-Z]|\\[a-zA-Z]+)`)
		return top.test(numerator.text) && bottom.test(denominator)
	}

	/** Whether a token starts a factor, so that written straight after another factor it multiplies it. */
	private startsFactor(token: LatexToken): boolean {
		switch (token.kind) {
			case 'number':
			case 'letter':
			case 'variable':
			case 'reference':
				return true
			case 'symbol':
				return ['(', '[', '{', pi, infinity, ...rootSymbols.keys(), ...integralSymbols.keys()].includes(token.text) || (token.text === '|' && this.bars === 0)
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
					waitsOnCalculus.has(name) ||
					['sqrt', 'pi', 'infty', 'mathit', 'left', 'lvert', 'lfloor', 'lceil', 'begin'].includes(name)
				)
			}
		}
	}

	/**
	 * Whether the token just read is a number that isn't a superscript or subscript, so a number straight
	 * after it would be typeset as one number (`2 3` shows as 23) and can't be read as a product.
	 */
	private followsNumber(): boolean {
		const before = this.tokens[this.at - 2]
		return this.tokens[this.at - 1]?.kind === 'number' && !this.isSymbol(before, '^') && !this.isSymbol(before, '_')
	}

	/** Whether the next token starts a function, which ends the factors a function without brackets takes. */
	private startsFunction(): boolean {
		const token = this.peek()
		if (token?.kind === 'command') return functionCommands.has(token.name) || token.name === 'operatorname'
		if (token?.kind !== 'letter') return false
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

/** Whether text reads as a unit (`km`, `km/h`, `m^2`). */
function readsAsUnit(text: string): boolean {
	const unit = parseUnit(text)
	return unit !== null && !isUnitProblem(unit) && text !== ''
}

/**
 * `150 + 20\%` at the very end is 180, as note maths reads `150 + 20%` (`percentages.ts`, Math Q11): the
 * percentage of what comes before it, added or taken away. Anywhere else `20\%` is 0.2.
 */
function trailingPercentage(node: Node): Node {
	if (node.type !== 'binary' || (node.op !== '+' && node.op !== '-')) return node
	const { right } = node
	if (right.type !== 'postfix' || right.op !== '%') return node
	const operand = right.operand
	if (operand.type !== 'number' && operand.type !== 'variable' && operand.type !== 'external') return node
	const base: Node = { type: 'postfix', op: 'of', operand: node.left, start: node.left.start, end: node.left.end }
	const factor: Node = { type: 'postfix', op: `${node.op}%`, operand, start: right.start, end: right.end }
	return { type: 'binary', op: '*', left: base, right: factor, start: node.start, end: node.end }
}
