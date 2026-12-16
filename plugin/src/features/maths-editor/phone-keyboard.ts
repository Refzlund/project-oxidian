/*
	──────────────────────────────
	   The phone's maths keyboard
	──────────────────────────────
	MathLive's own on-screen keyboard (`window.mathVirtualKeyboard`, one per window), which shows on a
	phone, or a tablet used by touch, when a field is focused (`showsMathsKeyboard`, and
	`mathlive-runtime.ts`: `mathVirtualKeyboardPolicy`). Set up here:
	- its layouts: numbers, then the palette's groups (Maple's: calculus, operators, relations, sets,
	  logic, and the calculations' functions), each key drawn as the palette's popover draws it, then
	  letters and Greek;
	- a key that switches to the system keyboard, for handwriting and input methods: it lets the field's
	  hidden input take text (`inputmode`) and hides the maths keyboard; leaving the field undoes that;
	- a class on the body while the keyboard shows, which hides the palette button (`palette-css.ts`).
	Its own undo and redo (the toolbar) are off in `mathlive-runtime.ts`: the note's history is the only one.

	→ GOTCHA: a keycap can only run MathLive's own commands, so the system-keyboard key runs
	  `hideVirtualKeyboard`, and a listener on the page sees the press (its class) and does the rest.
	→ NOTE: the palette's Fraction key writes the size the settings choose for typed fractions (`pickedLatex`),
	  `\frac` in a spreadsheet cell, as the palette does; the layouts are laid out again when a field of another
	  size takes the focus. Unlike the palette, it can't see the caret: inside a power it still writes the size
	  chosen. The numbers layout's ÷ key is MathLive's own and always writes `\frac`.
	→ NOTE: how the keyboard sits with Obsidian's mobile toolbar, and whether the note scrolls the field
	  above it, can only be checked on a phone (Docs/Maths editor (design).md, open question 6).
*/

import type {
	MathfieldElement,
	VirtualKeyboardInterface,
	VirtualKeyboardKeycap,
	VirtualKeyboardLayout,
	VirtualKeyboardName
} from 'mathlive'
import type { FractionSize } from '../math/notation-symbols'
import { fieldFractionSize } from './conversions'
import { refocusField } from './field-widget'
import { keyboardShownClass } from './palette/palette-css'
import { functionRow, paletteGroups, pickedLatex, previewOf, type PaletteItem } from './palette/palette-items'

/** The class of the key that switches to the system keyboard. */
export const systemKeyboardClass = 'oxidian-system-keyboard'

/** What decides whether a device gets the maths keyboard. */
export interface InputDevice {
	/** Obsidian's `Platform.isPhone`. */
	phone: boolean
	/** Obsidian's `Platform.isMobile`: a phone or a tablet. */
	mobile: boolean
	/** The main pointer is a finger (`(pointer: coarse)`): no mouse or trackpad, and as a rule no keyboard either. */
	coarsePointer: boolean
	/** A touch screen, used or not (`(any-pointer: coarse)`). */
	touchScreen: boolean
}

/**
 * @description Whether a field shows the maths keyboard when it is focused: on a phone, and wherever the
 * main pointer is a finger (a tablet, a laptop folded into one).
 * → GOTCHA: a field's input never opens the system's on-screen keyboard (MathLive makes it
 *   `inputmode=none`), so a touch screen without a keyboard that got no maths keyboard could type
 *   nothing. A tablet with a keyboard and trackpad has a fine pointer, and types on its keyboard.
 * @param device - the device, as it is now (a tablet's keyboard can be taken off: ask for each field)
 */
export const showsMathsKeyboard = (device: InputDevice): boolean => device.phone || device.coarsePointer

/**
 * @description Whether the maths keyboard's layouts are set up at all (`setUpPhoneKeyboard`): wherever
 * `showsMathsKeyboard` could ever say yes, since a device's main pointer can change.
 * @param device - the device
 */
export const mayShowMathsKeyboard = (device: InputDevice): boolean => device.mobile || device.touchScreen || showsMathsKeyboard(device)

/** How many keys a row of a palette group's layout has at most. */
const keysPerRow = 8

/** The palette's groups that become layouts of their own (Greek has MathLive's own). */
const groupLayouts = ['Calculus', 'Functions', 'Operators', 'Relations', 'Sets', 'Logic']

/** The last row of every palette layout: moving, deleting, and the system keyboard. */
const controlRow: (string | Partial<VirtualKeyboardKeycap>)[] = [
	{ label: '⌨', class: `action ${systemKeyboardClass}`, command: 'hideVirtualKeyboard', tooltip: 'System keyboard' },
	'[left]',
	'[right]',
	'[backspace]',
	'[hide-keyboard]'
]

/** How wide a function's key is, in keys: its name is a word (`INTEGRAL`), written as text. */
const functionKeyWidth = 2

/**
 * @description A palette item's key, showing what the palette's popover shows: a template with its
 * examples in its boxes (`previewOf`), inserting the template; a function by its name as text, which as
 * maths was wider than a key.
 * @param item - the palette's item
 * @param fraction - the size its Fraction is written at (see the file note)
 */
function keyOf(item: PaletteItem, fraction: FractionSize): Partial<VirtualKeyboardKeycap> {
	if (item.functionName) return { label: item.name, insert: item.latex, tooltip: functionRow(item)?.description ?? item.name, class: 'small', width: functionKeyWidth }
	return { latex: previewOf(item), insert: pickedLatex(item, fraction), tooltip: item.name, class: 'small' }
}

/**
 * @description The maths keyboard's layouts: MathLive's numbers, the palette's groups as Maple groups
 * them (each template with an example in each box), then MathLive's letters and Greek.
 * @param fraction - the size the Fraction key writes (see the file note)
 */
export function keyboardLayouts(fraction: FractionSize): (VirtualKeyboardName | VirtualKeyboardLayout)[] {
	const fromPalette = groupLayouts.map((name): VirtualKeyboardLayout => {
		const keys = paletteGroups.find((group) => group.name === name)!.items.map((item) => keyOf(item, fraction))
		const rows: Partial<VirtualKeyboardKeycap>[][] = []
		// A row holds keys as wide as `keysPerRow` single keys at most.
		for (const key of keys) {
			const last = rows.at(-1)
			const used = last?.reduce((sum, placed) => sum + (placed.width ?? 1), 0) ?? keysPerRow
			if (last && used + (key.width ?? 1) <= keysPerRow) last.push(key)
			else rows.push([key])
		}
		return { id: `oxidian-${name.toLowerCase()}`, label: name, tooltip: name, rows: [...rows, controlRow] }
	})
	return ['numeric', ...fromPalette, 'alphabetic', 'greek']
}

/** The keyboard as the page sees it: MathLive's interface, and its events. */
type Keyboard = VirtualKeyboardInterface & EventTarget

/** The maths keyboard of one window, set up; and what each new field needs from it. */
export interface PhoneKeyboard {
	/** For `runtime.configureField`: follows which field has the focus, and leaving it ends the system keyboard. */
	configure(field: MathfieldElement): void
	/** Gives the keyboard MathLive's own layouts back, and takes away the listeners and the body's class. */
	dispose(): void
}

/** A field's hidden input, which a keyboard types into. */
const sinkOf = (field: MathfieldElement) => field.shadowRoot?.querySelector<HTMLElement>('.ML__keyboard-sink') ?? null

/**
 * @description Sets up the maths keyboard of a window (see the file note). Side effects: the keyboard's
 * layouts, a listener on it and on the document, and the body's class while it shows.
 * @param keyboard - the window's `mathVirtualKeyboard`
 * @param doc - the window's document
 * @param fractionSize - the size the settings choose for typed fractions, asked as each field takes the focus
 */
export function setUpPhoneKeyboard(keyboard: Keyboard, doc: Document, fractionSize: () => FractionSize): PhoneKeyboard {
	/** The size the layouts' Fraction key writes now. */
	let laidOut = fractionSize()
	keyboard.layouts = keyboardLayouts(laidOut)
	const followVisibility = () => doc.body.classList.toggle(keyboardShownClass, keyboard.visible)
	keyboard.addEventListener('virtual-keyboard-toggle', followVisibility)

	let focused: MathfieldElement | null = null
	/** The fields switched to the system keyboard, with the keyboard policy they had. */
	const switched = new WeakMap<MathfieldElement, MathfieldElement['mathVirtualKeyboardPolicy']>()
	// The system-keyboard key: the field's hidden input takes text, the maths keyboard stops showing on
	// focus, and the input gets the focus again so the system keyboard opens (within the press, as phones
	// require).
	const onPress = (event: Event) => {
		if (!(event.target instanceof Element) || !event.target.closest(`.${systemKeyboardClass}`)) return
		const field = focused
		const sink = field && sinkOf(field)
		if (!field || !sink) return
		keyboard.hide()
		// Not leaving the formula, for the note's editor (which would close the field, and remove an inline
		// formula still empty).
		refocusField(field, () => {
			// Blurred BEFORE the switch: blurring leaves the field, and leaving it ends a switch (below), so
			// the policy read next is the field's own even on a second press.
			sink.blur()
			switched.set(field, field.mathVirtualKeyboardPolicy)
			field.mathVirtualKeyboardPolicy = 'manual'
			sink.setAttribute('inputmode', 'text')
			sink.focus()
		})
	}
	doc.addEventListener('pointerdown', onPress, true)

	return {
		configure(field) {
			field.addEventListener('focusin', () => {
				focused = field
				// The Fraction key at this field's size (a cell's is `\frac`), as the settings choose it now.
				const size = fieldFractionSize(field, fractionSize())
				if (size === laidOut) return
				laidOut = size
				keyboard.layouts = keyboardLayouts(size)
			})
			// Leaving the field ends the system keyboard: the next focus shows the maths keyboard again.
			field.addEventListener('focusout', () => {
				if (focused === field) focused = null
				const policy = switched.get(field)
				if (policy === undefined) return
				switched.delete(field)
				field.mathVirtualKeyboardPolicy = policy
				sinkOf(field)?.setAttribute('inputmode', 'none')
			})
		},
		dispose() {
			keyboard.removeEventListener('virtual-keyboard-toggle', followVisibility)
			doc.removeEventListener('pointerdown', onPress, true)
			doc.body.classList.remove(keyboardShownClass)
			keyboard.layouts = ['default']
		}
	}
}
