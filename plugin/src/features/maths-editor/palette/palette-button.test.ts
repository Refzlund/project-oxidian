import { describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from '../test-dom'

/*
	The palette's button on a note's editor, and where a pick goes. Svelte's popover isn't drawn here (bun
	can't compile a component); a stand-in records what the button gives it, so a test can pick.
*/

useTestDom()
const { mathsPalette } = await import('./palette-button')
const { hiddenUnderKeyboard, keyboardShownClass, paletteBarClass, paletteCss, palettePopoverClass, paletteRowRules } = await import('./palette-css')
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
})
