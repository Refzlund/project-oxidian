import { describe, expect, test } from 'bun:test'
import { isUndoableEscape, shouldEscapeDollar } from './escape'

describe('isUndoableEscape', () => {
	test('only right after \\$', () => {
		expect(isUndoableEscape('**\\$')).toBe(true)
		expect(isUndoableEscape('**$')).toBe(false)
		expect(isUndoableEscape('\\$x')).toBe(false)
	})
})

describe('shouldEscapeDollar', () => {
	test('inside an open reference', () => {
		expect(shouldEscapeDollar('Total: {{')).toBe(true)
		expect(shouldEscapeDollar('{{People/Arthur')).toBe(true)
		expect(shouldEscapeDollar('{{People/Arthur:')).toBe(true)
		expect(shouldEscapeDollar('{{$a}} and {{')).toBe(true)
		// In a calculation, also after a nested reference has closed: the outer `{{` is still open.
		expect(shouldEscapeDollar('{{=')).toBe(true)
		expect(shouldEscapeDollar('{{=SUM(1, ')).toBe(true)
		expect(shouldEscapeDollar('{{\\$t = {{\\$a}} + ')).toBe(true)
		expect(shouldEscapeDollar('{{=SUM({{Budget:A4:A6}}) + ')).toBe(true)
		expect(shouldEscapeDollar('{{=SUM({{\\$a}})}} ')).toBe(false)
	})

	test('right after an opening bold marker', () => {
		expect(shouldEscapeDollar('**')).toBe(true)
		expect(shouldEscapeDollar('Budget: **')).toBe(true)
		expect(shouldEscapeDollar('- __')).toBe(true)
		expect(shouldEscapeDollar('(**')).toBe(true)
	})

	test('bold italic and after quotes', () => {
		expect(shouldEscapeDollar('***')).toBe(true)
		expect(shouldEscapeDollar('say "**')).toBe(true)
		expect(shouldEscapeDollar('___')).toBe(true)
	})

	test('never inside inline code, but after a closed code span', () => {
		expect(shouldEscapeDollar('Use `{{` in templates, costs ')).toBe(false)
		expect(shouldEscapeDollar('`{{')).toBe(false)
		expect(shouldEscapeDollar('`code` then {{')).toBe(true)
		expect(shouldEscapeDollar('``a ` b`` **')).toBe(true)
	})

	test("in a plain assignment's value, after a bracket, separator or operator", () => {
		expect(shouldEscapeDollar('$avg = AVERAGE(')).toBe(true)
		expect(shouldEscapeDollar('$avg = AVERAGE(\\$a,')).toBe(true)
		expect(shouldEscapeDollar('- [ ] \\$total = $a+')).toBe(true)
		expect(shouldEscapeDollar('> $x =')).toBe(true)
		// A space before it can't close maths, so the `$` is left as typed.
		expect(shouldEscapeDollar('$total = $a + ')).toBe(false)
	})

	test('at the start of a line going on with a paragraph whose line above leaves a variable’s $ open', () => {
		expect(shouldEscapeDollar('', '$a = 1')).toBe(true)
		expect(shouldEscapeDollar('', '\\$b = 2')).toBe(true)
		expect(shouldEscapeDollar('> ', '> $a + 1 =')).toBe(true)
		expect(shouldEscapeDollar('', '- $a = 1')).toBe(true)
		// A new list item, a heading above, a blank line, maths closed on its line, or prose: left alone.
		expect(shouldEscapeDollar('- ', '- $a = 1')).toBe(false)
		expect(shouldEscapeDollar('', '# $a = 1')).toBe(false)
		expect(shouldEscapeDollar('', '')).toBe(false)
		expect(shouldEscapeDollar('', '$E = mc^2$')).toBe(false)
		expect(shouldEscapeDollar('', 'Price: $a = 1')).toBe(false)
		expect(shouldEscapeDollar('text ', '$a = 1')).toBe(false)
	})

	test('not where maths typed at the start of a line closes, nor where no $ before it opened maths', () => {
		expect(shouldEscapeDollar('$E = mc^2')).toBe(false)
		expect(shouldEscapeDollar('$f = g(x)')).toBe(false)
		expect(shouldEscapeDollar('f(')).toBe(false)
		expect(shouldEscapeDollar('SIN(')).toBe(false)
		expect(shouldEscapeDollar('Total: 3 + ')).toBe(false)
	})

	test('in any calculation line, after a bracket, separator or operator, where the $ would close maths', () => {
		// The `$` before it opened inline maths, which this one would close: `$a+$` would show as maths.
		expect(shouldEscapeDollar('$a+')).toBe(true)
		expect(shouldEscapeDollar('SIN($x) + COS(')).toBe(true)
		expect(shouldEscapeDollar('{$x,')).toBe(true)
		expect(shouldEscapeDollar('Price: $x = (')).toBe(true)
		expect(shouldEscapeDollar('$a == (')).toBe(true)
		expect(shouldEscapeDollar('- total: $a*')).toBe(true)
		// After a space it can't close maths; an escaped `\$` opens none; bold ends maths opened inside it.
		expect(shouldEscapeDollar('{$x, ')).toBe(false)
		expect(shouldEscapeDollar('\\$a+')).toBe(false)
		expect(shouldEscapeDollar('**$a**+')).toBe(false)
		// A `$` in inline code opens nothing.
		expect(shouldEscapeDollar('`$a` + ')).toBe(false)
		expect(shouldEscapeDollar('`$a`+')).toBe(false)
	})

	test('not after a closing bold marker, in plain text, or when already escaped', () => {
		expect(shouldEscapeDollar('**bold**')).toBe(false)
		expect(shouldEscapeDollar('costs ')).toBe(false)
		expect(shouldEscapeDollar('')).toBe(false)
		expect(shouldEscapeDollar('{{$a}} ')).toBe(false)
		expect(shouldEscapeDollar('{{\\')).toBe(false)
		expect(shouldEscapeDollar('a\\{{')).toBe(false)
		expect(shouldEscapeDollar('**\\')).toBe(false)
	})
})
