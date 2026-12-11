import { describe, expect, test } from 'bun:test'
import { keptAsText, readLiteral, splitInput, unwrapEmphasis } from './input'
import { valueOf, workbookWith } from './workbook-fixture'

/** The looks an input's emphasis gives, outermost first. */
const marksOf = (input: string) => unwrapEmphasis(input).layers.map((layer) => layer.mark)
/** What is inside an input's emphasis. */
const contentOf = (input: string) => {
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}

describe('emphasis round a whole input', () => {
	test('each Markdown marker is one look, nested ones peel in turn', () => {
		expect(marksOf('**5**')).toEqual(['bold'])
		expect(marksOf('__5__')).toEqual(['bold'])
		expect(marksOf('*5*')).toEqual(['italic'])
		expect(marksOf('_5_')).toEqual(['italic'])
		expect(marksOf('~~5~~')).toEqual(['strike'])
		expect(marksOf('==5==')).toEqual(['highlight'])
		expect(marksOf('***x***')).toEqual(['bold', 'italic'])
		expect(marksOf('**~~5~~**')).toEqual(['bold', 'strike'])
		expect(contentOf('**~~5~~**')).toBe('5')
		expect(contentOf('  **5**  ')).toBe('5')
	})

	test('emphasis on part of the text, or not Markdown emphasis at all, wraps nothing', () => {
		for (const input of ['**Total** for May', '**a** and **b**', '** 5**', '**5 **', '****', '**x*', '*x**', '5', '* item *', '2*3*']) {
			expect(marksOf(input)).toEqual([])
			expect(contentOf(input)).toBe(input)
		}
	})

	test('a formula inside keeps its `*`: `*=A1*B1*` is an italic formula', () => {
		expect(marksOf('*=A1*B1*')).toEqual(['italic'])
		expect(contentOf('*=A1*B1*')).toBe('=A1*B1')
		expect(marksOf('***=A1*B1***')).toEqual(['bold', 'italic'])
	})

	test('long runs of markers read in linear time (each layer asks what is inside it, once)', () => {
		// Asked afresh at every layer, 60 `_` took over a second and 68 four; these would never finish.
		const inputs = ['_'.repeat(200), '*'.repeat(200), `${'_'.repeat(100)}x${'_'.repeat(100)}`, `${'*'.repeat(100)}x${'*'.repeat(100)}`, '*_'.repeat(100), '**__'.repeat(50), `${'*_'.repeat(100)}=A1${'_*'.repeat(100)}`]
		unwrapEmphasis('**5**')
		for (const input of inputs) {
			const started = performance.now()
			unwrapEmphasis(input)
			splitInput(input)
			readLiteral(input)
			expect(performance.now() - started).toBeLessThan(5)
		}
		expect(marksOf('__x__')).toEqual(['bold'])
		expect(marksOf('______')).toEqual([])
	})

	test('one marker character repeated is that text, with no emphasis', () => {
		for (const input of ['*****', '_____', '~~~~~', '=====', '***', '  _____  ']) {
			expect(marksOf(input)).toEqual([])
			expect(contentOf(input)).toBe(input)
		}
		const book = workbookWith({ A1: '_____', A2: '*****', B1: '=LEN(A1)', B2: '=LEN(A2)' })
		expect(valueOf(book, 'A1')).toBe('_____')
		expect(valueOf(book, 'B1')).toBe(5)
		expect(valueOf(book, 'B2')).toBe(5)
	})

	test('a bare `=` inside markers is text, not an empty formula', () => {
		expect(splitInput('*=*').kind).toBe('literal')
		expect(splitInput('**=**').kind).toBe('literal')
		expect(readLiteral('**=**').value).toBe('=')
		expect(splitInput('*=1*').kind).toBe('formula')
		expect(valueOf(workbookWith({ A1: '*=*', A2: '**=**' }), 'A1')).toBe('=')
	})
})

describe('inputs read through their emphasis', () => {
	test('a wrapped formula and a wrapped named cell are formulas, their expression inside the markers', () => {
		const input = '**$test =SUM(B4:B6)**'
		const shape = splitInput(input)
		expect(shape).toEqual({ kind: 'formula', name: 'test', start: 9, end: 19 })
		expect(input.slice(shape.start, shape.end)).toBe('SUM(B4:B6)')
		expect(splitInput('**=SUM(B4:B6)**')).toEqual({ kind: 'formula', start: 3, end: 13 })
	})

	test('a trailing ` =` (the note form that shows the result) is left out of the expression', () => {
		const input = '**$test =SUM(B4:B6) =**'
		const shape = splitInput(input)
		expect(shape.kind === 'formula' && input.slice(shape.start, shape.end)).toBe('SUM(B4:B6) ')
		const plain = '=A1 ='
		const plainShape = splitInput(plain)
		expect(plain.slice(plainShape.start, plainShape.end)).toBe('A1 ')
		// Without a space it's a comparison left unfinished, not the note form.
		expect(splitInput('=A1>=')).toEqual({ kind: 'formula', start: 1, end: 5 })
	})

	test('wrapped typed input reads as what is inside: numbers, percents, dates and text', () => {
		expect(readLiteral('**123**').value).toBe(123)
		expect(readLiteral('*15%*')).toEqual({ value: 0.15, format: { kind: 'percent', decimals: 0 } })
		expect(readLiteral('**~~5~~**').value).toBe(5)
		expect(readLiteral('==hello==').value).toBe('hello')
		expect(readLiteral("**'5**").value).toBe('5')
		expect(readLiteral('**Total** for May').value).toBe('**Total** for May')
		expect(readLiteral(' hello').value).toBe(' hello')
	})
})

describe('a workbook reads wrapped cells by their values', () => {
	test('SUM counts a bold number, and a bold formula calculates', () => {
		const book = workbookWith({ B4: '**123**', B5: '*7*', B6: '==10==', A1: '**=SUM(B4:B6)**' })
		expect(valueOf(book, 'B4')).toBe(123)
		expect(valueOf(book, 'A1')).toBe(140)
	})

	test("the note's bold named cell defines its variable, with or without the closing ` =`", () => {
		const book = workbookWith({ B4: '1', B5: '2', B6: '3', A1: '**$test =SUM(B4:B6)**', A2: '=$test*10', C1: '**$shown =SUM(B4:B6) =**', C2: '=$shown+1' })
		expect(valueOf(book, 'A1')).toBe(6)
		expect(valueOf(book, 'A2')).toBe(60)
		expect(valueOf(book, 'C1')).toBe(6)
		expect(valueOf(book, 'C2')).toBe(7)
		expect(book.namedCells().map((cell) => cell.name)).toEqual(['test', 'shown'])
	})

	test('text with emphasis on only part of it stays that text', () => {
		const book = workbookWith({ A1: '**Total** for May', A2: '**hello**', B1: '=A2="hello"' })
		expect(valueOf(book, 'A1')).toBe('**Total** for May')
		expect(valueOf(book, 'A2')).toBe('hello')
		expect(valueOf(book, 'B1')).toBe(true)
	})
})

describe('cells read formatted text as a note does', () => {
	test('emphasis inside an assignment makes the cell formatted text, not a formula to fail', () => {
		expect(splitInput('$c = **SUM(B4:B6)** =').kind).toBe('literal')
		expect(splitInput('$c = ~~1~~').kind).toBe('literal')
		// Present/absent pair: without the markers it is a named cell, and `*` multiplies.
		expect(splitInput('$c = SUM(B4:B6) =')).toMatchObject({ kind: 'formula', name: 'c', asks: true })
		expect(splitInput('$c = 2*3*4')).toMatchObject({ kind: 'formula', name: 'c' })
		// Emphasis round the whole assignment is still looked through.
		expect(splitInput('**$c = SUM(B4:B6) =**')).toMatchObject({ kind: 'formula', name: 'c', asks: true })
	})

	test("a leading ' keeps a cell as text, read inside emphasis; one after a space is no such mark", () => {
		expect(keptAsText("'{{=1}}")).toBe(true)
		expect(keptAsText("**'{{=1}}**")).toBe(true)
		expect(splitInput("'{{=1}}").kind).toBe('literal')
		// Without emphasis the text is read as is: ` '{{=1}}` starts with a space, and its `{{=1}}` is worked out.
		expect(keptAsText(" '{{=1}}")).toBe(false)
		expect(splitInput(" '{{=1}}")).toEqual({ kind: 'template', start: 0, end: 8, parts: [{ from: 2, to: 8, start: 5, end: 6 }] })
		expect(keptAsText(undefined)).toBe(false)
	})

	test('a leftover `==` that is no highlight is text, not a formula', () => {
		expect(splitInput('==$e = 2 ==').kind).toBe('literal')
		expect(splitInput('== 5').kind).toBe('literal')
		expect(splitInput('==5==')).toMatchObject({ kind: 'literal' })
		expect(splitInput('=5').kind).toBe('formula')
		expect(splitInput('==A1*2==').kind).not.toBe('formula')
	})
})

describe('emphasis round a named cell is only its look', () => {
	test('italic, struck or highlighted, a named cell stays named (Ctrl+I must not delete a variable)', () => {
		for (const input of ['*$x = 1*', '~~$x = 1~~', '==$x = 1==', '**~~$x = 1 =~~**', '__$x = 1 =__', '$x = 1']) expect(splitInput(input)).toMatchObject({ kind: 'formula', name: 'x' })
	})
})
