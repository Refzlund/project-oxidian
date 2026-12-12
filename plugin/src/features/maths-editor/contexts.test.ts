import { describe, expect, test } from 'bun:test'
import { Text } from '@codemirror/state'
import { useTestDom, window } from './test-dom'

/*
	Maths inside quotes, lists and table cells: the marks Markdown puts in a formula's lines, and `|` in
	a table cell. Pure functions first, then fields in a note through the editor.
*/

useTestDom()
const { isTableCell, noteLatex, quoteDepth, tableCellLatex, withLineStarts } = await import('./contexts')
const { formulasIn } = await import('./formulas')
const { editor, fieldsOf, focusLeaves, hostsOf, keyInNote, typeInField } = await import('./test-editor')
type View = import('./test-editor').View

/** A display formula over `doc` from its first `$$` to its last, as Obsidian's parser marks it. */
function displayFormula(doc: string) {
	const from = doc.indexOf('$$')
	const closing = doc.lastIndexOf('$$')
	return { from, to: closing + 2, innerFrom: from + 2, innerTo: closing, display: true }
}

/** What a field reads of the display formula in `doc`. */
const read = (doc: string) => noteLatex(Text.of(doc.split('\n')), displayFormula(doc)).latex

describe('the marks of a quote or a list in a formula’s lines', () => {
	test('a quote’s depth counts the `>` before the formula, through list markers and task boxes', () => {
		expect(quoteDepth('')).toBe(0)
		expect(quoteDepth('Area ')).toBe(0)
		expect(quoteDepth('- ')).toBe(0)
		expect(quoteDepth('> ')).toBe(1)
		expect(quoteDepth('> > ')).toBe(2)
		expect(quoteDepth('>> ')).toBe(2)
		expect(quoteDepth('> - [ ] ')).toBe(1)
		expect(quoteDepth('- > ')).toBe(1)
		expect(quoteDepth('1. > ')).toBe(1)
		// A `>` in the text before isn't a quote.
		expect(quoteDepth('a > b ')).toBe(0)
		expect(quoteDepth('-> ')).toBe(0)
	})

	test('a field reads the LaTeX without them', () => {
		expect(read('> $$\n> a\n> + b\n> $$')).toBe('a\n+ b')
		expect(read('- $$\n  x\n  $$')).toBe('x')
		expect(read('> > $$\n> > x\n> > $$')).toBe('x')
		expect(read('> - $$\n>   x\n>   $$')).toBe('x')
		expect(read('- > $$\n  > x\n  > $$')).toBe('x')
		// A line the quote continues lazily, without its `>`.
		expect(read('> $$\nx\n> $$')).toBe('x')
		expect(read('> $$x\n> + y$$')).toBe('x\n+ y')
		expect(read('> $$\n> $$')).toBe('')
	})

	test('a `>` past the quote’s own is maths', () => {
		expect(read('> $$\n> a\n> > b\n> $$')).toBe('a\n> b')
		expect(read('$$\na\n> b\n$$')).toBe('a\n> b')
		// After the opening `$$`, on its line, the quote's marks are already behind.
		expect(read('> $$> b\n> $$')).toBe('> b')
	})

	test('the LaTeX’s range leaves out the `$$` lines’ breaks and marks, so an edit keeps them', () => {
		const doc = '> $$\n> a\n> + b\n> $$'
		const { from, to } = noteLatex(Text.of(doc.split('\n')), displayFormula(doc))
		expect(doc.slice(from, to)).toBe('a\n> + b')
		const list = '- $$\n  x\n  $$'
		const inList = noteLatex(Text.of(list.split('\n')), displayFormula(list))
		expect(list.slice(inList.from, inList.to)).toBe('x')
	})

	test('what a field writes gets the marks back at the start of its lines', () => {
		const lineStart = (doc: string) => noteLatex(Text.of(doc.split('\n')), displayFormula(doc)).lineStart
		expect(lineStart('> $$\n> a\n> + b\n> $$')).toBe('> ')
		expect(lineStart('- $$\n  x\n  $$')).toBe('  ')
		expect(lineStart('> - $$\n>   x\n>   $$')).toBe('>   ')
		expect(lineStart('> $$\nx\n> $$')).toBe('')
		expect(lineStart('> $$x$$')).toBe('')
		expect(withLineStarts('a\n+ b\n+ c', '> ')).toBe('a\n> + b\n> + c')
		expect(withLineStarts('a+b', '> ')).toBe('a+b')
	})

	test('an inline formula is read as it is', () => {
		const doc = '> a $x$ b'
		const [formula] = formulasIn([
			{ name: 'formatting_formatting-math_formatting-math-begin_math', from: 4, to: 5 },
			{ name: 'formatting_formatting-math_formatting-math-end_math', from: 6, to: 7 }
		])
		expect(noteLatex(Text.of([doc]), formula).latex).toBe('x')
	})
})

describe('table cells', () => {
	test('`|` is written `\\vert` and `\\|` `\\Vert`, with a space before a letter', () => {
		expect(tableCellLatex('|x|')).toBe('\\vert x\\vert')
		expect(tableCellLatex('\\|x\\|')).toBe('\\Vert x\\Vert')
		expect(tableCellLatex('\\left|x\\right|_{1}')).toBe('\\left\\vert x\\right\\vert_{1}')
		expect(tableCellLatex('|1|')).toBe('\\vert1\\vert')
		// A line break (`\\`) followed by `|` is a break and a bar.
		expect(tableCellLatex('a\\\\|b')).toBe('a\\\\\\vert b')
		expect(tableCellLatex('\\mid x')).toBe('\\mid x')
	})

	test('an editor in a cell’s wrapper is a table cell’s', () => {
		const wrapper = window.document.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		window.document.body.appendChild(wrapper)
		const cell = editor('$x$', { parent: wrapper as unknown as HTMLElement })
		const note = editor('$x$')
		expect(isTableCell(cell)).toBe(true)
		expect(isTableCell(note)).toBe(false)
		cell.destroy()
		note.destroy()
		wrapper.remove()
	})
})

describe('in a note', () => {
	/** Enters the display formula whose `$$` is at the note's first `$$`, from before it. */
	function enterDisplay(view: View) {
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('$$') } })
		expect(keyInNote(view, 'ArrowRight')).toBe(true)
		const [field] = fieldsOf(view)
		field.position = field.lastOffset
		return field
	}

	test('a display formula in a quote: the field holds the maths alone, and an edit keeps the quote', async () => {
		const view = editor('> $$\n> a\n> + b\n> $$\n|After')
		expect(hostsOf(view).length).toBe(1)
		const field = enterDisplay(view)
		// MathLive keeps the line break of a formula it hasn't rewritten yet.
		expect(field.getValue('latex')).toBe('a\n+ b')
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('> $$\n> a+b+1\n> $$\nAfter')
		view.destroy()
	})

	test('entering and leaving a formula over several lines in a quote, unedited, writes nothing', async () => {
		const doc = '> $$\n> a\n> + b\n> $$\nAfter'
		const view = editor(`${doc}|`)
		const field = enterDisplay(view)
		await focusLeaves(view, field)
		expect(view.state.doc.toString()).toBe(doc)
		view.destroy()
	})

	test('a display formula in a list item keeps the item’s indentation', async () => {
		const view = editor('- Item\n  $$\n  x\n  $$\n|After')
		const field = enterDisplay(view)
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('- Item\n  $$\n  x+1\n  $$\nAfter')
		view.destroy()
	})

	test('in a table cell, `|` typed in a field is written `\\vert`, and the field keeps what was typed', async () => {
		const wrapper = window.document.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		window.document.body.appendChild(wrapper)
		const view = editor('a $x$|', { parent: wrapper as unknown as HTMLElement })
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+|y|')
		expect(view.state.doc.toString()).toBe('a $x+\\vert y\\vert$')
		// The note's value and the field's agree, so the field isn't given it again (which would end a
		// conversion's Backspace).
		expect(fieldsOf(view)[0]).toBe(field)
		expect(field.getValue('latex')).toBe('x+|y|')
		view.destroy()
		wrapper.remove()
	})
})
