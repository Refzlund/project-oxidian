import { afterEach, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	A callout's formulas, edited in a floating field. Obsidian's part is a stand-in that does what its Live
	Preview does with a callout (app.js of Obsidian 1.15.1): on each transaction, the callout is drawn as
	one widget over its lines unless the editor has the focus and its selection touches the callout.
	happy-dom never moves the focus into a field's shadow root, so the tests blur the note's editor where a
	browser would (`fieldTakesFocus`).
*/

useTestDom()
const { Decoration, EditorView, WidgetType } = await import('@codemirror/view')
const { EditorSelection, EditorState, StateField } = await import('@codemirror/state')
const { undo } = await import('@codemirror/commands')
const { fieldIn, fieldTarget } = await import('./field-widget')
const { floatingClass } = await import('./floating-field')
const { blocksOf } = await import('./formula-state')
const { insertMaths } = await import('./insert-maths')
const { editor, hostsOf, keyInField, pressInField, readOnlySwitch, shown, typeInField, typeInNote } = await import('./test-editor')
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
function calloutEditor(marked: string): View {
	const view = editor(marked, { before: [obsidianCallouts] })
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

/** The focus leaving the floating field for elsewhere on the page (a click away). */
async function clickAway() {
	popover()!.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: null }) as unknown as Event)
	await settle()
}

const callout = '> [!note] Area\n> The area is $\\pi r^2$ here.|\n\nAfter'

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
