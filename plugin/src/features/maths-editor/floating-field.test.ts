import { afterEach, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	A callout's formulas, edited in a floating field. Obsidian's part is a stand-in that does what its Live
	Preview does with a callout (app.js of Obsidian 1.15.1): on each transaction, the callout is drawn as
	one widget over its lines unless the editor has the focus and its selection touches the callout.
	A field takes the page's focus as it opens (`focusAtOnce`), here too; happy-dom sends no `focusout` out
	of its shadow root, so the tests send the field's where a browser would (`clickAway`).
*/

useTestDom()
const { Decoration, EditorView, WidgetType } = await import('@codemirror/view')
const { EditorSelection, EditorState, StateField } = await import('@codemirror/state')
const { undo } = await import('@codemirror/commands')
const { fieldIn, fieldTarget } = await import('./field-widget')
const { fieldScope } = await import('./field-scope')
const { floatingClass, popoverPlace } = await import('./floating-field')
const { blocksOf } = await import('./formula-state')
const { insertIntoField, insertMaths } = await import('./insert-maths')
const { editor, focusLeavesFieldsForNote, hostsOf, keyInField, pressInField, readOnlySwitch, runtime, shown, typeInField, typeInNote } = await import('./test-editor')
const { mathsPalette } = await import('./palette/palette-button')
const { focusIsText, onFocusLeavingText } = await import('../drawings/markdown-editor')
const { paletteBarClass } = await import('./palette/palette-css')
const { paletteGroups } = await import('./palette/palette-items')
type PaletteItem = import('./palette/palette-items').PaletteItem
type View = import('./test-editor').View
type Field = import('./test-editor').Field

/** Whether a note's editor has the focus (Obsidian reads its editor's `hasFocus`). */
const noteFocused = () => (window.document.activeElement as unknown as Element | null)?.classList.contains('cm-content') ?? false

/** Obsidian's drawing of a closed callout: its text, rendered. */
class CalloutStandIn extends WidgetType {
	constructor(readonly text: string) {
		super()
	}
	eq(other: CalloutStandIn) {
		return other.text === this.text
	}
	toDOM() {
		const element = window.document.createElement('div') as unknown as HTMLElement
		element.className = 'callout-stand-in'
		element.textContent = this.text
		return element
	}
}

/** Obsidian's Live Preview for callouts: registered before the maths editor, at default precedence. */
const obsidianCallouts = StateField.define({
	create: () => Decoration.none,
	update(_decorations, tr) {
		const ranges = blocksOf(tr.state)
			.filter((block) => block.kind === 'callout')
			.filter((block) => !(noteFocused() && tr.state.selection.ranges.some((range) => range.to >= block.from && range.from <= block.to)))
			.map((block) =>
				Decoration.replace({ widget: new CalloutStandIn(tr.state.doc.sliceString(block.from, block.to)), block: true }).range(block.from, block.to)
			)
		return Decoration.set(ranges)
	},
	provide: (field) => EditorView.decorations.from(field)
})

/** The editors a test made, destroyed after it (with any floating field they had). */
const made: View[] = []
afterEach(() => {
	for (const view of made.splice(0)) view.destroy()
})

/** An editor with the callout stand-in, the note focused and the cursor at `|` (inside the callout, open). */
function calloutEditor(marked: string, options: Omit<import('./test-editor').EditorOptions, 'before'> = {}): View {
	const view = editor(marked, { ...options, before: [obsidianCallouts] })
	made.push(view)
	view.focus()
	// A transaction for the stand-in to draw from (its `create` draws nothing).
	view.dispatch({ selection: view.state.selection })
	return view
}

/** The focus going from the note's editor into a field, as a browser moves it. */
const fieldTakesFocus = (view: View) => view.contentDOM.blur()

/** The open floating field's popover on the page, if any. */
const popover = () => window.document.body.querySelector(`.${floatingClass}`) as unknown as HTMLElement | null

/** The floating field. */
const floatingField = () => fieldIn(popover()!)! as Field

/** Presses a formula's drawing in the note, as the mouse does. */
function press(host: HTMLElement) {
	host.dispatchEvent(new window.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true, clientX: 1, clientY: 1 }) as unknown as Event)
}

/** The focus leaving the floating field for elsewhere on the page (a click away): it moves, and the field hears so. */
async function clickAway() {
	const away = window.document.createElement('button')
	window.document.body.appendChild(away)
	away.focus()
	popover()!.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: null }) as unknown as Event)
	await settle()
	away.remove()
}

const callout = '> [!note] Area\n> The area is $\\pi r^2$ here.|\n\nAfter'

describe('where the popover goes', () => {
	const viewport = { width: 800, height: 600 }
	const size = { width: 200, height: 40 }

	test('under its formula, left-aligned with it, 4 pixels apart', () => {
		expect(popoverPlace({ left: 100, top: 50, bottom: 70 }, size, viewport)).toEqual({ left: 100, top: 74 })
	})

	test('kept inside the window: pulled in from its right edge, and never past its left one', () => {
		expect(popoverPlace({ left: 700, top: 50, bottom: 70 }, size, viewport)).toEqual({ left: 596, top: 74 })
		expect(popoverPlace({ left: -30, top: 50, bottom: 70 }, size, viewport)).toEqual({ left: 4, top: 74 })
		// Wider than the window: at its left edge.
		expect(popoverPlace({ left: 300, top: 50, bottom: 70 }, { width: 900, height: 40 }, viewport).left).toBe(4)
	})

	test('above its formula when there is no room under it; under it when there is none above either', () => {
		expect(popoverPlace({ left: 100, top: 560, bottom: 580 }, size, viewport)).toEqual({ left: 100, top: 516 })
		expect(popoverPlace({ left: 100, top: 20, bottom: 580 }, size, viewport)).toEqual({ left: 100, top: 584 })
		// Exactly room under it, to the gap at the window's edge.
		expect(popoverPlace({ left: 100, top: 500, bottom: 552 }, size, viewport).top).toBe(556)
	})
})

describe('a callout being edited', () => {
	test('its formulas are drawn as maths; a closed callout is Obsidian’s widget, over them', () => {
		const view = calloutEditor(callout)
		expect(hostsOf(view).length).toBe(1)
		expect(!!view.contentDOM.querySelector('.callout-stand-in')).toBe(false)
		fieldTakesFocus(view)
		view.dispatch({ selection: view.state.selection })
		expect(!!view.contentDOM.querySelector('.callout-stand-in')).toBe(true)
		expect(hostsOf(view).length).toBe(0)
	})

	test('a press on a formula opens a floating field outside the editor, holding the formula', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		expect(!!popover()).toBe(true)
		expect(view.dom.contains(popover())).toBe(false)
		expect(floatingField().getValue('latex')).toBe('\\pi r^2')
		// The formula in the note stays drawn statically, not a field.
		expect(!!fieldIn(hostsOf(view)[0])).toBe(false)
	})

	test('typing writes each key to the note; the callout closing over the formula leaves the field open', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		const field = floatingField()
		// The browser moves the focus to the field: the note's editor has it no more.
		fieldTakesFocus(view)
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('> [!note] Area\n> The area is $\\pi r^2+1$ here.\n\nAfter')
		// Obsidian's callout is drawn again, with the new maths in it.
		expect(view.contentDOM.querySelector('.callout-stand-in')!.textContent).toContain('$\\pi r^2+1$')
		expect(popover()!.isConnected).toBe(true)
		expect(floatingField() === field).toBe(true)
		await typeInField(field, '0')
		expect(view.state.doc.toString()).toContain('$\\pi r^2+10$')
	})

	test('the note’s undo is the only one, and the field shows what it undid', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		const field = floatingField()
		fieldTakesFocus(view)
		await typeInField(field, '+1')
		await keyInField(field, 'z', { ctrlKey: true })
		expect(view.state.doc.toString()).toBe(callout.replace('|', ''))
		expect(floatingField().getValue('latex')).toBe('\\pi r^2')
	})

	test('a change to the formula from elsewhere reaches the field; text added before it moves nothing', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		fieldTakesFocus(view)
		view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } })
		const at = view.state.doc.toString().indexOf('r^2')
		view.dispatch({ changes: { from: at, to: at + 3, insert: 'd' } })
		expect(floatingField().getValue('latex')).toBe('\\pi d')
		await typeInField(floatingField(), '+1')
		expect(view.state.doc.toString()).toBe('Before\n\n> [!note] Area\n> The area is $\\pi d+1$ here.\n\nAfter')
	})

	test('the formula deleted under the field closes it, and the note gets the focus', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		fieldTakesFocus(view)
		const from = view.state.doc.toString().indexOf('$')
		view.dispatch({ changes: { from, to: view.state.doc.toString().indexOf('here') } })
		expect(!!popover()).toBe(false)
		await settle()
		expect(noteFocused()).toBe(true)
	})

	test('a formula taking the deleted one’s place isn’t taken for it', () => {
		const view = calloutEditor('> [!note] Two\n> $a$ $b$|\n\nAfter')
		press(hostsOf(view)[0])
		const from = view.state.doc.toString().indexOf('$a$')
		view.dispatch({ changes: { from, to: from + 4 } })
		expect(!!popover()).toBe(false)
	})

	test('a closed field writes nothing more, whatever reaches it', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		const field = floatingField()
		fieldTakesFocus(view)
		await clickAway()
		field.setValue('q', { mode: 'math' })
		field.dispatchEvent(new window.InputEvent('input', { bubbles: true, composed: true }) as unknown as Event)
		await settle()
		expect(view.state.doc.toString()).toBe(callout.replace('|', ''))
	})

	test('Escape closes it and gives the note the focus, after the formula', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		fieldTakesFocus(view)
		await typeInField(floatingField(), '+1')
		pressInField(floatingField(), 'Escape')
		await settle()
		expect(!!popover()).toBe(false)
		expect(shown(view)).toBe('> [!note] Area\n> The area is $\\pi r^2+1$| here.\n\nAfter')
		// The note had the focus when the cursor landed, so the callout is open for it.
		expect(!!view.contentDOM.querySelector('.callout-stand-in')).toBe(false)
		expect((window.document.activeElement as unknown) === view.contentDOM).toBe(true)
	})

	test('in LaTeX entry, Escape is MathLive’s (it ends the entry) and the field stays', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		const field = floatingField()
		field.mode = 'latex'
		pressInField(field, 'Escape')
		await settle()
		expect(!!popover()).toBe(true)
		void view
	})

	test('what was just put in it outlives an update that changed nothing in the note (a focus change), and is written', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		const field = floatingField()
		insertIntoField(field, '\\pm')
		// CodeMirror's update for a focus change, before MathLive's `input` (from a timer) has written the pick.
		view.update([])
		expect(field.getValue('latex')).toBe('\\pi r^2\\pm')
		await settle()
		expect(view.state.doc.toString()).toContain('$\\pi r^2\\pm$')
	})

	test('clicking away closes it, with what was typed written', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		fieldTakesFocus(view)
		await typeInField(floatingField(), '+1')
		await clickAway()
		expect(!!popover()).toBe(false)
		expect(view.state.doc.toString()).toContain('$\\pi r^2+1$')
	})

	test('a press on the popover’s edge keeps the focus in the field', () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		const edge = new window.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true })
		popover()!.dispatchEvent(edge as unknown as Event)
		expect(edge.defaultPrevented).toBe(true)
		void view
	})

	test('one at a time: opening another closes the first', () => {
		const view = calloutEditor('> [!note] Two\n> $a$ and $b$|\n\nAfter')
		const [first, second] = hostsOf(view)
		press(first)
		press(second)
		expect(window.document.body.querySelectorAll(`.${floatingClass}`).length).toBe(1)
		expect(floatingField().getValue('latex')).toBe('b')
	})

	test('the editor going closes it', () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		made.splice(made.indexOf(view), 1)
		view.destroy()
		expect(!!popover()).toBe(false)
	})

	test('a read-only note opens none, and one open turns read-only with the note', async () => {
		const readOnly = editor(callout, { before: [obsidianCallouts], readOnly: true })
		made.push(readOnly)
		readOnly.focus()
		readOnly.dispatch({ selection: readOnly.state.selection })
		press(hostsOf(readOnly)[0])
		expect(!!popover()).toBe(false)
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		view.dispatch({ effects: readOnlySwitch.reconfigure(EditorState.readOnly.of(true)) })
		expect(floatingField().readOnly).toBe(true)
	})

	test('the palette’s pick goes into it', () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		const target = fieldTarget(view)
		expect(target?.host === popover()).toBe(true)
	})

	test('Escape out of an emptied formula deletes it, the cursor where it was (not in the next paragraph)', async () => {
		const view = calloutEditor('> [!note] Area\n> The area is |\n\nAfter')
		focusLeavesFieldsForNote(view)
		insertMaths(view)
		pressInField(floatingField(), 'Escape')
		await settle()
		expect(shown(view)).toBe('> [!note] Area\n> The area is |\n\nAfter')
		expect(!!popover()).toBe(false)
	})

	test('closed with the focus in it (undo took its formula), Obsidian’s hotkeys are given back', async () => {
		// Obsidian's keymap, as far as the fields' scope uses it: the scopes pushed.
		const stack: unknown[] = []
		const scope = fieldScope({
			newScope: () => ({ register() {} }) as never,
			pushScope: (pushed) => stack.push(pushed),
			popScope: (popped) => stack.splice(stack.indexOf(popped), 1)
		})
		const view = calloutEditor('> [!note] Area\n> The area is |\n\nAfter', { scope })
		insertMaths(view)
		floatingField().dispatchEvent(new window.FocusEvent('focusin', { bubbles: true, composed: true }) as unknown as Event)
		expect(stack.length).toBe(1)
		undo(view)
		await settle()
		expect(!!popover()).toBe(false)
		expect(stack.length).toBe(0)
	})

	test('closed without the focus, it leaves Obsidian’s hotkeys held for the field that has it', async () => {
		const stack: unknown[] = []
		const scope = fieldScope({
			newScope: () => ({ register() {} }) as never,
			pushScope: (pushed) => stack.push(pushed),
			popScope: (popped) => stack.splice(stack.indexOf(popped), 1)
		})
		const view = calloutEditor('> [!note] Area\n> The area is |\n\nAfter', { scope })
		insertMaths(view)
		// The focus is in another field, which holds the hotkeys.
		floatingField().hasFocus = () => false
		scope.enter()
		undo(view)
		await settle()
		expect(!!popover()).toBe(false)
		expect(stack.length).toBe(1)
	})

	test('a palette pick after the palette’s search took the focus goes into the formula, though the callout closed', async () => {
		// The palette, with a stand-in for its popover that keeps how to pick.
		let pick: ((item: PaletteItem) => void) | null = null
		const palette = mathsPalette({
			runtime,
			enabled: () => true,
			fractionSize: () => 'dfrac',
			onSettingsChange: () => () => {},
			isLivePreview: () => true,
			openPopover: (_target, picked) => {
				pick = picked
				return () => {}
			}
		})
		const view = editor(callout, { before: [obsidianCallouts, palette] })
		made.push(view)
		view.focus()
		view.dispatch({ selection: view.state.selection })
		press(hostsOf(view)[0])
		fieldTakesFocus(view)
		// The button shows for the floating field (on the page's body, outside the note's element).
		const bar = view.dom.querySelector(`.${paletteBarClass}`)!
		;(window.document.body as unknown as HTMLElement).dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event)
		await settle()
		expect(bar.classList.contains('is-hidden')).toBe(false)
		const button = view.dom.querySelector(`.${paletteBarClass} button`)!
		button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)
		// The search takes the focus: the field closes, and with the note unfocused, the callout over it.
		await clickAway()
		view.dispatch({})
		expect(!!popover()).toBe(false)
		expect(!!view.contentDOM.querySelector('.callout-stand-in')).toBe(true)
		pick!(paletteGroups.flatMap((group) => group.items).find((item) => item.name === 'Plus or minus')!)
		await settle()
		expect(view.state.doc.toString()).toBe('> [!note] Area\n> The area is $\\pi r^2\\pm$ here.\n\nAfter')
		expect(!!popover()).toBe(true)
	})

	test('“Insert maths” in a callout writes a formula and opens its floating field', () => {
		const view = calloutEditor('> [!note] Area\n> The area is |\n\nAfter')
		expect(insertMaths(view)).toBe(true)
		expect(view.state.doc.toString()).toBe('> [!note] Area\n> The area is ${}$\n\nAfter')
		expect(!!popover()).toBe(true)
	})

	test('`$$` typed in a callout writes a formula and opens its floating field', () => {
		const view = calloutEditor('> [!note] Area\n> The area is |\n\nAfter')
		typeInNote(view, '$')
		typeInNote(view, '$')
		expect(view.state.doc.toString()).toBe('> [!note] Area\n> The area is ${}$\n\nAfter')
		expect(!!popover()).toBe(true)
	})

	test('the arrow keys enter a callout’s formula through its floating field', () => {
		const view = calloutEditor('> [!note] Area\n> The area is |$x$ here.\n\nAfter')
		view.dispatch({ selection: EditorSelection.cursor(view.state.doc.toString().indexOf('$')) })
		const keyInNote = (key: string) =>
			view.contentDOM.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event)
		keyInNote('ArrowRight')
		expect(!!popover()).toBe(true)
		expect(floatingField().position).toBe(0)
	})
})

describe('undo after the field closed', () => {
	test('undoing the edit later changes the note as any edit', async () => {
		const view = calloutEditor(callout)
		press(hostsOf(view)[0])
		fieldTakesFocus(view)
		await typeInField(floatingField(), '+1')
		await clickAway()
		view.focus()
		undo(view)
		expect(view.state.doc.toString()).toBe(callout.replace('|', ''))
	})
})

describe('a drawing’s text editor and its floating field', () => {
	/** A callout editor in an element of its own, as a drawing's text editor is, and that element. */
	function textEditor(): { container: HTMLElement; view: View } {
		const container = window.document.createElement('div') as unknown as HTMLElement
		window.document.body.appendChild(container as never)
		return { container, view: calloutEditor(callout, { parent: container }) }
	}
	const popovers = () => [...window.document.body.querySelectorAll(`.${floatingClass}`)] as unknown as HTMLElement[]

	test('the focus in its own floating field is the text’s; in another editor’s, or elsewhere, it isn’t', () => {
		const own = textEditor()
		const other = textEditor()
		press(hostsOf(own.view)[0])
		press(hostsOf(other.view)[0])
		const [ownPopover, otherPopover] = popovers()
		expect(focusIsText(own.container, own.view, ownPopover.firstElementChild)).toBe(true)
		expect(focusIsText(own.container, own.view, own.view.contentDOM)).toBe(true)
		expect(focusIsText(own.container, own.view, otherPopover.firstElementChild)).toBe(false)
		expect(focusIsText(own.container, own.view, window.document.body as unknown as Element)).toBe(false)
		expect(focusIsText(own.container, own.view, null)).toBe(false)
		own.container.remove()
		other.container.remove()
	})

	test('the focus leaving its own floating field is told, as leaving its element is; another editor’s isn’t', () => {
		const own = textEditor()
		const other = textEditor()
		press(hostsOf(own.view)[0])
		press(hostsOf(other.view)[0])
		const [ownPopover, otherPopover] = popovers()
		// (Told by name: a failing comparison of elements would print the whole page.)
		const names = new Map<EventTarget, string>([
			[ownPopover, 'own popover'],
			[otherPopover, 'other popover'],
			[own.view.contentDOM, 'text']
		])
		const told: string[] = []
		const stop = onFocusLeavingText(own.container, own.view, (event) => told.push(names.get(event.target!) ?? 'something else'))
		const leave = (from: HTMLElement) => from.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		leave(ownPopover)
		leave(otherPopover)
		leave(own.view.contentDOM)
		expect(told).toEqual(['own popover', 'text'])
		stop()
		leave(ownPopover)
		leave(own.view.contentDOM)
		expect(told.length).toBe(2)
		own.container.remove()
		other.container.remove()
	})
})
