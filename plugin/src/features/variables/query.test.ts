import { describe, expect, test } from 'bun:test'
import { findQuery, findRendered, renderedEndsWith } from './query'

describe('renderedEndsWith', () => {
	test('matches rendered text, ignoring spacing and escapes', () => {
		expect(renderedEndsWith('Total: 2 + 2 =', '2 + 2')).toBe(true)
		expect(renderedEndsWith('$result = $variable + 5 = ', '\\$variable + 5')).toBe(true)
		expect(renderedEndsWith('2+2=', '2 + 2')).toBe(true)
		expect(renderedEndsWith('3 + 3 =', '2 + 3')).toBe(false)
		expect(renderedEndsWith('2 + 2', '2 + 2')).toBe(false)
		// `**… = **` isn't rendered as bold, so the asterisks stay in the text.
		expect(renderedEndsWith('**$result = $variable + 5 = **', '$variable + 5')).toBe(true)
	})
})

const expr = (line: string) => findQuery(line)?.expression ?? null

describe('findQuery', () => {
	test('simple maths, with and without a space after =', () => {
		expect(findQuery('2 + 2 =')).toEqual({ expression: '2 + 2', expressionStart: 0, equals: 6, answerAt: 7, needsSpace: true })
		expect(findQuery('2 + 2 = ')).toMatchObject({ answerAt: 8, needsSpace: false })
		expect(expr('(1 + 2) * 3 =')).toBe('(1 + 2) * 3')
	})

	test('variables and references', () => {
		expect(expr('$variable + 5 =')).toBe('$variable + 5')
		expect(expr('$x =')).toBe('$x')
		expect(expr('\\$x * 2 =')).toBe('\\$x * 2')
		expect(expr('{{Prices$base}} * 2 =')).toBe('{{Prices$base}} * 2')
	})

	test('inside a sentence: the longest stretch of maths', () => {
		expect(expr('I had 3 apples and 2 + 2 =')).toBe('2 + 2')
		expect(expr('Total: $price * $qty =')).toBe('$price * $qty')
		expect(expr('The year 2026 - 1998 =')).toBe('2026 - 1998')
	})

	test('inside a bold assignment', () => {
		const q = findQuery('**$result = $variable + 5 = **')!
		expect(q.expression).toBe('$variable + 5')
		expect(q.answerAt).toBe(28)
		expect(q.needsSpace).toBe(false)
	})

	test('markdown around it', () => {
		expect(expr('- 3 + 5 =')).toBe('3 + 5')
		expect(expr('-3 + 5 =')).toBe('-3 + 5')
		expect(expr('> 1. **2 * 21 =**')).toBe('2 * 21')
		expect(expr('## 10 / 4 =')).toBe('10 / 4')
		expect(expr('| a | 6 * 7 = |')).toBe('6 * 7')
	})

	test('not a calculation', () => {
		expect(expr('Version 1.2 =')).toBeNull()
		expect(expr('a = b =')).toBeNull()
		expect(expr('x == ')).toBeNull()
		expect(expr('2 + 2 = 4')).toBeNull()
		expect(expr('2026-12-08 =')).toBeNull()
		expect(expr('abc12 + 3 =')).toBeNull()
		expect(expr('=')).toBeNull()
		expect(expr('abc - 3 =')).toBeNull()
	})

	test('a negative number after text', () => {
		expect(expr('Total: -3 + 5 =')).toBe('-3 + 5')
	})

	test('a $variable starting the line, then a number, is refused with the product to write, never answered without it', () => {
		const why = (number: string) => `A number after $a isn't multiplied by it: write $a * ${number}`
		expect(findQuery('$a 2 + 1 =')).toMatchObject({ expression: '$a 2 + 1', expressionStart: 0, refused: why('2') })
		expect(findQuery('- \\$a 2.5 * 2 =')).toMatchObject({ expression: '\\$a 2.5 * 2', refused: why('2.5') })
		expect(findQuery('| x | $a ½ = |')).toMatchObject({ expression: '$a ½', refused: why('½') })
		// Maths before the variable, or an assignment's `=`, is no sentence: the refusal takes it in.
		expect(findQuery('2 $a ½ of 4 =')).toMatchObject({ expression: '2 $a ½ of 4', refused: why('½') })
		expect(findQuery('**$b = $a 2 + 1 =**')).toMatchObject({ expression: '$a 2 + 1', refused: why('2') })
		// The number as the maths reads it: with its unit, or a whole date.
		expect(findQuery('$a 5 km + 1 km =')?.refused).toBe(why('5 km'))
		expect(findQuery('$a 2026-12-24 + 3 =')?.refused).toBe(why('2026-12-24'))
		// With words before it, the variable is the sentence's, as `Week 3 $sales =` is the other way round.
		expect(findQuery('Rent $a 2 + 1 =')).toMatchObject({ expression: '2 + 1' })
		expect(findQuery('Rent $a 2 + 1 =')?.refused).toBeUndefined()
		// An operator between, or a number first, is maths as before.
		expect(findQuery('$a + 2 =')?.refused).toBeUndefined()
		expect(findQuery('2 $a =')?.refused).toBeUndefined()
	})
})

describe('what calculations read since formulas do', () => {
	test('comparisons answer the whole comparison, reading further back than before', () => {
		expect(expr('$a < $b + 1 =')).toBe('$a < $b + 1')
		expect(expr('Is it: $a <> $b =')).toBe('$a <> $b')
		expect(expr('$a<=3 =')).toBe('$a<=3')
		expect(expr('> 3 > 2 =')).toBe('3 > 2')
		// A `<=` or `>=` ending the line is no asking `=`.
		expect(expr('$a <=')).toBeNull()
		expect(expr('$a >=')).toBeNull()
	})

	test('dotted names, TRUE and FALSE, and E notation, without a leading =', () => {
		expect(expr('RANK.EQ(2, {{scores}}, TRUE) =')).toBe('RANK.EQ(2, {{scores}}, TRUE)')
		expect(expr('1.26765060023e+30 * 2 =')).toBe('1.26765060023e+30 * 2')
		expect(expr('NORM.DIST(1.96, 0, 1, TRUE) =')).toBe('NORM.DIST(1.96, 0, 1, TRUE)')
		// A function no one has is still the sentence's, not maths.
		expect(expr('WIDGET.COUNT(1.96, 0) =')).toBeNull()
		// TRUE alone is no calculation.
		expect(expr('TRUE =')).toBeNull()
	})

	test('a date, a remainder and a negative number read as before', () => {
		expect(expr('2026-12-08 =')).toBeNull()
		expect(expr('Due 2026-12-08 =')).toBeNull()
		expect(expr('10 % 3 =')).toBe('10 % 3')
		expect(expr('3+-2 =')).toBe('3+-2')
	})

	test('a number written with a comma refuses the calculation after it, but not one a sentence gives way to (rule 16)', () => {
		const refused = (line: string) => findQuery(line)?.refused
		expect(refused('1,5 + 1 =')).toBe("A comma separates a function's arguments: write 1.5 for a decimal")
		expect(refused('Total 1,5 + 1 =')).toBe("A comma separates a function's arguments: write 1.5 for a decimal")
		expect(refused('1,000 + 1 =')).toBe('Maths has no thousands separators: write 1000')
		// The numbers before a variable are the sentence's, as `Week 3 $sales =` is: the calculation after them answers.
		for (const [line, expression] of [
			['Scores 3,4,5 $total =', '$total'],
			['Lat 55,6 $a + 1 =', '$a + 1'],
			['Sizes 10,12,14 $a * 2 =', '$a * 2']
		]) {
			expect(findQuery(line)?.expression).toBe(expression)
			expect(findQuery(line)).not.toHaveProperty('refused')
		}
		// With nothing shorter, the refusal stands.
		expect(refused('Values 1,5 $x * =')).toBeUndefined()
	})

	test('a calculation never starts inside a time; one going on from a time or a ratio says how to write it', () => {
		const refused = (line: string) => [findQuery(line)?.expression, findQuery(line)?.refused]
		// They answered 31, 46 and 5: the part after the `:`.
		expect(refused('12:30 + 1 =')).toEqual(['12:30 + 1', 'A time needs its zone to calculate: write 12:30 CET, as in 12:30 CET + 1 hour'])
		expect(refused('Meet at 12:30:45 + 1 =')).toEqual(['12:30:45 + 1', 'A time needs its zone to calculate: write 12:30:45 CET, as in 12:30:45 CET + 1 hour'])
		expect(refused('Ratio 3:4 + 1 =')).toEqual(['3:4 + 1', "A ratio isn't calculated: write 3/4 for its value"])
		expect(refused('12:30 - 11:00 =')).toEqual(['12:30 - 11:00', 'A time needs its zone to calculate: write 12:30 CET, as in 12:30 CET + 1 hour'])
		// Where no operator goes on from it, the time is the sentence's: what follows answers, as after `Week 3`.
		expect(refused('12:30 ½ =')).toEqual(['½', undefined])
		expect(refused('At 12:30 the total was 2 + 2 =')).toEqual(['2 + 2', undefined])
		expect(findQuery('12:30 =')).toBeNull()
		// After a word and `:` it starts as before, a time with its zone is one value, and a cell's range says nothing.
		expect(refused('Time: 3 + 4 =')).toEqual(['3 + 4', undefined])
		expect(refused('15:00 CET in PST =')).toEqual(['15:00 CET in PST', undefined])
		expect(refused('12:30 CET + 1 hour =')).toEqual(['12:30 CET + 1 hour', undefined])
		expect(refused('Total A1:30 + 1 =')).toEqual([undefined, undefined])
	})

	test('a remainder is refused in one reading of the line, however many `%` it holds (rule 3)', () => {
		expect(findQuery('$a%3 + 1 =')?.refused).toBe('% is a percentage (50% is 0.5). For the remainder, write MOD($a, 3)')
		expect(findQuery('10 % 3 % 2 =')?.refused).toStartWith('% is a percentage (50% is 0.5). For the remainder, write MOD(')
		// Prose with a `%` in it is no refusal.
		expect(findQuery('growth of 10% 3 years running =')).toBeNull()
		// A long line of percentages took 50 s when each `%` was refused by reading the text again; one reading is quick.
		const long = `${Array.from({ length: 330 }, () => '1%').join(' ')} ) =`
		const started = performance.now()
		expect(findQuery(long)).toBeNull()
		expect(performance.now() - started).toBeLessThan(5000)
	})
})

describe('reading rendered text that Markdown formatted', () => {
	test('`*` and `_` that became italics or bold are ignored', () => {
		expect(renderedEndsWith('234 =', '2*3*4')).toBe(true)
		expect(renderedEndsWith('2*3*4 =', '2*3*4')).toBe(true)
		expect(renderedEndsWith('$ab + 1 =', '$a_b + 1')).toBe(true)
		expect(renderedEndsWith('235 =', '2*3*4')).toBe(false)
	})

	test('findRendered gives the formula’s place in the rendered text, with what was dropped inside it', () => {
		expect(findRendered('Total =234 then', '=2*3*4')).toEqual([6, 10])
		expect(findRendered('=2 * 3', '=2*3')).toEqual([0, 6])
		expect(findRendered('=235', '=2*3*4')).toBeNull()
	})
})
