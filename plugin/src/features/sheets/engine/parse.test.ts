import { describe, expect, test } from 'bun:test'
import { maxCols, maxRows } from '../address'
import { splitInput } from './input'
import { parseFormula, type Node } from './parse'
import { tokenize } from './tokens'
import { useTreeFunctions } from '../../math/symbolic/tree-functions-fixture'

useTreeFunctions()

/** A parse tree printed as nested prefix notation, for checking precedence. */
function shape(node: Node): string {
	switch (node.type) {
		case 'number':
		case 'boolean':
			return String(node.value)
		case 'string':
			return JSON.stringify(node.value)
		case 'error':
			return node.code
		case 'reference':
			return `ref(${node.ref.sheet ? `${node.ref.sheet}!` : ''}${JSON.stringify(node.ref.start)}${node.ref.end ? `:${JSON.stringify(node.ref.end)}` : ''})`
		case 'name':
			return `name(${node.name})`
		case 'variable':
			return `$${node.name}`
		case 'external':
			return `ext(${node.raw})`
		case 'call':
			return `${node.name}(${node.args.map(shape).join(' ')})`
		case 'array':
			return `{${node.rows.map((row) => row.map(shape).join(' ')).join(' ; ')}}`
		case 'unary':
			return `(${node.op}${shape(node.operand)})`
		case 'percent':
			return `(${shape(node.operand)}%)`
		case 'binary':
			return `(${shape(node.left)} ${node.op} ${shape(node.right)})`
		case 'range':
			return `(${shape(node.left)} : ${shape(node.right)})`
		case 'empty':
			return '_'
		case 'equation':
			return `(${shape(node.left)} == ${shape(node.right)})`
		case 'value':
			return `value(${String(node.value)})`
		case 'unit':
		case 'convert':
			return `${node.type}(${shape(node.operand)} ${node.unit})`
		case 'prefix':
		case 'postfix':
			return `${node.type}(${node.op} ${shape(node.operand)})`
		case 'maths':
			return `maths(${node.latex})`
	}
}

/** The shape of a formula that must parse. */
function parsed(formula: string): string {
	const result = parseFormula(formula)
	if (!result.ok) throw new Error(`${formula} did not parse (at ${result.at})`)
	return shape(result.node)
}

// The one language's precedence (Tasks/One maths language): Sheets', but where Sheets contradicts maths a sign
// binds looser than `^` (rule 1) and powers in a row go right to left (rule 2). `%` binds tighter than `^`.
describe('precedence', () => {
	test.each([
		['=-2^2', '(-(2 ^ 2))'],
		['=2^-1', '(2 ^ (-1))'],
		['=1+2&3', '((1 + 2) & 3)'],
		['=50%', '(50%)'],
		['=-50%', '(-(50%))'],
		['=2^3^2', '(2 ^ (3 ^ 2))'],
		['=1+2*3', '(1 + (2 * 3))'],
		['=1-2-3', '((1 - 2) - 3)'],
		['=1=2&"x"', '(1 = (2 & "x"))'],
		['=a1<>b1', '(ref({"col":0,"row":0,"absCol":false,"absRow":false}) <> ref({"col":1,"row":0,"absCol":false,"absRow":false}))'],
		['=2*3%^2', '(2 * ((3%) ^ 2))'],
		['=(1+2)*3', '((1 + 2) * 3)'],
		['=-B1:INDEX(B1:B9,2)%', '(-((ref({"col":1,"row":0,"absCol":false,"absRow":false}) : INDEX(ref({"col":1,"row":0,"absCol":false,"absRow":false}:{"col":1,"row":8,"absCol":false,"absRow":false}) 2))%))']
	])('%s', (formula, expected) => expect(parsed(formula)).toBe(expected))
})

describe('values and calls', () => {
	test('numbers, strings with doubled quotes, booleans and errors', () => {
		expect(parsed('=1.5+.5+1e3+1E-2')).toBe('(((1.5 + 0.5) + 1000) + 0.01)')
		expect(parsed('="a""b"')).toBe('"a\\"b"')
		expect(parsed('=true')).toBe('true')
		expect(parsed('=#N/A')).toBe('#N/A')
	})

	test('function names in any case, `;` as separator, empty arguments, no arguments', () => {
		expect(parsed('=sum(1;2,3)')).toBe('SUM(1 2 3)')
		expect(parsed('=IF(A1,,"x")')).toContain('IF(ref(')
		expect(parsed('=IF(A1,,"x")')).toContain(' _ "x")')
		expect(parsed('=NOW()')).toBe('NOW()')
		expect(parsed('=LOG10(100)')).toBe('LOG10(100)')
		expect(parsed('=T.TEST(1)')).toBe('T.TEST(1)')
	})

	test('array literals: `,` between columns, `;` between rows', () => {
		expect(parsed('={1,2;3,-4}')).toBe('{1 2 ; 3 (-4)}')
	})

	test('`==` directly in an argument of a function that reads trees is an equation, looser than every operator', () => {
		expect(parsed('=QUOTE($x^2 + 1 == 0)')).toBe('QUOTE(((($x ^ 2) + 1) == 0))')
		expect(parsed('=QUOTE(A1 = 1 == TRUE)')).toContain('QUOTE(((ref(')
		expect(parsed('=QUOTE(A1 = 1 == TRUE)')).toContain(' = 1) == true))')
		expect(parsed('=UNKNOWNS(1 == 2; )')).toBe('UNKNOWNS((1 == 2) _)')
	})

	test('`==` anywhere else stays the parse error Sheets gives, so IFERROR still meets #ERROR!', () => {
		const formulas = ['=1 == 1', '=(1 == 1)', '=QUOTE((1 == 1))', '=QUOTE(1 == 2 == 3)', '={1 == 1}', '=QUOTE(1 = = 1)', '=QUOTE(1 === 1)', '=QUOTE(1 ==)']
		for (const formula of [...formulas, '=IFERROR(IF(A1==5,1,2),0)', '=ISERROR(SUM(A1==5))', '=ERROR.TYPE(SUM(1==1))', '=QUOTE(SUM(1 == 1))']) {
			expect([formula, parseFormula(formula)]).toMatchObject([formula, { ok: false, error: { error: '#ERROR!' } }])
		}
		// Where it fails: at the `==`, read as one token.
		expect(parseFormula('=IF(A1==5,1,2)')).toMatchObject({ ok: false, at: 6 })
	})

	test('a list tried as equations and read again as an expression is tried once, however deep the lists nest', () => {
		// Each `{…} * 1` is first tried as a list of equations, then read again from its `{`. Tried afresh each
		// time, the work doubled with each level: 20 levels took a second.
		let nested = '$x'
		for (let level = 0; level < 22; level++) nested = `SOLVE({${nested}} * 1, $x)`
		const started = performance.now()
		expect(parseFormula(`=${nested}`).ok).toBe(true)
		expect(performance.now() - started).toBeLessThan(500)
	})

	test('parse errors carry a position', () => {
		expect(parseFormula('=1+')).toMatchObject({ ok: false, error: { error: '#ERROR!', message: 'Formula parse error.' }, at: 3 })
		expect(parseFormula('=SUM(1')).toMatchObject({ ok: false })
		expect(parseFormula('="abc')).toMatchObject({ ok: false })
		expect(parseFormula('=1 2')).toMatchObject({ ok: false, at: 3 })
		expect(parseFormula('=')).toMatchObject({ ok: false })
		expect(parseFormula('=A1:')).toMatchObject({ ok: false })
	})
})

describe('references', () => {
	test('cells, `$` parts, ranges, whole columns and rows, open ranges', () => {
		const ref = (formula: string) => {
			const result = parseFormula(formula)
			if (!result.ok || result.node.type !== 'reference') throw new Error(formula)
			return result.node.ref
		}
		expect(ref('=b3')).toEqual({ start: { col: 1, row: 2, absCol: false, absRow: false } })
		expect(ref('=$A$1')).toEqual({ start: { col: 0, row: 0, absCol: true, absRow: true } })
		expect(ref('=A$1:$B2')).toEqual({ start: { col: 0, row: 0, absCol: false, absRow: true }, end: { col: 1, row: 1, absCol: true, absRow: false } })
		expect(ref('=A:C')).toEqual({ start: { col: 0, absCol: false, absRow: false }, end: { col: 2, absCol: false, absRow: false } })
		expect(ref('=2:$5')).toEqual({ start: { row: 1, absCol: false, absRow: false }, end: { row: 4, absCol: false, absRow: true } })
		expect(ref('=A2:B')).toEqual({ start: { col: 0, row: 1, absCol: false, absRow: false }, end: { col: 1, absCol: false, absRow: false } })
		expect(ref('=Sheet1!A1')).toMatchObject({ sheet: 'Sheet1' })
		expect(ref("='Sheet 2'!A1:B2")).toMatchObject({ sheet: 'Sheet 2', end: { col: 1, row: 1 } })
		expect(ref("='It''s'!A1")).toMatchObject({ sheet: "It's" })
	})

	test('words that are not references stay names', () => {
		expect(parsed('=Prices')).toBe('name(Prices)')
		expect(parsed('=A1x')).toBe('name(A1x)')
		expect(parsed('=A0')).toBe('name(A0)')
		expect(parsed(`=A${maxRows + 1}`)).toBe(`name(A${maxRows + 1})`)
		expect(maxCols).toBe(18_278)
	})

	test('`$name` that is not shaped like a cell is a variable; `$Q1` is a cell', () => {
		expect(parsed('=$tax*2')).toBe('($tax * 2)')
		expect(parsed('=\\$tax')).toBe('$tax')
		expect(parsed('=$Q1')).toBe('ref({"col":16,"row":0,"absCol":true,"absRow":false})')
		expect(parsed('=$Q1x')).toBe('$Q1x')
		// "One formula language", point 4: 1–3 letters plus a row number is a cell, even if meant as a name.
		expect(parsed('=$FY2025')).toBe('ref({"col":180,"row":2024,"absCol":true,"absRow":false})')
		expect(parsed('=$FY_2025')).toBe('$FY_2025')
		expect(parsed('=$A:$A')).toContain('ref(')
	})

	test('`{{…}}` and `Note:A1` are outside references', () => {
		expect(parsed('={{Budget:A1:C4}}*2')).toBe('(ext(Budget:A1:C4) * 2)')
		expect(parsed("={{Budget:'Sheet 2'!A1}}")).toBe("ext(Budget:'Sheet 2'!A1)")
		expect(parsed('=SUM(Budget:A4:A6)')).toBe('SUM(ext(Budget:A4:A6))')
	})
})

describe('tokens', () => {
	test('positions cover the text, and unknown characters become invalid tokens', () => {
		const tokens = tokenize('=SUM(A1, "x") ~', 1)
		expect(tokens.map((t) => [t.kind, t.start, t.end])).toEqual([
			['function', 1, 4],
			['punctuation', 4, 5],
			['reference', 5, 7],
			['punctuation', 7, 8],
			['string', 9, 12],
			['punctuation', 12, 13],
			['invalid', 14, 15]
		])
	})
})

describe('inputs', () => {
	test('formulas, named cells and literals', () => {
		expect(splitInput('=1')).toEqual({ kind: 'formula', start: 1, end: 2 })
		expect(splitInput('$total =SUM(A1:A3)')).toEqual({ kind: 'formula', name: 'total', start: 8, end: 18 })
		expect(splitInput('\\$rate = 0.25')).toEqual({ kind: 'formula', name: 'rate', start: 8, end: 13 })
		expect(splitInput('$A1 = 5')).toEqual({ kind: 'literal', start: 0, end: 7 })
		expect(splitInput('hello = world')).toEqual({ kind: 'literal', start: 0, end: 13 })
		expect(splitInput(' =1')).toEqual({ kind: 'literal', start: 0, end: 3 })
	})
})
