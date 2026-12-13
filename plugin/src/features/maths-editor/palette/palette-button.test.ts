import { describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from '../test-dom'

/*
	The palette's button on a note's editor, and where a pick goes. Svelte's popover isn't drawn here (bun
	can't compile a component); a stand-in records what the button gives it, so a test can pick.
*/

useTestDom()
const { mathsPalette, viewPalette } = await import('./palette-button')
const { drawingBarClass, drawingPaletteRowRules, drawingStyleRowRule, hiddenForDrawing, hiddenUnderKeyboard, keyboardShownClass, paletteBarClass, paletteCss, palettePopoverClass, paletteRowRules } = await import('./palette-css')
const { palettePopoverOf } = await import('./palette-opener')
const { focusIsText, onFocusLeavingText } = await import('../../drawings/markdown-editor')
const { paletteGroups } = await import('./palette-items')
const { editor, fieldsOf, focusLeaves, hostsOf, keyInField, keyInNote, runtime, typeInField } = await import('../test-editor')
type View = import('../test-editor').View
type PaletteItem = import('./palette-items').PaletteItem

/** The palette's setting and the editor's mode, as the stand-in host reports them. */
const host = { enabled: true, livePreview: true }

/** Who follows the stand-in settings (`onSettingsChange`). */
const settingsListeners = new Set<() => void>()

/** The stand-in settings changed. */
const settingsChanged = () => {
	for (const listener of settingsListeners) listener()
}

/** What the button gave the latest popover: its element and how to pick. */
let latest: { target: HTMLElement; pick: (item: PaletteItem) => void; closed: boolean } | null = null

/** The palette for a test editor, with the popover's stand-in. */
const palette = () =>
	mathsPalette({
		runtime,
		enabled: () => host.enabled,
		onSettingsChange: (listener) => {
			settingsListeners.add(listener)
			return () => settingsListeners.delete(listener)
		},
		isLivePreview: () => host.livePreview,
		openPopover: (target, pick) => {
			const opened = { target, pick, closed: false }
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

describe('the palette button', () => {
	test('shows on a note in Live Preview with the setting on; not with it off, in Source mode, or in a table cell', () => {
		const view = withPalette('Area | now')
		expect(barOf(view).classList.contains('is-hidden')).toBe(false)
		expect(barOf(view).classList.contains('oxidian-format-bar')).toBe(true)
		expect(view.dom.ownerDocument.head.querySelector('style.oxidian-maths-palette-style')).not.toBeNull()
		press(view)
		host.enabled = false
		view.dispatch({})
		expect(barOf(view).classList.contains('is-hidden')).toBe(true)
		// An open popover goes with the button.
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).toBeNull()
		host.enabled = true
		host.livePreview = false
		view.dispatch({})
		expect(barOf(view).classList.contains('is-hidden')).toBe(true)
		host.livePreview = true
		const cell = view.dom.ownerDocument.createElement('div')
		cell.className = 'table-cell-wrapper'
		view.dom.parentElement!.appendChild(cell)
		cell.appendChild(view.dom)
		view.dispatch({})
		expect(barOf(view).classList.contains('is-hidden')).toBe(true)
		view.destroy()
		expect(view.dom.querySelector(`.${paletteBarClass}`)).toBeNull()
	})

	test('follows the setting as it changes, without waiting for the editor to update', () => {
		const view = withPalette('Area | now')
		press(view)
		host.enabled = false
		settingsChanged()
		expect(barOf(view).classList.contains('is-hidden')).toBe(true)
		expect(view.dom.querySelector(`.${palettePopoverClass}`)).toBeNull()
		host.enabled = true
		settingsChanged()
		expect(barOf(view).classList.contains('is-hidden')).toBe(false)
		view.destroy()
		expect(settingsListeners.size).toBe(0)
	})

	test('its popover stands just above the button', () => {
		const view = withPalette('Area | now')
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

	test('opens a popover; Escape closes it, and so does a press outside', () => {
		const view = withPalette('Area | now')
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
})

describe('a pick from the palette', () => {
	test('with no field being edited: a new formula at the cursor, its field open in its first box', async () => {
		const view = withPalette('Area | now')
		press(view)
		latest!.pick(itemNamed('Fraction'))
		expect(view.state.doc.toString()).toBe('Area $\\frac{}{}$ now')
		expect(latest!.closed).toBe(true)
		const [field] = fieldsOf(view)
		expect(field.hasFocus()).toBe(true)
		await typeInField(field, '1')
		expect(view.state.doc.toString()).toBe('Area $\\frac{1}{}$ now')
		view.destroy()
	})

	test('a symbol: its formula with the caret after it', async () => {
		const view = withPalette('Area | now')
		press(view)
		latest!.pick(itemNamed('Infinity'))
		expect(view.state.doc.toString()).toBe('Area $\\infty$ now')
		const [field] = fieldsOf(view)
		expect(field.position).toBe(field.lastOffset)
		view.destroy()
	})

	test('into the field being edited, at its caret, its first new box selected', async () => {
		const view = withPalette('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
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

	test('in a table cell’s editor with the cursor, a pick is a new formula there', async () => {
		const view = withPalette('Area | now')
		const wrapper = view.dom.ownerDocument.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		view.dom.appendChild(wrapper)
		const cell = editor('a |', { parent: wrapper })
		cell.focus()
		press(view)
		latest!.pick(itemNamed('Fraction'))
		await settle()
		expect(cell.state.doc.toString()).toBe('a $\\frac{}{}$')
		expect(view.state.doc.toString()).toBe('Area  now')
		cell.destroy()
		view.destroy()
	})

	test('a table cell of another note having the focus doesn’t take this note’s pick', async () => {
		const view = withPalette('Area | now')
		const other = withPalette('Other ')
		const wrapper = other.dom.ownerDocument.createElement('div')
		wrapper.className = 'table-cell-wrapper'
		other.dom.appendChild(wrapper)
		const cell = editor('a |', { parent: wrapper })
		cell.focus()
		press(view)
		latest!.pick(itemNamed('Fraction'))
		await settle()
		expect(view.state.doc.toString()).toBe('Area $\\frac{}{}$ now')
		expect(cell.state.doc.toString()).toBe('a ')
		cell.destroy()
		other.destroy()
		view.destroy()
	})

	test('every item, written into a note, is a formula the editor takes over (nothing in it a field would lose)', () => {
		for (const item of paletteGroups.flatMap((group) => group.items)) {
			const view = withPalette('Area | now')
			press(view)
			latest!.pick(item)
			expect([item.name, hostsOf(view).length]).toEqual([item.name, 1])
			view.destroy()
		}
	})

	test('where no field can open (a table, whose cells Obsidian edits), nothing is written', () => {
		const table = '| a | b |\n| --- | --- |\n| c |'
		// (The test's cursor mark is a `|` too: the table comes in after.)
		const view = withPalette('|')
		view.dispatch({ changes: { from: 0, insert: table }, selection: { anchor: table.length - 1 } })
		press(view)
		latest!.pick(itemNamed('Fraction'))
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

	test('a text being edited shows the button on the drawing, in its column; not with the setting off', async () => {
		const { view, bar, done } = await drawingText('Area | now')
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

		const { view, text, drawing: other, done } = await drawingText('Area | now')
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
		pressIn()
		expect(drawing.querySelector(`:scope > .${palettePopoverClass}`)).not.toBeNull()
		latest!.pick(itemNamed('Fraction'))
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x\\frac{}{}$ now')
		await typeInField(fieldsOf(view)[0], '2')
		expect(view.state.doc.toString()).toBe('Area $x\\frac{2}{}$ now')
		done()
	})

	test('with no field being edited, a pick is a new formula at the text’s cursor', async () => {
		const { view, pressIn, done } = await drawingText('Area | now')
		pressIn()
		latest!.pick(itemNamed('Fraction'))
		expect(view.state.doc.toString()).toBe('Area $\\frac{}{}$ now')
		expect(fieldsOf(view)[0].hasFocus()).toBe(true)
		done()
	})

	test('the focus in the popover (its search) stays the text’s, so editing goes on', async () => {
		const { view, text, pressIn, done } = await drawingText('Area | now')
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
		const { view, pressIn, done } = await drawingText('Area | now')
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
		// Nothing selected or edited (the drawing's own button, `viewPalette`): no text bar, no rule, the
		// stylesheet's own count.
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

describe('a drawing’s or a sheet’s own button, with nothing in it edited (`viewPalette`)', () => {
	/** The palette as the started maths editor gives it, with the popover's stand-in. */
	const source = {
		runtime,
		enabled: () => host.enabled,
		onSettingsChange: (listener: () => void) => {
			settingsListeners.add(listener)
			return () => void settingsListeners.delete(listener)
		},
		openPopover: (target: HTMLElement, pick: (item: PaletteItem) => void) => {
			const opened = { target, pick, closed: false }
			latest = opened
			return () => {
				opened.closed = true
			}
		}
	}

	/** A view on the page (`className`: a sheet's or a drawing's element) in `parent`, a focusable grid in it, and what it was given. */
	function viewIn(className: string, parent: Element = window.document.body as unknown as Element) {
		const doc = window.document as unknown as Document
		const element = doc.createElement('div')
		element.className = className
		const grid = doc.createElement('div')
		grid.tabIndex = 0
		element.appendChild(grid)
		parent.appendChild(element)
		const given = { picks: [] as string[], editing: false, editorOn: true }
		const stop = viewPalette(element, { editing: () => given.editing, start: (latex) => given.picks.push(latex) }, () => (given.editorOn ? source : null))
		const bar = () => element.querySelector<HTMLElement>(`:scope > .${paletteBarClass}`)
		const shown = () => !!bar() && !bar()!.classList.contains('is-hidden')
		const press = () => bar()!.querySelector('button')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)
		return { element, grid, given, stop, bar, shown, press }
	}

	/** The focus going elsewhere on the page, once it has landed (`viewPalette` looks after it has). */
	async function focusElsewhere() {
		const doc = window.document as unknown as Document
		const other = doc.createElement('input')
		doc.body.appendChild(other)
		other.focus()
		await settle()
		other.remove()
	}

	test('shows while the view has the focus and nothing in it is edited; not with the setting or the maths editor off', async () => {
		const sheet = viewIn('oxidian-sheet')
		expect(sheet.shown()).toBe(false)
		sheet.grid.focus()
		expect(sheet.shown()).toBe(true)
		// Something edited (its own button, if any, serves it): this one hides.
		sheet.given.editing = true
		sheet.grid.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event)
		expect(sheet.shown()).toBe(false)
		sheet.given.editing = false
		sheet.grid.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event)
		expect(sheet.shown()).toBe(true)
		host.enabled = false
		settingsChanged()
		expect(sheet.shown()).toBe(false)
		host.enabled = true
		settingsChanged()
		expect(sheet.shown()).toBe(true)
		await focusElsewhere()
		expect(sheet.shown()).toBe(false)
		// The maths editor turned off: no button, even with the focus back.
		sheet.given.editorOn = false
		sheet.grid.focus()
		expect(sheet.bar()).toBeNull()
		sheet.given.editorOn = true
		sheet.grid.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event)
		expect(sheet.shown()).toBe(true)
		sheet.stop()
		expect(sheet.bar()).toBeNull()
		sheet.element.remove()
	})

	test('a pick starts an edit with it, in the view; Escape from the popover gives the focus back where it was', async () => {
		const drawing = viewIn('oxidian-drawing-editor')
		drawing.grid.focus()
		expect(drawing.shown()).toBe(true)
		// On the drawing, marked as the drawing's: a note around it hides its own meanwhile (`hiddenForDrawing`).
		expect(drawing.bar()!.classList.contains(drawingBarClass)).toBe(true)
		drawing.press()
		latest!.pick(itemNamed('Fraction'))
		expect(latest!.closed).toBe(true)
		expect(drawing.given.picks).toEqual([itemNamed('Fraction').latex])
		drawing.press()
		let focused = 0
		drawing.grid.focus = () => void focused++
		drawing.element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event)
		expect([latest!.closed, focused, drawing.given.picks.length]).toEqual([true, 1, 1])
		drawing.stop()
		drawing.element.remove()
	})

	test('in a note’s editor a sheet has none, and the note’s button takes the pick for it; a drawing has its own', async () => {
		const view = withPalette('Area | now')
		const sheet = viewIn('oxidian-sheet', view.dom)
		sheet.grid.focus()
		expect(sheet.bar()).toBeNull()
		press(view)
		latest!.pick(itemNamed('Fraction'))
		expect(sheet.given.picks).toEqual([itemNamed('Fraction').latex])
		expect(view.state.doc.toString()).toBe('Area  now')
		// Being edited, the sheet takes no pick from the note's button (its maths field, if any, does: `standaloneField`).
		sheet.given.editing = true
		press(view)
		latest!.pick(itemNamed('Fraction'))
		expect(sheet.given.picks.length).toBe(1)
		sheet.stop()
		sheet.element.remove()
		const drawing = viewIn('oxidian-drawing-editor', view.dom)
		drawing.grid.focus()
		expect(drawing.shown()).toBe(true)
		drawing.stop()
		drawing.element.remove()
		view.destroy()
	})

	test('in a hover preview’s or a Canvas card’s editor, where no note’s button is, a sheet has its own', () => {
		for (const around of ['hover-popover', 'canvas-node']) {
			const doc = window.document as unknown as Document
			const outer = doc.createElement('div')
			outer.className = around
			const note = doc.createElement('div')
			note.className = 'cm-editor'
			outer.appendChild(note)
			doc.body.appendChild(outer)
			const sheet = viewIn('oxidian-sheet', note)
			sheet.grid.focus()
			expect([around, sheet.shown()]).toEqual([around, true])
			sheet.stop()
			outer.remove()
		}
	})

	test('a sheet in a drawing (an embed) with the focus has the one button, and takes a note’s pick', async () => {
		const drawing = viewIn('oxidian-drawing-editor')
		const sheet = viewIn('oxidian-sheet', drawing.element)
		sheet.grid.focus()
		expect([drawing.shown(), sheet.shown()]).toEqual([false, true])
		drawing.grid.focus()
		// (The sheet looks once the focus has left it: `viewPalette`.)
		await settle()
		expect([drawing.shown(), sheet.shown()]).toEqual([true, false])
		sheet.stop()
		drawing.stop()
		drawing.element.remove()
		// In a note, the note's button gives its pick to the innermost view with the focus.
		const view = withPalette('Area | now')
		const inNote = viewIn('oxidian-drawing-editor', view.dom)
		const nested = viewIn('oxidian-sheet', inNote.element)
		nested.grid.focus()
		press(view)
		latest!.pick(itemNamed('Fraction'))
		expect([inNote.given.picks.length, nested.given.picks.length]).toEqual([0, 1])
		nested.stop()
		inNote.stop()
		inNote.element.remove()
		view.destroy()
	})

	test('stopped, a view is no note’s to find: the note’s pick goes to the note again', () => {
		const view = withPalette('Area | now')
		const sheet = viewIn('oxidian-sheet', view.dom)
		sheet.stop()
		sheet.grid.focus()
		press(view)
		latest!.pick(itemNamed('Fraction'))
		expect(sheet.given.picks).toEqual([])
		expect(view.state.doc.toString()).not.toBe('Area  now')
		sheet.element.remove()
		view.destroy()
	})
})
