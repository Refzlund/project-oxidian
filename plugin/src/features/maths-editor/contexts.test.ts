import { describe, expect, test } from 'bun:test'
import { Text } from '@codemirror/state'
import { useTestDom, window } from './test-dom'

/*
	Maths inside quotes, lists and table cells: the marks Markdown puts in a formula's lines, and `|` in
	a table cell. Pure functions first, then fields in a note through the editor.
*/

useTestDom()
const { blockMarks, isTableCell, noteLatex, tableCellLatex, withLineStarts } = await import('./contexts')
const { formulasIn } = await import('./formulas')
const { editor, fieldsOf, focusLeaves, hostsOf, keyInField, keyInNote, typeInField, typeInNote } = await import('./test-editor')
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
	test('the blocks’ marks are read from the opening line: each quote, each list item’s width, its indentation', () => {
		const lineStart = (before: string) => blockMarks(before).lineStart
		expect(lineStart('')).toBe('')
		expect(lineStart('Area ')).toBe('')
		expect(lineStart('- ')).toBe('  ')
		expect(lineStart('1. ')).toBe('   ')
		expect(lineStart('> ')).toBe('> ')
		expect(lineStart('> > ')).toBe('> > ')
		expect(lineStart('>> ')).toBe('> > ')
		// A task's box is the item's text: its lines line up with the box, two in.
		expect(lineStart('> - [ ] ')).toBe('>   ')
		expect(lineStart('- > ')).toBe('  > ')
		expect(lineStart('  ')).toBe('  ')
		expect(lineStart('\t')).toBe('\t')
		// A `>` or a marker in the text before isn't a block.
		expect(lineStart('a > b ')).toBe('')
		expect(lineStart('-> ')).toBe('')
		expect(lineStart('> Area ')).toBe('> ')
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

	test('the LaTeX’s own indentation is maths: only the blocks’ marks go', () => {
		const aligned = '\\begin{aligned}\n  a &= b \\\\\n  c &= d\n\\end{aligned}'
		expect(read(`$$\n${aligned}\n$$`)).toBe(aligned)
		expect(read(`> $$\n> ${aligned.replaceAll('\n', '\n> ')}\n> $$`)).toBe(aligned)
		expect(read(`- $$\n  ${aligned.replaceAll('\n', '\n  ')}\n  $$`)).toBe(aligned)
		// An indented `$$` line's indentation is a block's (a list item's line after its first).
		expect(read(`  $$\n  ${aligned.replaceAll('\n', '\n  ')}\n  $$`)).toBe(aligned)
		// A lazy line keeps what it has.
		expect(read('> $$\n  x\n> $$')).toBe('  x')
		// Up to three spaces may stand before a quote's `>`; a tab is a list item's indentation.
		expect(read('> $$\n > x\n   > + y\n> $$')).toBe('x\n+ y')
		expect(read('- $$\n\tx\n\t$$')).toBe('x')
		// A closing `$$` on a line of its own is layout, however indented.
		expect(read('$$\nx\n  $$')).toBe('x')
		expect(read('> $$\nx\n>   $$')).toBe('x')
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
		// As the opening line has them, whatever a lazy or odd line after it shows.
		expect(lineStart('> $$\nx\n> $$')).toBe('> ')
		expect(lineStart('> $$\n>x\n> $$')).toBe('> ')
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

	test('entering and leaving a formula, unedited, writes nothing, however its lines are marked', async () => {
		const aligned = '\\begin{aligned}\n  a &= b \\\\\n  c &= d\n\\end{aligned}'
		for (const doc of [
			'> $$\n> a\n> + b\n> $$\nAfter',
			// The LaTeX's own indentation, at the top level and in a list item.
			`$$\n${aligned}\n$$\nAfter`,
			`- $$\n  ${aligned.replaceAll('\n', '\n    ')}\n  $$\nAfter`,
			// Quote marks of every spelling, and a lazy line (without its `>`, which a rewrite would add or drop).
			'> $$\n>a\n >  + b\n>\t+ c\n> $$\nAfter',
			'> $$\n> x\n+ y\n> $$\nAfter'
		]) {
			const view = editor(`${doc}|`)
			const field = enterDisplay(view)
			await keyInField(field, 'ArrowLeft')
			await focusLeaves(view, field)
			expect([doc, view.state.doc.toString()]).toEqual([doc, doc])
			view.destroy()
		}
	})

	test('Ctrl+Z in a field never edited undoes the note’s last change, at the first press', async () => {
		const formula = '> $$\n>a\n >  + b\n> $$'
		const view = editor(`Start|\n${formula}`)
		typeInNote(view, 'X')
		const field = enterDisplay(view)
		await keyInField(field, 'z', { ctrlKey: true })
		expect(view.state.doc.toString()).toBe(`Start\n${formula}`)
		view.destroy()
	})

	test('once edited, a field writes what it holds, even when that is what it was given', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+')
		expect(view.state.doc.toString()).toBe('Area $x+$ now')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x$ now')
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

	test('in a table cell, a `|` entered and left unedited stays, also in a value the note gave later', async () => {
		const wrapper = window.document.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		window.document.body.appendChild(wrapper)
		const view = editor('a ', { parent: wrapper as unknown as HTMLElement })
		// Dispatched: the `|` of the editor's own text would be taken for the cursor.
		view.dispatch({ changes: { from: 2, insert: '$x|$' }, selection: { anchor: 6 } })
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await focusLeaves(view, field)
		expect(view.state.doc.toString()).toBe('a $x|$')
		// The note's cursor was put at the formula's start while its field had the focus.
		keyInNote(view, 'ArrowRight')
		const [again] = fieldsOf(view)
		// The note changes under the open field (sync, another pane): the field takes the note's value.
		view.dispatch({ changes: { from: 3, to: 4, insert: 'y' } })
		expect(again.getValue('latex')).toBe('y|')
		await focusLeaves(view, again)
		expect(view.state.doc.toString()).toBe('a $y|$')
		view.destroy()
		wrapper.remove()
	})

	test('in a table cell, an array’s column rules stay `|`', async () => {
		expect(tableCellLatex('\\begin{array}{c|c}1 & |x|\\end{array}')).toBe('\\begin{array}{c|c}1 & \\vert x\\vert\\end{array}')
		expect(tableCellLatex('\\left[\\begin{array}{cc|c}1&2&3\\end{array}\\right]')).toBe('\\left[\\begin{array}{cc|c}1&2&3\\end{array}\\right]')
	})
})
