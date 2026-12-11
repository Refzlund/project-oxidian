import { describe, expect, test } from 'bun:test'
import { braceTarget, classifyBrace, findBraces, hasOptionBar } from './brace'
import { valueOf, workbookWith } from '../sheets/engine/workbook-fixture'
import { evaluateNote } from './evaluate'
import { scan } from './scan'

describe('what a {{…}} holds', () => {
	test('a formula keeps its =', () => {
		expect(classifyBrace('=SUM(1, 2)')).toEqual({ kind: 'formula', formula: '=SUM(1, 2)' })
		expect(classifyBrace(' =10% ')).toEqual({ kind: 'formula', formula: '=10%' })
	})

	test('an assignment: its name and the text after its =', () => {
		expect(classifyBrace('$total = SUM(1, 2)')).toEqual({ kind: 'assignment', name: 'total', expression: 'SUM(1, 2)' })
		expect(classifyBrace('$t=3')).toEqual({ kind: 'assignment', name: 't', expression: '3' })
	})

	test('as auto-escape types it: \\$ reads as $', () => {
		expect(classifyBrace('\\$x = 3')).toEqual({ kind: 'assignment', name: 'x', expression: '3' })
		expect(classifyBrace('=\\$a + 1')).toEqual({ kind: 'formula', formula: '=$a + 1' })
		expect(classifyBrace('\\$x = \\$a * 2')).toEqual({ kind: 'assignment', name: 'x', expression: '$a * 2' })
	})

	test('a trailing = asking for the answer is dropped; comparisons ending in = stay', () => {
		expect(classifyBrace('$x = 3 =')).toEqual({ kind: 'assignment', name: 'x', expression: '3' })
		expect(classifyBrace('$x = 3=')).toEqual({ kind: 'assignment', name: 'x', expression: '3' })
		expect(classifyBrace('=SUM(1, 2) =')).toEqual({ kind: 'formula', formula: '=SUM(1, 2)' })
		expect(classifyBrace('=$a >=')).toEqual({ kind: 'formula', formula: '=$a >=' })
		expect(classifyBrace('=$a ==')).toEqual({ kind: 'formula', formula: '=$a ==' })
	})

	test('anything else is the reference it always was', () => {
		expect(classifyBrace('$x')).toEqual({ kind: 'reference', target: { kind: 'variable', name: 'x' } })
		expect(classifyBrace('Budget:A6')?.kind).toBe('reference')
		expect(braceTarget('Note:prop')).toEqual({ kind: 'property', note: 'Note', name: 'prop' })
		expect(braceTarget('Picture|64')).toEqual({ kind: 'property', name: 'Picture', options: ['64'] })
	})

	test('nothing: empty, a bare =, an assignment without a value, a comparison or an arrow', () => {
		for (const raw of ['', ' ', '=', '= ', '$x =', '$x = =', '$x == 3', '$x => 3']) expect(classifyBrace(raw)).toBeNull()
	})
})

describe('finding {{…}}', () => {
	const raws = (text: string) => findBraces(text).map((m) => m.raw)

	test('each on a line, with its offsets', () => {
		expect(findBraces('a {{$x}} b {{=1}}')).toEqual([
			{ raw: '$x', from: 2, to: 8 },
			{ raw: '=1', from: 11, to: 17 }
		])
	})

	test('nested ones are part of the outer one', () => {
		expect(raws('{{=SUM({{Budget:A4:A6}})}} and {{$t = {{$a}} + {{$b}}}}')).toEqual([
			'=SUM({{Budget:A4:A6}})',
			'$t = {{$a}} + {{$b}}'
		])
	})

	test('never across lines, never empty, and a lone brace neither opens nor closes one', () => {
		expect(raws('{{$x\n}}')).toEqual([])
		expect(raws('{{}} {{ }}')).toEqual([])
		expect(raws('{{{a}}')).toEqual(['a'])
		expect(raws('{{x {{{a}}}}')).toEqual(['a'])
		// Unlike before nesting (which read `{{a}}` here), a `{{` right inside one is nested in it.
		expect(raws('{{{{a}}}}')).toEqual(['{{a}}'])
		// (Before arrays were read, a lone `}` ended every open `{{`, and this found `c` only.)
		expect(raws('{{a}b}} {{c}}')).toEqual(['a}b', 'c'])
		expect(raws('{{=SUM({{a}}')).toEqual(['a'])
	})
})

describe('finding {{…}} stays linear', () => {
	// Before one pass with a stack, each open `{{` searched to the line's end: 20,000 of them took 14 s.
	test('a line of 20,000 unclosed {{ and one of 20,000 closed ones', () => {
		const unclosed = '{{$x = {{'.repeat(20_000)
		const closed = '{{=1}} '.repeat(20_000)
		const started = performance.now()
		expect(findBraces(unclosed)).toEqual([])
		expect(findBraces(closed)).toHaveLength(20_000)
		scan(unclosed)
		expect(performance.now() - started).toBeLessThan(1500)
	})

	test('a scan of 100 lines of 165 references each ending in = (each line is a calculation)', () => {
		// Each start a calculation could have parses the rest of the line; finding the braces anew for
		// each `{{` in it took 7.4 s here.
		const adjacent = `${'{{a}}'.repeat(165)} =\n`.repeat(100)
		const added = `${'{{a}}+'.repeat(150)}{{a}} =\n`.repeat(100)
		const started = performance.now()
		scan(adjacent)
		expect(scan(added).queries).toHaveLength(100)
		expect(performance.now() - started).toBeLessThan(2000)
	})
})

describe('parsing maths with many {{…}} stays linear', () => {
	// Finding the braces anew for each `{{` in an expression took 16 s for 10,000 of them.
	test('an assignment adding up 5,000 references', () => {
		const note = `\\$y = ${'{{a}}+'.repeat(5000)}1`
		const started = performance.now()
		const evaluation = evaluateNote(scan(note), { external: () => ({ value: 1 }), isThisNote: () => false })
		expect(evaluation.finalValues.get('y')).toEqual({ value: 5001 })
		expect(performance.now() - started).toBeLessThan(1000)
	})
})

describe('a | in a calculation', () => {
	test('counts outside strings and nested {{…}}', () => {
		expect(hasOptionBar('3|0.00')).toBe(true)
		expect(hasOptionBar('3 \\| 2')).toBe(true)
		expect(hasOptionBar('"a|b" & 1')).toBe(false)
		expect(hasOptionBar('SUM({{Picture|64}})')).toBe(false)
		expect(hasOptionBar('"a" & {{b}} | 1')).toBe(true)
	})
})

describe('a formula’s arrays and strings inside a {{…}}', () => {
	const raws = (text: string) => findBraces(text).map((m) => m.raw)

	test('found whole: an array’s braces and braces in a string are the formula’s', () => {
		expect(raws('{{=SUM({1,2})}}')).toEqual(['=SUM({1,2})'])
		expect(raws('{{={1,2}}}')).toEqual(['={1,2}'])
		expect(raws('{{=A1&"}"}} and {{="}}{{"}}')).toEqual(['=A1&"}"', '="}}{{"'])
		// A doubled quote is a quote within the string.
		expect(raws('{{="a""}}"}}')).toEqual(['="a""}}"'])
		// Unclosed: the array's `)` never comes, or the string runs to the line's end.
		expect(raws('{{=SUM({1,2)')).toEqual([])
		expect(raws('{{=A1&"}}')).toEqual([])
	})

	test('in a note: worked out, and an unclosed one stays text', () => {
		const shown = (note: string) => {
			const noteScan = scan(note)
			const evaluation = evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false })
			return noteScan.references.map((r) => evaluation.resolve(r.target, r.start))
		}
		expect(shown('{{=SUM({1,2})}}')).toEqual([{ value: 3 }])
		expect(shown('{{="a"&"}"}}')).toEqual([{ value: 'a}' }])
		expect(scan('{{=SUM({1,2)').references).toEqual([])
	})

	test('linear: many lines of strings left open, and a line of arrays never closed', () => {
		const strings = '{{="a\n'.repeat(20_000)
		const arrays = `${'{{=SUM({1,'.repeat(20_000)}}}`
		const started = performance.now()
		expect(findBraces(strings)).toEqual([])
		expect(findBraces(arrays)).toEqual([])
		expect(performance.now() - started).toBeLessThan(1000)
	})

	test('in a cell: worked out, and an unclosed one stays text', () => {
		const book = workbookWith({ A1: 'x', B1: '{{=SUM({1,2})}}', B2: '{{=A1&"}"}}', B3: '{{=SUM({1,2)' })
		expect(valueOf(book, 'B1')).toBe(3)
		expect(valueOf(book, 'B2')).toBe('x}')
		expect(valueOf(book, 'B3')).toBe('{{=SUM({1,2)')
	})
})
