import { describe, expect, test } from 'bun:test'
import { evaluateNote } from './evaluate'
import { formatValue } from './expression'
import { scan } from './scan'

/*
	Bold equations solved together (Every solution and systems of equations, Rules): only where each has too
	many unknowns on its own, only in a run of them on consecutive lines, and with their values seen from the
	run's end on. Graded on whole notes, as a reader writes them.
*/

/** Each calculation's answer in a note, as shown (an error as `error: …`). */
function answers(note: string): string[] {
	const evaluation = evaluateNote(scan(note), { external: () => ({ error: 'No such note' }), isThisNote: () => false })
	return evaluation.answers.map(({ result }) => ('error' in result ? `error: ${result.error}` : formatValue(result.value)))
}

describe('a run of bold equations is one system', () => {
	test('the task’s example: two equations, two unknowns', () => {
		expect(answers('**$a + $b = 10**\n**$a - $b = 2**\n$a =\n$b =')).toEqual(['6', '4'])
	})

	test('linear ones exactly: written decimals don’t leave a float’s neighbours', () => {
		expect(answers('**$a + $b = 0.3**\n**$a - $b = 0.1**\n$a =\n$b =')).toEqual(['0.2', '0.1'])
		const evaluation = evaluateNote(scan('**$a + $b = 1**\n**$a - 2 $b = 0**'), { external: () => ({ error: '' }), isThisNote: () => false })
		expect(evaluation.finalValues.get('a')).toEqual({ value: 2 / 3 })
	})

	test('three equations, and values assigned above read as values', () => {
		expect(answers('**$a + $b + $c = 6**\n**$a - $b = 0**\n**$b - $c = 0**\n$a =\n$c =')).toEqual(['2', '2'])
		expect(answers('**$k = 2**\n**$a + $k $b = 7**\n**$a - $b = 1**\n$b =')).toEqual(['2'])
	})

	test('non-linear ones numerically, one solution', () => {
		const [x, y] = answers('**$x^2 + $y^2 = 25**\n**$x + $y = 7**\n$x =\n$y =').map(Number)
		expect([x ** 2 + y ** 2, x + y]).toEqual([25, 7])
	})

	test('a linear system without a single solution says so for each unknown', () => {
		expect(answers('**$a + $b = 10**\n**$a + $b = 2**\n$a =\n$b =')).toEqual(['error: No solution for $a and $b', 'error: No solution for $a and $b'])
		expect(answers('**$a + $b = 10**\n**2 $a + 2 $b = 20**\n$a =')).toEqual(['error: No single solution for $a and $b: they have many'])
		// Two left free of three: many, not one.
		expect(answers('**$a + $b + $c = 1**\n**2 $a + 2 $b + 2 $c = 2**\n**3 $a + 3 $b + 3 $c = 3**\n$a =')).toEqual(['error: No single solution for $a, $b and $c: they have many'])
	})

	test('a non-linear system with no real solution has none found, not a near miss', () => {
		// Two circles that don't meet; and a sum of squares that can't be negative.
		expect(answers('**$a^2 + $b^2 = 1**\n**($a - 2.00001)^2 + $b^2 = 1**\n$a =')).toEqual(['error: No solution found for $a and $b'])
		expect(answers('**$a^2 + $b^2 + 0.00001 = 0**\n**$a - $b = 0**\n$a =')).toEqual(['error: No solution found for $a and $b'])
	})

	test('where the equations only touch: the plain point every run agrees on, or a refusal that says why', () => {
		expect(answers('**SIN($x) + $y = 1.5**\n**$x + $y = 1.5**\n$x =\n$y =')).toEqual(['0', '1.5'])
		// Touching at x = 1/3, which floats place only to about 5 digits: no rough number passed off as the solution.
		expect(answers('**SIN($x - 1/3) + $y = 1**\n**$x + $y = 4/3**\n$x =')).toEqual(["error: Can't place the solution for $x and $y precisely: the equations only touch there"])
	})

	test('two close crossings are no contact: each is a solution, and the one found is given in full', () => {
		// $x $y = 1 and $x + $y = 2.0000000001 cross twice, 0.00002 apart; rounded as a contact, they would give 1 and 1.
		expect(answers('**$x * $y = 1**\n**$x + $y = 2.0000000001**\n$x =\n$y =')).toEqual(['1.00001000004', '0.999990000059'])
		// From beside one solution the search reaches the other, 50 away: no flat stretch either.
		expect(answers('**($x + $y - 2000040) * ($x + $y - 2000140) = 0**\n**$x - $y = 0**\n$x =')).toEqual(['1000020'])
	})

	test('a complex solution is no bold value (Math Q5): none, rather than a number that isn’t one', () => {
		expect(answers('**$a + $b = 2i**\n**$a - $b = 0**\n$a =\n$b =')).toEqual(['error: No solution found for $a and $b', 'error: No solution found for $a and $b'])
	})
})

describe('only where today gives nothing', () => {
	test('a one-unknown equation is solved where it stands, as before, and never joins a run', () => {
		expect(answers('**$a = 1**\n**$a + $b = 5**\n$b =')).toEqual(['4'])
		// The second line has one unknown at its place: it gives $a, and the first line stays a lone equation.
		expect(answers('**$a + $b = 10**\n**$a^2 = 4**\n$a =\n$b =')).toEqual(['2', 'error: $b is not assigned above this line'])
	})

	test('a one-unknown line ends a run: a system after it doesn’t reach back across it', () => {
		// $c is 3 from its own line; were the first line still open, the three equations around it would make it 2.
		expect(answers('**$a + $b + $c = 6**\n**$c^2 = 9**\n**$a - $b = 0**\n**$a + $b = 4**\n$a =\n$b =\n$c =')).toEqual(['2', '2', '3'])
	})

	test('an equation after a run answers as it did before systems: the run’s values don’t make it a different equation', () => {
		// Before systems, `$a + 1 = 8` solved $a as 7; the run before it must not turn it into a check of $a = 6.
		expect(answers('**$a + $b = 10**\n**$a - $b = 2**\n\n**$a + 1 = 8**\n$a =')).toEqual(['7'])
		expect(answers('**$a + $b = 10**\n**$a - $b = 2**\n**$a + 1 = 8**\n$a =')).toEqual(['7'])
		// …whatever stands between: an assignment, another run, or a run that has no solution.
		expect(answers('**$a + $b = 10**\n**$a - $b = 2**\n**$z = 1**\n**$a + 1 = 8**\n$a =')).toEqual(['7'])
		expect(answers('**$a + $b = 10**\n**$a - $b = 2**\n**$c + $d = 3**\n**$a + 1 = 8**\n$a =')).toEqual(['7'])
		expect(answers('**$a + $b = 10**\n**$a + $b = 2**\n**$z = 1**\n**$a + 1 = 8**\n$a =')).toEqual(['7'])
	})

	test('a lone equation with too many unknowns still gives nothing', () => {
		expect(answers('**$a + $b = 10**\n$a =')).toEqual(['error: $a is not assigned above this line'])
	})

	test('as many equations as unknowns, or nothing', () => {
		expect(answers('**$a + $b + $c = 10**\n**$a - $b = 2**\n$a =')).toEqual(['error: $a is not assigned above this line'])
	})
})

describe('a run is consecutive lines, and its values are seen from its end on', () => {
	test('a blank line or other text between two equations ends the run', () => {
		expect(answers('**$a + $b = 10**\n\n**$a - $b = 2**\n$a =')).toEqual(['error: $a is not assigned above this line'])
		expect(answers('**$a + $b = 10**\nand\n**$a - $b = 2**\n$a =')).toEqual(['error: $a is not assigned above this line'])
	})

	test('two on one line are a run, as are a run’s lines sharing an unknown with it', () => {
		expect(answers('**$a + $b = 10** **$a - $b = 2**\n$b =')).toEqual(['4'])
		// Not sharing one: two runs of one equation each, so nothing.
		expect(answers('**$a + $b = 10**\n**$c - $d = 2**\n$a =')).toEqual(['error: $a is not assigned above this line'])
	})

	test('a calculation above the run doesn’t see its values, one after it does, and one between its lines ends it', () => {
		expect(answers('Before: $a =\n**$a + $b = 10**\n**$a - $b = 2**\n$a =')).toEqual(['error: $a is not assigned above this line', '6'])
		expect(answers('**$a + $b = 10** $a =\n**$a - $b = 2**\n$a =')).toEqual(['error: $a is not assigned above this line', 'error: $a is not assigned above this line'])
	})
})
