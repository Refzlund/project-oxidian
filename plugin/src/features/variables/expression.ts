import { isArithmeticOperator, operate } from '../math/arithmetic'
import { chartNumber, plainForm } from '../math/coerce'
import { eitherRich, isRich, type Scalar } from '../math/value'
import { noteNumber, noteText } from '../math/value-text'
import { isCellError } from '../sheets/model'
import { braceTarget, findBraces, isInlineCalculation, type BraceMatch, type BraceTarget, type InlineCalculation } from './brace'
import { variableNameSource, type ReferenceTarget } from './reference'
import { callFunction, isFunction } from './spreadsheet-functions'

/**
 * A value, or why there isn't one. `from` is the note a value was read from, and
 * `property` the property it came from, so it can be shown in context (e.g. as an image).
 */
export type Result = { value: unknown; from?: string; property?: string } | { error: string }

export interface Resolver {
	/** A variable of the note being evaluated, as of this point in the note. */
	variable(name: string): Result
	/** A `{{...}}` reference used inside an expression. */
	reference(target: ReferenceTarget): Result
	/**
	 * A `{{=…}}` formula or `{{$x = …}}` assignment used inside an expression, worked out at the
	 * expression's place. Without it (a resolver that has no place in a note), one is an error.
	 */
	calculation?(target: InlineCalculation): Result
}

export type Node =
	| { type: 'number'; value: number }
	| { type: 'string'; value: string }
	| { type: 'variable'; name: string }
	| { type: 'reference'; target: BraceTarget; raw: string }
	| { type: 'unary'; op: '-' | '+'; operand: Node }
	| { type: 'binary'; op: string; left: Node; right: Node }
	/** A spreadsheet function: `ROUND($total, 2)`. `name` is upper case. */
	| { type: 'call'; name: string; args: Node[] }

/** Values that parse as maths but are meant as text: dates (2026-12-08, 08/12/2026) and numbers with leading zeros (01234). */
const looksLikeText = [/^\d{4}-\d{1,2}-\d{1,2}$/, /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/, /^0\d+$/]

type Token =
	| { type: 'number'; value: number }
	| { type: 'string'; value: string }
	| { type: 'variable'; name: string }
	| { type: 'reference'; raw: string }
	/** A function name with its opening `(`. */
	| { type: 'function'; name: string }
	| { type: 'op'; value: string }

const tokenPattern = new RegExp(
	[
		'\\s*(?:',
		'(\\d+(?:\\.\\d+)?|\\.\\d+)', // 1 number
		`|\\\\?\\$(${variableNameSource})`, // 2 variable
		// `{{…}}` is found before this pattern runs (see `tokenize`), as it can hold nested `{{…}}`.
		`|"((?:[^"\\\\]|\\\\.)*)"|'((?:[^'\\\\]|\\\\.)*)'`, // 3, 4 string
		// A word directly followed by `(` is a function; `;` separates arguments like `,`.
		'|([\\p{L}_][\\p{L}\\p{N}_]*)\\(', // 5 function
		'|([-+*/%^(),;])', // 6 operator
		')'
	].join(''),
	'uy'
)

const leadingSpace = /\s*/y

function tokenize(text: string): Token[] | null {
	const tokens: Token[] = []
	tokenPattern.lastIndex = 0
	// The text's `{{…}}` by where they start, found once: looking for each one's end from where it starts
	// made a line full of them quadratic.
	let braces: Map<number, BraceMatch> | null = null
	while (tokenPattern.lastIndex < text.length) {
		const start = tokenPattern.lastIndex
		leadingSpace.lastIndex = start
		leadingSpace.exec(text)
		const at = leadingSpace.lastIndex
		if (text.startsWith('{{', at)) braces ??= new Map(findBraces(text).map((match) => [match.from, match]))
		const brace = braces?.get(at)
		if (brace) {
			tokens.push({ type: 'reference', raw: brace.raw })
			tokenPattern.lastIndex = brace.to
			continue
		}
		const m = tokenPattern.exec(text)
		if (!m || tokenPattern.lastIndex === start) {
			if (text.slice(start).trim() === '') break
			return null
		}
		if (m[1] !== undefined) tokens.push({ type: 'number', value: Number(m[1]) })
		else if (m[2] !== undefined) tokens.push({ type: 'variable', name: m[2] })
		else if (m[3] !== undefined) tokens.push({ type: 'string', value: m[3].replace(/\\(.)/g, '$1') })
		else if (m[4] !== undefined) tokens.push({ type: 'string', value: m[4].replace(/\\(.)/g, '$1') })
		else if (m[5] !== undefined) tokens.push({ type: 'function', name: m[5].toUpperCase() })
		else if (m[6] !== undefined) tokens.push({ type: 'op', value: m[6] === ';' ? ',' : m[6] })
		else if (text.slice(start).trim() === '') break
		else return null
	}
	return tokens
}

/**
 * Parses an assignment's right-hand side. Anything that isn't a valid expression
 * (e.g. `Arthur`, `Hello world`) is plain text.
 */
export function parseExpression(text: string): Node {
	return parseStrict(text) ?? { type: 'string', value: text.trim() }
}

/**
 * Parses text that must be maths: returns null for anything else (words, dates, `01234`).
 * Used to find calculations inside ordinary sentences.
 */
export function parseStrict(text: string): Node | null {
	if (looksLikeText.some((pattern) => pattern.test(text.trim()))) return null
	const tokenized = tokenize(text)
	if (!tokenized || tokenized.length === 0) return null
	const tokens: Token[] = tokenized

	let i = 0
	const peek = () => tokens[i]
	const isOp = (value: string) => peek()?.type === 'op' && (peek() as { value: string }).value === value

	function additive(): Node | null {
		let left = multiplicative()
		while (left && (isOp('+') || isOp('-'))) {
			const op = (tokens[i++] as { value: string }).value
			const right = multiplicative()
			if (!right) return null
			left = { type: 'binary', op, left, right }
		}
		return left
	}
	function multiplicative(): Node | null {
		let left = unary()
		while (left && (isOp('*') || isOp('/') || isOp('%'))) {
			const op = (tokens[i++] as { value: string }).value
			const right = unary()
			if (!right) return null
			left = { type: 'binary', op, left, right }
		}
		return left
	}
	// A sign binds looser than ^, so -2^2 is -(2^2) = -4, as in maths.
	function unary(): Node | null {
		if (isOp('-') || isOp('+')) {
			const op = (tokens[i++] as { value: '-' | '+' }).value
			const operand = unary()
			return operand ? { type: 'unary', op, operand } : null
		}
		return power()
	}
	function power(): Node | null {
		const base = primary()
		if (base && isOp('^')) {
			i++
			const exponent = unary()
			return exponent ? { type: 'binary', op: '^', left: base, right: exponent } : null
		}
		return base
	}
	function primary(): Node | null {
		const token = tokens[i++]
		if (!token) return null
		switch (token.type) {
			case 'number':
				return { type: 'number', value: token.value }
			case 'string':
				return { type: 'string', value: token.value }
			case 'variable':
				return { type: 'variable', name: token.name }
			case 'reference': {
				const target = braceTarget(token.raw)
				return target ? { type: 'reference', target, raw: token.raw } : null
			}
			case 'function':
				return call(token.name)
			case 'op':
				if (token.value !== '(') return null
				const inner = additive()
				if (!inner || !isOp(')')) return null
				i++
				return inner
		}
	}
	// The arguments after `NAME(`, up to and including the closing `)`.
	function call(name: string): Node | null {
		const args: Node[] = []
		if (isOp(')')) {
			i++
			return { type: 'call', name, args }
		}
		for (;;) {
			const arg = additive()
			if (!arg) return null
			args.push(arg)
			if (isOp(')')) {
				i++
				return { type: 'call', name, args }
			}
			if (!isOp(',')) return null
			i++
		}
	}

	const node = additive()
	return node && i === tokens.length ? node : null
}

/** Whether a node is a calculation (an operator, variable or reference), not just a lone number or text. */
export function isCalculation(node: Node): boolean {
	return node.type !== 'number' && node.type !== 'string'
}

/** Whether an expression calls a function that doesn't exist (`Smith(2020)`): in a sentence, that is prose. */
export function callsUnknownFunction(node: Node): boolean {
	switch (node.type) {
		case 'call':
			return !isFunction(node.name) || node.args.some(callsUnknownFunction)
		case 'unary':
			return callsUnknownFunction(node.operand)
		case 'binary':
			return callsUnknownFunction(node.left) || callsUnknownFunction(node.right)
		default:
			return false
	}
}

/** The variables an expression reads: `$x`, and `{{$x}}` / `{{ThisNote$x}}` references for which `isOwn` is true. */
export function variablesOf(node: Node, isOwn: (target: ReferenceTarget) => boolean, into = new Set<string>()): Set<string> {
	switch (node.type) {
		case 'variable':
			into.add(node.name)
			break
		case 'reference':
			if (node.target.kind === 'variable' && isOwn(node.target)) into.add(node.target.name)
			break
		case 'unary':
			variablesOf(node.operand, isOwn, into)
			break
		case 'binary':
			variablesOf(node.left, isOwn, into)
			variablesOf(node.right, isOwn, into)
			break
		case 'call':
			for (const arg of node.args) variablesOf(arg, isOwn, into)
			break
	}
	return into
}

/** An expression's value by note rules (`%` is the remainder, `+` joins text); functions run in the spreadsheet engine. */
export function evaluate(node: Node, resolver: Resolver): Result {
	switch (node.type) {
		case 'number':
		case 'string':
			return { value: node.value }
		case 'variable':
			return resolver.variable(node.name)
		case 'reference':
			return resolveBrace(node.target, resolver)
		case 'call':
			return callFunction(
				node.name,
				node.args.map((arg) => () => evaluate(arg, resolver))
			)
		case 'unary': {
			const operand = evaluate(node.operand, resolver)
			if ('error' in operand) return operand
			if (isRich(operand.value)) return node.op === '-' ? richResult(operate('*', -1, operand.value)) : operand
			const n = toNumber(operand.value)
			if (n === null) return { error: `Not a number: ${formatValue(operand.value)}` }
			return { value: node.op === '-' ? -n : n }
		}
		case 'binary': {
			const left = evaluate(node.left, resolver)
			if ('error' in left) return left
			const right = evaluate(node.right, resolver)
			if ('error' in right) return right
			if (eitherRich(left.value, right.value)) return richBinary(node.op, left.value, right.value)

			const a = toNumber(left.value)
			const b = toNumber(right.value)
			if (node.op === '+' && (a === null || b === null)) {
				return { value: formatValue(left.value) + formatValue(right.value) }
			}
			if (a === null) return { error: `Not a number: ${formatValue(left.value)}` }
			if (b === null) return { error: `Not a number: ${formatValue(right.value)}` }
			if ((node.op === '/' || node.op === '%') && b === 0) return { error: 'Division by zero' }
			const value = arithmetic(node.op, a, b)
			if (value === null) return { error: `Unknown operator ${node.op}` }
			return Number.isFinite(value) ? { value } : { error: 'Not a finite number' }
		}
	}
}

/*
	──────────────────────────────
	        Rich operands
	──────────────────────────────
	An operator with a rich value on either side (an exact fraction, a complex number…) is worked out by
	the value core (`math/arithmetic.ts`). The plain side is read by note rules first, so `+` still
	joins text: `"Total: " + $third` is `Total: 1/3`.
*/

/** A binary operator with at least one rich operand, by note rules. */
function richBinary(op: string, left: unknown, right: unknown): Result {
	const a = isRich(left) ? left : toNumber(left)
	const b = isRich(right) ? right : toNumber(right)
	if (op === '+' && (a === null || b === null)) return { value: formatValue(left) + formatValue(right) }
	if (a === null) return { error: `Not a number: ${formatValue(left)}` }
	if (b === null) return { error: `Not a number: ${formatValue(right)}` }
	if (!isArithmeticOperator(op)) return { error: `Unknown operator ${op}` }
	return richResult(operate(op, a, b))
}

/**
 * The value core's answer as a note result: a value, or an error with its reason. Division by zero keeps the
 * note's own wording, which `spreadsheet-functions.ts` turns back into `#DIV/0!`.
 */
function richResult(value: Scalar): Result {
	if (!isCellError(value)) return { value }
	if (value.error === '#DIV/0!') return { error: 'Division by zero' }
	return { error: value.message ?? value.error }
}

function arithmetic(op: string, a: number, b: number): number | null {
	switch (op) {
		case '+':
			return a + b
		case '-':
			return a - b
		case '*':
			return a * b
		case '/':
			return a / b
		case '%':
			return a % b
		case '^':
			return a ** b
	}
	return null
}

/**
 * Numbers, and text that is exactly a number, count as numbers. A rich value counts as the number it stands
 * for where one is read plainly (an exact value's float, a quantity's amount, a date's serial; `math/coerce.ts`).
 */
export function toNumber(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null
	if (typeof value === 'string' && /^\s*[-+]?(\d+(\.\d+)?|\.\d+)\s*$/.test(value)) return Number(value)
	if (isRich(value)) return chartNumber(value)
	return null
}

/**
 * How a value is shown in a note. Rounds away floating-point noise (0.1 + 0.2 → 0.3); a rich value is shown in
 * its note form (`1/3`, `5 + 1i`; `math/value-text.ts`).
 */
export function formatValue(value: unknown): string {
	if (value === null || value === undefined) return ''
	if (typeof value === 'number') return noteNumber(value)
	if (Array.isArray(value)) return value.map(formatValue).join(', ')
	if (isCellError(value)) return value.error
	if (isRich(value)) return noteText(value)
	if (typeof value === 'object') return JSON.stringify(value)
	return String(value)
}

/**
 * The value stored in frontmatter: numbers as numbers (rounded like `formatValue`), error cells as their
 * error text (`#DIV/0!`, as a property can't hold an error), lists item by item, a rich value as its plain
 * form (1/3 as 0.333333333333, `5 km` as 5; `math/coerce.ts` `plainForm`), everything else as is.
 */
export function storedValue(value: unknown): unknown {
	if (typeof value === 'number' && Number.isFinite(value)) return Number(value.toPrecision(12))
	if (isCellError(value)) return value.error
	if (Array.isArray(value)) return value.map(storedValue)
	if (isRich(value)) return storedValue(plainForm(value))
	return value
}

/** A `{{…}}`'s value through `resolver`: a reference's, or a calculation's where the resolver can work one out. */
export function resolveBrace(target: BraceTarget, resolver: Resolver): Result {
	if (!isInlineCalculation(target)) return resolver.reference(target)
	return resolver.calculation?.(target) ?? { error: 'A {{…}} calculation can only be worked out in a note' }
}
