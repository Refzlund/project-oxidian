import { beforeAll, describe, expect, test } from 'bun:test'
import { importMathLive, settle, useTestDom, window } from './test-dom'

/*
	The maths editor prototype in a real CodeMirror editor on happy-dom, with MathLive's real browser
	build. The parser is a stand-in for Obsidian's: it marks formulas with the same token classes
	Obsidian's HyperMD layer gives them (`formatting-math-begin` … `formatting-math-end`, `math-block`
	for `$$`, `hmd-codeblock` in code blocks, `inline-code` in backticks), which is all the editor reads.
*/

useTestDom()
const { Decoration, EditorView, keymap, runScopeHandlers, ViewPlugin, WidgetType } = await import('@codemirror/view')
const { Compartment, EditorSelection, EditorState, Prec, StateField } = await import('@codemirror/state')
type Extension = import('@codemirror/state').Extension
const { StreamLanguage } = await import('@codemirror/language')
const { history, historyKeymap, undo, redo } = await import('@codemirror/commands')
const { Tag } = await import('@lezer/highlight')
const { mathsEditorExtension } = await import('./live-preview')
const { commitField, fieldIn, mathsClass } = await import('./field-widget')
const { formulasOf } = await import('./formula-state')
const { fieldLatex, writtenLatex } = await import('./latex-edit')
const { dollarDollar, insertMaths, insertMathsChange } = await import('./insert-maths')
const { mathsEditorCss } = await import('./maths-css')
const { loadMathRuntime, registeredField, fontStyleClass, staticStyleClass, editorStyleClass, oxidianFieldMark } = await import('./mathlive-runtime')

type View = InstanceType<typeof EditorView>
type Field = NonNullable<ReturnType<typeof fieldIn>>

interface MathsState {
	/** The delimiter of the formula being read, or null outside maths. */
	math: '$' | '$$' | null
	code: boolean
}

const classNames = ['formatting', 'formatting-math', 'formatting-math-begin', 'formatting-math-end', 'math', 'math-block', 'hmd-codeblock', 'inline-code']
const classes = (...list: string[]) => list.sort().join(' ')

/** Obsidian's maths tokens, simplified: `$…$` closes on its line, `$$…$$` may span lines, fences and backticks are code. */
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
		if (stream.match(/^`[^`]*`/)) return 'inline-code'
		if (stream.match('\\$')) return null
		if (stream.match('$$')) {
			state.math = '$$'
			return classes('formatting', 'formatting-math', 'formatting-math-begin', 'math', 'math-block')
		}
		if (stream.peek() === '$' && /^\$[^\s$](?:[^$\\]|\\.)*\$/.test(stream.string.slice(stream.pos))) {
			stream.next()
			state.math = '$'
			return classes('formatting', 'formatting-math', 'formatting-math-begin', 'math')
		}
		stream.next()
		return null
	}
})

const styles = { fontCss: '@font-face{font-family:KaTeX_Main;src:url(data:font/woff2;base64,AA==)}', staticCss: '.ML__latex{}', editorCss: mathsEditorCss }
let runtime: Awaited<ReturnType<typeof loadMathRuntime>>

beforeAll(async () => {
	useTestDom()
	runtime = await loadMathRuntime(importMathLive, styles)
})

/** How an editor is set up. */
interface EditorOptions {
	/** Extensions before the maths editor's (stand-ins for Obsidian's and sync's). */
	before?: Extension[]
	readOnly?: boolean
	livePreview?: boolean
}

const readOnlySwitch = new Compartment()

/** An editor holding `marked`, the cursor at `|` (at the end without one). */
function editor(marked: string, options: EditorOptions = {}): View {
	useTestDom()
	const at = marked.indexOf('|')
	const doc = marked.replace('|', '')
	const isLivePreview = () => options.livePreview ?? true
	const state = EditorState.create({
		doc,
		selection: EditorSelection.cursor(at === -1 ? doc.length : at),
		extensions: [
			...(options.before ?? []),
			EditorState.allowMultipleSelections.of(true),
			readOnlySwitch.of(EditorState.readOnly.of(!!options.readOnly)),
			history(),
			obsidianMaths,
			mathsEditorExtension({ runtime, phone: false, mac: false, isLivePreview }),
			dollarDollar()
		]
	})
	return new EditorView({ state, parent: window.document.body as unknown as HTMLElement })
}

/** A stand-in for one of Obsidian's widgets: another extension replacing a range, registered first. */
class StandIn extends WidgetType {
	constructor(readonly name: string) {
		super()
	}
	toDOM() {
		const el = window.document.createElement('span') as unknown as HTMLElement
		el.className = this.name
		return el
	}
}

/** Obsidian's MathJax widget: replaces every formula. */
const obsidianLivePreview = (precedence: (e: Extension) => Extension) =>
	precedence(
		ViewPlugin.define(
			(view) => ({
				decorations: Decoration.set(formulasOf(view.state).map((f) => Decoration.replace({ widget: new StandIn('math') }).range(f.from, f.to)))
			}),
			{ decorations: (plugin) => plugin.decorations }
		)
	)

/** The test document's body, typed as the DOM's. */
const body = () => window.document.body as unknown as HTMLElement

/** The formulas Oxidian draws in an editor, in order. */
const hostsOf = (view: View): HTMLElement[] => [...view.contentDOM.querySelectorAll<HTMLElement>(`.${mathsClass}`)]

/** The fields open in an editor, in order. */
const fieldsOf = (view: View): Field[] => hostsOf(view).map((host) => fieldIn(host)!).filter(Boolean)

/** MathLive's keyboard sink: where a real keystroke in the field lands. */
const sinkOf = (field: Field) => field.shadowRoot!.querySelector('.ML__keyboard-sink') as unknown as HTMLElement

/**
 * Types into a focused field as a browser would: `keydown` on its keyboard sink, then, unless that was
 * handled (a conversion, a fraction), `keypress` and `input` with the character. Waits for MathLive's
 * deferred notifications only at the end, or after each key with `settleEach`.
 */
async function typeInField(field: Field, text: string, settleEach = false) {
	for (const key of text) {
		const sink = sinkOf(field)
		const down = new window.KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true })
		sink.dispatchEvent(down as unknown as Event)
		if (!down.defaultPrevented) {
			sink.dispatchEvent(new window.KeyboardEvent('keypress', { key, bubbles: true, composed: true, cancelable: true }) as unknown as Event)
			sink.textContent = key
			sink.dispatchEvent(new window.InputEvent('input', { data: key, inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
		}
		if (settleEach) await settle()
	}
	await settle()
}

/** A key on a focused field's sink (arrows, Backspace, shortcuts), without waiting for anything. */
const pressInField = (field: Field, key: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}) =>
	sinkOf(field).dispatchEvent(new window.KeyboardEvent('keydown', { key, code: key, bubbles: true, composed: true, cancelable: true, ...modifiers }) as unknown as Event)

/** A key on a focused field's sink, then MathLive's deferred notifications. */
async function keyInField(field: Field, key: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}) {
	pressInField(field, key, modifiers)
	await settle()
}

/**
 * The `focusout` a browser sends when the focus leaves a field for the note. happy-dom never moves the
 * focus out of a shadow root (`field.focus()` doesn't even change `activeElement`), so it sends none.
 */
async function focusLeaves(view: View, field: Field) {
	view.focus()
	const host = field.closest(`.${mathsClass}`)!
	host.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: view.contentDOM as never }) as unknown as Event)
	await settle()
}

/** A key through the note editor's keymap; whether a binding took it. */
const keyInNote = (view: View, key: string) =>
	runScopeHandlers(view, new window.KeyboardEvent('keydown', { key }) as unknown as KeyboardEvent, 'editor')

/** Types `text` at the note's cursor as CodeMirror does: its input handlers first, then plain insertion. */
function typeInNote(view: View, text: string) {
	const { from, to } = view.state.selection.main
	const insert = () => view.state.update({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } })
	for (const handler of view.state.facet(EditorView.inputHandler)) if (handler(view, from, to, text, insert)) return
	view.dispatch(insert())
}

/** The note's text with `|` at the cursor. */
const shown = (view: View) => {
	const text = view.state.doc.toString()
	const at = view.state.selection.main.head
	return `${text.slice(0, at)}|${text.slice(at)}`
}

/** A field on its own on the page, mounted, for what MathLive does by itself. */
async function looseField(): Promise<Field> {
	const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
	body().appendChild(field)
	await settle()
	return field
}

describe('MathLive in this runtime', () => {
	test('a field mounts; a placeholder is drawn as a box, but an empty group as nothing', async () => {
		const field = await looseField()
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

	test('the stylesheets come from the plugin: one of each per document, gone after `dispose`; MathLive loads none', async () => {
		const own = await loadMathRuntime(importMathLive, styles)
		const doc = window.document as unknown as Document
		own.createField(doc, { display: false, phone: false })
		own.renderStatic(doc, 'x', false)
		for (const className of [fontStyleClass, staticStyleClass, editorStyleClass]) expect(doc.head.querySelectorAll(`style.${className}`).length).toBe(1)
		expect(runtime.mathlive.MathfieldElement.fontsDirectory).toBeNull()
		expect(runtime.mathlive.MathfieldElement.soundsDirectory).toBeNull()
		// `runtime` added them first; this runtime added none, and its dispose takes nothing of the other's.
		own.dispose()
		expect(doc.head.querySelectorAll(`style.${fontStyleClass}`).length).toBe(1)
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

	test('a reload reuses the previous Oxidian load’s <math-field>; another plugin’s or version’s is refused', () => {
		const { mathlive } = runtime
		const registered = window.customElements.get('math-field') as unknown as Record<symbol, unknown>
		expect(registered).toBe(mathlive.MathfieldElement as never)
		expect(registered[oxidianFieldMark]).toBe(true)
		// Turning Oxidian off and on loads a second copy of MathLive, whose class can't be registered again.
		const reloaded = { ...mathlive, MathfieldElement: class extends (mathlive.MathfieldElement as never as typeof HTMLElement) {} } as never
		expect(registeredField(reloaded, window as never)).toBe(registered as never)
		// Another plugin registered it first (same version, no mark): refused.
		const mark = registered[oxidianFieldMark]
		delete registered[oxidianFieldMark]
		try {
			expect(registeredField(reloaded, window as never)).toBeNull()
		} finally {
			registered[oxidianFieldMark] = mark
		}
		// Another version: refused.
		const other = { ...mathlive, MathfieldElement: class {}, version: { mathlive: '0.0.1' } } as never
		expect(registeredField(other, window as never)).toBeNull()
	})

	test('MathLive’s own “Backspace after a shortcut undoes it” doesn’t fire: Backspace deletes the symbol', async () => {
		const field = await looseField()
		field.focus()
		await typeInField(field, 'x>=')
		expect(field.getValue('latex')).toBe('x\\ge')
		await keyInField(field, 'Backspace')
		expect(field.getValue('latex')).toBe('x')
		field.remove()
	})

	test('`setValue` without a mode writes in the caret’s mode: text escapes the LaTeX, LaTeX entry empties it', async () => {
		const field = await looseField()
		field.focus()
		field.setValue('x+\\text{ab}')
		field.position = field.lastOffset - 1
		field.setValue('y+\\frac{1}{2}', { silenceNotifications: true })
		expect(field.getValue('latex')).toContain('\\textbackslash')
		field.setValue('x')
		field.executeCommand(['switchMode', 'latex'])
		field.setValue('y+\\frac{1}{2}', { silenceNotifications: true })
		expect(field.getValue('latex')).toBe('')
		// With the mode given, both are right.
		field.setValue('x+\\text{ab}')
		field.position = field.lastOffset - 1
		field.setValue('y+\\frac{1}{2}', { silenceNotifications: true, mode: 'math' })
		expect(field.getValue('latex')).toBe('y+\\frac{1}{2}')
		field.remove()
	})

	test('the first edit rewrites the whole formula from MathLive’s model: spaces, comments, definitions and colours go', async () => {
		const field = await looseField()
		const edited = (latex: string) => {
			field.setValue(latex)
			field.position = field.lastOffset
			field.insert('1')
			return field.getValue('latex')
		}
		expect(edited('x^2 + \\frac12')).toBe('x^2+\\frac121')
		expect(edited('x^2 % note')).toBe('x^21')
		expect(edited('\\newcommand{\\R}{\\mathbb{R}} \\R')).toBe('\\newcommand{\\mathbb{R}}\\R1')
		expect(edited('\\color{red}{x}')).toBe('{x}1')
		// Structure MathLive models stays as written.
		expect(edited('\\frac{{a}}{b} \\cdot \\{\\{Budget\\$total\\}\\}')).toBe('\\frac{{a}}{b}\\cdot\\{\\{Budget\\$total\\}\\}1')
		field.remove()
	})

	test('`carries` refuses every formula a field would damage, and takes ordinary maths', () => {
		for (const damaged of [
			'x^2 % note',
			'\\newcommand{\\R}{\\mathbb{R}}\\R',
			'\\renewcommand{\\x}{y}',
			'\\def\\a{b}\\a',
			'\\DeclareMathOperator{\\tr}{tr}\\tr A',
			'\\color{red}{x}',
			'\\href{#}{x}',
			'\\href{mailto:}{x}',
			// Written `\mathbf` (upright, where it was italic).
			'\\boldsymbol{x}',
			// Only an edit inside the fraction rewrites it: MathLive's model (`latex-without-placeholders`) shows it.
			'\\frac{\\boldsymbol{a}}{b}',
			'\\emph{a}',
			// Only an edit at the top level drops it (the model keeps it).
			'\\tiny{x}',
			// Quotes in text become `''`.
			'\\text{"a"}'
		]) {
			expect([damaged, runtime.carries(damaged)]).toEqual([damaged, false])
		}
		for (const ordinary of [
			'',
			'{}',
			'{}^{14}C',
			// The key `carries` types to test an edit fills the last box, as typing there would.
			'\\int_{}^{}{}\\,\\mathrm{d}{}',
			'x \\leq y',
			'\\frac{}{x}',
			'\\{\\{Budget\\$total\\}\\}',
			'\\mathit{budget}\\cdot 2',
			'5\\,\\mathrm{kg}',
			'\\int_0^1 x\\,\\mathrm{d}x',
			'\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}',
			'\\begin{align} a &= b \\\\ c &= d \\end{align}',
			'\\text{if } x > 0',
			'50\\%',
			'\\operatorname{sin}x',
			'\\boxed{x}',
			'\\displaystyle\\sum_i x_i',
			'\\textcolor{red}{x}',
			'a \\iff b',
			// Primes are written `^{\prime}`, `^{\doubleprime}`: the same drawing.
			"f'(x) + f''(x) + x'''"
		]) {
			expect([ordinary, runtime.carries(ordinary)]).toEqual([ordinary, true])
		}
	})

	test('`carries` remembers the formulas of a large note: asking again for 600 of them does no work', async () => {
		const own = await loadMathRuntime(importMathLive, styles)
		const formulas = Array.from({ length: 600 }, (_, i) => `x_{${i}}`)
		for (const latex of formulas) own.carries(latex)
		const prototype = own.mathlive.MathfieldElement.prototype
		const setValue = prototype.setValue
		let calls = 0
		prototype.setValue = function (this: Field, ...args: Parameters<typeof setValue>) {
			calls++
			return setValue.apply(this, args)
		}
		try {
			for (const latex of formulas) own.carries(latex)
		} finally {
			prototype.setValue = setValue
			own.dispose()
		}
		expect(calls).toBe(0)
	})

	test('a formula MathLive can’t draw shows its LaTeX, and is reported once', async () => {
		const mathlive = await importMathLive()
		const failing = await loadMathRuntime(async () => ({ ...mathlive, convertLatexToMarkup: () => { throw new Error('cannot draw') } }), styles)
		const reports: unknown[][] = []
		const consoleError = console.error
		console.error = (...args: unknown[]) => reports.push(args)
		try {
			const doc = window.document as unknown as Document
			expect(failing.renderStatic(doc, 'x^2', false).textContent).toBe('x^2')
			failing.renderStatic(doc, 'x^2', false)
		} finally {
			console.error = consoleError
			failing.dispose()
		}
		expect(reports.length).toBe(1)
		expect(String(reports[0][0])).toContain('Oxidian')
	})

	test('the work field is made again after an align, gather or multline formula, which `setValue` can’t empty', () => {
		for (const environment of ['\\begin{align} a &= b \\end{align}', '\\begin{gather} a \\end{gather}', '\\begin{multline} a \\\\ b \\end{multline}']) {
			expect(runtime.carries(environment)).toBe(true)
			expect(runtime.fieldValue('q')).toBe('q')
			runtime.fieldValue(environment)
			expect(runtime.fieldValue('q')).toBe('q')
		}
	})

	test('a round trip through a real field changes nothing the note holds', async () => {
		const field = await looseField()
		for (const latex of [
			'\\frac{}{x}',
			'\\sqrt{}',
			'x^{}_{}',
			'{}^{14}C',
			'\\int_{}^{}{}\\,\\mathrm{d}{}',
			'\\begin{pmatrix} & \\\\ & \\end{pmatrix}',
			'\\{\\{Budget\\$total\\}\\}',
			'\\frac{{a}}{b}',
			'x^2 + \\frac12'
		]) {
			field.setValue(fieldLatex(latex), { mode: 'math' })
			expect(writtenLatex(field.getValue('latex'), false)).toBe(latex)
		}
		field.remove()
	})

	test('MathLive’s default conversions differ from the ones Maths editor in notes lists (part 2 replaces the table)', async () => {
		const field = await looseField()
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

describe('formulas in Live Preview', () => {
	test('each formula Obsidian’s parser finds is drawn statically; code and escaped $ stay text', () => {
		const view = editor('Area $\\pi r^2$, cost \\$5 and $x$.\n```\n$no$\n```\n`$code$`|')
		expect(formulasOf(view.state).length).toBe(2)
		expect(hostsOf(view).length).toBe(2)
		expect(fieldsOf(view).length).toBe(0)
		expect(hostsOf(view)[0].querySelector('.ML__latex')).not.toBeNull()
		view.destroy()
	})

	test('formulas a field would damage are left to Obsidian (its drawing, its LaTeX)', () => {
		const damaged = ['$x^2 % note$', '$\\newcommand{\\R}{\\mathbb{R}}\\R$', '$\\color{red}{x}$', '$\\href{#}{x}$', '$\\def\\a{b}\\a$']
		const view = editor(`${damaged.join(' and ')} and $y$`, { before: [obsidianLivePreview((e) => e)] })
		expect(hostsOf(view).length).toBe(1)
		expect(view.contentDOM.querySelectorAll('.math').length).toBe(damaged.length)
		view.destroy()
	})

	test('formulas inside a table or a callout are left to Obsidian, which draws those blocks as widgets of their own', () => {
		const view = editor('| a | $x$ |\n| --- | --- |\n| $y$ | b |\n\n> [!note] $t$\n> $u$\n\nAfter $z$')
		expect(formulasOf(view.state).length).toBe(5)
		expect(hostsOf(view).length).toBe(1)
		view.destroy()
	})

	test('a larger replacement over a formula hides Oxidian’s maths whatever the precedence (a table or callout widget)', () => {
		const doc = 'a\n> [!note] t\n> x $y$ z\nb'
		const block = StateField.define({
			create: () => Decoration.set([Decoration.replace({ widget: new StandIn('callout'), block: true }).range(doc.indexOf('>'), doc.indexOf('\nb'))]),
			update: (decorations) => decorations,
			provide: (f) => EditorView.decorations.from(f)
		})
		// Here the callout isn't found by `blockRanges` (the field is told nothing), so only precedence decides.
		const view = editor(doc, { before: [block] })
		expect(view.contentDOM.querySelector('.callout')).not.toBeNull()
		expect(hostsOf(view).length).toBe(0)
		view.destroy()
	})

	test('another extension replacing the same formula first (as Obsidian’s MathJax does) isn’t drawn; Oxidian’s is', () => {
		for (const precedence of [(e: Extension) => e, Prec.high]) {
			const view = editor('Area $\\pi r^2$ now', { before: [obsidianLivePreview(precedence)] })
			expect(hostsOf(view).length).toBe(1)
			expect(view.contentDOM.querySelector('.math')).toBeNull()
			view.destroy()
		}
		// Only an equal `Prec.highest` registered first would win.
		const view = editor('Area $\\pi r^2$ now', { before: [obsidianLivePreview(Prec.highest)] })
		expect(hostsOf(view).length).toBe(0)
		view.destroy()
	})

	test('Source mode shows the LaTeX', () => {
		const view = editor('Area $\\pi r^2$ now', { livePreview: false })
		expect(hostsOf(view).length).toBe(0)
		view.destroy()
	})

	test('a display formula on its own lines, spaces around too, is a block; its line breaks stay when it is edited', async () => {
		const view = editor('Before\n  $$\nE = mc^2\n$$ \n|After')
		const [host] = hostsOf(view)
		expect(host.tagName).toBe('DIV')
		keyInNote(view, 'ArrowLeft')
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('$$') } })
		expect(keyInNote(view, 'ArrowRight')).toBe(true)
		const [field] = fieldsOf(view)
		expect(field.defaultMode).toBe('math')
		field.position = field.lastOffset
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('Before\n  $$\nE=mc^2+1\n$$ \nAfter')
		view.destroy()
	})
})

describe('entering and leaving a formula', () => {
	test('→ before a formula opens its field at the start; → at its end leaves it, and it is drawn statically again', async () => {
		const view = editor('Area |$\\pi r^2$ now')
		expect(keyInNote(view, 'ArrowRight')).toBe(true)
		const [field] = fieldsOf(view)
		expect(field.hasFocus()).toBe(true)
		expect(field.position).toBe(0)
		field.position = field.lastOffset
		await keyInField(field, 'ArrowRight')
		expect(shown(view)).toBe('Area $\\pi r^2$| now')
		expect(window.document.activeElement as unknown).toBe(view.contentDOM)
		await focusLeaves(view, field)
		expect(fieldsOf(view).length).toBe(0)
		expect(hostsOf(view).length).toBe(1)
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

	test('a press on static maths opens its field', () => {
		const view = editor('Area $x$ now|')
		const [host] = hostsOf(view)
		host.querySelector('.ML__latex')!.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }) as unknown as Event)
		expect(fieldsOf(view).length).toBe(1)
		expect(fieldsOf(view)[0].hasFocus()).toBe(true)
		// The note's cursor goes to the formula, so other features know where it is.
		expect(view.state.selection.main.head).toBe(5)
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
		expect(hostsOf(view).length).toBe(0)
		expect(view.contentDOM.textContent).toContain('\\pi r^2')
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

	test('leaving an emptied inline formula removes it', async () => {
		const view = editor('Say $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Say ${}$ now')
		await focusLeaves(view, field)
		expect(view.state.doc.toString()).toBe('Say  now')
		view.destroy()
	})
})

describe('editing in a field', () => {
	test('each keystroke is a change to the note as it lands, and the same field stays (focus and caret kept)', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		const sink = sinkOf(field)
		sink.dispatchEvent(new window.InputEvent('input', { data: '+', inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
		// Before MathLive's own (deferred) `input` notification.
		expect(view.state.doc.toString()).toBe('Area $x+$ now')
		await typeInField(field, '1')
		expect(view.state.doc.toString()).toBe('Area $x+1$ now')
		expect(fieldsOf(view)[0]).toBe(field)
		expect(field.isConnected).toBe(true)
		expect(field.position).toBe(field.lastOffset)
		view.destroy()
	})

	test('a change from elsewhere landing between a keystroke and MathLive’s notification loses nothing', async () => {
		const view = editor('Top\nArea $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		const sink = sinkOf(field)
		sink.dispatchEvent(new window.InputEvent('input', { data: '2', inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
		// Another pane or sync edits the same formula before MathLive's `setTimeout`: its value replaces the field's.
		view.dispatch({ changes: { from: 10, to: 11, insert: 'y' } })
		await settle()
		expect(view.state.doc.toString()).toBe('Top\nArea $y2$ now')
		expect(field.getValue('latex')).toBe('y2')
		view.destroy()
	})

	test('an unfilled box never reaches the note: `a/` writes \\frac{a}{}', async () => {
		const view = editor('$x$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+a/')
		expect(field.getValue('latex')).toBe('x+\\frac{a}{\\placeholder{}}')
		expect(view.state.doc.toString()).toBe('$x+\\frac{a}{}$')
		view.destroy()
	})

	test('an empty box saved in the note comes back as a box, and filling it writes only what was typed', async () => {
		const view = editor('$\\frac{}{x}$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		expect(field.getValue('latex')).toBe('\\frac{\\placeholder{}}{x}')
		field.position = 1
		await typeInField(field, '2')
		expect(view.state.doc.toString()).toBe('$\\frac{2}{x}$')
		view.destroy()
	})

	test('filling one box keeps the other boxes in the note, also those MathLive then writes without their group', async () => {
		const view = editor('$\\int_{}^{}{}\\,\\mathrm{d}{}$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.position = 1
		await typeInField(field, '0')
		expect(view.state.doc.toString()).toBe('$\\int_0^{}{}\\,\\mathrm{d}{}$')
		view.destroy()
	})

	test('the first edit of a hand-written formula rewrites it from MathLive’s model (spaces go), as one small change', async () => {
		const view = editor('$x^2 + \\frac{{a}}{b} \\cdot \\{\\{Budget\\$total\\}\\}$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('$x^2+\\frac{{a}}{b}\\cdot\\{\\{Budget\\$total\\}\\}+1$')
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

	test('after the note’s value replaced the field’s, Backspace after a conversion deletes as usual', async () => {
		const view = editor('$x$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '>=')
		expect(view.state.doc.toString()).toBe('$x\\ge$')
		view.dispatch({ changes: { from: 1, to: 2, insert: 'y' } })
		expect(field.getValue('latex')).toBe('y\\ge')
		field.position = field.lastOffset
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('$y$')
		view.destroy()
	})
})

describe('one undo history', () => {
	test('a run of typing, a key at a time, is one undo step of the note; Ctrl+Z in the field runs it', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+12', true)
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

	test('Ctrl+Z in a field runs the note’s own undo key first (a synced note’s shared history)', async () => {
		const calls: string[] = []
		const sharedHistory = Prec.highest(
			keymap.of([
				{ key: 'Mod-z', run: () => (calls.push('shared undo'), true) },
				{ key: 'Mod-y', run: () => (calls.push('shared redo'), true) }
			])
		)
		const view = editor('Area $x$| now', { before: [sharedHistory, keymap.of(historyKeymap)] })
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+1')
		await keyInField(field, 'z', { ctrlKey: true })
		await keyInField(field, 'y', { ctrlKey: true })
		expect(calls).toEqual(['shared undo', 'shared redo'])
		// CodeMirror's own history wasn't run.
		expect(view.state.doc.toString()).toBe('Area $x+1$ now')
		view.destroy()
	})

	test('a formula entered again after leaving it: Ctrl+Z undoes one step, and a field left earlier writes nothing', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'y')
		await focusLeaves(view, fieldsOf(view)[0])
		undo(view)
		expect(view.state.doc.toString()).toBe('Area $x$ now')
		view.dispatch({ selection: { anchor: 8 } })
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, 'z')
		expect(view.state.doc.toString()).toBe('Area $xz$ now')
		await keyInField(field, 'z', { ctrlKey: true })
		expect(view.state.doc.toString()).toBe('Area $x$ now')
		await focusLeaves(view, field)
		expect(view.state.doc.toString()).toBe('Area $x$ now')
		view.destroy()
	})

	test('undo from the note side reaches an open field too', async () => {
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

	test('what reached the field another way (the phone keyboard, commands) is written before leaving and before undo', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		let [field] = fieldsOf(view)
		field.executeCommand(['insert', 'y'])
		field.position = field.lastOffset
		// The phone keyboard's → (a command, so no keystroke on MathLive's keyboard element).
		field.executeCommand('moveToNextChar')
		expect(shown(view)).toBe('Area $xy$| now')
		// Written as the field was left, not later by MathLive's deferred notification.
		expect(view.state.doc.toString()).toBe('Area $xy$ now')
		await settle()

		keyInNote(view, 'ArrowLeft')
		;[field] = fieldsOf(view)
		field.executeCommand(['insert', 'z'])
		pressInField(field, 'z', { ctrlKey: true })
		await settle()
		// The insertion was written, then undone: it doesn't come back afterwards.
		expect(view.state.doc.toString()).toBe('Area $xy$ now')
		view.destroy()
	})
})

describe('the note’s value replacing an open field’s', () => {
	/** An editor with a field open on `\text{…}`, the caret in the text (MathLive's mode: text). */
	function inTextMode() {
		const view = editor('Note $x+\\text{ab}$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.position = field.lastOffset - 1
		return { view, field }
	}

	test('with the caret in text: through undo, the field holds the note’s maths, and leaving writes nothing wrong', async () => {
		const { view, field } = inTextMode()
		view.dispatch({ changes: { from: 6, to: 7, insert: 'y' }, userEvent: 'input.type' })
		undo(view)
		expect(view.state.doc.toString()).toBe('Note $x+\\text{ab}$')
		expect(field.getValue('latex')).toBe('x+\\text{ab}')
		await focusLeaves(view, field)
		expect(view.state.doc.toString()).toBe('Note $x+\\text{ab}$')
		view.destroy()
	})

	test('with the caret in text: an edit from elsewhere gives the field exactly the note’s maths', async () => {
		const { view, field } = inTextMode()
		view.dispatch({ changes: { from: 6, to: 7, insert: '\\frac{1}{2}' } })
		expect(field.getValue('latex')).toBe('\\frac{1}{2}+\\text{ab}')
		await focusLeaves(view, field)
		expect(view.state.doc.toString()).toBe('Note $\\frac{1}{2}+\\text{ab}$')
		view.destroy()
	})

	test('the caret stays where it was, or at the end of a shorter value', () => {
		const view = editor('Note $abcd$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.position = 2
		view.dispatch({ changes: { from: 10, insert: 'e' } })
		expect(field.getValue('latex')).toBe('abcde')
		expect(field.position).toBe(2)
		view.dispatch({ changes: { from: 6, to: 11, insert: 'a' } })
		expect(field.position).toBe(1)
		view.destroy()
	})

	test('a formula that was an align environment: undo gives a NEW field the note’s value, with the focus', async () => {
		const view = editor('Before\n$$\nq\n$$\n|After')
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('$$') } })
		keyInNote(view, 'ArrowRight')
		const [field] = fieldsOf(view)
		// Pasted over the whole formula.
		field.executeCommand('selectAll')
		field.insert('\\begin{align} a &= b \\\\ c &= d \\end{align}')
		await settle()
		expect(view.state.doc.toString()).toContain('\\begin{align}a & =b')
		// A browser may send `focusout` from a focused element as it is taken out (happy-dom doesn't).
		const [host] = hostsOf(view)
		const replaceChildren = host.replaceChildren.bind(host)
		host.replaceChildren = (...nodes) => {
			field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
			replaceChildren(...nodes)
		}
		await keyInField(field, 'z', { ctrlKey: true })
		expect(view.state.doc.toString()).toBe('Before\n$$\nq\n$$\nAfter')
		// MathLive would have kept the environment, with `q` in its first cell.
		const [replaced] = fieldsOf(view)
		expect(replaced).not.toBe(field)
		expect(replaced.getValue('latex')).toBe('q')
		expect(replaced.hasFocus()).toBe(true)
		await typeInField(replaced, 'x')
		expect(view.state.doc.toString()).toBe('Before\n$$\nqx\n$$\nAfter')
		// The field it replaced writes nothing any more, whatever reaches it.
		field.executeCommand(['insert', 'stale'])
		sinkOf(field).dispatchEvent(new window.InputEvent('input', { data: 's', inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
		await settle()
		expect(view.state.doc.toString()).toBe('Before\n$$\nqx\n$$\nAfter')
		await focusLeaves(view, replaced)
		expect(view.state.doc.toString()).toBe('Before\n$$\nqx\n$$\nAfter')
		view.destroy()
	})

	test('a formula that was a gather environment: an edit from elsewhere gives a new field the note’s value', async () => {
		const view = editor('Before\n$$\n\\begin{gather} a \\\\ b \\end{gather}\n$$\n|After')
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('$$') } })
		keyInNote(view, 'ArrowRight')
		const [field] = fieldsOf(view)
		const from = view.state.doc.toString().indexOf('\\begin')
		const to = view.state.doc.toString().indexOf('\n$$\nAfter')
		view.dispatch({ changes: { from, to, insert: 'q' } })
		const [replaced] = fieldsOf(view)
		expect(replaced).not.toBe(field)
		expect(replaced.getValue('latex')).toBe('q')
		await settle()
		expect(replaced.hasFocus()).toBe(true)
		await focusLeaves(view, replaced)
		expect(view.state.doc.toString()).toBe('Before\n$$\nq\n$$\nAfter')
		view.destroy()
	})

	test('in LaTeX entry: through undo and from elsewhere, the field isn’t emptied', async () => {
		const view = editor('Note $x$|')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.executeCommand(['switchMode', 'latex'])
		view.dispatch({ changes: { from: 6, to: 7, insert: 'y' } })
		expect(field.getValue('latex')).toBe('y')
		undo(view)
		expect(field.getValue('latex')).toBe('x')
		await focusLeaves(view, field)
		expect(view.state.doc.toString()).toBe('Note $x$')
		view.destroy()
	})
})

describe('a read-only note', () => {
	test('no field opens: not by the arrow keys, not by a press', () => {
		const view = editor('Area |$x$ now', { readOnly: true })
		expect(hostsOf(view).length).toBe(1)
		expect(keyInNote(view, 'ArrowRight')).toBe(false)
		hostsOf(view)[0].querySelector('.ML__latex')!.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }) as unknown as Event)
		expect(fieldsOf(view).length).toBe(0)
		view.destroy()
	})

	test('a field open when the note becomes read-only takes no more input and writes nothing', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		view.dispatch({ effects: readOnlySwitch.reconfigure(EditorState.readOnly.of(true)) })
		expect(fieldIn(hostsOf(view)[0])).toBe(field)
		expect(field.readOnly).toBe(true)
		// Even a value changed under it (as the phone keyboard would) isn't written.
		field.setValue('x+1', { mode: 'math' })
		expect(commitField(view, hostsOf(view)[0], field)).toBe(false)
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x$ now')
		view.destroy()
	})
})

describe('starting a formula', () => {
	test('`$$` in a line opens an empty inline formula with its field; typing fills it', async () => {
		const view = editor('Area |')
		typeInNote(view, '$')
		typeInNote(view, '$')
		expect(view.state.doc.toString()).toBe('Area ${}$')
		const [field] = fieldsOf(view)
		expect(field.hasFocus()).toBe(true)
		await typeInField(field, 'x')
		expect(view.state.doc.toString()).toBe('Area $x$')
		view.destroy()
	})

	test('an empty formula started with `$$` and left empty leaves nothing', async () => {
		const view = editor('Area |')
		typeInNote(view, '$')
		typeInNote(view, '$')
		await focusLeaves(view, fieldsOf(view)[0])
		expect(view.state.doc.toString()).toBe('Area ')
		view.destroy()
	})

	test('`$$` stays as typed on an empty line, after `\\$` or `$$`, inside `{{`, in code, after a formula, with a selection or several cursors, in a read-only note, and in Source mode', () => {
		/** A marked note, its options, and what to select before the second `$` is typed. */
		const cases: [string, EditorOptions, ((view: View) => void)?][] = [
			['  |', {}],
			['Cost \\$|', {}],
			['Cost $$|', {}],
			['Total {{Note$|', {}],
			['Code `$|`', {}],
			['Area $x$|', {}],
			['Area |', { livePreview: false }],
			['Area |', { readOnly: true }],
			['Area $|ab', {}, (view) => view.dispatch({ selection: EditorSelection.range(6, 8) })],
			['Area $| and x', {}, (view) => view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(6), EditorSelection.cursor(12)], 0) })]
		]
		for (const [marked, options, select] of cases) {
			const view = editor(marked, options)
			const before = view.state.doc.toString()
			const at = view.state.selection.main.head
			if (!before.slice(0, at).endsWith('$')) typeInNote(view, '$')
			select?.(view)
			typeInNote(view, '$')
			expect(view.state.doc.toString()).not.toContain('{}')
			view.destroy()
		}
	})

	test('formulas typed by hand a key at a time stay as typed: display maths and its closing `$$`, after list and quote markers, in a callout or a table', () => {
		for (const [before, typed] of [
			['Before\n', '$$E=mc^2$$'],
			['', '$$\nx+y\n$$'],
			['', '$$\nx+y$$'],
			['- ', '$$\nx\n$$'],
			['> ', '$$x$$'],
			['1. ', '$$x$$'],
			['> - [ ] ', '$$x$$'],
			['> [!note]\n> text ', '$$x'],
			['| a | b |\n| --- | --- |\n| c ', '$$x'],
			['Area ', '$x+y$ and $z$']
		]) {
			const view = editor('|')
			view.dispatch({ changes: { from: 0, insert: before }, selection: { anchor: before.length } })
			for (const key of typed) typeInNote(view, key)
			expect(view.state.doc.toString()).toBe(before + typed)
			view.destroy()
		}
	})

	test('“Insert maths” is offered only where it opens a field', () => {
		/** A note, its options, and what to select. */
		const cases: [string, EditorOptions, ((view: View) => void)?][] = [
			['Code `a|b`', {}],
			['```\n|\n```', {}],
			['Area | now', { livePreview: false }],
			['Area | now', { readOnly: true }],
			['> [!note]\n> text |', {}],
			// Inside the source of a formula a field would damage (shown as text, as Obsidian's).
			['Area $x % c$ now|', {}, (view) => view.dispatch({ selection: EditorSelection.range(6, 7) })],
			// The selected text would be a formula a field would damage.
			['Area x % c now|', {}, (view) => view.dispatch({ selection: EditorSelection.range(5, 10) })],
			['Area x\ny now|', {}, (view) => view.dispatch({ selection: EditorSelection.range(5, 8) })]
		]
		for (const [marked, options, select] of cases) {
			const view = editor(marked, options)
			select?.(view)
			const before = view.state.doc.toString()
			expect([marked, insertMathsChange(view.state)]).toEqual([marked, null])
			expect(insertMaths(view)).toBe(false)
			expect(view.state.doc.toString()).toBe(before)
			view.destroy()
		}
		// A table, whose cells' maths Obsidian draws.
		const table = editor('|')
		table.dispatch({ changes: { from: 0, insert: '| a | b |\n| --- | --- |\n| c ' }, selection: { anchor: 28 } })
		expect(insertMathsChange(table.state)).toBeNull()
		table.destroy()
		// Without the maths editor (MathLive didn't load), nothing is offered.
		expect(insertMathsChange(EditorState.create({ doc: 'Area ', extensions: [obsidianMaths] }))).toBeNull()
	})

	test('“Insert maths”: an empty inline formula at the cursor, the selected text as a formula, a block on an empty line', async () => {
		let view = editor('Area | now')
		expect(insertMaths(view)).toBe(true)
		expect(view.state.doc.toString()).toBe('Area ${}$ now')
		expect(fieldsOf(view)[0].hasFocus()).toBe(true)
		view.destroy()

		view = editor('Area x^2 now')
		view.dispatch({ selection: EditorSelection.range(4, 9) })
		expect(insertMaths(view)).toBe(true)
		expect(view.state.doc.toString()).toBe('Area $x^2$ now')
		expect(fieldsOf(view)[0].position).toBe(fieldsOf(view)[0].lastOffset)
		view.destroy()

		view = editor('Before\n|\nAfter')
		expect(insertMaths(view)).toBe(true)
		expect(view.state.doc.toString()).toBe('Before\n$$\n\n$$\nAfter')
		const [field] = fieldsOf(view)
		expect(field.defaultMode).toBe('math')
		await typeInField(field, 'y')
		expect(view.state.doc.toString()).toBe('Before\n$$\ny\n$$\nAfter')
		view.destroy()

		view = editor('Area | now', { readOnly: true })
		expect(insertMaths(view)).toBe(false)
		view.destroy()
	})
})
