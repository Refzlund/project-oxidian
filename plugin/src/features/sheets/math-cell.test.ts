import { afterEach, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	Maths in a cell: which input is a cell's formula, which edit goes on in a maths field, and that field's
	keys, with MathLive's real browser build on happy-dom (the maths editor's test runtime). The session is
	a stand-in: these are the calls the cell editor (`MathCellEditor.svelte`) passes on to it.
*/

useTestDom()
const { cellFormula, cellInput, mathCellField, mathsEditStart, showsMathsField } = await import('./math-cell')
const { body, keyInField, runtime, typeInField } = await import('../maths-editor/test-editor')
type EditState = import('./session.svelte').EditState
type Field = import('../maths-editor/test-editor').Field

/** An edit of A1, as the session holds it: opened on `original` (F2) unless that is null (typed over). */
function edit(text: string, options: { original?: string | null; place?: 'cell' | 'bar'; maths?: boolean } = {}): EditState {
	const original = options.original === undefined ? text : options.original
	return {
		sheetId: 's1',
		row: 0,
		col: 0,
		text,
		original,
		mode: original === null ? 'enter' : 'edit',
		place: options.place ?? 'cell',
		caret: text.length,
		caretEnd: text.length,
		picked: null,
		point: null,
		maths: options.maths
	}
}

describe('a cell’s formula', () => {
	test('is an input that is one inline formula, as a note reads `$…$`, and nothing else', () => {
		expect(cellFormula('$x^2$')).toBe('x^2')
		expect(cellFormula('${}$')).toBe('{}')
		expect(cellFormula('$\\frac{a}{b}$')).toBe('\\frac{a}{b}')
		// More than the formula, or no formula as Obsidian reads one.
		expect(cellFormula('$x$ and $y$')).toBeNull()
		expect(cellFormula('$x$ cm')).toBeNull()
		expect(cellFormula('$x')).toBeNull()
		expect(cellFormula('$ x$')).toBeNull()
		expect(cellFormula('$5 and $6')).toBeNull()
		// Display maths, a formula of the sheet's, plain text.
		expect(cellFormula('$$x$$')).toBeNull()
		expect(cellFormula('=SUM(A1:A3)')).toBeNull()
		expect(cellFormula('area')).toBeNull()
		expect(cellFormula('`x`')).toBeNull()
		expect(cellFormula('')).toBeNull()
	})

	test('a field’s maths is written as the cell’s input as a note writes it; an empty field empties the cell', () => {
		expect(cellInput('x^2')).toBe('$x^2$')
		expect(cellInput('\\frac{\\placeholder{}}{2}')).toBe('$\\frac{}{2}$')
		expect(cellInput(' x ')).toBe('$x$')
		expect(cellInput('')).toBe('')
		expect(cellInput('\\placeholder{}')).toBe('')
	})
})

describe('which edit is in a maths field', () => {
	test('one opened on a formula, before anything is typed: with its input', () => {
		expect(mathsEditStart(edit('$x^2$'))).toBe('$x^2$')
		// Changed in the formula bar, and still a formula; or no longer one.
		expect(mathsEditStart(edit('$x^3$', { original: '$x^2$' }))).toBe('$x^3$')
		expect(mathsEditStart(edit('$x^2$+', { original: '$x^2$' }))).toBeNull()
		// Opened on something else that a formula was typed over in the formula bar.
		expect(mathsEditStart(edit('$x$', { original: 'x' }))).toBeNull()
		expect(mathsEditStart(edit('=A1'))).toBeNull()
		expect(mathsEditStart(edit('$x$ cm'))).toBeNull()
		// In the formula bar, the textarea stays.
		expect(mathsEditStart(edit('$x^2$', { place: 'bar' }))).toBeNull()
		// Already in one.
		expect(mathsEditStart(edit('$x^2$', { maths: true }))).toBeNull()
	})

	test('`$$` typed at the start of an empty cell, or over a cell: with nothing yet', () => {
		expect(mathsEditStart(edit('$$', { original: null }))).toBe('')
		expect(mathsEditStart(edit('$$', { original: '' }))).toBe('')
		// Typed after what the cell held (F2 then `$$` at its end), or one `$`.
		expect(mathsEditStart(edit('a$$', { original: 'a' }))).toBeNull()
		expect(mathsEditStart(edit('$', { original: null }))).toBeNull()
	})

	test('the field shows while the edit is in one, in the cell, and the text is still a formula', () => {
		expect(showsMathsField(edit('$x$', { maths: true }))).toBe(true)
		expect(showsMathsField(edit('', { original: null, maths: true }))).toBe(true)
		expect(showsMathsField(edit('$x$'))).toBe(false)
		expect(showsMathsField(edit('$x$', { maths: true, place: 'bar' }))).toBe(false)
		// The formula bar made it something else.
		expect(showsMathsField(edit('$x$ cm', { maths: true }))).toBe(false)
	})
})

describe('a cell’s maths field', () => {
	/** The fields a test made, taken off the page after it. */
	const made: Field[] = []
	afterEach(() => {
		for (const field of made.splice(0)) field.remove()
	})

	/** A cell's field holding `latex`, on the page, and what it told the cell editor. */
	async function cellField(latex: string, options: { mathsKeyboard?: boolean } = {}) {
		const told: { inputs: string[]; commits: string[]; cancels: number; blurs: number } = { inputs: [], commits: [], cancels: 0, blurs: 0 }
		const field = mathCellField({ runtime, mathsKeyboard: () => !!options.mathsKeyboard }, window.document as unknown as Document, latex, {
			update: (input) => told.inputs.push(input),
			commit: (then) => told.commits.push(then),
			cancel: () => told.cancels++,
			blur: () => told.blurs++
		}) as Field
		body().appendChild(field)
		made.push(field)
		await settle()
		return { field, told }
	}

	test('shows the formula, the caret at its end, and its typing comes back as the cell’s input', async () => {
		const { field, told } = await cellField('x^2')
		expect(field.getValue('latex')).toBe('x^2')
		expect(field.position).toBe(field.lastOffset)
		expect(field.hasFocus()).toBe(true)
		await typeInField(field, '+1')
		expect(told.inputs.at(-1)).toBe('$x^2+1$')
	})

	test('Enter commits (Shift+Enter going up); Escape drops the edit', async () => {
		const { field, told } = await cellField('x')
		await keyInField(field, 'Enter')
		await keyInField(field, 'Enter', { shiftKey: true })
		await keyInField(field, 'Escape')
		expect(told.commits).toEqual(['enter', 'shift-enter'])
		expect(told.cancels).toBe(1)
	})

	test('in LaTeX entry, Enter and Escape are MathLive’s: nothing is committed or dropped', async () => {
		const { field, told } = await cellField('x')
		field.mode = 'latex'
		await keyInField(field, 'Escape')
		field.mode = 'latex'
		await keyInField(field, 'Enter')
		expect(told.commits).toEqual([])
		expect(told.cancels).toBe(0)
	})

	test('Tab goes through the boxes, and out of the last one commits; Shift+Tab out of the first, back', async () => {
		const { field, told } = await cellField('\\frac{}{}')
		field.position = 0
		await keyInField(field, 'Tab')
		await keyInField(field, 'Tab')
		expect(told.commits).toEqual([])
		await keyInField(field, 'Tab')
		expect(told.commits).toEqual(['tab'])
		const back = await cellField('x')
		back.field.position = 0
		await keyInField(back.field, 'Tab', { shiftKey: true })
		expect(back.told.commits).toEqual(['shift-tab'])
	})

	test('an arrow at the formula’s edge stays in the field', async () => {
		const { field, told } = await cellField('x')
		await keyInField(field, 'ArrowRight')
		field.position = 0
		await keyInField(field, 'ArrowLeft')
		expect(told.commits).toEqual([])
		expect(told.cancels).toBe(0)
	})

	test('leaving the formula never moves the focus on (MathLive would, to the next thing on the page)', async () => {
		const { field } = await cellField('x')
		const moveOut = new window.CustomEvent('move-out', { detail: { direction: 'forward' }, cancelable: true, bubbles: true, composed: true })
		field.dispatchEvent(moveOut as unknown as Event)
		expect(moveOut.defaultPrevented).toBe(true)
	})

	test('Ctrl+Z undoes typing in the field, never past the formula it opened on; Ctrl+Y redoes it', async () => {
		const { field, told } = await cellField('x')
		await typeInField(field, '+1')
		await keyInField(field, 'z', { ctrlKey: true })
		expect(field.getValue('latex')).toBe('x+')
		// The cell's input follows, or a commit would write what was undone.
		expect(told.inputs.at(-1)).toBe('$x+$')
		for (let i = 0; i < 4; i++) await keyInField(field, 'z', { ctrlKey: true })
		expect(field.getValue('latex')).toBe('x')
		await keyInField(field, 'y', { ctrlKey: true })
		expect(field.getValue('latex')).toBe('x+')
	})

	test('losing the focus is told; the maths keyboard shows as the editor says', async () => {
		const { field, told } = await cellField('x', { mathsKeyboard: true })
		field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		expect(told.blurs).toBe(1)
		expect(field.mathVirtualKeyboardPolicy).toBe('auto')
		expect((await cellField('x')).field.mathVirtualKeyboardPolicy).toBe('manual')
	})
})
