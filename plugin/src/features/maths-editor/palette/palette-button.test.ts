import { describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from '../test-dom'

/*
	The palette's button on a note's editor, when it shows, and where a pick goes. The popover is a stand-in
	here that records what the button gives it, so a test can pick (`palette-preview.test.ts` mounts the real
	one).
*/

useTestDom()
const { mathsPalette } = await import('./palette-button')
const { insertLatex } = await import('../insert-maths')
const { drawingBarClass, drawingPaletteRowRules, drawingStyleRowRule, hiddenForDrawing, hiddenUnderKeyboard, keyboardShownClass, paletteBarClass, paletteCss, palettePopoverClass, paletteRowRules } = await import('./palette-css')
const { palettePopoverOf } = await import('./palette-opener')
const { focusIsText, onFocusLeavingText } = await import('../../drawings/markdown-editor')
const { paletteGroups } = await import('./palette-items')
const { editor, fieldsOf, focusLeaves, hostsOf, keyInField, keyInNote, runtime, typeInField, typeInNote } = await import('../test-editor')
const { undo } = await import('@codemirror/commands')
const { Decoration, EditorView, WidgetType } = await import('@codemirror/view')
const { StateField } = await import('@codemirror/state')
type DecorationSet = import('@codemirror/view').DecorationSet
type View = import('../test-editor').View
type PaletteItem = import('./palette-items').PaletteItem

/**
 * The palette's setting, the size of a typed fraction (`\frac` here unless a test says otherwise; the setting's
 * default is `\dfrac`) and the editor's mode, as the stand-in host reports them.
 */
const host: { enabled: boolean; fraction: 'dfrac' | 'frac'; livePreview: boolean } = { enabled: true, fraction: 'frac', livePreview: true }

/** Who follows the stand-in settings (`onSettingsChange`). */
const settingsListeners = new Set<() => void>()

/** The stand-in settings changed. */
const settingsChanged = () => {
	for (const listener of settingsListeners) listener()
}

/** What the button gave the latest popover: its element, how to pick, and how to draw an item. */
let latest: { target: HTMLElement; pick: (item: PaletteItem) => void; preview: (item: PaletteItem) => HTMLElement; closed: boolean } | null = null

/** The palette for a test editor, with the popover's stand-in. */
const palette = () =>
	mathsPalette({
		runtime,
		enabled: () => host.enabled,
		fractionSize: () => host.fraction,
		onSettingsChange: (listener) => {
			settingsListeners.add(listener)
			return () => settingsListeners.delete(listener)
		},
		isLivePreview: () => host.livePreview,
		openPopover: (target, pick, preview) => {
			const opened = { target, pick, preview, closed: false }
			latest = opened
			return () => {
				opened.closed = true
			}
		}
	})

/** An editor with the palette. */
const withPalette = (marked: string) => editor(marked, { before: [palette()] })

/** The palette button's bar in an editor. */
const barOf = (view: View) => view.dom.querySelector<HTMLElement>(`.${paletteBarClass}`)!

/** Presses the palette button. */
const press = (view: View) => barOf(view).querySelector('button')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)

/** A palette item by name. */
const itemNamed = (name: string) => paletteGroups.flatMap((group) => group.items).find((item) => item.name === name)!

/** Whether a palette bar is hidden. */
const isHidden = (bar: HTMLElement) => bar.classList.contains('is-hidden')

/** An editor with the palette and its formula's field open (the cursor arrived at `$x$` from after it). */
async function inFormula(marked = 'Area $x$| now') {
	const view = withPalette(marked)
	keyInNote(view, 'ArrowLeft')
	await settle()
	return view
}

/** Ends a field's edit as a browser would, and puts the note's cursor at `at` (out of the formula). */
async function leaveFormula(view: View, at: number) {
	for (const field of fieldsOf(view)) await focusLeaves(view, field)
	view.dispatch({ selection: { anchor: at } })
	await settle()
}

describe('when the button shows', () => {
	test('while a formula is edited in its field; not with the cursor in the note’s text', async () => {
		const view = withPalette('Area $x$| now')
		view.focus()
		view.dispatch({})
		expect(isHidden(barOf(view))).toBe(true)
		keyInNote(view, 'ArrowLeft')
		await settle()
		expect(fieldsOf(view)[0].hasFocus()).toBe(true)
		expect(isHidden(barOf(view))).toBe(false)
		expect(barOf(view).classList.contains('oxidian-format-bar')).toBe(true)
		expect(view.dom.ownerDocument.head.querySelector('style.oxidian-maths-palette-style')).not.toBeNull()
		await leaveFormula(view, 0)
		expect(isHidden(barOf(view))).toBe(true)
		view.destroy()
		expect(view.dom.querySelector(`.${paletteBarClass}`)).toBeNull()
	})

	test('with the cursor in a formula’s LaTeX (one left to Obsidian), between its dollars only', async () => {
		// A comment keeps the formula Obsidian's: its LaTeX shows, with the note's cursor in it.
		const view = withPalette('Area $x| % c$ now')
		view.focus()
		view.dispatch({})
		expect(fieldsOf(view).length).toBe(0)
		expect(isHidden(barOf(view))).toBe(false)
		for (const [at, hidden] of [[5, true], [6, false], [11, false], [12, true], [0, true]] as const) {
			view.dispatch({ selection: { anchor: at } })
			expect([at, isHidden(barOf(view))]).toEqual([at, hidden])
		}
		// The note's text without the focus (it went to another pane): none.
		view.dispatch({ selection: { anchor: 7 } })
		view.contentDOM.blur()
		await settle()
		expect(isHidden(barOf(view))).toBe(true)
		view.destroy()
	})

	test('not with the setting off or in Source mode, even in a formula', async () => {
		const view = await inFormula()
		expect(isHidden(barOf(view))).toBe(false)
		press(view)
		host.enabled = false
		view.dispatch({})
		expect(isHidden(barOf(view))).toBe(true)
		// An open popover goes with the button.
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).toBeNull()
		host.enabled = true
		host.livePreview = false
		view.dispatch({})
		expect(isHidden(barOf(view))).toBe(true)
		host.livePreview = true
		view.dispatch({})
		expect(isHidden(barOf(view))).toBe(false)
		view.destroy()
	})

	test('follows the setting as it changes, without waiting for the editor to update', async () => {
		const view = await inFormula()
		press(view)
		host.enabled = false
		settingsChanged()
		expect(isHidden(barOf(view))).toBe(true)
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).toBeNull()
		host.enabled = true
		settingsChanged()
		expect(isHidden(barOf(view))).toBe(false)
		view.destroy()
		expect(settingsListeners.size).toBe(0)
	})

	test('stays while its popover is open, the focus in the popover’s search', async () => {
		const view = await inFormula()
		press(view)
		const search = (window.document as unknown as Document).createElement('input')
		latest!.target.appendChild(search)
		search.focus()
		await focusLeaves(view, fieldsOf(view)[0])
		search.focus()
		await settle()
		expect(isHidden(barOf(view))).toBe(false)
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).not.toBeNull()
		view.destroy()
	})

	test('hides once its popover closes with no maths left being written (Escape from the search, the field gone)', async () => {
		const view = await inFormula()
		press(view)
		const search = (window.document as unknown as Document).createElement('input')
		latest!.target.appendChild(search)
		await focusLeaves(view, fieldsOf(view)[0])
		search.focus()
		await settle()
		expect(isHidden(barOf(view))).toBe(false)
		// As in WebKit (iOS), no `focusout` for the search as it leaves the page: the close itself looks again.
		latest!.target.addEventListener('focusout', (event) => event.stopPropagation())
		search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event)
		expect(latest!.closed).toBe(true)
		await settle()
		expect(isHidden(barOf(view))).toBe(true)
		view.destroy()
	})

	test('while a sheet’s cell in the note is edited in its maths field', async () => {
		const view = withPalette('Area | now')
		view.focus()
		view.dispatch({})
		expect(isHidden(barOf(view))).toBe(true)
		const cell = runtime.createField(window.document as unknown as Document, { display: false, phone: false, readOnly: false })
		cell.addEventListener('mount', () => cell.focus(), { once: true })
		view.dom.appendChild(cell as unknown as Node)
		await settle()
		cell.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true, composed: true }) as unknown as Event)
		await settle()
		expect(isHidden(barOf(view))).toBe(false)
		// The field loses the focus to the page (no update of the note's editor follows): hidden.
		cell.hasFocus = () => false
		cell.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		await settle()
		expect(isHidden(barOf(view))).toBe(true)
		cell.remove()
		view.destroy()
	})

	test('while a table cell’s formula is edited, in the note around it; not with that cell’s cursor in text', async () => {
		const view = withPalette('Area | now')
		const wrapper = view.dom.ownerDocument.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		view.dom.appendChild(wrapper)
		const cell = editor('a $x$|', { before: [palette()], parent: wrapper })
		cell.focus()
		cell.dispatch({})
		expect(isHidden(barOf(view))).toBe(true)
		// The cell's own editor has none.
		expect(isHidden(barOf(cell))).toBe(true)
		keyInNote(cell, 'ArrowLeft')
		await settle()
		expect(isHidden(barOf(view))).toBe(false)
		expect(isHidden(barOf(cell))).toBe(true)
		cell.destroy()
		view.destroy()
	})

	test('a table cell’s cursor moving into a formula’s LaTeX shows the note’s button, with no change of focus', async () => {
		const view = withPalette('Area | now')
		const wrapper = view.dom.ownerDocument.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		view.dom.appendChild(wrapper)
		// A comment keeps the cell's formula Obsidian's: its LaTeX shows.
		const cell = editor('a| $x % c$', { before: [palette()], parent: wrapper })
		cell.focus()
		await settle()
		expect(isHidden(barOf(view))).toBe(true)
		cell.dispatch({ selection: { anchor: 4 } })
		expect(isHidden(barOf(view))).toBe(false)
		cell.dispatch({ selection: { anchor: 1 } })
		expect(isHidden(barOf(view))).toBe(true)
		cell.destroy()
		view.destroy()
	})

	test('a table cell of another note having the focus shows no button on this note', async () => {
		const view = withPalette('Area | now')
		const other = withPalette('Other ')
		const wrapper = other.dom.ownerDocument.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		other.dom.appendChild(wrapper)
		const cell = editor('a $x$|', { before: [palette()], parent: wrapper })
		cell.focus()
		keyInNote(cell, 'ArrowLeft')
		await settle()
		expect(isHidden(barOf(view))).toBe(true)
		expect(isHidden(barOf(other))).toBe(false)
		cell.destroy()
		other.destroy()
		view.destroy()
	})
})

describe('the palette button', () => {
	test('its popover stands just above the button', async () => {
		const view = await inFormula()
		const box = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top }) as DOMRect
		view.dom.getBoundingClientRect = box(0, 600)
		barOf(view).getBoundingClientRect = box(540, 580)
		press(view)
		expect(view.dom.querySelector<HTMLElement>(`.${palettePopoverClass}`)!.style.bottom).toBe('68px')
		press(view)
		// A button below the editor's bottom (scrolled away): the popover stays in the editor.
		barOf(view).getBoundingClientRect = box(610, 650)
		press(view)
		expect(view.dom.querySelector<HTMLElement>(`.${palettePopoverClass}`)!.style.bottom).toBe('8px')
		view.destroy()
	})

	test('opens a popover; Escape closes it, and so does a press outside', async () => {
		const view = await inFormula()
		press(view)
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).not.toBeNull()
		expect(barOf(view).classList.contains('is-open')).toBe(true)
		view.dom.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event)
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).toBeNull()
		expect(latest!.closed).toBe(true)
		press(view)
		view.contentDOM.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }) as unknown as Event)
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).toBeNull()
		// A second press on the button closes it too.
		press(view)
		press(view)
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).toBeNull()
		view.destroy()
	})

	test('draws each item with every box showing its example', async () => {
		const view = await inFormula()
		press(view)
		const drawn: string[] = []
		const renderStatic = runtime.renderStatic
		runtime.renderStatic = (doc, latex, display) => {
			drawn.push(latex)
			return renderStatic(doc, latex, display)
		}
		const fraction = latest!.preview(itemNamed('Fraction'))
		runtime.renderStatic = renderStatic
		expect(drawn).toEqual(['\\frac{a}{b}'])
		expect(fraction.textContent).toContain('a')
		view.destroy()
	})
})

describe('a pick from the palette', () => {
	test('in a formula’s LaTeX: the LaTeX at the cursor, the cursor in its first box', async () => {
		const view = withPalette('Area $x| % c$ now')
		view.focus()
		view.dispatch({})
		press(view)
		latest!.pick(itemNamed('Fraction'))
		expect(latest!.closed).toBe(true)
		expect(view.state.doc.toString()).toBe('Area $x\\frac{}{} % c$ now')
		expect(view.state.selection.main.head).toBe('Area $x\\frac{'.length)
		press(view)
		latest!.pick(itemNamed('Infinity'))
		expect(view.state.doc.toString()).toBe('Area $x\\frac{\\infty}{} % c$ now')
		expect(view.state.selection.main.head).toBe('Area $x\\frac{\\infty'.length)
		view.destroy()
	})

	test('the Fraction is written at the size chosen for typed fractions, read at the pick; other fractions stay `\\frac`', async () => {
		try {
			host.fraction = 'dfrac'
			const source = withPalette('Area $x| % c$ now')
			source.focus()
			source.dispatch({})
			press(source)
			latest!.pick(itemNamed('Fraction'))
			expect(source.state.doc.toString()).toBe('Area $x\\dfrac{}{} % c$ now')
			expect(source.state.selection.main.head).toBe('Area $x\\dfrac{'.length)
			press(source)
			latest!.pick(itemNamed('Derivative'))
			expect(source.state.doc.toString()).toBe('Area $x\\dfrac{\\frac{\\mathrm{d}}{\\mathrm{d}{}}{}}{} % c$ now')
			source.destroy()
			const view = await inFormula()
			press(view)
			latest!.pick(itemNamed('Fraction'))
			await settle()
			expect(view.state.doc.toString()).toBe('Area $x\\dfrac{}{}$ now')
			await typeInField(fieldsOf(view)[0], '2')
			expect(view.state.doc.toString()).toBe('Area $x\\dfrac{2}{}$ now')
			host.fraction = 'frac'
			press(view)
			latest!.pick(itemNamed('Fraction'))
			await settle()
			expect(view.state.doc.toString()).toBe('Area $x\\dfrac{2\\frac{}{}}{}$ now')
			view.destroy()
			// In a power the Fraction is `\frac`, as `/` typed there makes it, whatever the setting.
			host.fraction = 'dfrac'
			const powered = await inFormula('Area $x^{3}$| now')
			// The caret after the 3, in the power (a press there).
			const inPower = fieldsOf(powered)[0]
			inPower.position = [...Array(inPower.lastOffset + 1).keys()].find((at) => at > 0 && inPower.getValue(at - 1, at, 'latex') === '3')!
			press(powered)
			latest!.pick(itemNamed('Fraction'))
			await settle()
			expect(powered.state.doc.toString()).toBe('Area $x^{3\\frac{}{}}$ now')
			powered.destroy()
		} finally {
			host.fraction = 'frac'
		}
	})

	test('in a formula’s LaTeX, a command picked before a letter keeps its space, and is an undo step of its own', () => {
		const view = withPalette('Area $2|x % c$ now')
		view.focus()
		view.dispatch({})
		press(view)
		latest!.pick(itemNamed('pi'))
		expect(view.state.doc.toString()).toBe('Area $2\\pi x % c$ now')
		// Before a non-letter, no space.
		view.dispatch({ selection: { anchor: 'Area $2\\pi x'.length } })
		press(view)
		latest!.pick(itemNamed('Infinity'))
		expect(view.state.doc.toString()).toBe('Area $2\\pi x\\infty % c$ now')
		typeInNote(view, 'y')
		undo(view)
		undo(view)
		expect(view.state.doc.toString()).toBe('Area $2\\pi x % c$ now')
		view.destroy()
	})

	test('into the field being edited, at its caret, its first new box selected', async () => {
		const view = await inFormula()
		press(view)
		latest!.pick(itemNamed('Fraction'))
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x\\frac{}{}$ now')
		await typeInField(fieldsOf(view)[0], '2')
		expect(view.state.doc.toString()).toBe('Area $x\\frac{2}{}$ now')
		view.destroy()
	})
	test('into the field that was being edited, even after the focus left it (for the search)', async () => {
		const view = withPalette('Area $x+y$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.position = 1
		press(view)
		await focusLeaves(view, field)
		expect(fieldsOf(view).length).toBe(0)
		latest!.pick(itemNamed('Plus or minus'))
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x\\pm+y$ now')
		expect(fieldsOf(view)[0].hasFocus()).toBe(true)
		view.destroy()
	})

	test('into a field of no formula of the note that had the focus (a sheet cell’s, in a sheet in the note)', async () => {
		const view = withPalette('Area | now')
		// A spreadsheet in the note, its cell edited in a field of its own (`sheets/math-cell.ts`).
		const cell = runtime.createField(window.document as unknown as Document, { display: false, phone: false, readOnly: false })
		cell.addEventListener('mount', () => {
			cell.setValue('x', { silenceNotifications: true, mode: 'math' })
			cell.focus()
		}, { once: true })
		view.dom.appendChild(cell as unknown as Node)
		await settle()
		const inputs: string[] = []
		cell.addEventListener('input', () => inputs.push(cell.getValue('latex')))
		press(view)
		latest!.pick(itemNamed('Fraction'))
		await settle()
		expect(view.state.doc.toString()).toBe('Area  now')
		expect(cell.getValue('latex')).toBe('x\\frac{\\placeholder{}}{\\placeholder{}}')
		expect(inputs.length).toBeGreaterThan(0)
		expect(cell.hasFocus()).toBe(true)
		cell.remove()
		view.destroy()
	})

	test('Escape closes the popover and gives such a field the focus back', async () => {
		const view = withPalette('Area | now')
		const cell = runtime.createField(window.document as unknown as Document, { display: false, phone: false, readOnly: false })
		cell.addEventListener('mount', () => cell.focus(), { once: true })
		view.dom.appendChild(cell as unknown as Node)
		await settle()
		press(view)
		let focused = 0
		cell.focus = () => void focused++
		view.dom.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event)
		expect([latest!.closed, focused]).toEqual([true, 1])
		cell.remove()
		view.destroy()
	})

	test('Backspace after a pick deletes what was picked, not the letters typed before it', async () => {
		const view = withPalette('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+ab')
		press(view)
		latest!.pick(itemNamed('pi'))
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x+ab\\pi$ now')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x+ab$ now')
		view.destroy()
	})

	test('with the caret in text, a pick is maths, not its LaTeX as text', async () => {
		const view = withPalette('Area $x+\\text{ab}$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.position = 3
		expect(field.mode).toBe('text')
		press(view)
		latest!.pick(itemNamed('Fraction'))
		await settle()
		const note = view.state.doc.toString()
		expect(note).toContain('\\frac{}{}')
		expect(note).not.toContain('\\textbackslash')
		view.destroy()
	})

	test('in a table cell’s formula, a pick goes there: into its field, or as LaTeX a table keeps', async () => {
		const view = withPalette('Area | now')
		const wrapper = view.dom.ownerDocument.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		view.dom.appendChild(wrapper)
		const cell = editor('a $x$|', { parent: wrapper })
		cell.focus()
		keyInNote(cell, 'ArrowLeft')
		await settle()
		press(view)
		latest!.pick(itemNamed('Fraction'))
		await settle()
		expect(cell.state.doc.toString()).toBe('a $x\\frac{}{}$')
		expect(view.state.doc.toString()).toBe('Area  now')
		cell.destroy()

		// Its LaTeX shown (a comment in it): a `|` would end the cell, so it is written `\\vert`.
		const source = editor('a $x| % c$', { parent: wrapper })
		source.focus()
		source.dispatch({})
		press(view)
		latest!.pick(itemNamed('Absolute value'))
		expect(source.state.doc.toString()).toBe('a $x\\left\\vert{}\\right\\vert % c$')
		source.destroy()
		view.destroy()
	})

	test('every item, written into a note, is a formula the editor takes over (nothing in it a field would lose)', () => {
		for (const item of paletteGroups.flatMap((group) => group.items)) {
			const view = withPalette('Area | now')
			insertLatex(view, item.latex)
			expect([item.name, hostsOf(view).length]).toEqual([item.name, 1])
			view.destroy()
		}
	})

	test('where no field can open (a table, whose cells Obsidian edits), nothing is written', () => {
		const table = '| a | b |\n| --- | --- |\n| c |'
		// (The test's cursor mark is a `|` too: the table comes in after.)
		const view = withPalette('|')
		view.dispatch({ changes: { from: 0, insert: table }, selection: { anchor: table.length - 1 } })
		insertLatex(view, itemNamed('Fraction').latex)
		expect(view.state.doc.toString()).toBe(table)
		expect(hostsOf(view).length).toBe(0)
		view.destroy()
	})
})

describe('where the button stands', () => {
	/** An editor's element holding the bars a test names (`shown` or hidden), and the palette's bar. */
	function editorWith(bars: { formatting?: boolean; table?: boolean; image?: boolean }) {
		const doc = window.document as unknown as Document
		const editorDom = doc.createElement('div')
		editorDom.className = 'cm-editor'
		const add = (className: string, shown: boolean | undefined) => {
			if (shown === undefined) return
			const bar = doc.createElement('div')
			bar.className = `oxidian-format-bar ${className} ${shown ? '' : 'is-hidden'}`
			editorDom.appendChild(bar)
		}
		add('', bars.formatting)
		add('oxidian-table-bar', bars.table)
		add('oxidian-image-bar', bars.image)
		const palette = doc.createElement('div')
		palette.className = `oxidian-format-bar ${paletteBarClass}`
		editorDom.appendChild(palette)
		doc.body.appendChild(editorDom)
		const rows = paletteRowRules.reduce((found, rule) => (palette.matches(rule.when) ? rule.rows : found), 0)
		editorDom.remove()
		return rows
	}

	test('above the formatting button; a row higher while the table or image bar shows; in its place when it is off', () => {
		expect(editorWith({ formatting: true })).toBe(1)
		expect(editorWith({ formatting: true, table: true })).toBe(2)
		expect(editorWith({ formatting: true, image: true })).toBe(2)
		expect(editorWith({ formatting: true, table: false, image: false })).toBe(1)
		expect(editorWith({ formatting: false })).toBe(0)
		expect(editorWith({})).toBe(0)
	})

	test('hidden while the phone’s maths keyboard shows', () => {
		const doc = window.document as unknown as Document
		const bar = doc.createElement('div')
		bar.className = `oxidian-format-bar ${paletteBarClass}`
		doc.body.appendChild(bar)
		doc.body.classList.add(keyboardShownClass)
		expect(bar.matches(hiddenUnderKeyboard)).toBe(true)
		expect(paletteCss).toContain(`${hiddenUnderKeyboard} {\n\tdisplay: none;`)
		doc.body.classList.remove(keyboardShownClass)
		bar.remove()
	})

	test('a note’s button hides while a drawing in the note shows its own (its text being edited)', () => {
		const doc = window.document as unknown as Document
		const note = doc.createElement('div')
		note.className = 'cm-editor'
		const noteBar = doc.createElement('div')
		noteBar.className = `oxidian-format-bar ${paletteBarClass}`
		const content = doc.createElement('div')
		const drawing = doc.createElement('div')
		drawing.className = 'oxidian-drawing-editor'
		const drawingBar = doc.createElement('div')
		drawingBar.className = `oxidian-format-bar ${paletteBarClass} ${drawingBarClass}`
		drawing.appendChild(drawingBar)
		content.appendChild(drawing)
		note.append(content, noteBar)
		doc.body.appendChild(note)
		// (Asked of the document: happy-dom's `matches` keeps its first answer after a class changes.)
		const hidden = () => [...doc.querySelectorAll(hiddenForDrawing)]
		expect(hidden()).toEqual([noteBar])
		// The drawing's hidden (the setting off), or gone (editing ended): the note's shows.
		drawingBar.classList.add('is-hidden')
		expect(hidden()).toEqual([])
		drawingBar.classList.remove('is-hidden')
		drawing.remove()
		expect(hidden()).toEqual([])
		expect(paletteCss).toContain(`\n${hiddenForDrawing} {\n\tdisplay: none;`)
		note.remove()
	})
})

describe('in a drawing', () => {
	/**
	 * A drawing's element holding a text being edited: Obsidian's editor in the text box
	 * (`.oxidian-drawing-md-editor`), as `Drawing.svelte` opens it, with the palette.
	 */
	async function drawingText(marked: string) {
		const doc = window.document as unknown as Document
		const drawing = doc.createElement('div')
		drawing.className = 'oxidian-drawing-editor'
		const text = doc.createElement('div')
		text.className = 'oxidian-drawing-md-editor'
		drawing.appendChild(text)
		doc.body.appendChild(drawing)
		const view = editor(marked, { before: [palette()], parent: text })
		await settle()
		const bar = () => drawing.querySelector<HTMLElement>(`:scope > .${paletteBarClass}`)
		const pressIn = () => bar()!.querySelector('button')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)
		const done = () => {
			view.destroy()
			drawing.remove()
		}
		return { drawing, text, view, bar, pressIn, done }
	}

	test('a formula edited in a text shows the button on the drawing, in its column; not the text alone, nor with the setting off', async () => {
		const { view, bar, done } = await drawingText('Area $x$| now')
		view.focus()
		view.dispatch({})
		expect(bar()?.classList.contains('is-hidden') ?? true).toBe(true)
		keyInNote(view, 'ArrowLeft')
		await settle()
		expect(bar()!.classList.contains('is-hidden')).toBe(false)
		// Marked as the drawing's, for a note holding the drawing to hide its own (`hiddenForDrawing`).
		expect(bar()!.classList.contains(drawingBarClass)).toBe(true)
		expect(view.dom.querySelector(`.${paletteBarClass}`)).toBeNull()
		host.enabled = false
		settingsChanged()
		expect(bar()!.classList.contains('is-hidden')).toBe(true)
		host.enabled = true
		settingsChanged()
		expect(bar()!.classList.contains('is-hidden')).toBe(false)
		// The formula left, the text still edited: hidden again.
		await leaveFormula(view, 0)
		expect(bar()!.classList.contains('is-hidden')).toBe(true)
		// Editing ends (the text's editor goes): so does the button.
		done()
		expect(bar()).toBeNull()
	})

	test('the hidden editor a drawing formats in, and a table cell’s editor in a text, get none', async () => {
		const doc = window.document as unknown as Document
		const drawing = doc.createElement('div')
		drawing.className = 'oxidian-drawing-editor'
		const formatter = doc.createElement('div')
		formatter.className = 'oxidian-drawing-formatter'
		drawing.appendChild(formatter)
		doc.body.appendChild(drawing)
		const hidden = editor('Area | now', { before: [palette()], parent: formatter })
		await settle()
		expect(barOf(hidden).classList.contains('is-hidden')).toBe(true)
		expect(drawing.querySelector(`.${paletteBarClass}:not(.is-hidden)`)).toBeNull()
		hidden.destroy()
		drawing.remove()

		const { view, text, drawing: other, done } = await drawingText('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		await settle()
		const wrapper = doc.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		text.appendChild(wrapper)
		const cell = editor('a |', { before: [palette()], parent: wrapper })
		await settle()
		expect(other.querySelectorAll(`:scope > .${paletteBarClass}`).length).toBe(1)
		expect(barOf(cell).classList.contains('is-hidden')).toBe(true)
		cell.destroy()
		expect(view.dom.isConnected).toBe(true)
		done()
	})

	test('a pick goes into the field being edited in the text', async () => {
		const { view, drawing, pressIn, done } = await drawingText('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		await settle()
		pressIn()
		expect(drawing.querySelector(`:scope > .${palettePopoverClass}`)).not.toBeNull()
		latest!.pick(itemNamed('Fraction'))
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x\\frac{}{}$ now')
		await typeInField(fieldsOf(view)[0], '2')
		expect(view.state.doc.toString()).toBe('Area $x\\frac{2}{}$ now')
		done()
	})

	test('the focus in the popover (its search) stays the text’s, so editing goes on', async () => {
		const { view, text, pressIn, done } = await drawingText('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		await settle()
		pressIn()
		const search = (window.document as unknown as Document).createElement('input')
		latest!.target.appendChild(search)
		expect(palettePopoverOf(view)).toBe(latest!.target)
		expect(focusIsText(text, view, search)).toBe(true)
		// The focus leaving the search is told, as leaving the text is (no `focusout` reaches the text's element).
		let told = 0
		const stop = onFocusLeavingText(text, view, () => told++)
		search.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		stop()
		expect(told).toBe(1)
		pressIn()
		expect(palettePopoverOf(view)).toBeNull()
		expect(focusIsText(text, view, search)).toBe(false)
		done()
	})

	test('Escape from the popover’s search gives the text the focus back; from the text, it only closes the popover', async () => {
		const { view, pressIn, done } = await drawingText('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		await settle()
		let focused = 0
		view.focus = () => void focused++
		/** Keys reaching the text's editor (Escape there ends editing, `markdown-editor.ts`). */
		let reached = 0
		view.contentDOM.addEventListener('keydown', () => reached++)
		const escape = (from: Element) => from.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event)
		pressIn()
		const search = (window.document as unknown as Document).createElement('input')
		latest!.target.appendChild(search)
		escape(search)
		expect([latest!.closed, focused]).toEqual([true, 1])
		pressIn()
		escape(view.contentDOM)
		expect([latest!.closed, focused, reached]).toEqual([true, 1, 0])
		done()
	})
})

describe('where the button stands in a drawing', () => {
	/** A drawing's element holding the bars a test names, and the palette's bar: the rows it stands above the style button. */
	function drawingWith(bars: { text?: boolean; table?: boolean; tableStyle?: boolean }) {
		const doc = window.document as unknown as Document
		const drawing = doc.createElement('div')
		drawing.className = 'oxidian-drawing-editor'
		const add = (parent: HTMLElement, className: string) => {
			const bar = doc.createElement('div')
			bar.className = className
			parent.appendChild(bar)
			return bar
		}
		add(drawing, 'oxidian-format-bar oxidian-drawing-style-bar')
		if (bars.text !== false) add(drawing, 'oxidian-format-bar oxidian-drawing-text-bar')
		if (bars.table) add(drawing, 'oxidian-format-bar oxidian-table-bar oxidian-drawing-table-bar')
		if (bars.tableStyle !== undefined) {
			const styleHost = add(drawing, 'oxidian-drawing-table-style-host')
			add(styleHost, `oxidian-format-bar oxidian-table-style-bar ${bars.tableStyle ? '' : 'is-hidden'}`)
		}
		const palette = add(drawing, `oxidian-format-bar ${paletteBarClass}`)
		doc.body.appendChild(drawing)
		const rows = drawingPaletteRowRules.reduce((found, rule) => (palette.matches(rule.when) ? rule.rows : found), 0)
		drawing.remove()
		return rows
	}

	test('right above the style button; on top of the text bar, the table bar and the table’s style bar while they show', () => {
		// No text bar (none of the rules; a text whose formula is edited always has one): the stylesheet's own
		// count.
		expect(drawingWith({ text: false })).toBe(0)
		expect(paletteCss).toMatch(new RegExp(`\\.oxidian-drawing-editor > \\.oxidian-format-bar\\.${paletteBarClass} \\{[^}]*--oxidian-palette-rows: 0;`))
		expect(drawingWith({})).toBe(1)
		expect(drawingWith({ table: true })).toBe(2)
		expect(drawingWith({ table: true, tableStyle: false })).toBe(2)
		expect(drawingWith({ table: true, tableStyle: true })).toBe(3)
	})

	test('with no style button (nothing selected, the select tool), it takes the style button’s place', () => {
		const doc = window.document as unknown as Document
		const drawing = doc.createElement('div')
		drawing.className = 'oxidian-drawing-editor'
		const palette = doc.createElement('div')
		palette.className = `oxidian-format-bar ${paletteBarClass}`
		drawing.appendChild(palette)
		doc.body.appendChild(drawing)
		expect(palette.matches(drawingStyleRowRule)).toBe(false)
		const style = doc.createElement('div')
		style.className = 'oxidian-format-bar oxidian-drawing-style-bar'
		drawing.insertBefore(style, palette)
		expect(palette.matches(drawingStyleRowRule)).toBe(true)
		drawing.remove()
		// The stylesheet: none of the style button's row by default, its row while it shows.
		expect(paletteCss).toMatch(new RegExp(`\\.oxidian-drawing-editor > \\.oxidian-format-bar\\.${paletteBarClass} \\{[^}]*--oxidian-palette-style-rows: 0;`))
		expect(paletteCss).toContain(`\n${drawingStyleRowRule} {\n\t--oxidian-palette-style-rows: 1;`)
		// (happy-dom lays nothing out, so the place's formula itself is what is checked.)
		expect(paletteCss).toContain('bottom: calc(var(--oxidian-drawing-bottom) + var(--oxidian-palette-style-rows) * var(--oxidian-drawing-style-row)')
	})

	test('a note’s rows don’t apply in a drawing, nor a drawing’s in a note', () => {
		const doc = window.document as unknown as Document
		const drawing = doc.createElement('div')
		drawing.className = 'oxidian-drawing-editor'
		const formatting = doc.createElement('div')
		formatting.className = 'oxidian-format-bar'
		const palette = doc.createElement('div')
		palette.className = `oxidian-format-bar ${paletteBarClass}`
		drawing.append(formatting, palette)
		doc.body.appendChild(drawing)
		expect(paletteRowRules.some((rule) => palette.matches(rule.when))).toBe(false)
		drawing.className = 'cm-editor'
		expect(drawingPaletteRowRules.some((rule) => palette.matches(rule.when))).toBe(false)
		drawing.remove()
	})
})

describe('a field of an editor inside the note (a spreadsheet cell’s, in a sheet drawn in the note)', () => {
	/**
	 * A note with the palette, and an editor of its own drawn inside it at its end, in a block widget, as a
	 * sheet's cell editor is: the inner editor holds `inner`.
	 */
	function noteAround(inner: string) {
		let nested: View | null = null
		/** The sheet's place in the note: a box holding the inner editor. */
		class Sheet extends WidgetType {
			toDOM() {
				const box = window.document.createElement('div') as unknown as HTMLElement
				nested = editor(inner, { parent: box })
				return box
			}
		}
		const sheet = StateField.define<DecorationSet>({
			create: (state) => Decoration.set([Decoration.widget({ widget: new Sheet(), block: true, side: 1 }).range(state.doc.length)]),
			update: (drawn) => drawn,
			provide: (field) => EditorView.decorations.from(field)
		})
		const note = editor('Intro| here', { before: [palette(), sheet] })
		return { note, inner: nested! as View }
	}

	test('a pick after a new empty formula there went (the search took the focus, so the formula was taken away) starts a formula there, never in the note (mutant: written into the note)', async () => {
		const { note, inner } = noteAround('Area |')
		typeInNote(inner, '$')
		typeInNote(inner, '$')
		await settle()
		const [field] = fieldsOf(inner)
		press(note)
		await focusLeaves(inner, field)
		// (Premise: the empty formula went with its field.)
		expect(inner.state.doc.toString()).toBe('Area ')
		latest!.pick(itemNamed('Fraction'))
		await settle()
		expect([note.state.doc.toString(), inner.state.doc.toString()]).toEqual(['Intro here', 'Area $\\frac{}{}$'])
		inner.destroy()
		note.destroy()
	})

	test('Escape from the popover gives that editor the focus back: its field where it is still open, else its text (mutant: the focus lost)', async () => {
		const { note, inner } = noteAround('Area $x$| now')
		keyInNote(inner, 'ArrowLeft')
		await settle()
		press(note)
		await focusLeaves(inner, fieldsOf(inner)[0])
		// (Premise: the field closed as the search took the focus.)
		expect(fieldsOf(inner).length).toBe(0)
		latest!.target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event)
		await settle()
		expect([latest!.closed, fieldsOf(inner)[0]?.hasFocus()]).toEqual([true, true])
		inner.destroy()
		note.destroy()
	})
})
