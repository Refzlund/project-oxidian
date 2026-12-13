import { describe, expect, test } from 'bun:test'
import { forcedFunctionName, functionCallAt, separatesArguments, signatureParts, typedFunctionName } from './function-context'

describe('typing a function name', () => {
	test('after a formula’s or assignment’s =, and after operators, ( and , in maths', () => {
		expect(typedFunctionName('=SU')).toEqual({ start: 1, prefix: 'SU' })
		expect(typedFunctionName('Total: =ro')).toEqual({ start: 8, prefix: 'ro' })
		expect(typedFunctionName('**$v = AVER')).toEqual({ start: 7, prefix: 'AVER' })
		expect(typedFunctionName('=SUM(1, MA')).toEqual({ start: 8, prefix: 'MA' })
		expect(typedFunctionName('$a * RO')).toEqual({ start: 5, prefix: 'RO' })
		expect(typedFunctionName('{{Budget:A6}} + (1 + 2) * MA')).toEqual({ start: 26, prefix: 'MA' })
		expect(typedFunctionName('ROUND($a, 2) + AB')).toEqual({ start: 15, prefix: 'AB' })
	})

	test('not in prose, variables, references or numbers', () => {
		expect(typedFunctionName('- su')).toBeNull()
		expect(typedFunctionName('Part 2 - Se')).toBeNull()
		expect(typedFunctionName('Hello (so')).toBeNull()
		expect(typedFunctionName('one, two')).toBeNull()
		expect(typedFunctionName('=$tot')).toBeNull()
		expect(typedFunctionName('={{Bud')).toBeNull()
		expect(typedFunctionName('= {{Budget:SU')).toBeNull()
		expect(typedFunctionName('=SUM(1e5')).toBeNull()
		expect(typedFunctionName('=')).toBeNull()
	})

	test('not after an `=` that is prose or code: a space after it, and no assignment', () => {
		expect(typedFunctionName('Status = d')).toBeNull()
		expect(typedFunctionName('if x = a')).toBeNull()
		expect(typedFunctionName('done = Tr')).toBeNull()
		expect(typedFunctionName('align = le')).toBeNull()
		expect(typedFunctionName('x == ma')).toBeNull()
		// An assignment's value is maths, in bold, inline code or a code block's line.
		expect(typedFunctionName('`$v = RO')).toEqual({ start: 6, prefix: 'RO' })
		expect(typedFunctionName('$v = RO')).toEqual({ start: 5, prefix: 'RO' })
	})

	test('a plain assignment after list, quote, task and heading markers; not a comparison', () => {
		expect(typedFunctionName('- $v = RO')).toEqual({ start: 7, prefix: 'RO' })
		expect(typedFunctionName('> - [ ] $v = RO')).toEqual({ start: 13, prefix: 'RO' })
		expect(typedFunctionName('1. \\$v = RO')).toEqual({ start: 9, prefix: 'RO' })
		expect(forcedFunctionName('- $v = ')).toEqual({ start: 7, prefix: '' })
		expect(functionCallAt('- $v = ROUND($a, ')).toMatchObject({ name: 'ROUND', argIndex: 1 })
		expect(typedFunctionName('$v == RO')).toBeNull()
		expect(typedFunctionName('Price: $v = RO')).toBeNull()
	})

	test('inside a {{=…}} or {{$v = …}} calculation, but not a {{…}} reference in it', () => {
		expect(typedFunctionName('Total {{=SU')).toEqual({ start: 9, prefix: 'SU' })
		expect(typedFunctionName('{{$v = RO')).toEqual({ start: 7, prefix: 'RO' })
		expect(typedFunctionName('{{\\$v =RO')).toEqual({ start: 7, prefix: 'RO' })
		expect(typedFunctionName('{{=SUM({{Budget:A1}}, MA')).toEqual({ start: 22, prefix: 'MA' })
		expect(typedFunctionName('{{=SUM({{Bud')).toBeNull()
		// (Nesting counts, as for the `{{` pairing: a reference still open round a finished `{{…}}` is a reference.)
		expect(typedFunctionName('{{Budget {{$a}} + MA')).toBeNull()
		expect(typedFunctionName('{{Bud')).toBeNull()
		expect(typedFunctionName('{{$v == RO')).toBeNull()
		expect(typedFunctionName('{{$v => RO')).toBeNull()
		expect(forcedFunctionName('{{=')).toEqual({ start: 3, prefix: '' })
		expect(forcedFunctionName('{{\\$v = ')).toEqual({ start: 8, prefix: '' })
		expect(functionCallAt('{{=ROUND($a, ')).toEqual({ name: 'ROUND', argIndex: 1 })
		expect(functionCallAt('{{$v = IF(1, 2, ')).toEqual({ name: 'IF', argIndex: 2 })
	})
})

describe('the call around the cursor', () => {
	test('the innermost known function and the argument', () => {
		expect(functionCallAt('=ROUND($a, ')).toEqual({ name: 'ROUND', argIndex: 1 })
		expect(functionCallAt('**$v = round(SUM(1, 2), ')).toEqual({ name: 'ROUND', argIndex: 1 })
		expect(functionCallAt('=ROUND(SUM(1; ')).toEqual({ name: 'SUM', argIndex: 1 })
		expect(functionCallAt('=MAX(1, 2) + MIN(')).toEqual({ name: 'MIN', argIndex: 0 })
	})

	test('none outside a call, or for an unknown function', () => {
		expect(functionCallAt('=ROUND(1, 2) ')).toBeNull()
		expect(functionCallAt('=FOO(1, ')).toBeNull()
		expect(functionCallAt('Hello (world, ')).toBeNull()
		// Only on a line with a formula or an assignment.
		expect(functionCallAt('see the IF(clause, ')).toBeNull()
		expect(functionCallAt('x = max(1, ')).toBeNull()
	})
})

describe('the hint for a call in capitals that starts a calculation', () => {
	test('at the start of a line, after markers, a label or a cell border, and after an operator in a calculation', () => {
		expect(functionCallAt('EXACTLY(')).toEqual({ name: 'EXACTLY', argIndex: 0 })
		expect(functionCallAt('SOLVE($x^2 == 4, ')).toEqual({ name: 'SOLVE', argIndex: 1 })
		expect(functionCallAt('- **ROUND(2.5, ')).toEqual({ name: 'ROUND', argIndex: 1 })
		expect(functionCallAt('> 1. NORM.DIST(1, ')).toEqual({ name: 'NORM.DIST', argIndex: 1 })
		expect(functionCallAt('Half: EXACTLY(1/3 + ')).toEqual({ name: 'EXACTLY', argIndex: 0 })
		expect(functionCallAt('| a | EXACTLY(')).toEqual({ name: 'EXACTLY', argIndex: 0 })
		expect(functionCallAt('$a * ROUND($b, ')).toEqual({ name: 'ROUND', argIndex: 1 })
		// The innermost call, whatever its case, once a capitals call has started the calculation.
		expect(functionCallAt('EXACTLY(round(1/3, ')).toEqual({ name: 'ROUND', argIndex: 1 })
	})

	test('not mid-sentence, not in lower case, not for an unknown name, and not after the call closes', () => {
		expect(functionCallAt('see the IF(clause, ')).toBeNull()
		expect(functionCallAt('exactly(')).toBeNull()
		expect(functionCallAt('Exactly(')).toBeNull()
		expect(functionCallAt('NASA(budget, ')).toBeNull()
		expect(functionCallAt('EXACTLY(1/3) ')).toBeNull()
		expect(functionCallAt('I said: hello SUM(')).toBeNull()
	})

	test('only the hint: the name list still never opens on a capitalised word in prose', () => {
		expect(typedFunctionName('EXACTLY')).toBeNull()
		expect(typedFunctionName('Half: SOL')).toBeNull()
	})
})

describe('the argument hint', () => {
	const marked = (signature: string, argIndex: number) =>
		signatureParts(signature, argIndex)
			.map((p) => (p.current ? `[${p.text}]` : p.text))
			.join('')

	test('marks the current argument', () => {
		expect(marked('ROUND(value, [places])', 0)).toBe('ROUND([value], [places])')
		expect(marked('ROUND(value, [places])', 1)).toBe('ROUND(value, [[places]])')
		expect(marked('ROUND(value, [places])', 2)).toBe('ROUND(value, [places])')
	})

	test('repeating arguments stay marked', () => {
		expect(marked('SUM(value1, [value2, …])', 5)).toBe('SUM(value1, [[value2, …]])')
		expect(marked('PI()', 0)).toBe('PI()')
	})
})

describe('Ctrl+Space for the function list', () => {
	const at = (before: string) => forcedFunctionName(before)

	test('right after a formula’s or an assignment’s `=`, the whole list opens', () => {
		expect(at('=')).toEqual({ start: 1, prefix: '' })
		expect(at('Total: =')).toEqual({ start: 8, prefix: '' })
		expect(at('**$v =')).toEqual({ start: 6, prefix: '' })
		expect(at('**$v = ')).toEqual({ start: 7, prefix: '' })
	})

	test('after `(`, `,` or an operator inside maths too, and over a name being typed', () => {
		expect(at('=SUM(')).toEqual({ start: 5, prefix: '' })
		expect(at('=SUM(1, ')).toEqual({ start: 8, prefix: '' })
		expect(at('**$v = $a + ')).toEqual({ start: 12, prefix: '' })
		expect(at('=RO')).toEqual({ start: 1, prefix: 'RO' })
	})

	test('at the start of a line or a calculation, where it never opens unasked: Ctrl+Space is asking', () => {
		expect(at('')).toEqual({ start: 0, prefix: '' })
		expect(at('EXA')).toEqual({ start: 0, prefix: 'EXA' })
		expect(at('- [ ] so')).toEqual({ start: 6, prefix: 'so' })
		expect(at('> ')).toEqual({ start: 2, prefix: '' })
		expect(at('**SOL')).toEqual({ start: 2, prefix: 'SOL' })
		expect(at('Half: ')).toEqual({ start: 6, prefix: '' })
		expect(at('| 2 | EX')).toEqual({ start: 6, prefix: 'EX' })
		// Unasked, the same spots open nothing: a capital at a line's start is often prose.
		for (const before of ['EXA', '- [ ] so', '**SOL', 'Half: EX']) expect(typedFunctionName(before)).toBeNull()
	})

	test('not in prose, after a value, or after a comparison', () => {
		expect(at('Hello there')).toBeNull()
		expect(at('The total is EXA')).toBeNull()
		expect(at('- one ')).toBeNull()
		expect(at('Hello there')).toBeNull()
		expect(at('a = ')).toBeNull()
		expect(at('=SUM(1)')).toBeNull()
		expect(at('**$v = 5')).toBeNull()
		expect(at('if x ==')).toBeNull()
		expect(at('x <=')).toBeNull()
	})
})

describe('a typed ; between a function’s arguments, written as ,', () => {
	test("inside a known function's brackets, in formulas, assignments, calculations and {{…}}", () => {
		expect(separatesArguments('=SUM(1')).toBe(true)
		expect(separatesArguments('ROUND(2.345')).toBe(true)
		expect(separatesArguments('**$v = round($a')).toBe(true)
		expect(separatesArguments('{{=SUM(1')).toBe(true)
		expect(separatesArguments('=WIDGET.COUNT(1.96')).toBe(false)
		expect(separatesArguments('=NORM.DIST(1.96')).toBe(true)
		expect(separatesArguments('=PERCENTILE.INC({{scores}}')).toBe(true)
		// Back in the function after an inner group or call has closed.
		expect(separatesArguments('=IF(($a + 1) * 2')).toBe(true)
		expect(separatesArguments('=SUM(ROUND(1, 2)')).toBe(true)
		expect(separatesArguments('=SUM({{Budget:A4:A6}}')).toBe(true)
	})

	test('not in an array literal, where ; starts a row, nor in text in quotes', () => {
		expect(separatesArguments('=SUM({1, 2')).toBe(false)
		expect(separatesArguments('={1, 2')).toBe(false)
		expect(separatesArguments('=SUM({1, 2; 3, 4}')).toBe(true)
		expect(separatesArguments('=CONCAT("a')).toBe(false)
		expect(separatesArguments('=CONCAT("a;b"')).toBe(true)
	})

	test('not outside a function: plain brackets, prose, a $variable, a word no function has, inline code', () => {
		expect(separatesArguments('(1 + 2')).toBe(false)
		expect(separatesArguments('I went (and came back')).toBe(false)
		expect(separatesArguments('See Smith(2020')).toBe(false)
		expect(separatesArguments('$SUM(1')).toBe(false)
		expect(separatesArguments('`SUM(1')).toBe(false)
		expect(separatesArguments('=SUM(1, 2)')).toBe(false)
		expect(separatesArguments('')).toBe(false)
	})
})
