import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileSvelte, type CompiledSvelte } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	A cell edited through the real components: `CellEditor.svelte` over the grid and `FormulaBar.svelte` above
	it, on a real `SheetSession`, compiled for bun and mounted on happy-dom with MathLive's browser build: a
	maths cell in its field, any other text in the cell's CodeMirror editor (`FormulaInput.svelte`,
	`cell-text-editor.ts`). `math-cell.test.ts` and `cell-text-editor.test.ts` have the decisions; this is their
	wiring, and the timing between the components, the session and MathLive, which no decision shows alone.

	→ GOTCHA: Chrome (Obsidian's) sends a focused element `blur` and `focusout` as it is taken off the page;
	  happy-dom sends neither (`chromeBlursOnRemoval` adds them, for the whole file). Without them no test
	  here could see what they guard against: a maths cell that closed again as it opened.
	→ GOTCHA: assert what an element is (`!!`, its text), never the element: bun prints a failing
	  assertion's value, and printing a happy-dom element walks its whole graph, which hangs the run or
	  ends it out of memory instead of failing the test.
*/

useTestDom()
const { runtime, typeInField, keyInField } = await import('../maths-editor/test-editor')
const { EditorView } = await import('@codemirror/view')
const { undo } = await import('@codemirror/commands')
const { setStartedMathsEditor } = await import('../maths-editor/started-editor')
const { spreadsheetWith } = await import('./engine/workbook-fixture')
const { parseRange } = await import('./address')
type Session = import('./session.svelte').SheetSession
type Field = import('../maths-editor/test-editor').Field

const doc = window.document as unknown as Document

/**
 * @description Chrome's way, which happy-dom lacks: an element taken off the page (`remove()`, as Svelte and
 * the maths field's own teardown take theirs off) while it, or something in it, has the focus sends that
 * `blur` and a bubbling `focusout` first, the focus going nowhere.
 * @returns what puts happy-dom's own `remove` back
 */
function chromeBlursOnRemoval(): () => void {
	const proto = (window as unknown as { Element: { prototype: Element } }).Element.prototype
	const remove = proto.remove
	proto.remove = function (this: Element) {
		const active = this.ownerDocument.activeElement
		if (active && this.contains(active)) {
			active.dispatchEvent(new window.FocusEvent('blur') as unknown as Event)
			active.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }) as unknown as Event)
		}
		return remove.call(this)
	}
	return () => {
		proto.remove = remove
	}
}

let svelte: CompiledSvelte
let SheetSession: new (host: unknown) => Session
let stopChrome = () => {}
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads, beyond what the maths editor's tests need.
	Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement, HTMLMediaElement: window.HTMLMediaElement })
	svelte = await compileSvelte(import.meta.dir, {
		components: ['CellEditor', 'FormulaBar', 'Assist', 'FormulaInput', 'MathCellEditor', 'DrawnFormula', 'MobileKeys'],
		runes: ['session', 'markdown-cells']
	})
	SheetSession = (await svelte.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
	setStartedMathsEditor({ runtime, mathsKeyboard: () => false })
	stopChrome = chromeBlursOnRemoval()
})
afterAll(() => {
	stopChrome()
	setStartedMathsEditor(null)
	svelte.remove()
})

/** The input of the SOLVE cell this was found on (`Playground/Maths showcase sheet.md`, B18): it spills. */
const solve = '$\\operatorname{SOLVE}(x^2=16, x)$'

/**
 * @description A sheet whose B2 holds `b2`, selected, as `Sheet.svelte` lays it out: the formula bar above
 * the grid, the cell's editor in the grid, the session's `hasFocus` as the sheet's own. The grid has the focus.
 * The view's `scroller` is set once both are on the page, as the grid's effect sets it: not reactive, so
 * nothing drawn before may wait on it.
 * @param b2 - what B2 holds
 * @param hint - the argument hint the typing help shows (`EditorAssist.hint`), none by default
 */
function sheetWith(b2: string, hint: unknown = null) {
	const sheet = doc.createElement('div')
	sheet.className = 'oxidian-sheet'
	const top = doc.createElement('div')
	const grid = doc.createElement('div')
	grid.className = 'oxidian-sheet-grid'
	grid.tabIndex = 0
	sheet.append(top, grid)
	doc.body.appendChild(sheet)

	const session = new SheetSession({ openLink() {}, notify() {} })
	session.load(spreadsheetWith({ B2: b2, C2: 'area', D2: '=1+1' }), true)
	session.select(parseRange('B2')!.start)
	session.hasFocus = () => {
		const active = doc.activeElement
		return !!active && sheet.contains(active) && !!active.closest('.oxidian-sheet-grid, .oxidian-sheet-formula-field')
	}

	const reveals: unknown[] = []
	const view = {
		session,
		screenRect: () => ({ x: 0, y: 0, width: 80, height: 20 }),
		viewport: { width: 800, height: 600 },
		scroller: null as { ownerDocument: Document } | null,
		addressOf: (row: number, col: number) => `${String.fromCharCode(65 + col)}${row + 1}`,
		reveal: (at: unknown) => reveals.push(at)
	}
	const assist = { autoComplete() {}, suggestions: [], hint, chosen: 0, links: [], chosenLink: 0, braces: [], chosenBrace: 0, entries: [], chosenEntry: 0, highlight: () => [] }
	/** The editors the components told the grid's input of (`useEditor`), by place. */
	const registered: Partial<Record<'cell' | 'bar', { view: unknown }>> = {}
	// (The grid's input as far as the components use it: its keys are `grid-input.test.ts`'s.)
	const input = {
		session,
		view,
		assist,
		onEditorKeyDown() {},
		commitTyping(then: string) {
			session.commitEdit(then as never)
			reveals.push(session.selection.active)
		},
		useEditor(place: 'cell' | 'bar', editor: { view: unknown }) {
			registered[place] = editor
			return () => {
				if (registered[place] === editor) delete registered[place]
			}
		},
		complete() {},
		completeLink() {},
		completeBrace() {},
		chooseEntry() {}
	}
	const unmountBar = svelte.mount('FormulaBar', top, { input })
	const unmountCell = svelte.mount('CellEditor', grid, { view, input })
	view.scroller = { ownerDocument: doc }
	svelte.flush()
	grid.focus()

	const bar = () => top.querySelector<HTMLElement>('.oxidian-sheet-formula-field')!
	const parts = {
		session,
		grid,
		/** The cell's maths field, the bar's, and either's drawing of the formula. */
		cellField: () => grid.querySelector<Field>('math-field'),
		barField: () => bar().querySelector<Field>('math-field'),
		cellDrawing: () => grid.querySelector<HTMLElement>('.is-drawn'),
		barDrawing: () => bar().querySelector<HTMLElement>('.is-drawn'),
		/** The editors the cell and the bar show text in, as their text, caret and focus are now. */
		cellText: () => textIn(grid),
		barText: () => textIn(bar()),
		registered,
		reveals,
		/** Takes the sheet down. */
		close() {
			session.cancelEdit()
			svelte.flush()
			unmountCell()
			unmountBar()
			sheet.remove()
		}
	}
	return parts
}

/** Whether `element` has the focus (a field has it when its keyboard sink, in its shadow root, has). */
const focused = (element: Element | null) => !!element && doc.activeElement === element

/** The text editor in `root` (`cell-text-editor.ts`), as it is now: its text, its caret, whether it has the focus. */
function textIn(root: Element) {
	const dom = root.querySelector<HTMLElement>('.cm-editor')
	const view = dom && EditorView.findFromDOM(dom)
	return view && { view, value: view.state.doc.toString(), selectionStart: view.state.selection.main.from, focused: focused(view.contentDOM) }
}

/**
 * @description Waits until `done`, or the edit is over, or a second has gone (MathLive's own `focus()` puts
 * the focus in a field 60 ms after being asked, from a timer; see `lateFocus`).
 * @param session - the sheet's session
 * @param done - what is waited for
 */
async function settleUntil(session: Session, done: () => boolean) {
	svelte.flush()
	for (let wait = 0; wait < 200 && session.editing && !done(); wait++) await settle()
}

/** Presses on a drawn formula (or anything), as the mouse does, at `clientX` and `clientY` if given; whether it was cancelled. */
function press(drawing: Element | null, clientX = 0, clientY = 8): boolean {
	if (!drawing) throw new Error('nothing drawn to press')
	const event = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX, clientY })
	drawing.dispatchEvent(event as unknown as Event)
	svelte.flush()
	return event.defaultPrevented
}

/**
 * @description A field step answering where a point falls in a field's formula, which happy-dom can't lay out
 * to tell (MathLive's `getOffsetFromPoint`): offset 1, every `x` asked kept in `asked`.
 * @param asked - where the `x`s asked go
 */
function offsetOne(asked: number[]) {
	return (field: Field) => {
		field.getOffsetFromPoint = (x: number) => {
			asked.push(x)
			return 1
		}
	}
}

describe('the emulation of Chrome', () => {
	test('is live: a focused element taken off the page is blurred as it goes, the focus going nowhere', () => {
		const textarea = doc.createElement('textarea')
		doc.body.appendChild(textarea)
		textarea.focus()
		const heard: string[] = []
		textarea.addEventListener('blur', () => heard.push(`blur ${textarea.isConnected}`))
		textarea.remove()
		expect(heard).toEqual(['blur true'])
		expect(doc.activeElement === doc.body).toBe(true)
	})
})

/**
 * @description A field step giving fields MathLive's own `focus()`, which puts the page's focus in only 60 ms
 * after being asked (0.111.4, `onFocus`), in place of the runtime's, which puts it in at once (`focusAtOnce`).
 * With the runtime's, the field has the focus before the text editor's blur is looked at, so only this timing
 * shows what `cell-text-editor.ts`'s rule for an editor taken off the page is for.
 * @param field - a field being made
 */
function lateFocus(field: Field) {
	const mathliveFocus = (window.customElements.get('math-field') as unknown as { prototype: { focus(options?: FocusOptions): void } }).prototype.focus
	field.focus = (options?: FocusOptions) => mathliveFocus.call(field, options)
}

describe('a maths cell opened (F2, a double-click, Enter)', () => {
	for (const input of ['$\\frac12$', solve]) {
		for (const late of [false, true]) {
			test(`stays open in its field until the user leaves it: ${input}${late ? ', the field focused 60 ms late' : ''}`, async () => {
				const stopLate = late ? runtime.configureField(lateFocus) : () => {}
				try {
					const sheet = sheetWith(input)
					sheet.session.startEdit()
					svelte.flush()
					await settle()
					// (Premise: the timing asked for is the one the field has.)
					expect(focused(sheet.cellField())).toBe(!late)
					await settleUntil(sheet.session, () => focused(sheet.cellField()))
					// The text editor the field replaced was blurred as it went, the focus nowhere until the field took it:
					// read as leaving the sheet, that ended the edit at once.
					expect(sheet.session.editing).toMatchObject({ maths: true, place: 'cell', text: input })
					expect(focused(sheet.cellField())).toBe(true)
					await settle(100)
					expect(sheet.session.editing?.maths).toBe(true)
					expect(sheet.cellField()?.getValue('latex')).toBe(input === solve ? '\\operatorname{SOLVE}(x^2=16, x)' : '\\frac12')
					sheet.close()
				} finally {
					stopLate()
				}
			})
		}
	}

	test('leaving the sheet from its field still ends the typing, the cell keeping what was typed', async () => {
		const sheet = sheetWith('$x$')
		sheet.session.startEdit()
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		await typeInField(sheet.cellField()!, '+1')
		const outside = doc.createElement('input')
		doc.body.appendChild(outside)
		outside.focus()
		// (happy-dom moves no focus out of a shadow root: the field's own `focusout`, as a browser sends it.)
		sheet.cellField()!.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		await settle()
		expect(sheet.session.editing).toBeNull()
		expect(sheet.session.inputText(1, 1)).toBe('$x+1$')
		outside.remove()
		sheet.close()
	})

	test('leaving the sheet from a cell’s text editor (plain text) still ends the typing', async () => {
		const sheet = sheetWith('abc')
		sheet.session.startEdit()
		svelte.flush()
		expect(sheet.cellText()?.focused).toBe(true)
		const outside = doc.createElement('input')
		doc.body.appendChild(outside)
		outside.focus()
		await settle()
		expect(sheet.session.editing).toBeNull()
		outside.remove()
		sheet.close()
	})
})

describe('the formula bar', () => {
	test('draws a cell holding one formula as maths, not its LaTeX; text and `=` formulas stay text', () => {
		const sheet = sheetWith(solve)
		const drawing = sheet.barDrawing()
		expect(!!drawing?.querySelector('.ML__latex')).toBe(true)
		expect(drawing?.textContent).not.toContain('\\')
		expect(drawing?.getAttribute('role')).toBe('button')
		// (A button's label stands for its content: the formula is heard in it.)
		expect(drawing?.getAttribute('aria-label')).toBe("Formula bar: the active cell's content: SOLVE Open paren. 'X' squared equals 16 comma 'X' Close paren.")
		expect(!!sheet.barText()).toBe(false)

		sheet.session.select(parseRange('C2')!.start)
		svelte.flush()
		expect([!!sheet.barDrawing(), sheet.barText()?.value]).toEqual([false, 'area'])
		sheet.session.select(parseRange('D2')!.start)
		svelte.flush()
		expect([!!sheet.barDrawing(), sheet.barText()?.value]).toEqual([false, '=1+1'])
		sheet.close()
	})

	test('a press edits the cell there, in a maths field that stays open; the cell’s editor draws the formula', async () => {
		const sheet = sheetWith(solve)
		press(sheet.barDrawing())
		// At once in a field: never the LaTeX in a text editor, in the bar or the cell.
		expect(sheet.session.editing).toMatchObject({ place: 'bar', maths: true })
		expect([!!sheet.barText(), !!sheet.cellText()]).toEqual([false, false])
		await settleUntil(sheet.session, () => focused(sheet.barField()))
		expect(focused(sheet.barField())).toBe(true)
		expect(sheet.barField()?.getValue('latex')).toBe('\\operatorname{SOLVE}(x^2=16, x)')
		expect(!!sheet.cellField()).toBe(false)
		expect(!!sheet.cellDrawing()?.querySelector('.ML__latex')).toBe(true)
		sheet.close()
	})

	test('typing in one redraws the other, the typing moving between them with the edit open, and Enter commits', async () => {
		const sheet = sheetWith('$x$')
		press(sheet.barDrawing())
		await settleUntil(sheet.session, () => focused(sheet.barField()))
		const before = sheet.cellDrawing()?.innerHTML
		await typeInField(sheet.barField()!, '+1')
		svelte.flush()
		expect(sheet.session.editing?.text).toBe('$x+1$')
		expect(sheet.cellDrawing()?.innerHTML).not.toBe(before)
		expect(sheet.cellDrawing()?.textContent).toContain('1')

		// Back into the cell: its field holds what was typed in the bar, and the bar draws it.
		press(sheet.cellDrawing())
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		expect(sheet.session.editing).toMatchObject({ place: 'cell', maths: true, text: '$x+1$' })
		expect(sheet.cellField()?.getValue('latex')).toBe('x+1')
		expect(!!sheet.barField()).toBe(false)
		await typeInField(sheet.cellField()!, '+2')
		svelte.flush()
		expect(sheet.barDrawing()?.textContent).toContain('2')

		await keyInField(sheet.cellField()!, 'Enter')
		svelte.flush()
		expect(sheet.session.editing).toBeNull()
		expect(sheet.session.inputText(1, 1)).toBe('$x+1+2$')
		sheet.session.select(parseRange('B2')!.start)
		svelte.flush()
		expect(sheet.barDrawing()?.textContent).toContain('2')
		sheet.close()
	})

	test('Enter in the bar’s field commits and moves on, as in the cell; Escape drops what was typed', async () => {
		const sheet = sheetWith('$x$')
		press(sheet.barDrawing())
		await settleUntil(sheet.session, () => focused(sheet.barField()))
		await typeInField(sheet.barField()!, '+1')
		await keyInField(sheet.barField()!, 'Enter')
		svelte.flush()
		expect(sheet.session.editing).toBeNull()
		expect(sheet.session.inputText(1, 1)).toBe('$x+1$')
		// (Down, as Enter goes in the grid; and into view.)
		expect(sheet.session.selection.active).toEqual({ row: 2, col: 1 })
		expect(sheet.reveals).toHaveLength(1)

		sheet.session.select(parseRange('B2')!.start)
		svelte.flush()
		press(sheet.barDrawing())
		await settleUntil(sheet.session, () => focused(sheet.barField()))
		await typeInField(sheet.barField()!, '+5')
		await keyInField(sheet.barField()!, 'Escape')
		svelte.flush()
		expect(sheet.session.editing).toBeNull()
		expect(sheet.session.inputText(1, 1)).toBe('$x+1$')
		sheet.close()
	})
})

describe('the caret, in and out of the formula (the owner, 2026-12-16)', () => {
	test('opened by a press, the field’s caret goes where it landed: a double-click on the cell, a press on the bar’s drawing (mutant: the press not passed on)', async () => {
		const asked: number[] = []
		const stopOffsets = runtime.configureField(offsetOne(asked))
		try {
			const sheet = sheetWith('$x+1$')
			// (As `GridInput.onDoubleClick` starts it.)
			sheet.session.startEdit({ press: { x: 33, y: 9 } })
			await settleUntil(sheet.session, () => focused(sheet.cellField()) && asked.length > 0)
			expect([sheet.cellField()?.position, asked]).toEqual([1, [33]])
			// Taken: a field opening later for this edit doesn't go back there.
			expect(sheet.session.editing && 'press' in sheet.session.editing).toBe(false)
			sheet.session.cancelEdit()
			svelte.flush()

			press(sheet.barDrawing(), 21)
			await settleUntil(sheet.session, () => focused(sheet.barField()) && asked.length > 1)
			expect([sheet.barField()?.position, asked]).toEqual([1, [33, 21]])
			sheet.close()
		} finally {
			stopOffsets()
		}
	})

	test('Right past the formula’s end goes on as text in the cell, the caret after it; what is typed there stays (mutant: arrows at the edge stay)', async () => {
		const sheet = sheetWith('$x$')
		sheet.session.startEdit()
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		await typeInField(sheet.cellField()!, '+1')
		await keyInField(sheet.cellField()!, 'ArrowRight')
		svelte.flush()
		expect(sheet.session.editing).toMatchObject({ maths: false, mode: 'edit', text: '$x+1$', caret: 5, caretEnd: 5 })
		expect([!!sheet.cellField(), sheet.cellText()?.focused, sheet.cellText()?.value, sheet.cellText()?.selectionStart]).toEqual([false, true, '$x+1$', 5])
		// The bar shows the text too: no field or drawing anywhere.
		expect([!!sheet.barField(), !!sheet.barDrawing(), sheet.barText()?.value]).toEqual([false, false, '$x+1$'])
		// Still one formula, yet it stays text until the edit ends.
		await settle(20)
		expect(sheet.session.editing?.maths).toBe(false)

		sheet.cellText()!.view.dispatch({ changes: { from: 5, insert: ' apples' }, selection: { anchor: 12 }, userEvent: 'input.type' })
		sheet.session.commitEdit('enter')
		svelte.flush()
		expect(sheet.session.inputText(1, 1)).toBe('$x+1$ apples')
		sheet.close()
	})

	test('in a cell typed over (`$$`), the arrows then move the caret through the text, as after F2: they brought it out (mutant: still finishing the cell)', async () => {
		const sheet = sheetWith('$x$')
		sheet.session.select(parseRange('E5')!.start)
		sheet.session.startEdit({ text: '$$' })
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		expect(sheet.session.editing).toMatchObject({ maths: true, mode: 'enter' })
		await typeInField(sheet.cellField()!, 'y')
		await keyInField(sheet.cellField()!, 'ArrowRight')
		svelte.flush()
		expect(sheet.session.editing).toMatchObject({ maths: false, mode: 'edit', text: '$y$', caret: 3 })
		sheet.close()
	})

	test('Left past its start goes on as text with the caret before it; opened again, the cell is maths again', async () => {
		const sheet = sheetWith('$x$')
		sheet.session.startEdit()
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		sheet.cellField()!.position = 0
		await keyInField(sheet.cellField()!, 'ArrowLeft')
		svelte.flush()
		expect(sheet.session.editing).toMatchObject({ maths: false, text: '$x$', caret: 0 })
		expect([sheet.cellText()?.focused, sheet.cellText()?.selectionStart]).toEqual([true, 0])
		sheet.session.cancelEdit()
		svelte.flush()
		sheet.session.startEdit()
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		expect(sheet.session.editing?.maths).toBe(true)
		sheet.close()
	})

	test('a press beside the formula in the bar’s box keeps the edit, going on as text there, the caret on that side (mutant: no answer to it)', async () => {
		const sheet = sheetWith('$x$')
		press(sheet.barDrawing())
		await settleUntil(sheet.session, () => focused(sheet.barField()))
		const box = sheet.barField()!.closest('.oxidian-sheet-input-box')!
		// (happy-dom lays nothing out: the field's box is at 0, so a press at 30 is right of it.)
		expect(press(box, 30)).toBe(true)
		await settle()
		expect(sheet.session.editing).toMatchObject({ place: 'bar', maths: false, text: '$x$', caret: 3 })
		expect([!!sheet.barField(), sheet.barText()?.focused, sheet.barText()?.selectionStart]).toEqual([false, true, 3])
		sheet.close()
	})

	test('a press anywhere in the bar’s box round its drawing (its padding) moves the typing there, never ending the edit (mutant: heard on the drawing only)', async () => {
		const sheet = sheetWith('$x$')
		sheet.session.startEdit()
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		const box = sheet.barDrawing()!.parentElement!
		expect(press(box, 2)).toBe(true)
		await settleUntil(sheet.session, () => focused(sheet.barField()))
		expect(sheet.session.editing).toMatchObject({ place: 'bar', maths: true, text: '$x$' })
		expect(focused(sheet.barField())).toBe(true)
		// Another button: nothing (the menu's).
		sheet.session.editIn('cell')
		svelte.flush()
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		const right = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 })
		sheet.barDrawing()!.dispatchEvent(right as unknown as Event)
		svelte.flush()
		expect(sheet.session.editing?.place).toBe('cell')
		sheet.close()
	})

	test('a press on the bar’s own scrollbar (a long formula scrolls sideways) is the scrollbar’s, the drawing’s and the field’s alike (mutant: taken as a press beside the formula)', async () => {
		const sheet = sheetWith('$x$')
		/** The bar's maths box laid out with a 10px sideways scrollbar under 28px of content, as happy-dom can't. */
		const scrolling = () => {
			const box = sheet.barDrawing()?.parentElement ?? sheet.barField()!.closest('.oxidian-sheet-input-box')!
			box.getBoundingClientRect = () => ({ top: 0, left: 0, width: 302, height: 40, right: 302, bottom: 40, x: 0, y: 0, toJSON() {} }) as DOMRect
			for (const [name, value] of [['clientTop', 1], ['clientLeft', 1], ['clientWidth', 300], ['clientHeight', 28]] as const) Object.defineProperty(box, name, { value })
			;(box as HTMLElement).style.border = '1px solid'
			return box
		}
		sheet.session.startEdit()
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		// The drawing's box: the edit stays in the cell.
		expect(press(scrolling(), 100, 33)).toBe(false)
		expect(sheet.session.editing?.place).toBe('cell')
		// The field's: the edit stays in the bar's field.
		expect(press(scrolling(), 100, 10)).toBe(true)
		await settleUntil(sheet.session, () => focused(sheet.barField()))
		expect(press(scrolling(), 100, 33)).toBe(false)
		await settle()
		expect(sheet.session.editing).toMatchObject({ place: 'bar', maths: true })
		sheet.close()
	})

	test('an empty field (`$$` just typed) keeps the caret, by an arrow or a press beside it, and the cell its maths (mutant: an empty field left)', async () => {
		const sheet = sheetWith('$x$')
		sheet.session.select(parseRange('E5')!.start)
		sheet.session.startEdit({ text: '$$' })
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		await keyInField(sheet.cellField()!, 'ArrowRight')
		await keyInField(sheet.cellField()!, 'ArrowLeft')
		expect(press(sheet.grid.querySelector('.oxidian-sheet-editor'), 30)).toBe(true)
		await settle()
		svelte.flush()
		expect(sheet.session.editing).toMatchObject({ maths: true, text: '' })
		expect(focused(sheet.cellField())).toBe(true)
		// Typed into afterwards, it is still maths.
		await typeInField(sheet.cellField()!, 'z')
		expect(sheet.session.editing).toMatchObject({ maths: true, text: '$z$' })
		sheet.close()
	})

	test('and in the cell’s editor, anywhere in it beside the field', async () => {
		const sheet = sheetWith('$x$')
		sheet.session.startEdit()
		await settleUntil(sheet.session, () => focused(sheet.cellField()))
		const editor = sheet.grid.querySelector('.oxidian-sheet-editor')!
		expect(press(editor, -10)).toBe(true)
		await settle()
		expect(sheet.session.editing).toMatchObject({ place: 'cell', maths: false, caret: 0 })
		expect(sheet.cellText()?.focused).toBe(true)
		sheet.close()
	})
})

describe('text typed in the cell’s editor and the bar (CodeMirror’s, `cell-text-editor.ts`)', () => {
	/** Types `text` at the caret of a place's editor, as CodeMirror does for a key. */
	const typeText = (editor: { view: InstanceType<typeof EditorView> } | null, text: string) => {
		if (!editor) throw new Error('no text editor')
		const { from, to } = editor.view.state.selection.main
		editor.view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' })
	}

	test('a cell of text is typed in the cell’s editor, which takes the focus; the bar shows what is typed', () => {
		const sheet = sheetWith('abc')
		sheet.session.startEdit()
		svelte.flush()
		expect([sheet.cellText()?.value, sheet.cellText()?.focused]).toEqual(['abc', true])
		typeText(sheet.cellText(), 'd')
		expect([sheet.session.editing?.text, sheet.session.editing?.caret]).toEqual(['abcd', 4])
		svelte.flush()
		expect([sheet.barText()?.value, sheet.barText()?.focused]).toEqual(['abcd', false])
		sheet.close()
	})

	// (So a function chosen from the list, a line break or the phone's `=` go through the editor: `grid-input.ts`.)
	test('each editor is told to the grid’s input while it is on the page', () => {
		const sheet = sheetWith('abc')
		expect(!!sheet.registered.bar && sheet.registered.bar.view === sheet.barText()?.view).toBe(true)
		expect(!!sheet.registered.cell).toBe(false)
		sheet.session.startEdit()
		svelte.flush()
		expect(!!sheet.registered.cell && sheet.registered.cell.view === sheet.cellText()?.view).toBe(true)
		sheet.session.cancelEdit()
		svelte.flush()
		expect(!!sheet.registered.cell).toBe(false)
		sheet.close()
	})

	test('a cell picked into a formula reaches the editor as an undo step of its own', () => {
		const sheet = sheetWith('x')
		sheet.session.startEdit({ text: '=1+' })
		svelte.flush()
		expect(sheet.session.pick(parseRange('C2')!.start)).toBe(true)
		svelte.flush()
		expect(sheet.cellText()?.value).toBe('=1+C2')
		undo(sheet.cellText()!.view)
		expect(sheet.cellText()?.value).toBe('=1+')
		sheet.close()
	})

	test('the bar follows the active cell afresh: Ctrl+Z there never reaches back into an edit made before', () => {
		const sheet = sheetWith('x')
		sheet.session.select(parseRange('C2')!.start)
		svelte.flush()
		expect(sheet.barText()?.value).toBe('area')
		sheet.barText()!.view.contentDOM.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event)
		expect(sheet.session.editing?.place).toBe('bar')
		typeText(sheet.barText(), '!')
		sheet.session.commitEdit(null)
		svelte.flush()
		expect(sheet.session.inputText(1, 2)).toBe('area!')
		expect(sheet.barText()?.value).toBe('area!')
		expect(undo(sheet.barText()!.view)).toBe(false)
		sheet.close()
	})

	test('the focus coming into the bar while the cell is typed in moves the typing there, and the bar takes it', () => {
		const sheet = sheetWith('abc')
		sheet.session.startEdit()
		svelte.flush()
		sheet.barText()!.view.contentDOM.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event)
		svelte.flush()
		expect(sheet.session.editing?.place).toBe('bar')
		expect(sheet.barText()?.focused).toBe(true)
		sheet.close()
	})

	test('while a maths field in the editor has the focus, the typing help is out of the way', () => {
		const sheet = sheetWith('x', { name: 'SUM', args: ['value'], current: 0, description: 'Adds.' })
		sheet.session.startEdit({ text: '=SUM(' })
		svelte.flush()
		const help = () => !!sheet.grid.querySelector('.oxidian-sheet-assist')
		expect(help()).toBe(true)
		sheet.session.editInField(true)
		svelte.flush()
		expect(help()).toBe(false)
		sheet.session.editInField(false)
		svelte.flush()
		expect(help()).toBe(true)
		sheet.close()
	})

	test('and in the bar', () => {
		const sheet = sheetWith('x', { name: 'SUM', args: ['value'], current: 0, description: 'Adds.' })
		sheet.session.startEdit({ text: '=SUM(', place: 'bar' })
		svelte.flush()
		const help = () => !!sheet.grid.closest('.oxidian-sheet')?.querySelector('.oxidian-sheet-formula-field .oxidian-sheet-assist')
		expect(help()).toBe(true)
		sheet.session.editInField(true)
		svelte.flush()
		expect(help()).toBe(false)
		sheet.close()
	})
})

test('the phone’s row of keys types its `=` through the grid’s input, into the edit’s editor', () => {
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const typed: string[] = []
	const unmount = svelte.mount('MobileKeys', target, { input: { session: { isPointing: () => false }, view: { reveal() {} }, typeText: (text: string) => typed.push(text) } })
	svelte.flush()
	const equals = [...target.querySelectorAll('button')].find((button) => button.textContent?.trim() === '=')
	equals?.click()
	expect(typed).toEqual(['='])
	unmount()
	target.remove()
})

describe('the editor follows the sheet', () => {
	test('read-only: the bar takes no typing', () => {
		const sheet = sheetWith('x')
		svelte.flush()
		expect(sheet.barText()?.view.state.readOnly).toBe(false)
		sheet.session.live = { readOnly: true } as never
		svelte.flush()
		expect(sheet.barText()?.view.state.readOnly).toBe(true)
		sheet.session.live = null
		sheet.close()
	})

	test('the cell typed in moving (rows inserted elsewhere), its editor is called by its new address', () => {
		const sheet = sheetWith('x')
		sheet.session.startEdit()
		svelte.flush()
		expect(sheet.cellText()?.view.contentDOM.getAttribute('aria-label')).toBe('Edit B2')
		sheet.session.editing = { ...sheet.session.editing!, row: 2 }
		svelte.flush()
		expect(sheet.cellText()?.view.contentDOM.getAttribute('aria-label')).toBe('Edit B3')
		sheet.close()
	})
})
