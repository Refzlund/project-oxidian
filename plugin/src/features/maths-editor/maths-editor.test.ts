import { beforeAll, describe, expect, test } from 'bun:test'
import { importMathLive, settle, useTestDom, window } from './test-dom'

/*
	The maths editor prototype in a real CodeMirror editor on happy-dom, with MathLive's real browser
	build. The parser is a stand-in for Obsidian's: it marks formulas with the same token classes
	Obsidian's HyperMD layer gives them (`formatting-math-begin` … `formatting-math-end`, `math-block`
	for `$$`, `hmd-codeblock` in code blocks), which is all the editor reads.
*/

useTestDom()
const { Decoration, EditorView, runScopeHandlers, ViewPlugin, WidgetType } = await import('@codemirror/view')
const { EditorSelection, EditorState, Prec } = await import('@codemirror/state')
type Extension = import('@codemirror/state').Extension
const { StreamLanguage } = await import('@codemirror/language')
const { history, undo, redo } = await import('@codemirror/commands')
const { Tag } = await import('@lezer/highlight')
const { mathsEditorExtension } = await import('./live-preview')
const { fieldIn, mathsClass } = await import('./field-widget')
const { formulasOf } = await import('./formula-state')
const { loadMathRuntime, registeredField, fontStyleClass } = await import('./mathlive-runtime')

type View = InstanceType<typeof EditorView>
type Field = NonNullable<ReturnType<typeof fieldIn>>

interface MathsState {
	/** The delimiter of the formula being read, or null outside maths. */
	math: '$' | '$$' | null
	code: boolean
}

const classNames = ['formatting', 'formatting-math', 'formatting-math-begin', 'formatting-math-end', 'math', 'math-block', 'hmd-codeblock']
const classes = (...list: string[]) => list.sort().join(' ')

/** Obsidian's maths tokens, simplified: `$…$` closes on its line, `$$…$$` may span lines, fences are code. */
const obsidianMaths = StreamLanguage.define<MathsState>({
	startState: () => ({ math: null, code: false }),
	copyState: (s) => ({ ...s }),
	tokenTable: Object.fromEntries(classNames.map((c) => [c, Tag.define()])),
	token(stream, state) {
		if (stream.sol() && stream.match('```')) {
			state.code = !state.code
			stream.skipToEnd()
			return 'hmd-codeblock'
		}
		if (state.code) {
			stream.skipToEnd()
			return 'hmd-codeblock'
		}
		if (state.math) {
			if (stream.match(state.math)) {
				state.math = null
				return classes('formatting', 'formatting-math', 'formatting-math-end', 'math')
			}
			// An escaped `\$` doesn't close maths.
			while (!stream.eol() && !stream.match(state.math, false)) if (stream.next() === '\\') stream.next()
			return 'math'
		}
		if (stream.match('\\$')) return null
		if (stream.match('$$')) {
			state.math = '$$'
			return classes('formatting', 'formatting-math', 'formatting-math-begin', 'math', 'math-block')
		}
		if (stream.peek() === '$' && /^\$[^\s$][^$]*\$/.test(stream.string.slice(stream.pos))) {
			stream.next()
			state.math = '$'
			return classes('formatting', 'formatting-math', 'formatting-math-begin', 'math')
		}
		stream.next()
		return null
	}
})

let runtime: Awaited<ReturnType<typeof loadMathRuntime>>

beforeAll(async () => {
	useTestDom()
	runtime = await loadMathRuntime(importMathLive, '@font-face{font-family:KaTeX_Main;src:url(data:font/woff2;base64,AA==)}')
})

/** An editor in Live Preview holding `marked`, the cursor at `|` (at the end without one), after `before` extensions. */
function editor(marked: string, before: Extension[] = []): View {
	useTestDom()
	const at = marked.indexOf('|')
	const doc = marked.replace('|', '')
	const state = EditorState.create({
		doc,
		selection: EditorSelection.cursor(at === -1 ? doc.length : at),
		extensions: [
			...before,
			EditorState.allowMultipleSelections.of(true),
			history(),
			obsidianMaths,
			mathsEditorExtension({ runtime, phone: false, mac: false, isLivePreview: () => true })
		]
	})
	return new EditorView({ state, parent: window.document.body as unknown as HTMLElement })
}

/** A stand-in for Obsidian's MathJax widget: another extension replacing every formula, registered first. */
class MathJaxStandIn extends WidgetType {
	toDOM() {
		const span = window.document.createElement('span') as unknown as HTMLElement
		span.className = 'math'
		return span
	}
}
const obsidianLivePreview = (precedence: (e: Extension) => Extension) =>
	precedence(
		ViewPlugin.define(
			(view) => ({
				decorations: Decoration.set(formulasOf(view.state).map((f) => Decoration.replace({ widget: new MathJaxStandIn() }).range(f.from, f.to)))
			}),
			{ decorations: (plugin) => plugin.decorations }
		)
	)

/** The test document's body, typed as the DOM's. */
const body = () => window.document.body as unknown as HTMLElement

/** The fields drawn in an editor, in order. */
const fieldsOf = (view: View): Field[] =>
	[...view.contentDOM.querySelectorAll(`.${mathsClass}`)].map((host) => fieldIn(host)!).filter(Boolean)

/** MathLive's keyboard sink: where a real keystroke in the field lands. */
const sinkOf = (field: Field) => field.shadowRoot!.querySelector('.ML__keyboard-sink') as unknown as HTMLElement

/**
 * Types into a focused field as a browser would: `keydown` on its keyboard sink, then, unless that was
 * handled (a conversion, a fraction), `keypress` and `input` with the character.
 */
async function typeInField(field: Field, text: string) {
	const sink = sinkOf(field)
	for (const key of text) {
		const down = new window.KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true })
		sink.dispatchEvent(down as unknown as Event)
		if (down.defaultPrevented) continue
		sink.dispatchEvent(new window.KeyboardEvent('keypress', { key, bubbles: true, composed: true, cancelable: true }) as unknown as Event)
		sink.textContent = key
		sink.dispatchEvent(new window.InputEvent('input', { data: key, inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
	}
	await settle()
}

/** A key on a focused field's sink (arrows, Backspace, shortcuts). */
async function keyInField(field: Field, key: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}) {
	const event = new window.KeyboardEvent('keydown', { key, code: key, bubbles: true, composed: true, cancelable: true, ...modifiers })
	sinkOf(field).dispatchEvent(event as unknown as Event)
	await settle()
}

/** A key through the note editor's keymap; whether a binding took it. */
const keyInNote = (view: View, key: string) =>
	runScopeHandlers(view, new window.KeyboardEvent('keydown', { key }) as unknown as KeyboardEvent, 'editor')

/** The note's text with `|` at the cursor. */
const shown = (view: View) => {
	const text = view.state.doc.toString()
	const at = view.state.selection.main.head
	return `${text.slice(0, at)}|${text.slice(at)}`
}

describe('MathLive in this runtime', () => {
	test('a field mounts; a placeholder is drawn as a box, but an empty group as nothing', async () => {
		const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
		body().appendChild(field)
		field.setValue('\\frac{\\placeholder{}}{x}')
		expect(field.getValue('latex')).toBe('\\frac{\\placeholder{}}{x}')
		expect(field.getValue('latex-without-placeholders')).toBe('\\frac{}{x}')
		// MathLive draws in the next animation frame; a placeholder is the glyph ▢.
		const box = '▢'
		await settle()
		expect(field.shadowRoot!.querySelector('.ML__content')!.textContent).toContain(box)
		// Read back as the note holds it, the empty numerator is NOT a box: hence `withPlaceholders`.
		for (const empty of ['\\frac{}{x}', '\\sqrt{}', 'x^{}', '\\begin{pmatrix} & \\\\ & \\end{pmatrix}']) {
			field.setValue(empty)
			await settle()
			expect(field.shadowRoot!.querySelector('.ML__content')!.textContent).not.toContain(box)
		}
		field.remove()
	})

	test('the fonts come from the plugin: one style per document, MathLive told to load none', async () => {
		const doc = window.document as unknown as Document
		runtime.createField(doc, { display: false, phone: false })
		runtime.createField(doc, { display: false, phone: false })
		expect(doc.head.querySelectorAll(`style.${fontStyleClass}`).length).toBe(1)
		expect(runtime.mathlive.MathfieldElement.fontsDirectory).toBeNull()
		expect(runtime.mathlive.MathfieldElement.soundsDirectory).toBeNull()
	})

	test('the field has no undo keys of its own, also after being taken out and put back (CodeMirror redraws)', async () => {
		const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
		const commands = () => field.keybindings.map((binding) => String(binding.command))
		// Key bindings can't even be read before the field is mounted.
		expect(() => field.keybindings).toThrow('Mathfield not mounted')
		body().appendChild(field)
		await settle()
		expect(commands()).not.toContain('undo')
		expect(commands()).not.toContain('redo')
		field.remove()
		body().appendChild(field)
		await settle()
		expect(commands()).not.toContain('undo')
		// A field made without Oxidian's setup has them (the library's defaults).
		const plain = new runtime.mathlive.MathfieldElement()
		body().appendChild(plain)
		expect(plain.keybindings.map((binding) => String(binding.command))).toContain('undo')
		field.remove()
		plain.remove()
	})

	test('a reload finds the previous load’s <math-field> and still makes fields with it', async () => {
		// A second copy of MathLive (as after turning Oxidian off and on) can't register `math-field` again.
		const { mathlive } = runtime
		const registered = window.customElements.get('math-field')
		expect(registered).toBe(mathlive.MathfieldElement as never)
		const reloaded = { ...mathlive, MathfieldElement: class extends (mathlive.MathfieldElement as never as typeof HTMLElement) {} } as never
		expect(registeredField(reloaded, window as never)).toBe(registered as never)
		// Another version owns it: no fields until Obsidian restarts.
		const other = { ...mathlive, MathfieldElement: class {}, version: { mathlive: '0.0.1' } } as never
		expect(registeredField(other, window as never)).toBeNull()
	})

	test('MathLive’s own “Backspace after a shortcut undoes it” doesn’t fire: Backspace deletes the symbol', async () => {
		const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
		body().appendChild(field)
		await settle()
		field.focus()
		await typeInField(field, 'x>=')
		expect(field.getValue('latex')).toBe('x\\ge')
		await keyInField(field, 'Backspace')
		expect(field.getValue('latex')).toBe('x')
		field.remove()
	})

	test('the `latex` format keeps hand-written LaTeX as written; `latex-without-placeholders` re-spells it', async () => {
		const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
		body().appendChild(field)
		await settle()
		const read = (latex: string) => {
			field.setValue(latex)
			return [field.getValue('latex'), field.getValue('latex-without-placeholders')]
		}
		expect(read('x^2 + \\frac12')).toEqual(['x^2 + \\frac12', 'x^2+\\frac12'])
		expect(read('\\int_0^1 x\\,dx')).toEqual(['\\int_0^1 x\\,dx', '\\int_0^1x\\,dx'])
		expect(read('\\mathit{budget}\\cdot 2')).toEqual(['\\mathit{budget}\\cdot 2', '\\mathit{budget}\\cdot2'])
		// LaTeX grouping, units, word-named variables and an escaped reference all survive.
		expect(read('\\frac{{a}}{b}')[0]).toBe('\\frac{{a}}{b}')
		expect(read('5\\,\\mathrm{kg}')[0]).toBe('5\\,\\mathrm{kg}')
		expect(read('\\{\\{Budget\\$total\\}\\}')[0]).toBe('\\{\\{Budget\\$total\\}\\}')
		// A group a placeholder was alone in is dropped by MathLive's own format, kept by `withoutPlaceholders`.
		expect(read('{\\placeholder{}}^{14}C')).toEqual(['{\\placeholder{}}^{14}C', '^{14}C'])
		field.remove()
	})

	test('MathLive’s default conversions differ from the ones Maths editor in notes lists (part 2 replaces the table)', async () => {
		const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
		body().appendChild(field)
		await settle()
		const shortcuts = field.inlineShortcuts as Record<string, unknown>
		expect(shortcuts['>=']).toBe('\\ge')
		expect(shortcuts['~=']).toBe('\\cong')
		expect(shortcuts.int).toBe('\\int_{#?}^{#?}')
		expect(shortcuts.inf).toBeUndefined()
		expect(shortcuts.elem).toBeUndefined()
		// `in` converts by default, but is the unit keyword in calculations.
		expect(shortcuts.in).toEqual({ after: 'nothing+letter+closefence', value: '\\in' })
		expect(field.inlineShortcutTimeout).toBe(0)
		field.remove()
	})
})

describe('one formula in Live Preview', () => {
	test('each formula Obsidian’s parser finds becomes a field holding its LaTeX; code and escaped $ stay text', () => {
		const view = editor('Area $\\pi r^2$, cost \\$5 and $x$.\n```\n$no$\n```\n|')
		expect(formulasOf(view.state).length).toBe(2)
		expect(fieldsOf(view).map((field) => field.getValue('latex'))).toEqual(['\\pi r^2', 'x'])
		view.destroy()
	})

	test('another extension replacing the same formula first (as Obsidian’s MathJax does) isn’t drawn; the field is', () => {
		for (const precedence of [(e: Extension) => e, Prec.high]) {
			const view = editor('Area $\\pi r^2$ now', [obsidianLivePreview(precedence)])
			expect(fieldsOf(view).length).toBe(1)
			expect(view.contentDOM.querySelector('.math')).toBeNull()
			view.destroy()
		}
		// Only an equal `Prec.highest` registered first would win: Obsidian's precedence is the open question.
		const view = editor('Area $\\pi r^2$ now', [obsidianLivePreview(Prec.highest)])
		expect(fieldsOf(view).length).toBe(0)
		view.destroy()
	})

	test('→ before a formula enters its field at the start; → at its end leaves it, with the cursor after it', async () => {
		const view = editor('Area |$\\pi r^2$ now')
		expect(keyInNote(view, 'ArrowRight')).toBe(true)
		const [field] = fieldsOf(view)
		expect(field.hasFocus()).toBe(true)
		expect(field.position).toBe(0)
		field.position = field.lastOffset
		await keyInField(field, 'ArrowRight')
		expect(shown(view)).toBe('Area $\\pi r^2$| now')
		// (MathLive's own `hasFocus()` reads happy-dom's stale shadow-root focus, so the document is asked.)
		expect(window.document.activeElement as unknown).toBe(view.contentDOM)
		view.destroy()
	})

	test('← after a formula enters it at the end; ← at its start leaves before it', async () => {
		const view = editor('Area $x$| now')
		expect(keyInNote(view, 'ArrowLeft')).toBe(true)
		const [field] = fieldsOf(view)
		expect(field.position).toBe(field.lastOffset)
		field.position = 0
		await keyInField(field, 'ArrowLeft')
		expect(shown(view)).toBe('Area |$x$ now')
		view.destroy()
	})

	test('typing in the field is a change to the note, and the same field stays (focus and caret kept)', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('Area $x+1$ now')
		expect(fieldsOf(view)[0]).toBe(field)
		expect(field.isConnected).toBe(true)
		expect(field.position).toBe(field.lastOffset)
		view.destroy()
	})

	test('an unfilled box never reaches the note: `a/` writes \\frac{a}{}', async () => {
		const view = editor('$x$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+a/')
		expect(field.getValue('latex')).toBe('x+\\frac{a}{\\placeholder{}}')
		expect(view.state.doc.toString()).toBe('$x+\\frac{a}{}$')
		expect(view.state.doc.toString()).not.toContain('placeholder')
		view.destroy()
	})

	test('an empty box saved in the note comes back as a box, and filling it writes only what was typed', async () => {
		const view = editor('$\\frac{}{x}$|')
		const [field] = fieldsOf(view)
		expect(field.getValue('latex')).toBe('\\frac{\\placeholder{}}{x}')
		field.focus()
		field.position = 1
		await typeInField(field, '2')
		expect(view.state.doc.toString()).toBe('$\\frac{2}{x}$')
		view.destroy()
	})

	test('the first edit of a hand-written formula drops the spaces between its symbols; its structure stays as written', async () => {
		const view = editor('$x^2 + \\frac{{a}}{b} \\cdot \\{\\{Budget\\$total\\}\\}$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('$x^2+\\frac{{a}}{b}\\cdot\\{\\{Budget\\$total\\}\\}+1$')
		view.destroy()
	})

	test('one undo history: a run of typing in the field is one undo step of the note, and Ctrl+Z in the field runs it', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+12')
		expect(view.state.doc.toString()).toBe('Area $x+12$ now')
		await keyInField(field, 'z', { ctrlKey: true })
		expect(view.state.doc.toString()).toBe('Area $x$ now')
		// The note's undo gave the field the note's value, in the same element.
		expect(fieldsOf(view)[0]).toBe(field)
		expect(field.getValue('latex')).toBe('x')
		await keyInField(field, 'y', { ctrlKey: true })
		expect(view.state.doc.toString()).toBe('Area $x+12$ now')
		expect(field.getValue('latex')).toBe('x+12')
		view.destroy()
	})

	test('Backspace right after a conversion undoes it, so `>=` can still be written as two characters', async () => {
		const view = editor('$x$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '>=')
		expect(view.state.doc.toString()).toBe('$x\\ge$')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('$x>=$')
		// Only right after it: a second Backspace deletes as usual.
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('$x>$')
		view.destroy()
	})

	test('undo from the note side (its own Ctrl+Z) reaches an open field too', async () => {
		const view = editor('$a$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, 'b')
		expect(view.state.doc.toString()).toBe('$ab$')
		undo(view)
		expect(field.getValue('latex')).toBe('a')
		redo(view)
		expect(field.getValue('latex')).toBe('ab')
		view.destroy()
	})

	test('Backspace after a formula enters it rather than deleting it whole; in an empty field it removes the formula', async () => {
		const view = editor('Say $x$| now')
		expect(keyInNote(view, 'Backspace')).toBe(true)
		expect(view.state.doc.toString()).toBe('Say $x$ now')
		const [field] = fieldsOf(view)
		await keyInField(field, 'Backspace')
		// Emptied, the inline formula holds `{}` (an empty `$$` would open display maths).
		expect(view.state.doc.toString()).toBe('Say ${}$ now')
		expect(field.getValue('latex')).toBe('')
		await keyInField(field, 'Backspace')
		expect(shown(view)).toBe('Say | now')
		view.destroy()
	})

	test('a display formula on its own lines is a block field; its line breaks stay when it is edited', async () => {
		const view = editor('Before\n$$\nE = mc^2\n$$\n|After')
		const [field] = fieldsOf(view)
		expect(field.parentElement!.tagName).toBe('DIV')
		expect(field.defaultMode).toBe('math')
		field.focus()
		field.position = field.lastOffset
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('Before\n$$\nE=mc^2+1\n$$\nAfter')
		view.destroy()
	})

	test('several cursors never enter a field: the formula is one unit for them', () => {
		const view = editor('$x$ and $y$')
		view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(8)]) })
		expect(keyInNote(view, 'ArrowRight')).toBe(false)
		view.destroy()
	})

	test('a selection covering a formula marks it selected; one ending inside it (search) shows its text', () => {
		const view = editor('Area $\\pi r^2$ now')
		view.dispatch({ selection: EditorSelection.range(0, 18) })
		expect(view.contentDOM.querySelector(`.${mathsClass}.is-selected`)).not.toBeNull()
		view.dispatch({ selection: EditorSelection.range(6, 9) })
		expect(fieldsOf(view).length).toBe(0)
		expect(view.contentDOM.textContent).toContain('\\pi r^2')
		view.destroy()
	})
})
