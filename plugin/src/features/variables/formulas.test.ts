import { describe, expect, test } from 'bun:test'
import type { App, TFile } from 'obsidian'
import { drawingBlock } from '../drawings/format'
import type { BoxElement } from '../drawings/model'
import type { SheetRangeReference } from '../sheets/address'
import { evaluateNote, type NoteContext } from './evaluate'
import { findFormulas } from './query'
import { answerText } from './render'
import { scan } from './scan'
import { VariablesService } from './service'

const noOutside: NoteContext = { external: () => ({ error: 'No such' }), isThisNote: () => false }

/** Each calculation and formula in a note with what is shown after it (`null`: nothing), or its error. */
function shown(text: string, context: NoteContext = noOutside): string[] {
	return evaluateNote(scan(text), context).answers.map((answer) => {
		const kind = answer.query.formula ? 'formula' : 'maths'
		const after = 'error' in answer.result ? `error: ${answer.result.error}` : JSON.stringify(answerText(answer))
		return `${kind} ${answer.query.expression} → ${after}`
	})
}

describe('finding formulas in a line', () => {
	const found = (line: string) => findFormulas(line).map((f) => line.slice(f.expressionStart, f.expressionEnd))

	test('at the start of a line, after list, quote and heading markers, a space or bold', () => {
		expect(found('=SUM(123+24)')).toEqual(['=SUM(123+24)'])
		expect(found('- =ROUND(2.345, 2)')).toEqual(['=ROUND(2.345, 2)'])
		expect(found('> =1+2')).toEqual(['=1+2'])
		expect(found('## =1+2')).toEqual(['=1+2'])
		expect(found('Total: =ROUND($t, 2)')).toEqual(['=ROUND($t, 2)'])
		expect(found('**=SUM(1, 2)** done')).toEqual(['=SUM(1, 2)'])
		expect(found('**Total: =SUM(1, 2)**')).toEqual(['=SUM(1, 2)'])
		expect(found('| =SUM(1;2) | =3*3 |')).toEqual(['=SUM(1;2)', '=3*3'])
	})

	test('not mid-word, not with a space after the =, not a lone value, not prose', () => {
		expect(found('a=1+2')).toEqual([])
		expect(found('a = 1 + 2')).toEqual([])
		expect(found('=4')).toEqual([])
		expect(found('x =y and so on')).toEqual([])
		expect(found('=SUM(1,')).toEqual([])
		expect(found('2 + 2 =')).toEqual([])
		expect(found('a == b')).toEqual([])
		// A note has no cells, so a plain cell address is prose; `$Q1` stays a formula, to explain itself.
		expect(found('Meeting =10:30')).toEqual([])
		expect(found('ratio =1:2')).toEqual([])
		expect(found('Set the cell to =B2')).toEqual([])
		expect(found('=$Q1 + 1')).toEqual(['=$Q1 + 1'])
	})

	test('ending in ` =` asks for the answer; a written answer after the last ` = ` is just the answer', () => {
		const [asking] = findFormulas('=SUM(1, 2) =')
		expect(asking).toMatchObject({ expression: '=SUM(1, 2)', withEquals: false, written: false, answerAt: 12, needsSpace: true })
		const [written] = findFormulas('=SUM(123+24) = 147')
		expect(written).toMatchObject({ expression: '=SUM(123+24)', written: true })
		// Without spaces, `=` is a comparison.
		const [comparison] = findFormulas('=$a=3')
		expect(comparison).toMatchObject({ expression: '=$a=3', withEquals: true, written: false })
		// An `=` inside text or brackets is not a written answer.
		expect(findFormulas('=IF($a = 1, "x = y", 2)')[0]).toMatchObject({ expression: '=IF($a = 1, "x = y", 2)', written: false })
	})
})

describe('formulas in a note', () => {
	test('the answer shows after the formula as ` = 147`, or after a closing `=`', () => {
		expect(shown('=SUM(123+24)')).toEqual(['formula =SUM(123+24) → " = 147"'])
		expect(shown('=SUM(123+24) =')).toEqual(['formula =SUM(123+24) → " 147"'])
		expect(shown('=SUM(123+24) = ')).toEqual(['formula =SUM(123+24) → "147"'])
		expect(shown('=1 < 2')).toEqual(['formula =1 < 2 → " = TRUE"'])
	})

	test('a written answer is read, not shown again', () => {
		expect(shown('=SUM(123+24) = 147')).toEqual(['formula =SUM(123+24) → null'])
		expect(shown('=SUM(123+24) = 5')).toEqual(['formula =SUM(123+24) → null'])
	})

	test('variables as of the formula’s place in the note', () => {
		const note = '=$total * 2\n**$total = 100**\n=ROUND($total * 1.25, 2)\n**$total = 4**\n=$total & " left"'
		expect(shown(note)).toEqual([
			'formula =$total * 2 → error: $total is not assigned above this line',
			'formula =ROUND($total * 1.25, 2) → " = 125"',
			'formula =$total & " left" → " = 4 left"'
		])
	})

	test('a formula ending in ` =` is answered once, as a formula, not also as note maths', () => {
		const vars = '**$a = 10** **$b = 20**\n'
		expect(shown(`${vars}=$a + $b =`)).toEqual(['formula =$a + $b → " 30"'])
		expect(shown(`${vars}\`\`\`\n=$a + $b =\n\`\`\``)).toEqual(['formula =$a + $b → " 30"'])
		// No maths (`%` is a percentage, rule 3): the formula says what to write, and no part of it answers alone.
		expect(shown(`${vars}=$a % 3 + $b =`)).toEqual(['formula =$a % 3 + $b → error: % is a percentage (50% is 0.5). For the remainder, write MOD($a, 3)'])
		expect(shown(`${vars}Total: =$a + $b =`)).toEqual(['formula =$a + $b → " 30"'])
	})

	test("an unknown function in a sentence isn't part of a calculation", () => {
		expect(shown('f(2) + 3 * 4 =')).toEqual(['maths 3 * 4 → " 12"'])
		expect(shown('ROUND(2.5) + 3 * 4 =')).toEqual(['maths ROUND(2.5) + 3 * 4 → " 15"'])
	})

	test('a formula and a calculation read alike: `%` is a percentage in both, and between operands it names MOD', () => {
		expect(shown('10% * 3 =\n=10% * 3')).toEqual(['maths 10% * 3 → " 0.3"', 'formula =10% * 3 → " = 0.3"'])
		expect(shown('10 % 3 =')).toEqual(['maths 10 % 3 → error: % is a percentage (50% is 0.5). For the remainder, write MOD(10, 3)'])
	})

	test('not in code or comments, but in plain code blocks', () => {
		expect(shown('`=SUM(1, 2)` %%=SUM(1, 2)%%')).toEqual([])
		expect(shown('```js\n=SUM(1, 2)\n```')).toEqual([])
		expect(shown('```\n=SUM(1, 2)\n$v = SUM(1, 2)\n```')).toEqual(['formula =SUM(1, 2) → " = 3"'])
	})

	test('an error has no answer', () => {
		expect(shown('=FOO(1)')).toEqual(["formula =FOO(1) → error: Unknown function: 'FOO'."])
		expect(shown('=1/0')).toEqual(['formula =1/0 → error: Division by zero'])
	})

	test('a cell-shaped name is the variable in a note, which has no cells (rule 14), and {{$Q1}} reads it too', () => {
		expect(shown('**$Q1 = 3**\n=$Q1 + 1\n={{$Q1}} + 1')).toEqual(['formula =$Q1 + 1 → " = 4"', 'formula ={{$Q1}} + 1 → " = 4"'])
	})
})

describe('assignments with functions', () => {
	const values = (text: string) =>
		Object.fromEntries([...evaluateNote(scan(text), noOutside).finalValues].map(([name, result]) => [name, 'value' in result ? result.value : result.error]))

	test('the value is note maths with functions', () => {
		expect(values('**$a = 2** **$b = 4** **$var =AVERAGE($a, $b)**')).toEqual({ a: 2, b: 4, var: 3 })
		expect(values('`$r = ROUND(2.345; 2)`')).toEqual({ r: 2.35 })
		expect(values('```\n$s = SUM(1, 2, 3)\n```')).toEqual({ s: 6 })
		// An unknown name isn't a function: the value stays text, as before functions existed (rule 2).
		expect(values('**$t = FOO(1)**')).toEqual({ t: 'FOO(1)' })
	})

	test("an assignment's `=` never starts a formula", () => {
		expect(shown('**$var =AVERAGE(2, 4)**')).toEqual([])
		expect(shown('**$x+2 =3**')).toEqual([])
	})

	test('an earlier `=` that is an assignment or a word leaves the calculation after it alone', () => {
		// Both answered before functions existed, and must still be.
		expect(shown('**$a =5** so $a * 2 =')).toEqual(['maths $a * 2 → " 10"'])
		expect(shown('Said =yes, so 2 + 2 =')).toEqual(['maths 2 + 2 → " 4"'])
	})

	test('an assignment ending in `=` shows its value, a written one is read', () => {
		expect(shown('**$v = ROUND(2.345, 2) =**')).toEqual(['maths ROUND(2.345, 2) → " 2.35"'])
		// No space after the assignment's `=` (the way a sheet formula is written) works the same.
		expect(shown('**$value =SUM(1,2,3) =**')).toEqual(['maths SUM(1,2,3) → " 6"'])
		// Only an assignment's `=` lets a calculation start straight after it; prose and URLs still don't.
		expect(shown('width=3*4 =')).toEqual([])
		expect(shown('see url?x=1+2 =')).toEqual([])
		expect(shown('a=5+1 =')).toEqual([])
		expect(shown('**$a = 4** and **$value =$a * 2 =**')).toEqual(['maths $a * 2 → " 8"'])
		expect(values('**$v = ROUND(2.345, 2) = 2.35**')).toEqual({ v: 2.35 })
	})

	test('equations with functions are solved', () => {
		expect(values('**ABS($x) + 2 = 5**')).toEqual({ x: 3 })
	})

	test('a cell-shaped name still assigns', () => {
		expect(values('**$Q1 = 3**')).toEqual({ Q1: 3 })
	})
})

describe('formulas in drawings', () => {
	const box = (text: string): BoxElement => ({ id: 'a', type: 'text', x: 0, y: 0, w: 100, h: 20, text })

	test('a drawing text with =SUM(1,2) gets 3, through the same scanner', () => {
		const s = scan(drawingBlock({ version: 1, elements: [box('=SUM(1,2)')] }))
		const [query] = s.drawings![0].texts[0].scan.queries
		expect(query).toMatchObject({ expression: '=SUM(1,2)', formula: true, withEquals: true })
		expect(evaluateNote(s, noOutside).answer(query)).toEqual({ value: 3 })
	})

	test("a drawing's formula sees the variables above it", () => {
		const s = scan(`**$n = 2**\n\n${drawingBlock({ version: 1, elements: [box('=SUM(1,2) * $n')] })}`)
		const [query] = s.drawings![0].texts[0].scan.queries
		expect(evaluateNote(s, noOutside).answer(query)).toEqual({ value: 6 })
	})
})

describe("other notes' cells, through the service", () => {
	type FakeFile = { path: string; extension: string; basename: string }
	const file = (name: string): FakeFile => ({ path: `${name}.md`, extension: 'md', basename: name })
	const files: Record<string, FakeFile> = { Budget: file('Budget'), Notes: file('Notes'), Here: file('Here') }
	const app = {
		vault: { getFileByPath: (path: string) => Object.values(files).find((f) => f.path === path) ?? null },
		metadataCache: {
			getFirstLinkpathDest: (link: string) => files[link] ?? null,
			getFileCache: (f: FakeFile) => ({ frontmatter: f === files.Notes ? { A4: 'a property' } : {} })
		}
	} as unknown as App

	// Budget's column A holds 1, 2, 3, … and column B ten times that.
	const cellAt = (row: number, col: number) => (row + 1) * (col === 0 ? 1 : 10)
	const service = new VariablesService(app)
	service.cellReader = (f: TFile, cells: SheetRangeReference) => {
		if (f.path !== 'Budget.md') return null
		const { start, end } = cells.range
		const rows: number[][] = []
		for (let r = start.row; r <= end.row; r++) {
			const row: number[] = []
			for (let c = start.col; c <= end.col; c++) row.push(cellAt(r, c))
			rows.push(row)
		}
		return { value: rows.length === 1 && rows[0].length === 1 ? rows[0][0] : rows, from: f.path }
	}
	const context = service.contextFor('Here.md')

	test('a cell, a range and a property of a note that is no spreadsheet', () => {
		const note = '{{Budget:A4}}\n{{Budget:A1:B2}}\n{{Notes:A4}}'
		const evaluation = evaluateNote(scan(note), context)
		const refs = scan(note).references.map((r) => evaluation.resolve(r.target, r.start))
		expect(refs.map((r) => ('value' in r ? r.value : r.error))).toEqual([4, [[1, 10], [2, 20]], 'a property'])
	})

	test('in maths, formulas and assignments, with and without braces', () => {
		const note = [
			'{{Budget:A6}} * 2 =',
			'=SUM({{Budget:A4:A6}})',
			'=SUM(Budget:A4:A6) =',
			'=SUM(Budget:B1:B2) / {{Budget:A2}}',
			'**$total = SUM({{Budget:A1:A3}})**',
			'=$total + 1'
		].join('\n')
		expect(shown(note, context)).toEqual([
			'maths {{Budget:A6}} * 2 → " 12"',
			'formula =SUM({{Budget:A4:A6}}) → " = 15"',
			'formula =SUM(Budget:A4:A6) → " 15"',
			'formula =SUM(Budget:B1:B2) / {{Budget:A2}} → " = 15"',
			'formula =$total + 1 → " = 7"'
		])
	})

	test('without braces, a note name must have no spaces or `/`; a missing note is an error', () => {
		expect(shown('=SUM(Missing:A1:A2)', context)).toEqual(['formula =SUM(Missing:A1:A2) → error: No note "Missing"'])
		expect(shown('=SUM(My Budget:A1:A2)', context)).toEqual([])
	})
})

describe("an assignment's value written as a formula with its own =", () => {
	/** Each variable's value at the end of the note, or its error. */
	const values = (text: string) =>
		Object.fromEntries(
			[...evaluateNote(scan(text), noOutside).finalValues].map(([name, r]) => [name, 'value' in r ? r.value : { error: r.error }])
		)

	test("follows the formula rules: % is percent, & joins text, comparisons work", () => {
		expect(values('**\\$tax = =10%**')).toEqual({ tax: 0.1 })
		expect(values('\\$greeting = ="Hi " & "there"')).toEqual({ greeting: 'Hi there' })
		expect(values('`$ok = =2>1`')).toEqual({ ok: true })
		expect(values('```\n$n = =SUM(1;2)\n```')).toEqual({ n: 3 })
		expect(values('**\\$a = 4**\n**\\$b = =\\$a * 50%**')).toEqual({ a: 4, b: 2 })
	})

	test('a lone value is one too; the same value without its `=` reads alike, `%` between operands naming MOD', () => {
		expect(values('**\\$x = =4**')).toEqual({ x: 4 })
		expect(values('**\\$r = 10 % 3**')).toEqual({ r: { error: '% is a percentage (50% is 0.5). For the remainder, write MOD(10, 3)' } })
		expect(values('**\\$r = =10 % 3**')).toEqual({ r: { error: '% is a percentage (50% is 0.5). For the remainder, write MOD(10, 3)' } })
		// Asking with ` =` changes nothing: the value is the refusal, not the text.
		expect(values('**\\$r = 10 % 3 =**')).toEqual({ r: { error: '% is a percentage (50% is 0.5). For the remainder, write MOD(10, 3)' } })
		expect(values('**\\$p = 50%**')).toEqual({ p: 0.5 })
	})

	test('asking with ` =` shows its answer, and an answer written after ` = ` is just the answer', () => {
		expect(shown('**\\$tax = =10% =**')).toEqual(['formula =10% → " 0.1"'])
		expect(values('**\\$tax = =10% =**')).toEqual({ tax: 0.1 })
		expect(shown('**\\$tax = =10% = 0.1**')).toEqual(['formula =10% → null'])
		expect(values('**\\$tax = =10% = 0.1**')).toEqual({ tax: 0.1 })
		expect(shown('```\n$tax = =10% =\n```')).toEqual(['formula =10% → " 0.1"'])
		// Without the asking `=` nothing is shown, as for any assignment.
		expect(shown('**\\$tax = =10%**')).toEqual([])
	})

	test('needs a space before its =: `$a ==3` and `$a == $b` compare, they assign nothing', () => {
		expect(values('**\\$a ==3**')).toEqual({})
		expect(values('\\$a == \\$b')).toEqual({})
		expect(values('**\\$a = =yes**')).toEqual({})
	})

	test('a value starting with = that is no formula stays text, as before', () => {
		expect(values('**\\$x = ==3**')).toEqual({ x: '==3' })
	})
})

describe('comparisons in calculations and assignments', () => {
	test('a calculation answers TRUE or FALSE, written as in Sheets', () => {
		expect(shown('**\\$a = 2**\n**\\$b = 5**\n\\$a < \\$b + 1 =')).toEqual(['maths \\$a < \\$b + 1 → " TRUE"'])
		expect(shown('**\\$a = 2**\n\\$a >= 3 =')).toEqual(['maths \\$a >= 3 → " FALSE"'])
	})

	test('an assignment of a comparison asks with ` =` like any other', () => {
		const text = '**\\$a = 2**\n**\\$ok = \\$a >= 2 =**'
		expect(shown(text)).toEqual(['maths \\$a >= 2 → " TRUE"'])
		expect(evaluateNote(scan(text), noOutside).finalValues.get('ok')).toEqual({ value: true })
	})

	test('a line comparing is no equation to solve', () => {
		expect(scan('**$a < $b = 3**').equations).toEqual([])
		expect(scan('```\n$a + 1 > 2 = $b\n```').equations).toEqual([])
		expect(scan('**$x + 2 = 3**').equations).toHaveLength(1)
	})
})

describe('calculations in plain code blocks', () => {
	test('are marked with their block and line number, so Reading view shows each answer at its line', () => {
		const note = '```\n2 + 2 =\n\n=SUM(1, 2)\n```\n3 + 3 =\n> ```\n> 1 + 1 =\n> ```'
		const queries = scan(note).queries
		const first = note.indexOf('2 + 2')
		const quoted = note.indexOf('1 + 1')
		expect(queries.map((q) => [q.expression, q.inCode ?? null])).toEqual([
			['2 + 2', { block: first, line: 0 }],
			['=SUM(1, 2)', { block: first, line: 2 }],
			['3 + 3', null],
			['1 + 1', { block: quoted, line: 0 }]
		])
	})
})

describe("a drawing's texts read what calculations now read", () => {
	const box = (text: string): BoxElement => ({ id: 'a', type: 'text', x: 0, y: 0, w: 100, h: 20, text })

	test('comparisons, E notation, TRUE and an assignment written as a formula', () => {
		const texts = ['**$tax = =10%**', '1e3 * $tax =', '$tax < 1 =', 'IF(TRUE, 1, 2) =']
		const s = scan(drawingBlock({ version: 1, elements: texts.map((text, i) => ({ ...box(text), id: `t${i}`, y: i * 30 })) }))
		const evaluation = evaluateNote(s, noOutside)
		const answers = s.drawings![0].texts.flatMap((t) => t.scan.queries).map((q) => evaluation.answer(q))
		expect(answers).toEqual([{ value: 100 }, { value: true }, { value: 1 }])
		expect(evaluation.finalValues.get('tax')).toEqual({ value: 0.1 })
	})
})
