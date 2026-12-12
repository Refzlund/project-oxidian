/*
	──────────────────────────────
	   Typing conversions
	──────────────────────────────
	What typing does in a maths field, as "Typing maths" in Tasks/Maths editor in notes.md lists it.
	- `/` takes what is before it as the numerator (`(a + b) /` the whole group); `^` and `_` do the same
	  for powers and subscripts. MathLive's own; only `/` can be turned off (`^` and `_` are how a power
	  and a subscript are typed at all).
	- Combining operators become one symbol at once (`>=` → ≥), through MathLive's inline shortcuts. A
	  longer one replaces a shorter one it starts with as its last key is typed (`<=` → ≤, then `>` → ⇔).
	- Words become symbols and templates only as whole words: the letters typed since the last other key,
	  when a boundary is typed after them (a space, a bracket, an operator) or after a short pause. So
	  typing on through a word (`pin`, `alphabet`) never converts part of it.
	Every conversion comes from `math/notation-symbols.ts`, and each can be turned off: the settings hold
	the ids (`typed` forms) of those turned off.

	→ GOTCHA: MathLive's own table is replaced, not added to. It converts `in` (the unit keyword in
	  calculations), `oo`, `sin`, `min` and Greek names as soon as they are typed, breaking words
	  (`pin` → p∈), and `~=` to `≅`.
	→ GOTCHA: in MathLive a space in maths moves the caret out of the box it is in ("moveAfterParent").
	  The space that converts a template's word would take the caret out of the template's first box,
	  so it isn't passed on.
	→ NOTE: Backspace right after a conversion undoes it, for these too (`field-widget.ts`).
*/

import type { InlineShortcutDefinition, MathfieldElement } from 'mathlive'
import { combiningOperators, symbolWords } from '../math/notation-symbols'

/** The id of the fraction conversion (`/` takes what is before it as the numerator). */
export const fractionConversion = '/'

/** How long the caret must rest after a whole word before it converts without a boundary, in ms. */
export const wordPause = 600

/**
 * What may be just before `!=` for it to become `≠`, in MathLive's terms: anything but a digit, a letter
 * or a closing bracket, after which `!` is a factorial (`5!=` is 5! followed by `=`).
 */
const notAfterOperand = 'nothing+function+frac+surd+binop+relop+operator+punct+array+openfence+text+space'

/** MathLive's shortcuts that are kept: they type a character that LaTeX would otherwise read as syntax. */
const escapes: Record<string, string> = { '&': '\\&', '%': '\\%', $: '\\$' }

/** A conversion as the settings list it. */
export interface ConversionChoice {
	/** What the settings store while it is off. */
	id: string
	/** What is typed. */
	typed: string
	/** What it becomes. */
	becomes: string
}

/** Every conversion that can be turned off, in the order the settings list them. */
export const conversionChoices: readonly ConversionChoice[] = [
	{ id: fractionConversion, typed: 'a /', becomes: 'a fraction, a on top' },
	...[...combiningOperators, ...symbolWords].map(({ typed, symbol }) => ({ id: typed, typed, becomes: symbol }))
]

/**
 * @description The conversions turned off after turning one on or off.
 * @param off - the ids turned off now
 * @param id - the conversion switched
 * @param on - whether it is now on
 * @returns a new list (the settings' own isn't changed in place)
 */
export function switchConversion(off: readonly string[], id: string, on: boolean): string[] {
	const others = off.filter((other) => other !== id)
	return on ? others : [...others, id]
}

/**
 * @description MathLive's inline shortcuts for a field: the combining operators that are on, and the
 * escapes it needs. Words aren't among them (`convertWord` does those).
 * @param off - the ids of the conversions turned off
 */
export function inlineShortcuts(off: ReadonlySet<string>): Record<string, InlineShortcutDefinition> {
	const shortcuts: Record<string, InlineShortcutDefinition> = { ...escapes }
	for (const { typed, latex } of combiningOperators) {
		if (off.has(typed)) continue
		shortcuts[typed] = typed === '!=' ? { after: notAfterOperand, value: latex } : latex
	}
	return shortcuts
}

/**
 * @description Replaces a word just typed (the letters right before the caret) with its symbol or
 * template, when it is a word that converts. Side effects: the field's value (one undo step of MathLive's
 * own, so Backspace can take it back) and its selection (a template's first box, or after the symbol).
 * @param field - a focused field, its selection collapsed
 * @param word - the letters typed since the last other key
 * @param words - the words that convert, to their LaTeX
 * @returns the LaTeX written, or null when nothing converted (not a word that converts, not in maths,
 *   or the letters before the caret aren't those any more)
 */
function convertWord(field: MathfieldElement, word: string, words: ReadonlyMap<string, string>): string | null {
	const latex = words.get(word)
	if (!latex || field.mode !== 'math' || field.readOnly || !field.selectionIsCollapsed) return null
	const end = field.position
	// Still one letter per atom, right before the caret, as typed.
	if (end < word.length || field.getValue(end - word.length, end, 'latex') !== word) return null
	endUndoStep(field)
	field.selection = { ranges: [[end - word.length, end]], direction: 'forward' }
	field.insert(latex, { insertionMode: 'replaceSelection', selectionMode: 'placeholder', format: 'latex' })
	return latex
}

/** The part of MathLive's own field (not its public API) that `endUndoStep` reaches. */
interface MathfieldInternals {
	_mathfield?: { undoManager?: { stopCoalescing?: () => void } }
}

/**
 * @description Makes the next edit of a field its own undo step. MathLive joins consecutive edits that
 * insert the same kind of atom into one step, so the typed letters and the symbol replacing them (both
 * letters to it) would be one: undoing the conversion would take the letters with it.
 * → GOTCHA: MathLive has no public way to do this. It reaches MathLive 0.111.4's internal
 *   `undoManager.stopCoalescing`; when that is gone, Backspace after a word's conversion deletes the
 *   symbol instead of giving the letters back (`conversions.test.ts` fails, rather than anything breaking).
 */
function endUndoStep(field: MathfieldElement) {
	;(field as unknown as MathfieldInternals)._mathfield?.undoManager?.stopCoalescing?.()
}

/** Whether a key ends a word: a space or any character but a letter or a digit. */
const isBoundary = (key: string) => key.length === 1 && !/[a-zA-Z0-9]/.test(key)

/**
 * @description Sets up how typing converts in a new field (see the file note). Side effects: the field's
 * options and its `/` key binding (when the fraction conversion is off) on every mount, and its listeners
 * for words.
 * @param field - a field just made, not yet mounted
 * @param off - the ids of the conversions turned off, read now
 */
export function configureTyping(field: MathfieldElement, off: ReadonlySet<string>) {
	const shortcuts = inlineShortcuts(off)
	const words = new Map(symbolWords.filter((word) => !off.has(word.typed)).map((word) => [word.typed, word.latex]))

	// These can only be set while the field is mounted, and are MathLive's own again after every mount
	// (CodeMirror redrawing a line takes the field out and puts it back: `mathlive-runtime.ts`).
	field.addEventListener('mount', () => {
		// `x^2` keeps the caret up in the power, as on paper (MathLive's "smart superscript" leaves after a digit).
		field.smartSuperscript = false
		field.inlineShortcuts = shortcuts
		if (!off.has(fractionConversion)) return
		field.keybindings = field.keybindings.map((binding) =>
			/^(\/|\[NumpadDivide\])$/.test(binding.key) ? { ...binding, command: ['insert', '/'] } : binding
		)
	})

	// The letters typed since the last other key: in maths a space leaves no trace, so only the keys
	// tell `x elem` (a word after a space) from `xelem`.
	let word = ''
	let pause: ReturnType<typeof setTimeout> | undefined
	const convert = () => {
		const latex = convertWord(field, word, words)
		word = ''
		return latex
	}
	// Before MathLive's own listener (on its keyboard element, inside the field), so a word converts before
	// the boundary key is typed after it.
	field.addEventListener(
		'keydown',
		(event) => {
			clearTimeout(pause)
			if (event.ctrlKey || event.metaKey || event.altKey) {
				word = ''
				return
			}
			if (/^[a-zA-Z]$/.test(event.key)) {
				word += event.key
				pause = setTimeout(() => {
					if (field.isConnected && field.hasFocus()) convert()
				}, wordPause)
				return
			}
			if (event.key === 'Backspace') {
				word = word.slice(0, -1)
				return
			}
			if (!isBoundary(event.key)) {
				word = ''
				return
			}
			const latex = convert()
			if (latex?.includes('#?') && event.key === ' ') {
				event.preventDefault()
				event.stopPropagation()
			}
		},
		{ capture: true }
	)
}
