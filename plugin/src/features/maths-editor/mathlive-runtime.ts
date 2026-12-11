/*
	──────────────────────────────
	   MathLive, set up for Obsidian
	──────────────────────────────
	Loads the MathLive library once and makes maths fields configured the way every place in
	Oxidian uses them: fonts from the plugin itself (no fonts folder exists next to main.js), no
	sounds, no compute engine, and no undo of their own (the host editor's history is the only one).

	→ KEY: MathLive is imported dynamically. The build inlines it into main.js (one file), but its
	  code is evaluated only on the first call of `loadMathRuntime`, not when Oxidian starts.
	→ GOTCHA: MathLive registers `<math-field>` on the main window's registry only if no `math-field`
	  is registered yet, and a custom element can never be unregistered. After Oxidian is reloaded
	  (turned off and on, or updated) the registered class is the PREVIOUS load's, and constructing
	  this load's `MathfieldElement` throws "Illegal constructor". So fields are made from whatever
	  class the registry holds, as long as it is a MathLive of the same version (`registeredField`).
*/

import type { MathfieldElement } from 'mathlive'

/** MathLive's module, as the plugin uses it. */
export type MathLiveModule = typeof import('mathlive')

/** The field class registered as `<math-field>`. */
type FieldClass = new () => MathfieldElement

/** Where MathLive records its version on the window it registered with (mathlive.mjs, module end). */
const mathliveGlobal = Symbol.for('io.cortexjs.mathlive')

/** The class of the `<style>` holding the fonts, one per document. */
export const fontStyleClass = 'oxidian-mathlive-fonts'

/** The undo and redo commands, which only the host editor's history may run. */
const historyCommands = new Set(['undo', 'redo'])

/** How one field is made. */
export interface FieldOptions {
	/** Display maths (`$$`): display style; otherwise text style, as maths in a sentence. */
	display: boolean
	/** On a phone: MathLive's maths keyboard shows when the field is focused. */
	phone: boolean
}

/** MathLive, loaded and configured. */
export interface MathRuntime {
	/** MathLive's module, for its static renderer (`convertLatexToMarkup`) and types. */
	readonly mathlive: MathLiveModule
	/**
	 * Makes a field for `doc`, with its fonts there. Side effect: the first field in a document adds
	 * the fonts' `<style>` to it.
	 */
	createField(doc: Document, options: FieldOptions): MathfieldElement
}

/**
 * @description The `<math-field>` class to construct fields with: this load's own, or one an earlier
 * load of the same MathLive version registered (see the file note).
 * @param mathlive - this load's module
 * @param win - the window whose registry and MathLive record to read
 * @returns the class, or null when another MathLive version owns `<math-field>` (fields can't be made
 *   until Obsidian restarts)
 */
export function registeredField(mathlive: MathLiveModule, win: Window & typeof globalThis): FieldClass | null {
	const registered = win.customElements?.get('math-field') as FieldClass | undefined
	if (!registered) return null
	if (registered === (mathlive.MathfieldElement as unknown as FieldClass)) return registered
	const record = (win as unknown as Record<symbol, { version?: string } | undefined>)[mathliveGlobal]
	return record?.version === mathlive.version.mathlive ? registered : null
}

/**
 * @description Puts the fonts' `@font-face` rules into a document, once.
 * @param doc - the document of the window showing maths
 * @param fontCss - the rules (`virtual:mathlive-fonts`)
 * @returns whether they were added now (false when the document had them)
 */
export function ensureFonts(doc: Document, fontCss: string): boolean {
	if (doc.head.querySelector(`style.${fontStyleClass}`)) return false
	const style = doc.createElement('style')
	style.className = fontStyleClass
	style.textContent = fontCss
	doc.head.appendChild(style)
	return true
}

/**
 * @description Loads MathLive and sets its global options: no font folder (the fonts come from `fontCss`),
 * no sounds, no compute engine (Oxidian calculates through its own engine).
 * @param importMathLive - how to import MathLive (the browser build; tests pass its file)
 * @param fontCss - the fonts' `@font-face` rules
 * @returns the runtime
 * @throws Error when `<math-field>` belongs to another MathLive version (see `registeredField`)
 */
export async function loadMathRuntime(importMathLive: () => Promise<MathLiveModule>, fontCss: string): Promise<MathRuntime> {
	const mathlive = await importMathLive()
	const { MathfieldElement: Field } = mathlive
	Field.fontsDirectory = null
	Field.soundsDirectory = null
	Field.plonkSound = null
	Field.keypressSound = null
	Field.computeEngine = null
	// MathLive's `playSound` makes an AudioContext before it checks that sounds are off (mathlive.mjs,
	// `playSound`), on every "plonk" (an arrow key with nowhere to go). Nothing plays, so nothing is made.
	Field.playSound = async () => {}

	const fieldClass = registeredField(mathlive, window)
	if (!fieldClass) {
		throw new Error(
			`<math-field> is registered by another copy of MathLive than ${mathlive.version.mathlive}; maths fields need Obsidian to restart.`
		)
	}
	return {
		mathlive,
		createField(doc, options) {
			ensureFonts(doc, fontCss)
			const field = new fieldClass()
			field.defaultMode = options.display ? 'math' : 'inline-math'
			field.mathVirtualKeyboardPolicy = options.phone ? 'auto' : 'manual'
			// Key bindings can only be read and set while mounted, and a field taken out of the page and put
			// back (CodeMirror redrawing a line) is mounted afresh with MathLive's defaults (mathlive.mjs,
			// `connectedCallback`, `disconnectedCallback`), so they're set on every mount.
			field.addEventListener('mount', () => {
				field.keybindings = field.keybindings.filter((binding) => !historyCommands.has(String(binding.command)))
			})
			return field
		}
	}
}
