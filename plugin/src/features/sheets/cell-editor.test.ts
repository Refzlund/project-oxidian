import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileSvelte, type CompiledSvelte } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	A maths cell edited through the real components: `CellEditor.svelte` over the grid and `FormulaBar.svelte`
	above it, on a real `SheetSession`, compiled for bun and mounted on happy-dom with MathLive's browser
	build. `math-cell.test.ts` has the decisions; this is their wiring, and the timing between the
	components, the session and MathLive, which no decision shows alone.

	→ GOTCHA: Chrome (Obsidian's) sends a focused element `blur` and `focusout` as it is taken off the page;
	  happy-dom sends neither (`chromeBlursOnRemoval` adds them, for the whole file). Without them no test
	  here could see what they guard against: a maths cell that closed again as it opened.
	→ GOTCHA: assert what an element is (`!!`, its text), never the element: bun prints a failing
	  assertion's value, and printing a happy-dom element walks its whole graph, which hangs the run or
	  ends it out of memory instead of failing the test.
*/

useTestDom()
const { runtime, typeInField, keyInField } = await import('../maths-editor/test-editor')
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
		components: ['CellEditor', 'FormulaBar', 'Assist', 'FormulaInput', 'MathCellEditor', 'DrawnFormula'],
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
 */
function sheetWith(b2: string) {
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
		addressOf: () => 'B2',
		reveal: (at: unknown) => reveals.push(at)
	}
	const assist = { autoComplete() {}, suggestions: [], hint: null, chosen: 0, links: [], chosenLink: 0, braces: [], chosenBrace: 0, entries: [], chosenEntry: 0, highlight: () => [] }
	const input = { session, view, assist, onEditorKeyDown() {}, onEditorBeforeInput() {}, complete() {}, completeLink() {}, completeBrace() {}, chooseEntry() {} }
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
		/** The textareas, as the cell's editor and the bar show text. */
		cellText: () => grid.querySelector<HTMLTextAreaElement>('textarea'),
		barText: () => bar().querySelector<HTMLTextAreaElement>('textarea'),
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

/** Presses on a drawn formula, as the mouse does. */
function press(drawing: HTMLElement | null) {
	if (!drawing) throw new Error('nothing drawn to press')
	drawing.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }) as unknown as Event)
	svelte.flush()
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
 * With the runtime's, the field has the focus before the textarea's blur is looked at, so only this timing
 * shows what `FormulaInput.svelte`'s rule for a textarea taken off the page is for.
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
					// The textarea the field replaced was blurred as it went, the focus nowhere until the field took it:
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

	test('leaving the sheet from a cell’s textarea (plain text) still ends the typing', async () => {
		const sheet = sheetWith('abc')
		sheet.session.startEdit()
		svelte.flush()
		expect(focused(sheet.cellText())).toBe(true)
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
		// At once in a field: never the LaTeX in a textarea, in the bar or the cell.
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
