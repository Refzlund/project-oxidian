import { afterEach, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	Maths in a cell: which input is a cell's formula, which edit goes on in a maths field, and that field's
	keys, with MathLive's real browser build on happy-dom (the maths editor's test runtime). The session is
	a stand-in: these are the calls the cell editor (`MathCellEditor.svelte`) passes on to it.
*/

useTestDom()
const { cellFieldKey, cellFormula, cellPalette, cellInput, cellMathsEditor, drawnFormula, heldInMathsField, leavesForText, leavingCommits, mathCellField, mathsEditStart, pressBeside, pressBesideField, pressOnScrollbar, sessionCallbacks, showsMathsField, spokenFormula, typeMathsIn } = await import('./math-cell')
const { paletteBarClass, palettePopoverClass } = await import('../maths-editor/palette/palette-css')
const { paletteGroups } = await import('../maths-editor/palette/palette-items')
type PaletteItem = import('../maths-editor/palette/palette-items').PaletteItem
const { body, keyInField, pressInField, runtime, sinkOf, typeInField } = await import('../maths-editor/test-editor')
type EditState = import('./session.svelte').EditState
type Field = import('../maths-editor/test-editor').Field
type MathfieldElement = import('mathlive').MathfieldElement

/** The maths editor as started, on the test runtime. */
const editor = { runtime, mathsKeyboard: () => false }

/**
 * @description `element` laid out as given, which happy-dom can't do: its box on the screen, and the inner
 * sizes a browser measures (`clientTop`, `clientHeight`, …).
 * @param element - an element
 * @param layout - its box (`top`, `left`, `width`, `height`) and inner sizes
 * @returns the element
 */
function laidOut<T extends HTMLElement>(element: T, layout: { top: number; left: number; width: number; height: number; clientTop: number; clientLeft: number; clientWidth: number; clientHeight: number }): T {
	const { top, left, width, height } = layout
	element.getBoundingClientRect = () => ({ top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect
	for (const name of ['clientTop', 'clientLeft', 'clientWidth', 'clientHeight'] as const) Object.defineProperty(element, name, { value: layout[name] })
	return element
}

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
		expect(mathsEditStart(edit('$x^2$'), editor)).toBe('$x^2$')
		// Changed in the formula bar, and still a formula; or no longer one.
		expect(mathsEditStart(edit('$x^3$', { original: '$x^2$' }), editor)).toBe('$x^3$')
		expect(mathsEditStart(edit('$x^2$+', { original: '$x^2$' }), editor)).toBeNull()
		// Opened on something else that a formula was typed over in the formula bar.
		expect(mathsEditStart(edit('$x$', { original: 'x' }), editor)).toBeNull()
		expect(mathsEditStart(edit('=A1'), editor)).toBeNull()
		expect(mathsEditStart(edit('$x$ cm'), editor)).toBeNull()
		// In the formula bar too, which has a field of its own.
		expect(mathsEditStart(edit('$x^2$', { place: 'bar' }), editor)).toBe('$x^2$')
		// Already in one.
		expect(mathsEditStart(edit('$x^2$', { maths: true }), editor)).toBeNull()
	})

	test('never one whose caret left its field for text, though its text is still one formula (mutant: only `maths: true` counts)', () => {
		expect(mathsEditStart(edit('$x^2$', { maths: false }), editor)).toBeNull()
		expect(mathsEditStart(edit('$$', { original: '', maths: false }), editor)).toBeNull()
		expect(showsMathsField(edit('$x^2$', { maths: false }), editor)).toBe(false)
		expect(drawnFormula('bar', edit('$x^2$', { maths: false }), '$x^2$', editor)).toBeNull()
	})

	test('`$$` typed at the start of an empty cell, or over a cell: with nothing yet', () => {
		expect(mathsEditStart(edit('$$', { original: null }), editor)).toBe('')
		expect(mathsEditStart(edit('$$', { original: '' }), editor)).toBe('')
		// Typed after what the cell held (F2 then `$$` at its end), or one `$`.
		expect(mathsEditStart(edit('a$$', { original: 'a' }), editor)).toBeNull()
		expect(mathsEditStart(edit('$', { original: null }), editor)).toBeNull()
		// Typed over a cell that held something: that is no empty cell.
		expect(mathsEditStart(edit('$$', { original: 'abc' }), editor)).toBeNull()
	})

	test('only on LaTeX a field keeps as written, as in a note: the rest stays in the textarea', () => {
		for (const latex of ['\\boldsymbol{x}', '\\newcommand{\\R}{x}\\R', 'x % comment', '\\tiny{x}+1']) {
			expect([latex, mathsEditStart(edit(`$${latex}$`), editor)]).toEqual([latex, null])
			expect([latex, showsMathsField(edit(`$${latex}$`, { maths: true }), editor)]).toEqual([latex, false])
		}
		expect(mathsEditStart(edit('$\\frac{1}{2}$'), editor)).toBe('$\\frac{1}{2}$')
	})

	test('only with the editor started, in the window MathLive was loaded in (a pop-out keeps the textarea)', () => {
		const doc = window.document as unknown as Document
		const popOut = new window.DOMParser().parseFromString('<p></p>', 'text/html') as unknown as Document
		expect(cellMathsEditor(editor, doc)).toBe(editor)
		expect(cellMathsEditor(editor, popOut)).toBeNull()
		expect(cellMathsEditor(editor, undefined)).toBeNull()
		expect(cellMathsEditor(null, doc)).toBeNull()
	})

	test('while the edit is in a field, the sheet holds back its look shortcuts, which would wrap the formula', () => {
		const inField = edit('$x$', { maths: true })
		expect(['b', 'i', 'u'].map((key) => heldInMathsField(inField, key, false))).toEqual([true, true, true])
		expect(heldInMathsField(inField, '5', true)).toBe(true)
		expect(heldInMathsField(inField, '5', false)).toBe(false)
		expect(heldInMathsField(inField, 'z', false)).toBe(false)
		expect(heldInMathsField(edit('x'), 'b', false)).toBe(false)
		expect(heldInMathsField(null, 'b', false)).toBe(false)
	})

	test('the field shows while the edit is in one, where the typing is, and the text is still a formula', () => {
		expect(showsMathsField(edit('$x$', { maths: true }), editor)).toBe(true)
		expect(showsMathsField(edit('', { original: null, maths: true }), editor)).toBe(true)
		expect(showsMathsField(edit('$x$'), editor)).toBe(false)
		// The cell's editor or the formula bar, never both.
		expect(showsMathsField(edit('$x$', { maths: true, place: 'bar' }), editor, 'cell')).toBe(false)
		expect(showsMathsField(edit('$x$', { maths: true, place: 'bar' }), editor, 'bar')).toBe(true)
		expect(showsMathsField(edit('$x$', { maths: true }), editor, 'bar')).toBe(false)
		// No longer a formula a field keeps: the textareas again.
		expect(showsMathsField(edit('$x$ cm', { maths: true }), editor)).toBe(false)
		expect(showsMathsField(edit('$x$ cm', { maths: true, place: 'bar' }), editor, 'bar')).toBe(false)
	})
})

describe('the formula drawn as maths where its field isn’t', () => {
	test('the formula bar draws a cell holding one formula a field would edit; nothing else', () => {
		expect(drawnFormula('bar', null, '$x^2$', editor)).toBe('x^2')
		expect(drawnFormula('bar', null, '$\\operatorname{SOLVE}(x^2=16, x)$', editor)).toBe('\\operatorname{SOLVE}(x^2=16, x)')
		// Plain text, an `=` formula, more than one formula, nothing: the bar's text as before.
		for (const input of ['area', '=SUM(A1:A3)', '$x$ cm', '$$x$$', '']) expect([input, drawnFormula('bar', null, input, editor)]).toEqual([input, null])
		// A formula a field wouldn't keep as written is edited in the textarea, so it is shown as text there.
		expect(drawnFormula('bar', null, '$\\boldsymbol{x}$', editor)).toBeNull()
		// The cell's editor is only on the page while the cell is edited.
		expect(drawnFormula('cell', null, '$x^2$', editor)).toBeNull()
	})

	test('while the edit is in one place’s field, the other draws the same formula as it is typed', () => {
		const inCell = edit('$x^3$', { original: '$x^2$', maths: true })
		const inBar = edit('$x^3$', { original: '$x^2$', maths: true, place: 'bar' })
		// What is typed, not what the cell held (the active cell's input).
		expect([drawnFormula('bar', inCell, '$x^2$', editor), drawnFormula('cell', inCell, '', editor)]).toEqual(['x^3', null])
		expect([drawnFormula('cell', inBar, '', editor), drawnFormula('bar', inBar, '$x^2$', editor)]).toEqual(['x^3', null])
		// An empty field (`$$` typed, or every box deleted) draws nothing, still standing for the field.
		expect(drawnFormula('bar', edit('', { original: null, maths: true }), '', editor)).toBe('')
	})

	test('not while the typing is in a textarea: that place shows the text being typed', () => {
		expect(drawnFormula('bar', edit('$x^2$'), '$x^2$', editor)).toBeNull()
		expect(drawnFormula('bar', edit('=A1+', { original: '=A1' }), '=A1', editor)).toBeNull()
		expect(drawnFormula('cell', edit('$x$ cm', { maths: true, place: 'bar' }), '', editor)).toBeNull()
	})

	test('a screen reader hears it as MathLive speaks a field’s formula, without its speech markup', () => {
		expect(spokenFormula(editor, '\\frac12')).toBe('half')
		expect(spokenFormula(editor, '\\sqrt{16}+2^3')).toBe('the square root of 16. End square root plus 2 cubed')
		expect(spokenFormula(editor, '')).toBe('')
		// MathLive's own speech of a pause carries markup a screen reader would read out.
		expect(spokenFormula(editor, 'a\\quad b')).not.toMatch(/[<>]/)
	})

	/** A stand-in session on A1 holding `input`, editing as given, and the edits it went through. */
	function standIn(editing: EditState | null, input = '$x^2$') {
		const seen: EditState[] = []
		const session = {
			editing,
			startEdit(options: { place?: 'cell' | 'bar'; press?: { x: number; y: number } }) {
				session.editing = { ...edit(input, { place: options.place }), ...(options.press && { press: options.press }) }
				seen.push(session.editing)
			},
			editIn(place: 'cell' | 'bar', press?: { x: number; y: number }) {
				if (session.editing && session.editing.place !== place) session.editing = { ...session.editing, place, ...(press && { press }) }
			},
			editAsMaths(text: string) {
				if (session.editing) session.editing = { ...session.editing, maths: true, text }
			}
		}
		return { session, seen }
	}

	test('a press on it moves the typing there, into a maths field at once (no textarea first)', () => {
		// Nothing edited: the cell's edit starts in the formula bar's field.
		const fresh = standIn(null)
		typeMathsIn(fresh.session, 'bar', editor)
		expect(fresh.session.editing).toMatchObject({ place: 'bar', maths: true, text: '$x^2$', original: '$x^2$' })
		// An edit in the cell's field: what is typed so far moves with it, to the bar and back.
		const typed = standIn(edit('$x^3$', { original: '$x^2$', maths: true }))
		typeMathsIn(typed.session, 'bar', editor)
		expect(typed.session.editing).toMatchObject({ place: 'bar', maths: true, text: '$x^3$' })
		typeMathsIn(typed.session, 'cell', editor)
		expect(typed.session.editing).toMatchObject({ place: 'cell', maths: true, text: '$x^3$' })
		expect(typed.seen).toEqual([])
	})

	test('where it was pressed goes with the typing, for the field’s caret; a key passes none (mutant: the press dropped)', () => {
		const fresh = standIn(null)
		typeMathsIn(fresh.session, 'bar', editor, { x: 40, y: 12 })
		expect(fresh.session.editing?.press).toEqual({ x: 40, y: 12 })
		const typed = standIn(edit('$x^3$', { original: '$x^2$', maths: true }))
		typeMathsIn(typed.session, 'bar', editor, { x: 7, y: 3 })
		expect(typed.session.editing?.press).toEqual({ x: 7, y: 3 })
		const byKey = standIn(null)
		typeMathsIn(byKey.session, 'cell', editor, null)
		expect(byKey.session.editing && 'press' in byKey.session.editing).toBe(false)
	})
})

describe('what a key does in a cell’s field', () => {
	/** A key as pressed, Ctrl and the rest up unless given. */
	const press = (key: string, held: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}) => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...held })

	test('Enter commits, Escape cancels, Ctrl/Cmd+Z undoes, Ctrl/Cmd+Y and Ctrl/Cmd+Shift+Z redo', () => {
		expect(cellFieldKey(press('Enter'), 'math')).toEqual({ commit: 'enter' })
		expect(cellFieldKey(press('Enter', { shiftKey: true }), 'math')).toEqual({ commit: 'shift-enter' })
		expect(cellFieldKey(press('Escape'), 'math')).toBe('cancel')
		expect(cellFieldKey(press('z', { ctrlKey: true }), 'math')).toBe('undo')
		expect(cellFieldKey(press('Z', { metaKey: true }), 'math')).toBe('undo')
		expect(cellFieldKey(press('y', { ctrlKey: true }), 'math')).toBe('redo')
		expect(cellFieldKey(press('z', { ctrlKey: true, shiftKey: true }), 'math')).toBe('redo')
	})

	test('Tab, Alt+Enter, Alt with Z, other keys and every key in LaTeX entry are MathLive’s', () => {
		expect(cellFieldKey(press('Tab'), 'math')).toBeNull()
		expect(cellFieldKey(press('Enter', { altKey: true }), 'math')).toBeNull()
		expect(cellFieldKey(press('Enter', { ctrlKey: true }), 'math')).toBeNull()
		expect(cellFieldKey(press('z', { ctrlKey: true, altKey: true }), 'math')).toBeNull()
		expect(cellFieldKey(press('z'), 'math')).toBeNull()
		expect(cellFieldKey(press('a', { ctrlKey: true }), 'math')).toBeNull()
		for (const key of [press('Enter'), press('Escape'), press('z', { ctrlKey: true })]) expect(cellFieldKey(key, 'latex')).toBeNull()
	})

	test('Right past the formula’s end and Left past its start leave it for text; with Shift, Up, Down, Tab and the maths keyboard, not', () => {
		expect(leavesForText(press('ArrowRight'), 'forward')).toBe('end')
		expect(leavesForText(press('ArrowLeft'), 'backward')).toBe('start')
		expect(leavesForText(press('ArrowRight', { shiftKey: true }), 'forward')).toBeNull()
		expect(leavesForText(press('ArrowLeft', { shiftKey: true }), 'backward')).toBeNull()
		expect(leavesForText(press('ArrowUp'), 'upward')).toBeNull()
		expect(leavesForText(press('ArrowDown'), 'downward')).toBeNull()
		expect(leavesForText(press('Tab'), 'forward')).toBeNull()
		expect(leavesForText(null, 'forward')).toBeNull()
		expect(leavesForText(null, 'backward')).toBeNull()
	})

	test('a press beside the field leaves the formula on that side; within its width, it stays in it', () => {
		const field = { left: 100, right: 160 }
		expect(pressBeside(field, 99)).toBe('start')
		expect(pressBeside(field, 161)).toBe('end')
		for (const x of [100, 130, 160]) expect(pressBeside(field, x)).toBeNull()
	})

	test('a press on a box’s own scrollbar is the scrollbar’s: past its content and padding, inside its border (mutant: every press is the field’s)', () => {
		const doc = window.document as unknown as Document
		const box = laidOut(doc.createElement('div'), { top: 50, left: 10, width: 302, height: 40, clientTop: 1, clientLeft: 1, clientWidth: 290, clientHeight: 28 })
		box.style.border = '1px solid'
		body().appendChild(box as never)
		// The sideways scrollbar is 10px under the content (rows 29 to 38 of the box), the upright one 10px right of it.
		expect([20, 29, 38].map((y) => pressOnScrollbar(box, { clientX: 100, clientY: 50 + y }))).toEqual([false, true, true])
		expect([290, 300].map((x) => pressOnScrollbar(box, { clientX: 10 + x, clientY: 60 }))).toEqual([false, true])
		// The bottom border is the box's, not its scrollbar.
		expect(pressOnScrollbar(box, { clientX: 100, clientY: 50 + 39 })).toBe(false)
		// Unlaid out (no scrollbar): never.
		expect(pressOnScrollbar(doc.createElement('div'), { clientX: 0, clientY: 8 })).toBe(false)
		box.remove()
	})

	test('leaving the formula commits for Tab, and for the maths keyboard’s arrows (which send no key); an arrow key doesn’t', () => {
		expect(leavingCommits(press('Tab'), 'forward')).toBe('tab')
		expect(leavingCommits(press('Tab', { shiftKey: true }), 'backward')).toBe('shift-tab')
		expect(leavingCommits(press('ArrowRight'), 'forward')).toBeNull()
		expect(leavingCommits(null, 'forward')).toBe('tab')
		expect(leavingCommits(null, 'backward')).toBe('shift-tab')
		expect(leavingCommits(null, 'upward')).toBeNull()
		expect(leavingCommits(null, undefined)).toBeNull()
	})
})

describe('losing the focus, as the session hears it', () => {
	/** A stand-in session editing A1, and what it was told. */
	function session(hasFocus = false) {
		const told: string[] = []
		return {
			told,
			session: {
				editing: edit('$x$', { maths: true }),
				hasFocus: () => hasFocus,
				updateEdit: (text: string) => void told.push(`update ${text}`),
				cancelEdit: () => void told.push('cancel'),
				commitEdit: (then: unknown) => void told.push(`commit ${String(then)}`),
				editAsText: (caret: number) => void told.push(`as text, caret ${caret}`)
			} as unknown as import('./math-cell').CellEditSession
		}
	}
	const doc = window.document as unknown as Document
	/** The cell's field, as the blur names it: on the page until a test takes it off. */
	function fieldOnPage(): MathfieldElement {
		const field = doc.createElement('span')
		body().appendChild(field as never)
		return field as unknown as MathfieldElement
	}
	/** Something outside the sheet that takes the focus, inside `within` if given. */
	function focusOutside(within?: string): HTMLElement {
		const host = doc.createElement('div')
		if (within) host.className = within
		const input = doc.createElement('input')
		host.appendChild(input)
		body().appendChild(host as never)
		input.focus()
		return host
	}

	test('ends the typing once the focus has landed outside the sheet, as the textarea’s does', async () => {
		const { session: open, told } = session()
		const host = focusOutside()
		const field = fieldOnPage()
		sessionCallbacks(open, () => {}, doc).blur(field)
		expect(told).toEqual([])
		await settle()
		expect(told).toEqual(['commit null'])
		host.remove()
		field.remove()
	})

	test('not for a field taken off the page: Chrome blurs it as it goes, the edit moving to the formula bar or the cell', async () => {
		// The focus is nowhere for a while (MathLive focuses the next field 60 ms after being asked), so
		// only the field's being gone keeps the edit.
		const { session: open, told } = session()
		const field = fieldOnPage()
		sessionCallbacks(open, () => {}, doc).blur(field)
		field.remove()
		await settle()
		expect(told).toEqual([])
	})

	test('not for the sheet’s own focus (the formula bar), nor the maths palette, nor an edit already over', async () => {
		// Each with the focus outside the sheet, so only what the case names keeps the edit.
		const elsewhere = focusOutside()
		const field = fieldOnPage()
		const inSheet = session(true)
		sessionCallbacks(inSheet.session, () => {}, doc).blur(field)
		const over = session()
		;(over.session as { editing: unknown }).editing = null
		sessionCallbacks(over.session, () => {}, doc).blur(field)
		await settle()
		elsewhere.remove()
		const palette = session()
		const host = focusOutside(palettePopoverClass)
		sessionCallbacks(palette.session, () => {}, doc).blur(field)
		await settle()
		expect([inSheet.told, palette.told, over.told]).toEqual([[], [], []])
		host.remove()
		field.remove()
	})

	test('typing, Escape and a commit go to the session', () => {
		const { session: open, told } = session()
		const commits: string[] = []
		const callbacks = sessionCallbacks(open, (then) => commits.push(then), doc)
		callbacks.update('$x+1$')
		callbacks.cancel()
		callbacks.commit('tab')
		expect(told).toEqual(['update $x+1$', 'cancel'])
		expect(commits).toEqual(['tab'])
	})

	test('the caret leaving the formula goes on as text, before or after the whole input (`$x$`)', () => {
		const { session: open, told } = session()
		const callbacks = sessionCallbacks(open, () => {}, doc)
		callbacks.leave?.('end')
		callbacks.leave?.('start')
		expect(told).toEqual(['as text, caret 3', 'as text, caret 0'])
	})
})

describe('a cell’s maths field', () => {
	/** The fields a test made, taken off the page after it. */
	const made: Field[] = []
	afterEach(() => {
		for (const field of made.splice(0)) field.remove()
	})

	/**
	 * A cell's field holding `latex`, on the page, opened by a press at `press` (none unless given), and what
	 * it told the cell editor, in `told` and in order (`events`). `offsetAt`: MathLive's answer to where a
	 * point falls in the formula, which happy-dom can't lay out to give (`getOffsetFromPoint`).
	 */
	async function cellField(latex: string, options: { mathsKeyboard?: boolean; press?: { x: number; y: number }; offsetAt?: (x: number, y: number) => number } = {}) {
		const told: { inputs: string[]; commits: string[]; cancels: number; blurs: number; leaves: string[]; events: string[] } = { inputs: [], commits: [], cancels: 0, blurs: 0, leaves: [], events: [] }
		const field = mathCellField(
			{ runtime, mathsKeyboard: () => !!options.mathsKeyboard },
			window.document as unknown as Document,
			latex,
			{
				update: (input) => {
					told.inputs.push(input)
					told.events.push(`update ${input}`)
				},
				commit: (then) => told.commits.push(then),
				cancel: () => told.cancels++,
				leave: (side) => {
					told.leaves.push(side)
					told.events.push(`leave ${side}`)
				},
				blur: () => told.blurs++
			},
			options.press ?? null
		) as Field
		if (options.offsetAt) field.getOffsetFromPoint = options.offsetAt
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

	test('opened by a press, the caret goes where it landed in the formula, as MathLive finds it (mutant: the press ignored)', async () => {
		const asked: number[] = []
		const { field } = await cellField('x+1+y', {
			press: { x: 42, y: 300 },
			offsetAt: (x) => {
				asked.push(x)
				return 2
			}
		})
		expect(field.lastOffset).toBe(5)
		expect(field.position).toBe(2)
		// (Asked on the field's own line: a cell's drawn text sat lower than the field, at the cell's foot.)
		expect(asked).toEqual([42])
		expect(field.hasFocus()).toBe(true)
	})

	test('takes presses under Obsidian’s `body { user-select: none }`, selectable before it goes on the page, where MathLive decides whether to listen (mutants: no `user-select` of its own; set only once mounted)', async () => {
		const callbacks = { update() {}, commit() {}, cancel() {}, blur() {} }
		const field = mathCellField(editor, window.document as unknown as Document, 'x', callbacks) as Field
		// (MathLive registers its press listener in `connectedCallback`, 0.111.4, only where this isn't `none`.)
		expect(field.isConnected).toBe(false)
		expect(field.style.userSelect).toBe('text')
		body().appendChild(field)
		made.push(field)
		await settle()
		// What MathLive reads on every press (`userSelect`).
		expect(window.getComputedStyle(field as never).getPropertyValue('user-select')).toBe('text')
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

	test('Right past the formula’s end and Left past its start take the caret out of it, what it holds told first; nothing commits (mutant: arrows at the edge stay)', async () => {
		const { field, told } = await cellField('x')
		await keyInField(field, 'ArrowRight')
		field.position = 0
		await keyInField(field, 'ArrowLeft')
		expect(told.events).toEqual(['update $x$', 'leave end', 'update $x$', 'leave start'])
		expect(told.commits).toEqual([])
		expect(told.cancels).toBe(0)
	})

	test('an empty field (`$$` just typed) keeps the caret, by an arrow or a press beside it: leaving would empty the cell (mutant: an empty field left)', async () => {
		const { field, told } = await cellField('', { offsetAt: () => 0 })
		await keyInField(field, 'ArrowRight')
		await keyInField(field, 'ArrowLeft')
		const doc = window.document as unknown as Document
		const box = doc.createElement('div')
		body().appendChild(box as never)
		box.appendChild(field)
		const press = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 30, clientY: 5 })
		Object.defineProperty(press, 'target', { value: box })
		pressBesideField(field, press as unknown as MouseEvent, { update: (input) => told.events.push(`update ${input}`), leave: (side) => told.events.push(`leave ${side}`) })
		// Cancelled, so the focus stays; the caret stays in the field.
		expect(press.defaultPrevented).toBe(true)
		expect([told.leaves, told.events, field.position]).toEqual([[], [], 0])
		box.remove()
	})

	test('within the formula, and with Shift or Up and Down at its edge, the arrows stay in it', async () => {
		const { field, told } = await cellField('x+1')
		field.position = 1
		await keyInField(field, 'ArrowRight')
		await keyInField(field, 'ArrowLeft')
		field.position = field.lastOffset
		await keyInField(field, 'ArrowRight', { shiftKey: true })
		await keyInField(field, 'ArrowUp')
		await keyInField(field, 'ArrowDown')
		expect([told.leaves, told.commits]).toEqual([[], []])
	})

	test('a press beside it, in its box, keeps the focus: out of the formula on that side, or into it at the press (mutant: the press not cancelled)', async () => {
		const { field, told } = await cellField('x+1', {
			offsetAt: (x) => (x >= 0 ? 1 : -1)
		})
		const doc = window.document as unknown as Document
		const box = doc.createElement('div')
		body().appendChild(box as never)
		box.appendChild(field)
		field.getBoundingClientRect = () => ({ left: 100, right: 160, top: 0, bottom: 20, width: 60, height: 20, x: 100, y: 0, toJSON() {} }) as DOMRect
		/** A press of `button` at `clientX` on `target`, through `pressBesideField`; whether it was cancelled. */
		const pressAt = (target: Element, clientX: number, button = 0) => {
			const event = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, button, clientX, clientY: 10 })
			Object.defineProperty(event, 'target', { value: target })
			pressBesideField(field, event as unknown as MouseEvent, {
				update: (input) => told.events.push(`update ${input}`),
				leave: (side) => told.events.push(`leave ${side}`)
			})
			return event.defaultPrevented
		}
		expect(pressAt(box, 170)).toBe(true)
		expect(pressAt(box, 90)).toBe(true)
		expect(told.events).toEqual(['update $x+1$', 'leave end', 'update $x+1$', 'leave start'])
		// Below the formula, within its width: into it, where MathLive finds the press.
		field.position = 0
		expect(pressAt(box, 130)).toBe(true)
		expect(field.position).toBe(1)
		// On the field: MathLive's own. Another button: nothing.
		expect([pressAt(field, 170), pressAt(box, 170, 2)]).toEqual([false, false])
		expect(told.events).toHaveLength(4)
		box.remove()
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

	test('a commit takes what the field holds, before its own input arrives (MathLive sends that from a timer)', async () => {
		const events: string[] = []
		const field = mathCellField(editor, window.document as unknown as Document, 'x', {
			update: (input) => events.push(`update ${input}`),
			commit: (then) => events.push(`commit ${then}`),
			cancel: () => {},
			blur: () => {}
		}) as Field
		body().appendChild(field)
		made.push(field)
		await settle()
		field.insert('+1', { silenceNotifications: true })
		pressInField(field, 'Enter')
		expect(events).toEqual(['update $x+1$', 'commit enter'])
	})

	test('the maths keyboard’s ⏎ commits; the `change` MathLive sends when the field loses the focus doesn’t', async () => {
		const { field, told } = await cellField('x')
		field.executeCommand('commit')
		expect(told.commits).toEqual(['enter'])
		// MathLive sends it on losing the focus after marking the field as without it (mathlive.mjs, `onBlur`).
		// happy-dom can't take the focus from a field's keyboard sink, so the field says it has none.
		const blurred = await cellField('x')
		blurred.field.hasFocus = () => false
		blurred.field.dispatchEvent(new window.Event('change', { bubbles: true, composed: true }) as unknown as Event)
		expect(blurred.told.commits).toEqual([])
	})

	test('the maths keyboard’s arrows past either end commit and move on, as Tab does', async () => {
		const { field, told } = await cellField('x')
		field.executeCommand('moveToNextChar')
		field.position = 0
		field.executeCommand('moveToPreviousChar')
		expect(told.commits).toEqual(['tab', 'shift-tab'])
	})

	test('once MathLive has had a Tab, the next way out is the maths keyboard’s again', async () => {
		const { field, told } = await cellField('\\frac{}{}')
		field.position = 0
		await keyInField(field, 'Tab')
		expect(told.commits).toEqual([])
		field.position = 0
		field.executeCommand('moveToPreviousChar')
		expect(told.commits).toEqual(['shift-tab'])
	})

	test('a key an input method is composing with is the method’s: Enter then commits nothing', async () => {
		const { field, told } = await cellField('x')
		// (MathLive leaves the keys alone from the method's `compositionstart` on.)
		sinkOf(field).dispatchEvent(new window.CompositionEvent('compositionstart') as unknown as Event)
		await keyInField(field, 'Enter', { isComposing: true })
		expect(told.commits).toEqual([])
	})

	test('Alt+Enter commits nothing; Ctrl+Shift+Z redoes', async () => {
		const alt = await cellField('x')
		await keyInField(alt.field, 'Enter', { altKey: true })
		expect(alt.told.commits).toEqual([])
		const { field } = await cellField('x')
		await typeInField(field, '+1')
		await keyInField(field, 'z', { ctrlKey: true })
		expect(field.getValue('latex')).toBe('x+')
		await keyInField(field, 'z', { ctrlKey: true, shiftKey: true })
		expect(field.getValue('latex')).toBe('x+1')
	})

	test('losing the focus is told; the maths keyboard shows as the editor says', async () => {
		const { field, told } = await cellField('x', { mathsKeyboard: true })
		field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		expect(told.blurs).toBe(1)
		expect(field.mathVirtualKeyboardPolicy).toBe('auto')
		expect((await cellField('x')).field.mathVirtualKeyboardPolicy).toBe('manual')
	})
})

describe('the maths palette on a sheet', () => {
	/** The palette setting, as the stand-in source reports it. */
	const setting = { on: true }
	/** Who follows the stand-in settings. */
	const listeners = new Set<() => void>()
	/** What the button gave the latest popover (Svelte's isn't drawn here): its element and how to pick. */
	let latest: { target: HTMLElement; pick: (item: PaletteItem) => void; closed: boolean } | null = null
	/** The maths editor as started, with the palette's stand-in source. */
	const withPalette = {
		...editor,
		palette: {
			runtime,
			enabled: () => setting.on,
			fractionSize: () => 'dfrac' as const,
			onSettingsChange: (listener: () => void) => {
				listeners.add(listener)
				return () => void listeners.delete(listener)
			},
			openPopover: (target: HTMLElement, pick: (item: PaletteItem) => void) => {
				const opened = { target, pick, closed: false }
				latest = opened
				return () => {
					opened.closed = true
				}
			}
		}
	}
	const fraction = paletteGroups.flatMap((group) => group.items).find((item) => item.name === 'Fraction')!

	/**
	 * A sheet's element holding a cell edited in a maths field: on the page, or inside a note's editor
	 * (`cm-editor`), or one inside a hover preview or a Canvas card (`hover-popover cm-editor`, …).
	 */
	async function sheetCell(latex: string, around: false | true | string = false) {
		const doc = window.document as unknown as Document
		const outer = doc.createElement('div')
		if (typeof around === 'string') outer.className = around
		const page = doc.createElement('div')
		if (around) page.className = 'cm-editor'
		if (typeof around === 'string') outer.appendChild(page)
		const sheet = doc.createElement('div')
		sheet.className = 'oxidian-sheet'
		const box = doc.createElement('span')
		page.appendChild(sheet)
		sheet.appendChild(box)
		body().appendChild(typeof around === 'string' ? outer : page)
		const told = { cancels: 0 }
		const field = mathCellField(editor, doc, latex, { update: () => {}, commit: () => {}, cancel: () => told.cancels++, blur: () => {} }) as Field
		box.appendChild(field)
		await settle()
		const bar = () => sheet.querySelector<HTMLElement>(`:scope > .${paletteBarClass}`)
		const press = () => bar()!.querySelector('button')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)
		return { page: typeof around === 'string' ? outer : page, sheet, field, told, bar, press }
	}

	test('while a cell is edited in a maths field, the button stands on the sheet; with the setting off, not', async () => {
		const { page, field, bar } = await sheetCell('x')
		const stop = cellPalette(withPalette, field)
		expect(bar()!.classList.contains('is-hidden')).toBe(false)
		setting.on = false
		for (const listener of listeners) listener()
		expect(bar()!.classList.contains('is-hidden')).toBe(true)
		setting.on = true
		for (const listener of listeners) listener()
		expect(bar()!.classList.contains('is-hidden')).toBe(false)
		// The edit ends: the button goes, and stops following the settings.
		stop()
		expect(bar()).toBeNull()
		expect(listeners.size).toBe(0)
		page.remove()
	})

	test('a pick goes into the cell’s field, at its caret, its first new box selected', async () => {
		const { page, field, press } = await sheetCell('x')
		const stop = cellPalette(withPalette, field)
		press()
		latest!.pick(fraction)
		await settle()
		expect(latest!.closed).toBe(true)
		// (`\frac` though typed fractions are full size here: a cell is a line high.)
		expect(field.getValue('latex')).toBe('x\\frac{\\placeholder{}}{\\placeholder{}}')
		expect(field.hasFocus()).toBe(true)
		stop()
		page.remove()
	})

	test('Escape closes the popover and gives the field the focus back; the edit isn’t dropped', async () => {
		const { page, field, told, press } = await sheetCell('x')
		const stop = cellPalette(withPalette, field)
		press()
		let focused = 0
		field.focus = () => void focused++
		field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event)
		expect([latest!.closed, focused, told.cancels]).toEqual([true, 1, 0])
		stop()
		page.remove()
	})

	test('the pick that started the edit goes in as the field mounts, after the cell’s formula, its first box selected', async () => {
		const doc = window.document as unknown as Document
		const sheet = doc.createElement('div')
		sheet.className = 'oxidian-sheet'
		body().appendChild(sheet)
		const field = mathCellField(editor, doc, 'x', { update: () => {}, commit: () => {}, cancel: () => {}, blur: () => {} }) as Field
		// As `MathCellEditor.svelte` does: put on the page, then the palette's part, before it has mounted.
		sheet.appendChild(field)
		const stop = cellPalette(withPalette, field, fraction.latex)
		// (Until it has mounted, or a while.)
		for (let wait = 0; wait < 100 && !field.getValue('latex').includes('frac'); wait++) await settle()
		expect(field.getValue('latex')).toBe('x\\frac{\\placeholder{}}{\\placeholder{}}')
		expect(field.selectionIsCollapsed).toBe(false)
		stop()
		sheet.remove()
	})

	test('in a hover preview’s or a Canvas card’s editor, which have no button of their own, the sheet’s shows', async () => {
		for (const around of ['hover-popover', 'canvas-node']) {
			const { page, field, bar } = await sheetCell('x', around)
			const stop = cellPalette(withPalette, field)
			expect([around, bar()?.classList.contains('is-hidden')]).toEqual([around, false])
			stop()
			page.remove()
		}
	})

	test('none in a note’s editor (the note’s button takes the pick), nor without the palette', async () => {
		const inNote = await sheetCell('x', true)
		const stop = cellPalette(withPalette, inNote.field)
		expect(inNote.sheet.querySelector(`.${paletteBarClass}`)).toBeNull()
		stop()
		inNote.page.remove()
		const bare = await sheetCell('x')
		cellPalette(editor, bare.field)
		expect(bare.bar()).toBeNull()
		bare.page.remove()
	})
})
