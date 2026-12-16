/*
	──────────────────────────────
	   MathLive, set up for Obsidian
	──────────────────────────────
	Loads the MathLive library once and makes maths fields and static maths configured the way every
	place in Oxidian uses them: fonts and stylesheets from the plugin itself (no folder exists next to
	main.js), no sounds, no compute engine, and no undo keys of their own (the host editor's history is
	the only one).

	→ KEY: MathLive is imported dynamically. The build inlines it into main.js (one file), but its
	  code is evaluated only on the first call of `loadMathRuntime`, not when Oxidian starts.
	→ GOTCHA: MathLive registers `<math-field>` on the main window's registry only if no `math-field`
	  is registered yet, and a custom element can never be unregistered. After Oxidian is reloaded
	  (turned off and on, or updated) the registered class is the PREVIOUS load's, and constructing
	  this load's `MathfieldElement` throws "Illegal constructor". So fields are made from the registered
	  class when an earlier Oxidian load of the same MathLive version registered it (`registeredField`),
	  and not at all when another plugin did.
	→ NOTE: what stays after Oxidian is turned off, because a page can't take it back: the `math-field`
	  registration, `globalThis.MathfieldElement`, `window.mathVirtualKeyboard`, MathLive's record
	  `window[Symbol.for('io.cortexjs.mathlive')]` and the stylesheets MathLive adopted into the main
	  document. `dispose` removes what Oxidian added: its `<style>`s and the scratch field.
	→ GOTCHA: a field whose formula is an `align`, `gather` or `multline` environment keeps it through
	  `setValue` (the new value goes into its first cell, and `''` leaves the empty environment). So the
	  scratch field, which `carries` and `fieldValue` reuse, is made again whenever `setValue('')` doesn't
	  empty it.
	→ GOTCHA: MathLive 0.111.4 moves the page's focus into a field only 60 ms after `focus()` (`onFocus`, a
	  timer), and a key pressed meanwhile goes wherever the focus was. In a note, a digit typed straight after
	  `$$` went into the note, before the new formula, and its field closed (the owner, on 0.2.0). So every
	  field's `focus()` puts the focus in at once (`focusAtOnce`); MathLive's timer then finds it there.
*/

import type { MathfieldElement } from 'mathlive'
import { fieldLatex, isRefused, keepsTokens, nameBox, nameBoxMacro, withoutPlaceholders } from './latex-edit'
import { speakNames } from './name-speech'
import { RecentCache } from './recent-cache'

/** MathLive's module, as the plugin uses it. */
export type MathLiveModule = typeof import('mathlive')

/**
 * @description Puts the page's focus in a field MathLive has just been asked to focus, at once: in its
 * keyboard sink, where MathLive itself puts it 60 ms later (`keyboardDelegate.focus`). Nothing when MathLive
 * didn't take the focus (a field off the page, or disabled). (Focusing the sink again while it has the focus
 * does nothing, which MathLive's own delegate relies on too.) MathLive's own timer then finds the focus inside
 * the field and goes on as usual (`onFocus`).
 * → GOTCHA: the sink is MathLive's own element (`.ML__keyboard-sink` in the field's shadow root, 0.111.4);
 *   `maths-editor.test.ts` fails if a new version moves it.
 * @param field - the field, `focus()` just called on it
 */
export function focusAtOnce(field: MathfieldElement) {
	if (!field.hasFocus()) return
	const sink = field.shadowRoot?.querySelector<HTMLElement>('.ML__keyboard-sink')
	sink?.focus({ preventScroll: true })
}

/** The field class registered as `<math-field>`. */
type FieldClass = new () => MathfieldElement

/** Where MathLive records its version on the window it registered with (mathlive.mjs, module end). */
const mathliveGlobal = Symbol.for('io.cortexjs.mathlive')

/** Marks a `<math-field>` class Oxidian set up, so a later load can tell it from another plugin's. */
export const oxidianFieldMark = Symbol.for('project-oxidian.maths-field')

/** The classes of the `<style>`s the runtime puts into a document. */
export const fontStyleClass = 'oxidian-mathlive-fonts'
export const staticStyleClass = 'oxidian-mathlive-static'
export const editorStyleClass = 'oxidian-maths-editor-style'

/** The undo and redo commands, which only the host editor's history may run. */
const historyCommands = new Set(['undo', 'redo'])

/**
 * How many formulas' `carries` answers are kept. Every formula of a note is asked again whenever the
 * selection moves, so this must be above the formulas of any one note (see `RecentCache`).
 */
const carriesCacheSize = 5000

/** What `carries` types at the end of a formula to see what an edit there writes. */
const probeKey = '1'

/** How many boxes (`\placeholder`) a field's value has. */
const countBoxes = (latex: string) => latex.match(/\\placeholder(?![a-zA-Z])/g)?.length ?? 0

/** How one field is made. */
export interface FieldOptions {
	/** Display maths (`$$`): display style; otherwise text style, as maths in a sentence. */
	display: boolean
	/** MathLive's maths keyboard shows when the field is focused (`showsMathsKeyboard`: a phone, a tablet used by touch). */
	phone: boolean
	/** The note can't be edited: the field shows and selects, but takes no input. */
	readOnly?: boolean
}

/** The class of a static drawing MathLive couldn't make (`renderStatic`): the formula's LaTeX, as text. */
export const undrawnClass = 'oxidian-maths-undrawn'

/** The stylesheets the runtime puts into each document that shows maths. */
export interface RuntimeStyles {
	/** The fonts' `@font-face` rules (`virtual:mathlive-css`'s `fontCss`). */
	fontCss: string
	/** MathLive's static renderer's rules (`staticCss`). */
	staticCss: string
	/** The editor's own look (`maths-css.ts`). */
	editorCss: string
}

/** MathLive, loaded and configured. */
export interface MathRuntime {
	/** MathLive's module, for its types and version. */
	readonly mathlive: MathLiveModule
	/** Makes a field for `doc`. Side effect: the first maths in a document adds the stylesheets to it. */
	createField(doc: Document, options: FieldOptions): MathfieldElement
	/**
	 * Draws a formula as static markup (MathLive's own, so a field shows it the same way). One MathLive can't
	 * draw comes back as its LaTeX, as text, with the class `undrawnClass`. Side effect: as `createField`,
	 * the stylesheets.
	 */
	renderStatic(doc: Document, latex: string, display: boolean): HTMLElement
	/** The stylesheets static maths needs, the fonts as `data:` URLs: for drawing it outside a page (an image). */
	readonly staticStyles: string
	/** Whether a field may take over the formula: nothing in it would be lost on the field's first edit. */
	carries(latex: string): boolean
	/**
	 * Whether fields work in a document: only in the window MathLive was loaded in. A field is styled with
	 * stylesheets MathLive constructs once, in that window, and a browser won't let another document's
	 * elements adopt them (a pop-out window: open question 5). Static maths works everywhere.
	 */
	editsIn(doc: Document): boolean
	/** The value (MathLive's `latex` format) a new field holds after `setValue(latex)`, to check one that had another value. */
	fieldValue(latex: string): string
	/**
	 * Adds a step to the making of every field from now on (`createField`), after the runtime's own: how
	 * typing converts, the phone keyboard, copy and paste. Fields made before aren't changed.
	 * @returns what removes the step again
	 */
	configureField(configure: (field: MathfieldElement) => void): () => void
	/** Removes what the runtime added to documents (its `<style>`s, the scratch field). */
	dispose(): void
}

/**
 * @description The `<math-field>` class to construct fields with: this load's own, or one an earlier
 * Oxidian load of the same MathLive version registered (see the file note).
 * @param mathlive - this load's module
 * @param win - the window whose registry and MathLive record to read
 * @returns the class, or null when another plugin or another MathLive version owns `<math-field>` (fields
 *   can't be made until Obsidian restarts without it)
 */
export function registeredField(mathlive: MathLiveModule, win: Window & typeof globalThis): FieldClass | null {
	const registered = win.customElements?.get('math-field') as (FieldClass & { [oxidianFieldMark]?: boolean }) | undefined
	if (!registered) return null
	if (registered === (mathlive.MathfieldElement as unknown as FieldClass)) return registered
	const record = (win as unknown as Record<symbol, { version?: string } | undefined>)[mathliveGlobal]
	return registered[oxidianFieldMark] && record?.version === mathlive.version.mathlive ? registered : null
}

/**
 * @description Puts a stylesheet into a document, once.
 * @param doc - the document of the window showing maths
 * @param className - the `<style>`'s class, which marks it as already there
 * @param css - the rules
 * @returns the `<style>` when it was added now, else null
 */
export function ensureStyle(doc: Document, className: string, css: string): HTMLStyleElement | null {
	if (doc.head.querySelector(`style.${className}`)) return null
	const style = doc.createElement('style')
	style.className = className
	style.textContent = css
	doc.head.appendChild(style)
	return style
}

/**
 * @description Loads MathLive and sets its global options: no font folder (the fonts come with `styles`),
 * no sounds, no compute engine (Oxidian calculates through its own engine), and no undo or redo on the
 * phone keyboard's toolbar.
 * @param importMathLive - how to import MathLive (the browser build; tests pass its file)
 * @param styles - the stylesheets for each document
 * @returns the runtime
 * @throws Error when `<math-field>` belongs to another plugin or MathLive version (see `registeredField`)
 */
export async function loadMathRuntime(importMathLive: () => Promise<MathLiveModule>, styles: RuntimeStyles): Promise<MathRuntime> {
	const mathlive = await importMathLive()
	// The document MathLive was loaded in, whose window holds its constructed stylesheets (`editsIn`).
	const home = document
	const { MathfieldElement: Field } = mathlive
	Field.fontsDirectory = null
	Field.soundsDirectory = null
	Field.plonkSound = null
	Field.keypressSound = null
	Field.computeEngine = null
	// MathLive's `playSound` makes an AudioContext before it checks that sounds are off (mathlive.mjs,
	// `playSound`), on every "plonk" (an arrow key with nowhere to go). Nothing plays, so nothing is made.
	Field.playSound = async () => {}
	;(Field as unknown as Record<symbol, boolean>)[oxidianFieldMark] = true
	// The keyboard's toolbar has undo and redo buttons that would run the field's own history.
	if (window.mathVirtualKeyboard) window.mathVirtualKeyboard.editToolbar = 'none'

	const fieldClass = registeredField(mathlive, window)
	if (!fieldClass) {
		throw new Error(
			`<math-field> is registered by another plugin or MathLive version than ${mathlive.version.mathlive}; maths fields need Obsidian to restart without it.`
		)
	}

	const added: HTMLStyleElement[] = []
	const ensureStyles = (doc: Document) => {
		for (const [className, css] of [
			[fontStyleClass, styles.fontCss],
			[staticStyleClass, styles.staticCss],
			[editorStyleClass, styles.editorCss]
		] as const) {
			const style = ensureStyle(doc, className, css)
			if (style) added.push(style)
		}
	}

	let scratch: MathfieldElement | null = null
	/**
	 * Runs `use` on an empty hidden field (made on first use, and reused), then empties it for the next
	 * use, or drops it when MathLive won't empty it (see the file note).
	 */
	const inScratch = <T>(use: (field: MathfieldElement) => T): T => {
		if (!scratch) {
			scratch = new fieldClass()
			scratch.style.display = 'none'
			document.body.appendChild(scratch)
			// Mounted at once (`connectedCallback`), so its macros can be read and set now.
			scratch.macros = { ...scratch.macros, [nameBox]: nameBoxMacro }
		}
		const result = use(scratch)
		scratch.setValue('', { silenceNotifications: true, mode: 'math' })
		if (scratch.getValue('latex') !== '') {
			scratch.remove()
			scratch = null
		}
		return result
	}

	let macros: MathfieldElement['macros'] | null = null
	/**
	 * Every field's macros: MathLive's own and a name's box (`latex-edit.ts`, `nameBox`). Read once from the
	 * scratch field, as a field's macros can only be read while it is mounted, and setting them replaces
	 * MathLive's own.
	 */
	const fieldMacros = () => (macros ??= inScratch((field) => field.macros))

	const carriesCache = new RecentCache<string, boolean>(carriesCacheSize)
	/**
	 * Whether every token of `latex` survives edits, in its place (see `latex-edit.ts`, `keepsTokens`), measured two ways:
	 * - An edit writes what it touches from MathLive's model, no longer as typed. MathLive's
	 *   `latex-without-placeholders` writes the whole model so, keeping styles and macros as they are (not
	 *   `latex-unstyled`, which drops `\boxed`, nor `latex-expanded`, which writes `\iff` out). It is given
	 *   the note's own empty groups, not boxes: that format drops a group a box was alone in.
	 * - An edit at the top level also loses some styles the model keeps further in (`\tiny{x}` → `{x}`),
	 *   so one such edit is made too: a key typed at the end. (The key may land inside the formula, in an
	 *   environment or a box, so it is no token to find in its place: only the formula's own are.)
	 * - In their order: a command moved is lost from where it was (`\tiny{x}+1` → `{x}\tiny+12`).
	 */
	const survivesEdits = (latex: string) => {
		const shown = fieldLatex(latex)
		if (!shown) return true
		const modelled = inScratch((field) => {
			field.setValue(latex, { silenceNotifications: true, mode: 'math' })
			return field.getValue('latex-without-placeholders')
		})
		const edited = inScratch((field) => {
			field.setValue(shown, { silenceNotifications: true, mode: 'math' })
			const boxes = countBoxes(field.getValue('latex'))
			field.position = field.lastOffset
			field.insert(probeKey, { silenceNotifications: true })
			const value = field.getValue('latex')
			// A key typed where a box is fills it, as typing there does: that box isn't lost.
			return withoutPlaceholders(value) + '{}'.repeat(Math.max(0, boxes - countBoxes(value)))
		})
		return keepsTokens(latex, modelled) && keepsTokens(withoutPlaceholders(shown), edited)
	}

	/** Formulas whose static drawing failed, reported once each. */
	const failedDrawings = new Set<string>()

	/** The steps added with `configureField`, in the order they were added. */
	const configurators = new Set<(field: MathfieldElement) => void>()

	return {
		mathlive,
		createField(doc, options) {
			ensureStyles(doc)
			const field = new fieldClass()
			field.defaultMode = options.display ? 'math' : 'inline-math'
			field.mathVirtualKeyboardPolicy = options.phone ? 'auto' : 'manual'
			field.readOnly = !!options.readOnly
			// Before the value: the field reads its first value with them, so a name is a box from the start,
			// and a caret placed before the mount event (`openField`) counts the box as the box.
			field.macros = { ...fieldMacros() }
			// Key bindings can only be read and set while mounted, and a field taken out of the page and put
			// back (CodeMirror redrawing a line) is mounted afresh with MathLive's defaults (mathlive.mjs,
			// `connectedCallback`, `disconnectedCallback`), so they're set on every mount. So are the macros:
			// put back, the field read its value without them (a name's box an unknown command), and setting
			// them makes MathLive read it again, the selection kept (`setOptions`, `reparse`).
			field.addEventListener('mount', () => {
				field.keybindings = field.keybindings.filter((binding) => !historyCommands.has(String(binding.command)))
				field.macros = { ...fieldMacros() }
			})
			// A screen reader hears a name's box as its name (`name-speech.ts`).
			speakNames(field)
			// Focused at once, not 60 ms later (see the file note).
			// (MathLive types it without options, but takes them: `preventScroll`.)
			const focus = field.focus.bind(field) as (focusOptions?: FocusOptions) => void
			field.focus = (focusOptions?: FocusOptions) => {
				focus(focusOptions)
				focusAtOnce(field)
			}
			for (const configure of configurators) configure(field)
			return field
		},
		staticStyles: `${styles.fontCss}\n${styles.staticCss}`,
		renderStatic(doc, latex, display) {
			ensureStyles(doc)
			const span = doc.createElement('span')
			try {
				// MathLive 0.111.4 draws `inline-math` in display style all the same (`convertLatexToMarkup`
				// renders its root in the default context's display style, whatever the mode), so inline maths
				// asks for text style itself: limits beside `\sum`, a fraction the height of a line.
				const shown = fieldLatex(latex)
				// The fields' macros: a name's box drawn as the field draws it.
				span.innerHTML = mathlive.convertLatexToMarkup(display ? shown : `\\textstyle ${shown}`, {
					defaultMode: display ? 'math' : 'inline-math',
					macros: fieldMacros()
				})
			} catch (error) {
				// One formula MathLive can't draw shows its LaTeX; the rest of the note is still drawn.
				span.textContent = latex
				span.className = undrawnClass
				if (!failedDrawings.has(latex)) {
					failedDrawings.add(latex)
					console.error('Oxidian: MathLive could not draw a formula; it shows as LaTeX.', latex, error)
				}
			}
			return span
		},
		carries(latex) {
			if (isRefused(latex)) return false
			let known = carriesCache.get(latex)
			if (known === undefined) {
				known = survivesEdits(latex)
				carriesCache.set(latex, known)
			}
			return known
		},
		editsIn: (doc) => doc === home,
		configureField(configure) {
			configurators.add(configure)
			return () => configurators.delete(configure)
		},
		fieldValue(latex) {
			return inScratch((field) => {
				field.setValue(latex, { silenceNotifications: true, mode: 'math' })
				return field.getValue('latex')
			})
		},
		dispose() {
			for (const style of added.splice(0)) style.remove()
			scratch?.remove()
			scratch = null
		}
	}
}
