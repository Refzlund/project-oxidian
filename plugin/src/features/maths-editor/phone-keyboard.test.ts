import { afterEach, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	The phone's maths keyboard. MathLive's own keyboard can't show in happy-dom (no layout), so a stand-in
	with its interface records what is set and asked; the fields are real MathLive fields.
*/

useTestDom()
const { keyboardLayouts, mayShowMathsKeyboard, setUpPhoneKeyboard, showsMathsKeyboard, systemKeyboardClass } = await import('./phone-keyboard')
const { keyboardShownClass } = await import('./palette/palette-css')
const { functionRow, paletteGroups, pickedLatex, previewOf } = await import('./palette/palette-items')
const { keepFractionsLineSize } = await import('./conversions')
const { body, editor, fieldsOf, focusLeaves, keyInNote, runtime, sinkOf, typeInNote } = await import('./test-editor')
type Field = import('./test-editor').Field
type Keycap = import('mathlive').VirtualKeyboardKeycap
/** One of our layouts: MathLive's kind given as rows of keys. */
type RowsLayout = { id: string; label: string; rows: (string | Partial<Keycap>)[][] }

/** A stand-in for `window.mathVirtualKeyboard`: its layouts, whether it shows, and how often it was hidden. */
class StandInKeyboard extends window.EventTarget {
	layouts: unknown = ['default']
	visible = false
	hidden = 0

	/** Hides the keyboard, as MathLive's does: it stops showing and says so. */
	hide() {
		this.hidden += 1
		this.toggle(false)
	}

	/** Shows or hides it and dispatches MathLive's event. */
	toggle(visible: boolean) {
		this.visible = visible
		this.dispatchEvent(new window.Event('virtual-keyboard-toggle'))
	}
}

/** The keyboards set up by a test, disposed after it. */
const setUp: { dispose(): void }[] = []
/** What a test put on the page, taken off after it (only that: MathLive keeps elements of its own there). */
const added: { remove(): void }[] = []
afterEach(() => {
	for (const keyboard of setUp.splice(0)) keyboard.dispose()
	for (const element of added.splice(0)) element.remove()
})

/** A stand-in keyboard, set up on the test page; typed fractions are the size `fraction` gives (full size by default). */
function keyboardOnPage(fraction: () => 'dfrac' | 'frac' = () => 'dfrac') {
	const keyboard = new StandInKeyboard()
	const phone = setUpPhoneKeyboard(keyboard as never, window.document as unknown as Document, fraction)
	setUp.push(phone)
	return { keyboard, phone }
}

/** A field as a phone has it (the maths keyboard shows on focus), on the page, with the keyboard's step. */
async function phoneField(configure: (field: Field) => void): Promise<Field> {
	const field = runtime.createField(window.document as unknown as Document, { display: false, phone: true })
	configure(field)
	body().appendChild(field)
	added.push(field)
	await settle()
	return field
}

/** Presses the keyboard's system-keyboard key (a keycap of MathLive's keyboard, on the page). */
function pressSystemKey() {
	const keycap = window.document.createElement('div')
	keycap.className = `MLK__keycap ${systemKeyboardClass}`
	const label = window.document.createElement('span')
	keycap.appendChild(label)
	body().appendChild(keycap as unknown as HTMLElement)
	added.push(keycap)
	label.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
}

/** The field has the focus (happy-dom moves no focus by itself). */
const focusIn = (field: Field) => field.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event)

/** The focus leaves the field. */
const focusOut = (field: Field) => field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }) as unknown as Event)

describe('the layouts', () => {
	const layouts = keyboardLayouts('dfrac')
	const ours = layouts.filter((layout) => typeof layout !== 'string') as RowsLayout[]

	test('numbers first, then the palette’s groups, then letters and Greek', () => {
		expect(layouts.map((layout) => (typeof layout === 'string' ? layout : layout.label))).toEqual([
			'numeric',
			'Calculus',
			'Functions',
			'Operators',
			'Relations',
			'Sets',
			'Logic',
			'alphabetic',
			'greek'
		])
	})

	test('each group has every palette item once, drawn as the palette draws it, and rows that fit a phone', () => {
		for (const layout of ours) {
			const keys = layout.rows.slice(0, -1).flat() as Partial<Keycap>[]
			const group = paletteGroups.find((candidate) => candidate.name === layout.label)!
			expect(keys.map((key) => key.insert)).toEqual(group.items.map((item) => pickedLatex(item, 'dfrac')))
			for (const [index, item] of group.items.entries()) {
				const key = keys[index]
				// A function by its name as text, on a key twice as wide; anything else its tile's maths.
				if (item.functionName) expect([key.label, key.latex, key.width, key.tooltip]).toEqual([item.name, undefined, 2, functionRow(item)!.description])
				else expect([key.latex, key.label, key.tooltip]).toEqual([previewOf(item), undefined, item.name])
			}
			for (const row of layout.rows) expect(row.reduce((width, key) => width + ((key as Partial<Keycap>).width ?? 1), 0)).toBeLessThanOrEqual(8)
		}
		expect(ours.find((layout) => layout.label === 'Functions')!.rows.map((row) => row.length)).toEqual([4, 1, 5])
	})

	test('each group ends with the moving keys, backspace and the system keyboard', () => {
		for (const layout of ours) {
			const last = layout.rows.at(-1)!
			expect(last.slice(1)).toEqual(['[left]', '[right]', '[backspace]', '[hide-keyboard]'])
			const system = last[0] as Partial<Keycap>
			expect(system.command).toBe('hideVirtualKeyboard')
			expect(String(system.class).split(' ')).toContain(systemKeyboardClass)
		}
	})

	test('the Fraction key writes the size given, as the palette’s Fraction does; nothing else changes', () => {
		const insertsOf = (size: 'dfrac' | 'frac') =>
			(keyboardLayouts(size).filter((layout) => typeof layout !== 'string') as RowsLayout[]).flatMap((layout) => layout.rows.flat()).map((key) => (key as Partial<Keycap>).insert)
		const [full, line] = [insertsOf('dfrac'), insertsOf('frac')]
		expect(full).toContain('\\dfrac{#?}{#?}')
		expect(line).toContain('\\frac{#?}{#?}')
		expect(full.filter((insert, at) => insert !== line[at])).toEqual(['\\dfrac{#?}{#?}'])
	})

	test('the ids are distinct', () => {
		expect(new Set(ours.map((layout) => layout.id)).size).toBe(ours.length)
	})
})

describe('setting the keyboard up', () => {
	test('gives it the layouts, and dispose gives it MathLive’s own back', () => {
		const { keyboard, phone } = keyboardOnPage()
		expect(keyboard.layouts).toEqual(keyboardLayouts('dfrac'))
		phone.dispose()
		expect(keyboard.layouts).toEqual(['default'])
	})

	test('a field that takes the focus gets the Fraction key at its size: the setting’s, a spreadsheet cell’s `\\frac`', async () => {
		let chosen: 'dfrac' | 'frac' = 'dfrac'
		const { keyboard, phone } = keyboardOnPage(() => chosen)
		const note = await phoneField(phone.configure)
		const cell = await phoneField((field) => {
			keepFractionsLineSize(field)
			phone.configure(field)
		})
		focusIn(cell)
		expect(keyboard.layouts).toEqual(keyboardLayouts('frac'))
		focusIn(note)
		expect(keyboard.layouts).toEqual(keyboardLayouts('dfrac'))
		// The setting, as it is when a field takes the focus.
		chosen = 'frac'
		focusIn(note)
		expect(keyboard.layouts).toEqual(keyboardLayouts('frac'))
	})

	test('the body has the class while the keyboard shows', () => {
		const { keyboard, phone } = keyboardOnPage()
		keyboard.toggle(true)
		expect(body().classList.contains(keyboardShownClass)).toBe(true)
		keyboard.toggle(false)
		expect(body().classList.contains(keyboardShownClass)).toBe(false)
		keyboard.toggle(true)
		phone.dispose()
		expect(body().classList.contains(keyboardShownClass)).toBe(false)
		keyboard.toggle(true)
		expect(body().classList.contains(keyboardShownClass)).toBe(false)
	})
})

describe('the system keyboard', () => {
	test('its key lets the focused field’s input take text, hides the maths keyboard and stops it showing', async () => {
		const { keyboard, phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		focusIn(field)
		keyboard.toggle(true)
		pressSystemKey()
		expect(sinkOf(field).getAttribute('inputmode')).toBe('text')
		expect(field.mathVirtualKeyboardPolicy).toBe('manual')
		expect(keyboard.hidden).toBe(1)
		expect(keyboard.visible).toBe(false)
	})

	test('it stays on through the refocus that opens the system keyboard', async () => {
		const { phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		focusIn(field)
		const sink = sinkOf(field)
		// The refocus as a phone has it: blurring the input leaves the field, and focusing it comes back.
		const refocus: string[] = []
		sink.blur = () => {
			refocus.push('blur')
			focusOut(field)
		}
		sink.focus = () => {
			refocus.push('focus')
			focusIn(field)
		}
		pressSystemKey()
		// A phone opens its keyboard for an input that GETS the focus, not one that has it.
		expect(refocus).toEqual(['blur', 'focus'])
		expect(sink.getAttribute('inputmode')).toBe('text')
		expect(field.mathVirtualKeyboardPolicy).toBe('manual')
	})

	test('leaving the field gives it the maths keyboard back', async () => {
		const { phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		focusIn(field)
		pressSystemKey()
		focusOut(field)
		expect(sinkOf(field).getAttribute('inputmode')).toBe('none')
		expect(field.mathVirtualKeyboardPolicy).toBe('auto')
	})

	test('pressing it twice keeps the policy the field had', async () => {
		const { phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		focusIn(field)
		pressSystemKey()
		pressSystemKey()
		focusOut(field)
		expect(field.mathVirtualKeyboardPolicy).toBe('auto')
	})

	test('leaving a field that wasn’t switched leaves it alone, and raises nothing', async () => {
		const { phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		const errors: unknown[] = []
		const onError = (event: unknown) => {
			errors.push((event as ErrorEvent).error)
		}
		window.addEventListener('error', onError)
		focusIn(field)
		sinkOf(field).setAttribute('inputmode', 'decimal')
		focusOut(field)
		window.removeEventListener('error', onError)
		expect(errors).toEqual([])
		expect(sinkOf(field).getAttribute('inputmode')).toBe('decimal')
		expect(field.mathVirtualKeyboardPolicy).toBe('auto')
	})

	test('the switch ends once: leaving the field again later leaves it alone', async () => {
		const { phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		focusIn(field)
		pressSystemKey()
		focusOut(field)
		focusIn(field)
		sinkOf(field).setAttribute('inputmode', 'decimal')
		field.mathVirtualKeyboardPolicy = 'manual'
		focusOut(field)
		expect(sinkOf(field).getAttribute('inputmode')).toBe('decimal')
		expect(field.mathVirtualKeyboardPolicy).toBe('manual')
	})

	test('with no field focused, or after the focus left, the key does nothing', async () => {
		const { keyboard, phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		pressSystemKey()
		focusIn(field)
		focusOut(field)
		pressSystemKey()
		expect(keyboard.hidden).toBe(0)
		expect(sinkOf(field).getAttribute('inputmode')).toBe('none')
		expect(field.mathVirtualKeyboardPolicy).toBe('auto')
	})

	test('other presses do nothing', async () => {
		const { keyboard, phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		focusIn(field)
		body().dispatchEvent(new window.Event('pointerdown', { bubbles: true }) as unknown as Event)
		expect(keyboard.hidden).toBe(0)
		expect(sinkOf(field).getAttribute('inputmode')).toBe('none')
	})

	test('after dispose the key does nothing', async () => {
		const { keyboard, phone } = keyboardOnPage()
		const field = await phoneField(phone.configure)
		focusIn(field)
		phone.dispose()
		pressSystemKey()
		expect(keyboard.hidden).toBe(0)
	})
})

describe('in a note', () => {
	test('the system-keyboard key keeps a new, empty inline formula and its field open', async () => {
		const { phone } = keyboardOnPage()
		const remove = runtime.configureField(phone.configure)
		const view = editor('Area |')
		typeInNote(view, '$')
		typeInNote(view, '$')
		expect(view.state.doc.toString()).toBe('Area ${}$')
		const [field] = fieldsOf(view)
		focusIn(field)
		// The refocus as a phone has it (see above), its events reaching the note's editor.
		const sink = sinkOf(field)
		sink.blur = () => focusOut(field)
		sink.focus = () => focusIn(field)
		pressSystemKey()
		await settle()
		expect(view.state.doc.toString()).toBe('Area ${}$')
		expect(fieldsOf(view)).toEqual([field])
		expect(sink.getAttribute('inputmode')).toBe('text')
		// Leaving it for real still removes it.
		await focusLeaves(view, field)
		expect(view.state.doc.toString()).toBe('Area ')
		view.destroy()
		remove()
	})
})

describe('which devices get the maths keyboard', () => {
	test('a note’s field asks as it opens (a tablet’s keyboard can come off in between)', async () => {
		let touch = true
		const view = editor('Area $x$| now', { mathsKeyboard: () => touch })
		keyInNote(view, 'ArrowLeft')
		expect(fieldsOf(view)[0].mathVirtualKeyboardPolicy).toBe('auto')
		await focusLeaves(view, fieldsOf(view)[0])
		touch = false
		keyInNote(view, 'ArrowRight')
		expect(fieldsOf(view)[0].mathVirtualKeyboardPolicy).toBe('manual')
		view.destroy()
	})

	/** A device: by default a desktop with a mouse and no touch screen. */
	const device = (traits: Partial<import('./phone-keyboard').InputDevice> = {}) => ({ phone: false, mobile: false, coarsePointer: false, touchScreen: false, ...traits })

	test('a phone, and a touch screen used without a mouse or trackpad (a tablet, a folded laptop), show it on focus', () => {
		expect(showsMathsKeyboard(device({ phone: true, mobile: true, coarsePointer: true, touchScreen: true }))).toBe(true)
		expect(showsMathsKeyboard(device({ mobile: true, coarsePointer: true, touchScreen: true }))).toBe(true)
		expect(showsMathsKeyboard(device({ coarsePointer: true, touchScreen: true }))).toBe(true)
		// A phone with a mouse plugged in is still a phone.
		expect(showsMathsKeyboard(device({ phone: true, mobile: true, touchScreen: true }))).toBe(true)
	})

	test('a desktop, and a tablet with a keyboard and trackpad, don’t: they have a keyboard', () => {
		expect(showsMathsKeyboard(device())).toBe(false)
		expect(showsMathsKeyboard(device({ touchScreen: true }))).toBe(false)
		expect(showsMathsKeyboard(device({ mobile: true, touchScreen: true }))).toBe(false)
	})

	test('it is set up wherever it could come to show: any phone, tablet or touch screen', () => {
		expect(mayShowMathsKeyboard(device())).toBe(false)
		expect(mayShowMathsKeyboard(device({ touchScreen: true }))).toBe(true)
		expect(mayShowMathsKeyboard(device({ mobile: true }))).toBe(true)
		expect(mayShowMathsKeyboard(device({ coarsePointer: true }))).toBe(true)
		expect(mayShowMathsKeyboard(device({ phone: true }))).toBe(true)
	})
})
