import { afterEach, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	Maths in a cell (`math-cell.ts`): where the maths editor may make a cell's fields, the shortcuts held back while
	one has the focus, and the maths palette on a sheet, with MathLive's real browser build on happy-dom (the maths
	editor's test runtime) and a real cell editor (`cell-text-editor.ts`). The session is a stand-in.
*/

useTestDom()
const { cellMathsEditor, cellPalette, heldInMathsField } = await import('./math-cell')
const { cellMathsExtension, cellTextEditor } = await import('./cell-text-editor')
const { paletteBarClass } = await import('../maths-editor/palette/palette-css')
const { paletteGroups } = await import('../maths-editor/palette/palette-items')
type PaletteItem = import('../maths-editor/palette/palette-items').PaletteItem
const { body, fieldsOf, runtime } = await import('../maths-editor/test-editor')
type EditState = import('./session.svelte').EditState
type CellTextHost = import('./cell-text-editor').CellTextHost
type CellTextEditor = import('./cell-text-editor').CellTextEditor

/** The maths editor as started, on the test runtime. */
const editor = { runtime, mathsKeyboard: () => false }

/** An edit of A1 opened on `text` (F2), as the session holds it, a maths field in it having the focus or not. */
function edit(text: string, inField: boolean): EditState {
	return { sheetId: 's1', row: 0, col: 0, text, original: text, mode: 'edit', place: 'cell', caret: 0, caretEnd: 0, picked: null, point: null, inField }
}

describe('where a cell’s maths is a field', () => {
	test('only with the editor started, in the window MathLive was loaded in (a pop-out shows the text alone)', () => {
		const doc = window.document as unknown as Document
		const popOut = new window.DOMParser().parseFromString('<p></p>', 'text/html') as unknown as Document
		expect(cellMathsEditor(editor, doc)).toBe(editor)
		expect(cellMathsEditor(editor, popOut)).toBeNull()
		expect(cellMathsEditor(editor, undefined)).toBeNull()
		expect(cellMathsEditor(null, doc)).toBeNull()
	})

	test('while a maths field has the focus, the sheet holds back its look shortcuts, which would wrap the input round the formula', () => {
		const inField = edit('$x$ cm', true)
		expect(['b', 'i', 'u'].map((key) => heldInMathsField(inField, key, false))).toEqual([true, true, true])
		expect(heldInMathsField(inField, '5', true)).toBe(true)
		expect(heldInMathsField(inField, '5', false)).toBe(false)
		expect(heldInMathsField(inField, 'z', false)).toBe(false)
		expect(heldInMathsField(edit('$x$ cm', false), 'b', false)).toBe(false)
		expect(heldInMathsField(null, 'b', false)).toBe(false)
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

	/** Every cell editor a test made, taken off after it. */
	const made: CellTextEditor[] = []
	afterEach(() => {
		for (const each of made.splice(0)) each.destroy()
	})

	/**
	 * A sheet's element with a cell's editor holding `$latex$`, its formula's field open with the focus: on the page,
	 * or inside a note's editor (`cm-editor`), or one inside a hover preview or a Canvas card (`hover-popover`, …).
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
		const box = doc.createElement('div')
		page.appendChild(sheet)
		sheet.appendChild(box)
		body().appendChild(typeof around === 'string' ? outer : page)
		const told = { cancels: 0 }
		const host: CellTextHost = {
			edited: () => {},
			key: () => {},
			brace: () => null,
			focused: () => {},
			blurred: () => {},
			commit: () => {},
			cancel: () => told.cancels++,
			inField: () => {},
			leftField: () => {}
		}
		const cell = cellTextEditor(box, { text: `$${latex}$`, label: 'Edit A1', readOnly: false, host, maths: cellMathsExtension(editor) })
		made.push(cell)
		cell.openFormula(null)
		await settle()
		const bar = () => sheet.querySelector<HTMLElement>(`:scope > .${paletteBarClass}`)
		const press = () => bar()!.querySelector('button')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)
		return { page: typeof around === 'string' ? outer : page, sheet, view: cell.view, field: () => fieldsOf(cell.view)[0], told, bar, press }
	}

	test('while a maths field in the cell’s editor has the focus, the button stands on the sheet; with the setting off, not', async () => {
		const { page, view, field, bar } = await sheetCell('x')
		// (Premise: the formula's field is open, with the focus.)
		expect(field()?.hasFocus()).toBe(true)
		const stop = cellPalette(withPalette, view)
		expect(bar()!.classList.contains('is-hidden')).toBe(false)
		setting.on = false
		for (const listener of listeners) listener()
		expect(bar()!.classList.contains('is-hidden')).toBe(true)
		setting.on = true
		for (const listener of listeners) listener()
		expect(bar()!.classList.contains('is-hidden')).toBe(false)
		// The editor goes: the button goes, and stops following the settings.
		stop()
		expect(bar()).toBeNull()
		expect(listeners.size).toBe(0)
		page.remove()
	})

	test('hidden while the cell’s text has the focus, the field closed; shown again as a field takes it', async () => {
		const { page, view, field, bar } = await sheetCell('x')
		const stop = cellPalette(withPalette, view)
		const open = field()!
		view.focus()
		// (happy-dom moves no focus out of a shadow root: the field's own `focusout`, as a browser sends it.)
		open.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: view.contentDOM as never }) as unknown as Event)
		await settle()
		expect([fieldsOf(view).length, bar()!.classList.contains('is-hidden')]).toEqual([0, true])
		view.dispatch({ selection: { anchor: 3 } })
		view.contentDOM.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', bubbles: true, cancelable: true }) as unknown as Event)
		await settle()
		expect([field()?.hasFocus(), bar()!.classList.contains('is-hidden')]).toEqual([true, false])
		stop()
		page.remove()
	})

	test('a pick goes into the field, at its caret, its first new box selected, and from there into the cell’s text', async () => {
		const { page, view, field, press } = await sheetCell('x')
		const stop = cellPalette(withPalette, view)
		press()
		latest!.pick(fraction)
		await settle()
		expect(latest!.closed).toBe(true)
		// (`\frac` though typed fractions are full size here: a cell is a line high.)
		expect(field()?.getValue('latex')).toBe('x\\frac{\\placeholder{}}{\\placeholder{}}')
		expect([field()?.hasFocus(), field()?.selectionIsCollapsed]).toEqual([true, false])
		expect(view.state.doc.toString()).toBe('$x\\frac{}{}$')
		stop()
		page.remove()
	})

	test('while the popover is open the button stays, wherever the focus went (its search); Escape closes it and gives the field the focus back; the edit isn’t dropped', async () => {
		const { page, view, field, told, bar, press } = await sheetCell('x')
		const stop = cellPalette(withPalette, view)
		press()
		// (As the popover's search takes the focus: the field closes.)
		view.focus()
		await settle()
		expect([fieldsOf(view).length, latest!.closed, bar()!.classList.contains('is-hidden')]).toEqual([0, false, false])
		latest!.target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event)
		await settle()
		expect([latest!.closed, field()?.hasFocus(), told.cancels]).toEqual([true, true, 0])
		stop()
		page.remove()
	})

	test('in a hover preview’s or a Canvas card’s editor, which have no button of their own, the sheet’s shows', async () => {
		for (const around of ['hover-popover', 'canvas-node']) {
			const { page, view, bar } = await sheetCell('x', around)
			const stop = cellPalette(withPalette, view)
			expect([around, bar()?.classList.contains('is-hidden')]).toEqual([around, false])
			stop()
			page.remove()
		}
	})

	test('none in a note’s editor (the note’s button takes the pick), nor without the palette', async () => {
		const inNote = await sheetCell('x', true)
		const stop = cellPalette(withPalette, inNote.view)
		expect(inNote.sheet.querySelector(`.${paletteBarClass}`)).toBeNull()
		stop()
		inNote.page.remove()
		const bare = await sheetCell('x')
		cellPalette(editor, bare.view)
		expect(bare.bar()).toBeNull()
		bare.page.remove()
	})
})
