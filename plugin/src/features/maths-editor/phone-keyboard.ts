/*
	──────────────────────────────
	   The phone's maths keyboard
	──────────────────────────────
	MathLive's own on-screen keyboard (`window.mathVirtualKeyboard`, one per window), which shows on a
	phone when a field is focused (`mathlive-runtime.ts`: `mathVirtualKeyboardPolicy`). Set up here:
	- its layouts: numbers, then the palette's groups (Maple's: calculus, operators, relations, sets,
	  logic), then letters and Greek;
	- a key that switches to the system keyboard, for handwriting and input methods: it lets the field's
	  hidden input take text (`inputmode`) and hides the maths keyboard; leaving the field undoes that;
	- a class on the body while the keyboard shows, which hides the palette button (`palette-css.ts`).
	Its own undo and redo (the toolbar) are off in `mathlive-runtime.ts`: the note's history is the only one.

	→ GOTCHA: a keycap can only run MathLive's own commands, so the system-keyboard key runs
	  `hideVirtualKeyboard`, and a listener on the page sees the press (its class) and does the rest.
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
import { keyboardShownClass } from './palette/palette-css'
import { paletteGroups } from './palette/palette-items'

/** The class of the key that switches to the system keyboard. */
export const systemKeyboardClass = 'oxidian-system-keyboard'

/** How many keys a row of a palette group's layout has at most. */
const keysPerRow = 8

/** The palette's groups that become layouts of their own (Greek has MathLive's own). */
const groupLayouts = ['Calculus', 'Operators', 'Relations', 'Sets', 'Logic']

/** The last row of every palette layout: moving, deleting, and the system keyboard. */
const controlRow: (string | Partial<VirtualKeyboardKeycap>)[] = [
	{ label: '⌨', class: `action ${systemKeyboardClass}`, command: 'hideVirtualKeyboard', tooltip: 'System keyboard' },
	'[left]',
	'[right]',
	'[backspace]',
	'[hide-keyboard]'
]

/**
 * @description The maths keyboard's layouts: MathLive's numbers, the palette's groups as Maple groups
 * them (each template with its boxes), then MathLive's letters and Greek.
 */
export function keyboardLayouts(): (VirtualKeyboardName | VirtualKeyboardLayout)[] {
	const fromPalette = groupLayouts.map((name): VirtualKeyboardLayout => {
		const items = paletteGroups.find((group) => group.name === name)!.items
		const rows: Partial<VirtualKeyboardKeycap>[][] = []
		for (let start = 0; start < items.length; start += keysPerRow) {
			rows.push(items.slice(start, start + keysPerRow).map((item) => ({ latex: item.latex, tooltip: item.name, class: 'small' })))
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
 */
export function setUpPhoneKeyboard(keyboard: Keyboard, doc: Document): PhoneKeyboard {
	keyboard.layouts = keyboardLayouts()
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
		// Blurred BEFORE the switch: blurring leaves the field, and leaving it ends a switch (below), so the
		// policy read next is the field's own even on a second press.
		sink.blur()
		switched.set(field, field.mathVirtualKeyboardPolicy)
		field.mathVirtualKeyboardPolicy = 'manual'
		sink.setAttribute('inputmode', 'text')
		sink.focus()
	}
	doc.addEventListener('pointerdown', onPress, true)

	return {
		configure(field) {
			field.addEventListener('focusin', () => {
				focused = field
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
