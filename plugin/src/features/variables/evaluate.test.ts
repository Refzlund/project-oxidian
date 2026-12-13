import { describe, expect, test } from 'bun:test'
import { evaluateNote, type NoteContext } from './evaluate'
import { evaluate, formatValue, parseExpression, type Result } from './expression'
import { scan } from './scan'

const missing = (what: string): Result => ({ error: `Unknown ${what}` })

/**
 * A note called "Budget". `stored` is what its `variables` property holds; the evaluator must never read it
 * for Budget's own variables, so it is only reachable through `external`, which answers for other notes.
 */
const context = (stored: Record<string, unknown> = {}, external: Record<string, unknown> = {}): NoteContext => ({
	external: (target) => {
		if (target.note === 'Budget' && target.kind === 'variable' && target.name in stored) return { value: stored[target.name] }
		const key = `${target.note ?? ''}|${target.kind}|${target.name}`
		return key in external ? { value: external[key] } : missing(key)
	},
	isThisNote: (note) => note === 'Budget'
})

const calc = (text: string, vars: Record<string, unknown> = {}) =>
	evaluate(parseExpression(text), {
		variable: (name) => (name in vars ? { value: vars[name] } : missing(`$${name}`)),
		reference: () => missing('reference')
	})

describe('expressions', () => {
	test('numbers and maths', () => {
		expect(calc('300')).toEqual({ value: 300 })
		expect(calc('2 + 3 * 4')).toEqual({ value: 14 })
		expect(calc('(2 + 3) * 4')).toEqual({ value: 20 })
		expect(calc('2 ^ 3 ^ 2')).toEqual({ value: 512 })
		expect(calc('-3 + MOD(10, 4)')).toEqual({ value: -1 })
		// A trailing percentage adds that share of what is before it (rule 4).
		expect(calc('-3 + 50%')).toEqual({ value: -4.5 })
		expect(calc('.5 * 4')).toEqual({ value: 2 })
		expect(calc('-2 ^ 2')).toEqual({ value: -4 })
		expect(calc('2 ^ -1')).toEqual({ value: 0.5 })
		expect(calc('--3')).toEqual({ value: 3 })
	})

	test('dates and leading zeros stay text', () => {
		expect(calc('2026-12-08')).toEqual({ value: '2026-12-08' })
		expect(calc('08/12/2026')).toEqual({ value: '08/12/2026' })
		expect(calc('01234')).toEqual({ value: '01234' })
		expect(calc('10 - 2')).toEqual({ value: 8 })
	})

	test('variables', () => {
		expect(calc('$price * $qty', { price: 2.5, qty: 4 })).toEqual({ value: 10 })
		expect(calc('$price * 2', { price: '3' })).toEqual({ value: 6 })
	})

	test('text', () => {
		expect(calc('Arthur')).toEqual({ value: 'Arthur' })
		expect(calc('Hello world, 3 times')).toEqual({ value: 'Hello world, 3 times' })
		expect(calc('"quoted"')).toEqual({ value: 'quoted' })
		expect(calc('3 4')).toEqual({ value: '3 4' })
		expect(calc('"Hi " + $name', { name: 'Arthur' })).toEqual({ value: 'Hi Arthur' })
	})

	test('errors', () => {
		// Each with its Sheets code (rule 23): an unknown name is #NAME? where the resolver gives no code of its own.
		expect(calc('$nope + 1')).toEqual({ error: 'Unknown $nope', code: '#NAME?' })
		expect(calc('1 / 0')).toEqual({ error: 'Division by zero', code: '#DIV/0!' })
		expect(calc('$name * 2', { name: 'Arthur' })).toEqual({ error: 'Not a number: Arthur', code: '#VALUE!' })
	})

	test('formatting removes floating-point noise', () => {
		expect(formatValue((calc('0.1 + 0.2') as { value: number }).value)).toBe('0.3')
		expect(formatValue(['a', 1])).toBe('a, 1')
		expect(formatValue(null)).toBe('')
	})
})

describe('calculations and equations (Arthur’s examples)', () => {
	const answers = (text: string, stored: Record<string, unknown> = {}) =>
		evaluateNote(scan(text), context(stored)).answers.map((a) => ('value' in a.result ? a.result.value : a.result.error))

	test('$variable + 5 = after an assignment', () => {
		expect(answers('**$variable = 3**\n$variable + 5 =')).toEqual([8])
	})

	test('an assignment ending in = assigns and answers', () => {
		const text = '**$variable = 3**\n**$result = $variable + 5 = **\n{{$result}}'
		const ev = evaluateNote(scan(text), context())
		expect(ev.finalValues.get('result')).toEqual({ value: 8 })
		expect(ev.answers.map((a) => a.result)).toEqual([{ value: 8 }])
	})

	test('the assignment keeps its value after the answer is inserted', () => {
		const ev = evaluateNote(scan('**$variable = 3**\n**$result = $variable + 5 = 8**'), context())
		expect(ev.finalValues.get('result')).toEqual({ value: 8 })
	})

	test('infinite or undefined results are errors, not answers', () => {
		expect(answers('2 ^ 1024 =')).toEqual(['Not a finite number'])
		expect(answers('(0 - 8) ^ 0.5 =')).toEqual(['Not a finite number'])
	})

	test('plain maths', () => {
		expect(answers('2 + 2 =')).toEqual([4])
		expect(answers('0.1 + 0.2 =')).toEqual([0.30000000000000004])
	})

	test('an equation defines its unknown', () => {
		const text = '**$x + 2 = 3**\n$x ='
		expect(answers(text)).toEqual([1])
		expect(evaluateNote(scan(text), context()).finalValues.get('x')).toEqual({ value: 1 })
	})

	test('equations use variables assigned above them', () => {
		expect(answers('**$a = 4**\n**$a * $y = 10**\n$y =')).toEqual([2.5])
	})

	test('non-linear equations', () => {
		expect(answers('**$r ^ 2 = 49**\n$r =')).toEqual([7])
	})

	test('equations with two unknowns define nothing; without a solution they say so', () => {
		expect(answers('**$p + $q = 3**\n$p =')).toEqual(['$p is not assigned above this line'])
		expect(answers('**$z * 0 = 3**\n$z =')).toEqual(['No solution for $z'])
		expect(answers('**1 / $w = 0**\n$w =')).toEqual(['No solution for $w'])
		expect(answers('**$v + {{Missing$q}} = 0**\n$v =')).toEqual(['Unknown Missing|variable|q'])
	})

	test('a calculation sees values at its place in the note', () => {
		expect(answers('**$v = 1**\n$v * 10 =\n**$v = 2**\n$v * 10 =')).toEqual([10, 20])
	})

	test('a calculation before any assignment is an error, even with a stored value', () => {
		expect(answers('$v + 1 =\n**$v = 10**', { v: 5 })).toEqual(['$v is not assigned above this line'])
		expect(answers('{{$v}} + 1 =\n**$v = 10**', { v: 5 })).toEqual(['$v is not assigned above this line'])
	})

	test('calculations with properties', () => {
		const props = { '|property|born': 1998, '|property|price': '12.5', '|property|name': 'Arthur' }
		const run = (text: string) =>
			evaluateNote(scan(text), context({}, props)).answers.map((a) => ('value' in a.result ? a.result.value : a.result.error))
		expect(run('2 + {{born}} =')).toEqual([2000])
		expect(run('{{born}} + 2 =')).toEqual([2000])
		expect(run('{{born}} =')).toEqual([1998])
		expect(run('Age: 2026 - {{born}} =')).toEqual([28])
		expect(run('{{price}} * 2 =')).toEqual([25])
		expect(run('-2 + {{born}} =')).toEqual([1996])
		expect(run('**2 + {{born}} =**')).toEqual([2000])
		expect(run('**$x = {{born}}**\n$x + 2 =\n$x * {{price}} =')).toEqual([2000, 24975])
		expect(run('{{name}} * 2 =')).toEqual(['Not a number: Arthur'])
		expect(run('2 + {{missing}} =')).toEqual(['Unknown |property|missing'])
	})

	test('equations never read stored values, so saving cannot feed back', () => {
		const ev = evaluateNote(scan('**$x + 1 = $x * 2**'), context({ x: 99 }))
		expect(ev.finalValues.get('x')).toEqual({ value: 1 })
	})
})

describe('evaluateNote', () => {
	test('a reference sees the latest assignment before it', () => {
		const text = '**$var = 123** {{$var}} **$var = 5** {{$var}}'
		const s = scan(text)
		const ev = evaluateNote(s, context())
		expect(s.references.map((r) => ev.resolve(r.target, r.start))).toEqual([{ value: 123 }, { value: 5 }])
		expect(ev.finalValues.get('var')).toEqual({ value: 5 })
	})

	test('naming this note in a reference works like {{$x}}', () => {
		const text = '**$v = 1** {{Budget$v}} **$v = 2**'
		const s = scan(text)
		const ev = evaluateNote(s, context({ v: 2 }))
		expect(ev.resolve(s.references[0].target, s.references[0].start)).toEqual({ value: 1 })
	})

	test('before the first assignment, a variable has no value, whatever the frontmatter says', () => {
		const text = '{{$var}} {{Budget$var}} **$var = 10**'
		const s = scan(text)
		const ev = evaluateNote(s, context({ var: 5 }))
		for (const reference of s.references) {
			expect(ev.resolve(reference.target, reference.start)).toEqual({ error: '$var is not assigned above this line' })
		}
	})

	test("the note never reads its own variables property, only other notes' ones", () => {
		const props = { '|property|variables': { $x: 999 }, 'Other|property|variables': { $y: 1 } }
		const s = scan('{{variables}} {{Budget:variables}} {{Other:variables}}\n{{variables}} + 1 =')
		const ev = evaluateNote(s, context({}, props))
		const shown = s.references.map((r) => ev.resolve(r.target, r.start))
		expect(shown.map((r) => 'error' in r)).toEqual([true, true, false, true])
		expect('error' in ev.answers[0].result).toBe(true)
	})

	test('embeds and hover previews (no position) see end-of-note values from the text', () => {
		const s = scan('**$total = 300**\n{{$total}}\n**$total = 400**')
		const ev = evaluateNote(s, context({ total: 1 }))
		expect(ev.resolve(s.references[0].target, Number.POSITIVE_INFINITY)).toEqual({ value: 400 })
	})

	test('a variable only in the frontmatter is never a variable of the note', () => {
		const s = scan('{{$manual}} **$x = $manual + 1**\n$manual =')
		const ev = evaluateNote(s, context({ manual: 5 }))
		expect('error' in ev.resolve(s.references[0].target, s.references[0].start)).toBe(true)
		expect('error' in ev.finalValues.get('x')!).toBe(true)
		expect(ev.finalValues.has('manual')).toBe(false)
	})

	test('assignments from properties', () => {
		const props = { '|property|born': 1998, '|property|name': 'Arthur', 'Other|property|rate': 0.25 }
		const ev = evaluateNote(
			scan(
				'**$born = {{born}}**\n**$age = 2026 - {{born}}**\n`$who = {{name}}`\n**$greeting = "Hi " + {{name}}**\n```\n$rate = {{Other:rate}}\n```\n**$sum = {{born}} + 2 =**'
			),
			context({}, props)
		)
		expect(Object.fromEntries([...ev.finalValues].map(([k, r]) => [k, 'value' in r ? r.value : r.error]))).toEqual({
			born: 1998,
			age: 28,
			who: 'Arthur',
			greeting: 'Hi Arthur',
			rate: 0.25,
			sum: 2000
		})
	})

	test('assignments can use earlier values, including their own', () => {
		const ev = evaluateNote(scan('**$a = 2** **$a = $a + 1** **$b = $a * 10**'), context())
		expect(ev.finalValues.get('a')).toEqual({ value: 3 })
		expect(ev.finalValues.get('b')).toEqual({ value: 30 })
	})

	test('references to properties and other notes inside expressions', () => {
		const ev = evaluateNote(
			scan('**$age = 2026 - {{born}}** **$sum = {{Other$x}} + 1**'),
			context({}, { '|property|born': 1998, 'Other|variable|x': 41 })
		)
		expect(ev.finalValues.get('age')).toEqual({ value: 28 })
		expect(ev.finalValues.get('sum')).toEqual({ value: 42 })
	})

	test('a variable used in an assignment before it is assigned is an error', () => {
		const ev = evaluateNote(scan('**$a = $b + 1** **$b = 1**'), context())
		expect(ev.finalValues.get('a')).toEqual({ error: '$b is not assigned above this line', code: '#NAME?' })
	})

	test('assignments never read the stored value, so saving cannot feed back into itself', () => {
		// Stored from an earlier version of the note where the line was **$x = 1**.
		for (const stored of [1, 2, 3]) {
			const ev = evaluateNote(scan('**$x = $x + 1**'), context({ x: stored }))
			expect('error' in ev.finalValues.get('x')!).toBe(true)
		}
		const loop = evaluateNote(scan('**$a = $b + 1** **$b = $a**'), context({ a: 5, b: 5 }))
		expect('error' in loop.finalValues.get('a')!).toBe(true)
		expect('error' in loop.finalValues.get('b')!).toBe(true)
		const viaReference = evaluateNote(scan('**$x = {{$x}} + 1**'), context({ x: 1 }))
		expect('error' in viaReference.finalValues.get('x')!).toBe(true)
		for (const ownName of ['{{Budget$x}}', '{{Budget:$x}}', '{{Budget\\$x}}']) {
			const viaOwnName = evaluateNote(scan(`**$x = ${ownName} + 1**`), context({ x: 1 }))
			expect('error' in viaOwnName.finalValues.get('x')!).toBe(true)
		}
		for (const ownVariables of ['{{variables}}', '{{Variables}}', '{{Budget:variables}}', '{{variables exact}}', '{{Budget:Variables Exact}}']) {
			const ev = evaluateNote(
				scan(`**$x = ${ownVariables} + 1** **$all = ${ownVariables}**`),
				context({ x: 1 }, { '|property|variables': { $x: 1 }, '|property|Variables': { $x: 1 }, '|property|variables exact': '1', 'Budget|property|Variables Exact': '1' })
			)
			expect('error' in ev.finalValues.get('x')!).toBe(true)
			expect('error' in ev.finalValues.get('all')!).toBe(true)
		}
		const afterAssignment = evaluateNote(scan('**$x = 1** **$x = {{Budget$x}} + 1**'), context({ x: 40 }))
		expect(afterAssignment.finalValues.get('x')).toEqual({ value: 2 })
	})
})
