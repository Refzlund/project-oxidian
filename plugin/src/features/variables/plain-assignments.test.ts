import { describe, expect, test } from 'bun:test'
import { drawingBlock } from '../drawings/format'
import type { BoxElement, Drawing } from '../drawings/model'
import { Workbook } from '../sheets/engine/workbook'
import { parseSheet, sheetBlock } from '../sheets/format'
import { emptySpreadsheet } from '../sheets/model'
import { evaluateNote, type NoteContext } from './evaluate'
import { nextVariables } from './frontmatter'
import { opensInlineMaths } from './inline'
import { scan } from './scan'

/*
	A plain assignment, `$x = 3` without bold, counts when it starts its line (after list, quote, task and
	heading markers) and runs to the line's end. Everything a bold one does, a plain one does too.
*/

const context: NoteContext = {
	external: () => ({ error: 'No such' }),
	isThisNote: () => false
}

/** Each assignment as `name=expression@source`. */
const names = (text: string) => scan(text).assignments.map((a) => `${a.name}=${a.expression}@${a.source}`)
const values = (text: string) => Object.fromEntries(evaluateNote(scan(text), context).finalValues)

describe('plain assignments', () => {
	test('a line of its own, after list, numbered, quote, task and heading markers', () => {
		const text = [
			'$a = 1',
			'- $b = 2',
			'* $c = 3',
			'1. $d = 4',
			'> $e = 5',
			'> - [ ] $f = 6',
			'- [x] $g = 7',
			// Going on with the line above's paragraph, so escaped as auto-escape types it (see "two lines in a row").
			'  \\$h = 8',
			'# $i = 9',
			'\\$j = 10'
		].join('\n')
		expect(names(text)).toEqual([
			'a=1@plain',
			'b=2@plain',
			'c=3@plain',
			'd=4@plain',
			'e=5@plain',
			'f=6@plain',
			'g=7@plain',
			'h=8@plain',
			'i=9@plain',
			'j=10@plain'
		])
	})

	test('its range runs from the $ to the end of the line, without trailing spaces', () => {
		const text = 'Intro\n- \\$total = $a + $b   \r\nNext'
		const [a] = scan(text).assignments
		expect(text.slice(a.start, a.end)).toBe('\\$total = $a + $b')
	})

	test('values, functions, references and units work as in bold', () => {
		// As typed with auto-escape on: `\$` inside `{{`, after `(` and starting a line going on with the paragraph
		// (see escape.ts), so no `$` closes inline maths.
		const text = [
			'$width = 4',
			'\\$height = 3',
			'\\$area = $width * $height',
			'\\$avg = AVERAGE(\\$width, $height)',
			'\\$copy = {{\\$area}}'
		].join('\n')
		expect(values(text)).toEqual({
			width: { value: 4 },
			height: { value: 3 },
			area: { value: 12 },
			avg: { value: 3.5 },
			copy: { value: 12 }
		})
		expect(values('$len = 2 m + 30 cm')).toEqual(values('**$len = 2 m + 30 cm**'))
		expect(values('$name = Arthur')).toEqual({ name: { value: 'Arthur' } })
	})

	test('asking for the answer, and the answer written', () => {
		const asking = scan('$v = 2 + 3 =')
		expect(asking.assignments.map((a) => a.expression)).toEqual(['2 + 3'])
		expect(evaluateNote(asking, context).answers.map((a) => a.result)).toEqual([{ value: 5 }])
		const written = scan('$v = 2 + 3 = 5')
		expect(written.assignments.map((a) => a.expression)).toEqual(['2 + 3'])
		expect(written.queries).toEqual([])
	})

	test("the assignment's = never starts a formula or a stray calculation", () => {
		const s = scan('$v =AVERAGE(2, 4)\n\\$w = 1 + 1')
		expect(s.assignments.map((a) => `${a.name}=${a.expression}`)).toEqual(['v=AVERAGE(2, 4)', 'w=1 + 1'])
		expect(s.queries).toEqual([])
		expect(values('$v =AVERAGE(2, 4)')).toEqual({ v: { value: 3 } })
	})

	test('saved to the variables property like a bold one', () => {
		expect(nextVariables({ variables: undefined, exact: undefined }, evaluateNote(scan('$total = 2 * 3'), context).finalValues)).toEqual({
			variables: { $total: 6 },
			exact: null
		})
	})

	test('later lines see it; lines above do not', () => {
		const answers = evaluateNote(scan('$x + 1 =\n\n$x = 2\n\n$x + 1 ='), context).answers.map((a) => 'value' in a.result)
		expect(answers).toEqual([false, true])
	})

	test('maths on the very next line, as Live Preview shows it: the line declares and the maths asks', () => {
		// Arthur's note (2026-12-16), no blank line between. Reading view pairs the two lines' `$` into one formula;
		// Live Preview, where notes are written, reads maths within a line, so the first line is an assignment.
		const note = '$a = 2\n$a^2+2=$\n'
		const noteScan = scan(note)
		expect(names(note)).toEqual(['a=2@plain'])
		expect(noteScan.maths?.map((m) => note.slice(m.from, m.to))).toEqual(['$a^2+2=$'])
		expect(values(note)).toEqual({ a: { value: 2 } })
		expect(evaluateNote(noteScan, context).answers.map((a) => a.result)).toEqual([{ value: 6 }])
		// Bold declares there as it always did, with the same answer.
		expect(evaluateNote(scan('**$a = 2**\n$a^2+2=$\n'), context).answers.map((a) => a.result)).toEqual([{ value: 6 }])
	})

	test('maths in the paragraphs before such lines is read as before', () => {
		// The paragraphs before the first one read apart are the same in both readings, and kept in both.
		const note = '$\\frac12$ =\n\nsee `$c = 3` and **$d = 4**\n\n$a = 1\n$b = 2\n'
		const noteScan = scan(note)
		expect(names(note)).toEqual(['c=3@code', 'd=4@bold', 'a=1@plain', 'b=2@plain'])
		expect(evaluateNote(noteScan, context).answers.map((a) => a.result)).toEqual([{ value: 0.5 }])
		expect(noteScan.maths?.map((m) => m.latex)).toEqual(['\\frac12'])
	})
})

describe('what stays prose', () => {
	test('a $ mid-line, a price, a comparison, an arrow and an empty assignment', () => {
		expect(names('Price: $x = 3')).toEqual([])
		expect(names('The total $x = 3 here')).toEqual([])
		expect(names('$5 = five dollars')).toEqual([])
		expect(names('$a == $b')).toEqual([])
		expect(names('$a => $b')).toEqual([])
		expect(names('$x =')).toEqual([])
		// `$x =` alone asks for $x's value, as before.
		expect(scan('$x =').queries.map((q) => q.expression)).toEqual(['$x'])
	})

	test('a table row, a tag and a line not starting with the assignment', () => {
		expect(names('| $x = 3 | 4 |')).toEqual([])
		expect(names('#tag $x = 3')).toEqual([])
		expect(names('*$x = 3*')).toEqual([])
		expect(names('Note: $x = 3')).toEqual([])
	})

	test('a line Obsidian shows as inline maths', () => {
		expect(names('$u = 1.66 \\times 10^{-27}kg$')).toEqual([])
		expect(names('$E = mc^2$')).toEqual([])
		// `($` closes the maths, so this line shows as maths; escaped, it is an assignment.
		expect(names('$y = ROUND($a, 2)')).toEqual([])
		expect(names('\\$y = ROUND(2.345, 2)')).toEqual(['y=ROUND(2.345, 2)@plain'])
	})

	test('a line holding code, a comment or a bold assignment is not a plain one', () => {
		expect(names('$cmd = `ls` and more')).toEqual([])
		expect(names('$x = 3 %% why %%')).toEqual([])
		// Escaped, as auto-escape writes a `$` after `**`; unescaped, `**$` would close inline maths instead.
		expect(names('$x = 3, see **\\$y = 4**')).toEqual(['y=4@bold'])
		expect(names('$x = 3, **\\$y + 1 = 5**')).toEqual([])
		expect(scan('$x = 3, **\\$y + 1 = 5**').equations).toHaveLength(1)
	})

	test('code blocks, frontmatter, comments and maths blocks are unchanged', () => {
		const text = ['---', '$fm = 1', '---', '```js', '$js = 1', '```', '```', '$block = 1', '```', '%%', '$comment = 1', '%%', '$$', '$math = 1', '$$', '<!--', '$html = 1', '-->', '$real = 1'].join('\n')
		expect(names(text)).toEqual(['block=1@block', 'real=1@plain'])
	})

	test('bold and inline code are read as before, never twice', () => {
		expect(names('**$a = 1**\n`$b = 2`\n- **$c = 3**')).toEqual(['a=1@bold', 'b=2@code', 'c=3@bold'])
	})
})

describe('opensInlineMaths', () => {
	test("as measured in Obsidian: only the next $ closes, with no space before and no digit after it", () => {
		expect(opensInlineMaths('$E = mc^2$')).toBe(true)
		expect(opensInlineMaths('$y = ROUND($a, 2)')).toBe(true)
		expect(opensInlineMaths('$total = $a + $b')).toBe(false)
		// The next `$` (before `a`) can't close, so the line's first `$` opens nothing; `$a+$` is maths of its own.
		expect(opensInlineMaths('$total = $a+$b')).toBe(false)
		expect(opensInlineMaths('$x = 3$5')).toBe(false)
		expect(opensInlineMaths('$x = 3 $')).toBe(false)
		expect(opensInlineMaths('$m = 5\\$')).toBe(false)
		expect(opensInlineMaths('\\$y = ROUND($a, 2)')).toBe(false)
	})
})

describe('plain assignments elsewhere', () => {
	const text = (id: string, y: number, t: string): BoxElement => ({ id, type: 'text', x: 0, y, w: 100, h: 20, text: t })

	test("a drawing's texts", () => {
		const drawing: Drawing = { version: 1, elements: [text('a', 0, '$x = 3'), text('b', 100, '$y = $x * 2\n$y + 1 =')] }
		const s = scan(`${drawingBlock(drawing)}\n\n$x + $y =\n`)
		expect(s.assignments.map((a) => `${a.name}@${a.source}`)).toEqual(['x@plain', 'y@plain'])
		const evaluation = evaluateNote(s, context)
		expect(evaluation.finalValues.get('y')).toEqual({ value: 6 })
		expect(evaluation.answers.at(-1)?.result).toEqual({ value: 9 })
		expect(s.drawings?.[0].texts[1].scan.queries.map((q) => q.expression)).toEqual(['$y + 1'])
	})

	test('a spreadsheet block reads a plain assignment above it', () => {
		const sheet = emptySpreadsheet()
		sheet.cells = [{ sheet: 's1', cell: 'A1', input: '$total =10 * $rate' }]
		const withSheets: NoteContext = {
			...context,
			sheetBlock: (source, resolver) => {
				const workbook = new Workbook(parseSheet(source), {
					variable: (name) => {
						const result = resolver.variable(name)
						return 'error' in result || typeof result.value !== 'number' ? undefined : result.value
					},
					reference: () => ({ error: '#REF!' })
				})
				return workbook.namedCells().map((named) => ({ name: named.name, result: { value: named.value } }))
			}
		}
		const evaluation = evaluateNote(scan(`$rate = 3\n\n${sheetBlock(sheet)}\n`), withSheets)
		expect(evaluation.finalValues.get('total')).toEqual({ value: 30 })
	})

	test('a spreadsheet block and its values section add no plain assignments', () => {
		const sheet = emptySpreadsheet()
		sheet.cells = [{ sheet: 's1', cell: 'A1', input: '$total =10' }]
		const values = '<!-- oxidian-sheet-values -->\n$shown = 1\n<!-- /oxidian-sheet-values -->'
		expect(names(`${sheetBlock(sheet)}\n${values}\n`)).toEqual([])
	})
})
