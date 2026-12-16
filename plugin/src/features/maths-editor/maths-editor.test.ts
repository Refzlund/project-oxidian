import { describe, expect, setSystemTime, test } from 'bun:test'
import { importMathLive, settle, useTestDom, window } from './test-dom'

/*
	The maths editor prototype in a real CodeMirror editor on happy-dom, with MathLive's real browser
	build. The parser is a stand-in for Obsidian's: it marks formulas with the same token classes
	Obsidian's HyperMD layer gives them (`formatting-math-begin` … `formatting-math-end`, `math-block`
	for `$$`, `hmd-codeblock` in code blocks, `inline-code` in backticks), which is all the editor reads.
*/

useTestDom()
const { Decoration, EditorView, highlightActiveLine, keymap, runScopeHandlers, ViewPlugin, WidgetType } = await import('@codemirror/view')
const { EditorSelection, EditorState, Prec, StateField, Transaction } = await import('@codemirror/state')
type Extension = import('@codemirror/state').Extension
type DecorationSet = import('@codemirror/view').DecorationSet
type Widget = import('@codemirror/view').WidgetType
type State = import('@codemirror/state').EditorState
const { historyKeymap, undo, redo } = await import('@codemirror/commands')
const Y = await import('yjs')
const { Awareness } = await import('y-protocols/awareness')
const { yCollab, ySyncAnnotation, yUndoManagerKeymap } = await import('y-codemirror.next')
const { commitField, fieldIn, mathsClass } = await import('./field-widget')
const { escapeLeavesField } = await import('./escape-leaves-field')
const { drawnRange, formulasOf } = await import('./formula-state')
const { fieldLatex, writtenLatex } = await import('./latex-edit')
const { insertLatex, insertMaths, insertMathsChange, startInlineFormula } = await import('./insert-maths')
const { editsNote } = await import('./line-below-block')
const { mathsEditorExtension } = await import('./live-preview')
const { loadMathRuntime, registeredField, fontStyleClass, staticStyleClass, editorStyleClass, oxidianFieldMark } = await import('./mathlive-runtime')
const harness = await import('./test-editor')
const { body, editor, fieldsOf, focusLeaves, focusLeavesFieldsForNote, hostsOf, keyInField, keyInNote, looseField, obsidianMaths, pressInField, readOnlySwitch, runtime, shown, sinkOf, typeInField, typeInNote } = harness
const styles = harness.testStyles
type View = import('./test-editor').View
type Field = import('./test-editor').Field
type EditorOptions = import('./test-editor').EditorOptions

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

/** A stand-in for Obsidian's MathJax widget of one formula, which knows its LaTeX. */
class MathJaxStandIn extends WidgetType {
	constructor(readonly latex: string) {
		super()
	}
	// Equal for the same formula, so CodeMirror keeps its element when only the decoration around it is new.
	eq(other: Widget) {
		return other instanceof MathJaxStandIn && other.latex === this.latex
	}
	toDOM() {
		const el = window.document.createElement('div') as unknown as HTMLElement
		el.className = 'math math-block cm-embed-block'
		el.dataset.latex = this.latex
		return el
	}
}

/**
 * Obsidian 1.15.1's maths in Live Preview, read in its app.js (the Live Preview field that draws maths): each
 * formula replaced by its widget, a block as one when it has its lines to itself, not inclusive at its end
 * when it ends the note; but a `$$` formula the selection touches, an edge included, keeps its text, and its
 * widget is drawn AFTER it, as a preview (`Decoration.widget({ block, side: 1 })`). A `$` formula touched
 * only shows its text. (Obsidian touches only while the editor has the focus; the stand-in always does.)
 * Registered before the maths editor, at default precedence, as Obsidian's.
 */
const obsidianMathJax = StateField.define<DecorationSet>({
	create: (state) => mathJaxDecorations(state),
	update: (_decorations, tr) => mathJaxDecorations(tr.state),
	provide: (field) => EditorView.decorations.from(field)
})

/** The stand-in's decorations for a state (see `obsidianMathJax`). */
function mathJaxDecorations(state: State): DecorationSet {
	const ranges = []
	for (const formula of formulasOf(state)) {
		const touched = state.selection.ranges.some((range) => range.from <= formula.to && range.to >= formula.from)
		const { block } = drawnRange(state.doc, formula)
		const widget = new MathJaxStandIn(state.sliceDoc(formula.from, formula.to))
		if (!touched) {
			const endsNote = block && formula.to === state.doc.length
			ranges.push(Decoration.replace({ widget, block, ...(endsNote ? { inclusiveEnd: false } : {}) }).range(formula.from, formula.to))
		} else if (formula.display) ranges.push(Decoration.widget({ widget, block, side: 1 }).range(formula.to))
	}
	return Decoration.set(ranges, true)
}

/** The formulas Obsidian's stand-in shows (not hidden), by their text. */
const shownMathJax = (view: View) =>
	[...view.contentDOM.querySelectorAll<HTMLElement>('.math')].filter((el) => el.style.display !== 'none').map((el) => el.dataset.latex)

/** Puts the cursor at the note's end, as a click below its last line does: a transaction of its own. */
function clickAtEnd(view: View) {
	view.dispatch({ selection: { anchor: view.state.doc.length }, userEvent: 'select.pointer' })
}

/** The line CodeMirror draws starting at a place, if any (a `.cm-line`, not a widget). */
const lineAt = (view: View, pos: number) => [...view.contentDOM.querySelectorAll<HTMLElement>(':scope > .cm-line')].find((line) => view.posAtDOM(line) === pos) ?? null

/** The line CodeMirror draws at the cursor, if any. */
const lineAtCursor = (view: View) => lineAt(view, view.state.selection.main.head)

/** What has the page's focus: a field (its keyboard sink, in its shadow root), the note, or something else. */
function focusIn(view: View): 'field' | 'note' | 'elsewhere' {
	const active = window.document.activeElement as unknown as Element | null
	if (active?.localName === 'math-field') {
		const field = active as unknown as Field
		return (field.shadowRoot?.activeElement as unknown) === sinkOf(field) ? 'field' : 'elsewhere'
	}
	return active === (view.contentDOM as unknown as Element) ? 'note' : 'elsewhere'
}

/** Types `text` where the page's focus is, as a browser sends keys: into a focused field, or into the note. */
async function typeWhereFocused(view: View, text: string) {
	for (const key of text) {
		const active = window.document.activeElement as unknown as Element | null
		if (active?.localName === 'math-field') await typeInField(active as unknown as Field, key)
		else typeInNote(view, key)
	}
}

describe('MathLive in this runtime', () => {
	test('a field takes the page’s focus as it is asked, not 60 ms later as MathLive would (its keyboard sink)', async () => {
		const field = await looseField()
		field.focus()
		// No waiting: MathLive 0.111.4 moves the focus in from a 60 ms timer (`onFocus`).
		expect((field.shadowRoot!.activeElement as unknown) === sinkOf(field)).toBe(true)
		expect((window.document.activeElement as unknown) === field).toBe(true)
		// And MathLive's own timer, finding it there, keeps it.
		await settle(100)
		expect([field.hasFocus(), (field.shadowRoot!.activeElement as unknown) === sinkOf(field)]).toEqual([true, true])
		field.blur()
		field.remove()
	})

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

	test('static maths’s stylesheets, for drawing it outside a page, hold its rules and its fonts', () => {
		expect(runtime.staticStyles).toContain(styles.fontCss)
		expect(runtime.staticStyles).toContain(styles.staticCss)
		// Not the editor's own look: an image of a formula isn't a field.
		expect(runtime.staticStyles).not.toContain(styles.editorCss)
	})

	test('steps added with `configureField` run on every field made from then on, until taken away', () => {
		const doc = window.document as unknown as Document
		const configured: unknown[] = []
		const remove = runtime.configureField((field) => configured.push(field))
		const field = runtime.createField(doc, { display: false, phone: false })
		// (Not `toEqual([field])`: a failing diff of an element takes minutes to print.)
		expect(configured.length).toBe(1)
		expect(configured[0] === field).toBe(true)
		remove()
		runtime.createField(doc, { display: false, phone: false })
		expect(configured.length).toBe(1)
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
		// A full-size fraction stays one (typing `/` makes them by default).
		expect(edited('\\dfrac12 + \\dfrac{x}{y+1}')).toBe('\\dfrac12+\\dfrac{x}{y+1}1')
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
			// …or moves it: an edit writes `{x}\tiny+12`, sizing the `+` where it sized the x.
			'\\tiny{x}+1',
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
			'\\dfrac{1}{2}',
			'1\\dfrac{}{}',
			'\\{\\{Budget\\$total\\}\\}',
			'\\mathit{budget}\\cdot 2',
			'5\\,\\mathrm{kg}',
			'\\int_0^1 x\\,\\mathrm{d}x',
			'\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}',
			// Augmented matrices: the column rules (`|`) survive an edit.
			'\\begin{array}{c|c}1 & 2\\end{array}',
			'\\left[\\begin{array}{cc|c}1 & 2 & 3\\\\ 4 & 5 & 6\\end{array}\\right]',
			'\\begin{array}{|l|r|}a & b\\end{array}',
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

	test('static maths in a sentence is drawn in text style, a display formula in display style', () => {
		const doc = window.document as unknown as Document
		const sum = '\\sum_{i=1}^{n} i'
		const markup = (latex: string) => runtime.mathlive.convertLatexToMarkup(latex)
		// MathLive's own `inline-math` mode draws it in display style (see `renderStatic`).
		expect(runtime.mathlive.convertLatexToMarkup(sum, { defaultMode: 'inline-math' })).toBe(markup(`\\displaystyle ${sum}`))
		expect(runtime.renderStatic(doc, sum, false).innerHTML).toBe(markup(`\\textstyle ${sum}`))
		expect(runtime.renderStatic(doc, sum, true).innerHTML).toBe(markup(`\\displaystyle ${sum}`))
		// So a `\frac` in a sentence is drawn small, and a `\dfrac` there full size, as display maths draws a `\frac`.
		const inLine = (latex: string) => runtime.renderStatic(doc, latex, false).innerHTML
		expect(inLine('\\dfrac{1}{2}')).not.toBe(inLine('\\frac{1}{2}'))
		expect(inLine('\\dfrac{1}{2}')).toBe(markup('\\textstyle \\displaystyle\\frac{1}{2}'))
	})

	test('a name’s box is drawn as the field draws it, and the scratch field reads it as a field does', () => {
		const drawn = runtime.renderStatic(window.document as unknown as Document, '2\\mathit{budget}', false)
		expect([drawn.textContent?.includes('budget'), !!drawn.querySelector('.ML__error')]).toEqual([true, false])
		// A field with the box writes the subscript after it as `_1` (one without it keeps `_{1}`).
		expect(runtime.fieldValue('\\oxidianName{budget}_{1}')).toBe('\\oxidianName{budget}_1')
	})

	test('a name’s box is one from the field’s first reading of its value, and again once it is put back, the caret kept', async () => {
		const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
		field.value = '2\\oxidianName{budget}+1'
		body().appendChild(field)
		// Before the mount event, where `openField` places the caret (from a click too): offsets 2 to 8 are the
		// box's letters, 9 is after the box, then `+` and `1`. Read without the box, it has one more.
		expect(field.lastOffset).toBe(11)
		await settle()
		field.focus()
		field.position = 9
		// Taken out and put back, as CodeMirror redrawing a line does: mounted with MathLive's defaults.
		field.remove()
		body().appendChild(field)
		await settle()
		field.focus()
		expect(field.position).toBe(9)
		await keyInField(field, 'Backspace')
		expect(field.getValue('latex')).toBe('2+1')
		field.remove()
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

	test('formulas inside a table are left to Obsidian, which draws it as a widget of its own; a callout’s are drawn', () => {
		const view = editor('| a | $x$ |\n| --- | --- |\n| $y$ | b |\n\n> [!note] $t$\n> $u$\n\nAfter $z$')
		expect(formulasOf(view.state).length).toBe(5)
		// The callout's two (edited in a floating field: `floating-field.test.ts`) and the last one.
		expect(hostsOf(view).length).toBe(3)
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

describe('the cursor beside a block (Obsidian’s preview, the line below)', () => {
	test('a click below a block that ends the note: one drawing of it, the cursor on a line below it, and what is typed goes on a new line after the block', () => {
		const note = 'Area $1 \\cdot 2 =$\n\n$$\n1 + 1\n$$'
		const view = editor(`Area |$1 \\cdot 2 =$\n\n$$\n1 + 1\n$$`, { before: [obsidianMathJax] })
		// Below a block that ends the note, a line always, as Obsidian draws its own: where the click lands.
		expect(lineAt(view, note.length)).not.toBeNull()
		clickAtEnd(view)
		// Obsidian previews the block the cursor touches; Oxidian's maths covers its text, so it would be a copy.
		expect(shownMathJax(view)).toEqual([])
		expect(hostsOf(view).length).toBe(2)
		expect(lineAtCursor(view)).not.toBeNull()
		typeInNote(view, 'x')
		typeInNote(view, 'y')
		expect(shown(view)).toBe(`${note}\nxy|`)
		// The block is still one, on its own lines.
		expect(hostsOf(view)[1].tagName).toBe('DIV')
		undo(view)
		expect(shown(view)).toBe(`${note}|`)
		// Text put in with the cursor left before it (a plugin's pair, its closing half): the cursor goes onto the
		// new line too, not back to the block's end.
		view.dispatch({ changes: { from: note.length, insert: ')' }, selection: { anchor: note.length }, userEvent: 'input.type' })
		expect(shown(view)).toBe(`${note}\n|)`)
		view.destroy()
	})

	test('Obsidian’s preview is hidden wherever the cursor touches a formula Oxidian draws: either edge of a block, beside a `$$` formula in a line', () => {
		for (const marked of ['Before\n$$\n1 + 1\n$$|\nAfter', 'Before\n|$$\n1 + 1\n$$\nAfter', 'Before\n$$1 + 1$$|\nAfter', 'Text $$1+1$$| more', 'Text |$$1+1$$ more']) {
			const at = marked.indexOf('|')
			const view = editor(marked.replace('|', ''), { before: [obsidianMathJax] })
			view.dispatch({ selection: { anchor: at } })
			expect([marked, shownMathJax(view), hostsOf(view).length]).toEqual([marked, [], 1])
			view.destroy()
		}
	})

	test('what Obsidian draws of a formula left to it stays, its preview too, also right after one of Oxidian’s', () => {
		const left = editor('Before\n$$\n\\color{red}{1}\n$$', { before: [obsidianMathJax] })
		clickAtEnd(left)
		expect(shownMathJax(left)).toEqual(['$$\n\\color{red}{1}\n$$'])
		expect(hostsOf(left).length).toBe(0)
		left.destroy()
		// Beside a preview that is hidden (the cursor right after Oxidian's block), Obsidian's own drawing of a
		// formula left to it, elsewhere in the note, stays.
		const both = editor('Before\n$$\n1 + 1\n$$\nText $$\\color{red}{x}$$ end', { before: [obsidianMathJax] })
		both.dispatch({ selection: { anchor: both.state.doc.toString().indexOf('\nText') } })
		// The premises: Oxidian draws a formula, and Obsidian draws, besides the preview, one of its own.
		expect(hostsOf(both).length).toBe(1)
		expect(both.contentDOM.querySelectorAll('.math').length).toBe(2)
		expect(shownMathJax(both)).toEqual(['$$\\color{red}{x}$$'])
		both.destroy()
		// Its replacement starts where Oxidian's formula ends: kept, though Obsidian previews the first one there too.
		const adjacent = editor('$$a$$$$\\color{red}{b}$$', { before: [obsidianMathJax] })
		adjacent.dispatch({ selection: { anchor: 0 } })
		expect(shownMathJax(adjacent)).toContain('$$\\color{red}{b}$$')
		adjacent.destroy()
	})

	test('maths inside another widget at a formula’s end (an answer’s) is no preview, and stays', () => {
		/** A stand-in for a Variables answer drawn after its formula, with maths of Obsidian's class inside it. */
		class AnswerStandIn extends WidgetType {
			toDOM() {
				const answer = window.document.createElement('span') as unknown as HTMLElement
				answer.className = 'oxidian-answer'
				const maths = window.document.createElement('span') as unknown as HTMLElement
				maths.className = 'math'
				maths.dataset.latex = 'answer'
				answer.appendChild(maths)
				return answer
			}
		}
		const line = 'Area $$1+1=$$ here'
		const end = line.indexOf(' here')
		const answer = EditorView.decorations.of(Decoration.set([Decoration.widget({ widget: new AnswerStandIn(), side: 2 }).range(end)]))
		const view = editor(line, { before: [obsidianMathJax, answer] })
		view.dispatch({ selection: { anchor: end } })
		expect(shownMathJax(view)).toEqual(['answer'])
		view.destroy()
	})

	test('a preview inside a mark (a search match over the formula’s end) is hidden too', () => {
		const line = 'Area $$1+1$$ here'
		const searchMatch = EditorView.decorations.of(Decoration.set([Decoration.mark({ class: 'cm-searchMatch' }).range(0, line.length)]))
		const view = editor(line, { before: [obsidianMathJax, searchMatch] })
		view.dispatch({ selection: { anchor: line.indexOf(' here') } })
		// The premise: the preview sits in the mark's span, not in the line itself.
		expect(view.contentDOM.querySelector('.cm-searchMatch .math')).not.toBeNull()
		expect(shownMathJax(view)).toEqual([])
		view.destroy()
	})

	test('a preview hidden shows again once it is one of a formula Oxidian no longer draws (the cursor inside it)', () => {
		const view = editor('Before\n$$\n1 + 1\n$$\nAfter', { before: [obsidianMathJax] })
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('\nAfter') } })
		expect(shownMathJax(view)).toEqual([])
		// Inside it (search, Vim): Oxidian's maths steps aside for its text, and Obsidian's preview is the drawing.
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('+') } })
		expect(hostsOf(view).length).toBe(0)
		expect(shownMathJax(view)).toEqual(['$$\n1 + 1\n$$'])
		view.destroy()
	})

	test('the cursor right after a block in the middle of a note has a line below it; typing there goes on a new line between the block and the text', async () => {
		const view = editor('Before\n$$\n1 + 1\n$$\n|After', { before: [obsidianMathJax] })
		const lines = () => view.contentDOM.querySelectorAll(':scope > .cm-line').length
		// Away from the block, no line of its own: the text after it follows it at once.
		expect(lines()).toBe(2)
		// ← from the line below: right after the block, which CodeMirror draws with a line below it for the cursor.
		view.dispatch({ selection: { anchor: view.state.selection.main.head - 1 } })
		expect(lines()).toBe(3)
		expect(lineAtCursor(view)).not.toBeNull()
		expect(shownMathJax(view)).toEqual([])
		typeInNote(view, 'x')
		expect(shown(view)).toBe('Before\n$$\n1 + 1\n$$\nx|\nAfter')
		view.destroy()
	})

	test('Enter below a block makes the line it is on and a new one; a composition starting there gets its line first', () => {
		const view = editor('Before\n$$\n1 + 1\n$$', { before: [obsidianMathJax] })
		clickAtEnd(view)
		expect(keyInNote(view, 'Enter')).toBe(true)
		expect(shown(view)).toBe('Before\n$$\n1 + 1\n$$\n\n|')
		view.destroy()

		const composing = editor('Before\n$$\n1 + 1\n$$', { before: [obsidianMathJax] })
		clickAtEnd(composing)
		composing.contentDOM.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }) as unknown as Event)
		expect(shown(composing)).toBe('Before\n$$\n1 + 1\n$$\n|')
		composing.destroy()

		// A composition's own steps are never moved (the browser loses track of them): here one right after the
		// block, as if it had begun without its line.
		const step = editor('Before\n$$\n1 + 1\n$$', { before: [obsidianMathJax] })
		clickAtEnd(step)
		step.dispatch({ changes: { from: step.state.doc.length, insert: 'é' }, userEvent: 'input.type.compose' })
		expect(step.state.doc.toString()).toBe('Before\n$$\n1 + 1\n$$é')
		step.destroy()
	})

	test('typing, Enter and compositions are unchanged elsewhere: after text, after a formula in a line, after a block left to Obsidian, inside a field’s formula', () => {
		for (const [marked, typed] of [
			['Plain text|', 'Plain textx|'],
			['Area $x$|', 'Area $x$x|'],
			['Text $$1+1$$| more', 'Text $$1+1$$x| more'],
			['Before\n$$\n\\color{red}{1}\n$$|', 'Before\n$$\n\\color{red}{1}\n$$x|']
		]) {
			const view = editor(marked, { before: [obsidianMathJax] })
			// Enter there is Obsidian's (none in the test editor), and a composition starts on the line as it is.
			expect([marked, keyInNote(view, 'Enter')]).toEqual([marked, false])
			view.contentDOM.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }) as unknown as Event)
			expect([marked, shown(view)]).toEqual([marked, marked])
			typeInNote(view, 'x')
			expect([marked, shown(view)]).toEqual([marked, typed])
			view.destroy()
		}
		// Below a block, a change that isn't the user's input (sync's, another plugin's) is written as it is, and so
		// is input that changes the note elsewhere.
		const synced = editor('Before\n$$\n1 + 1\n$$|', { before: [obsidianMathJax] })
		synced.dispatch({ changes: { from: synced.state.doc.length, insert: 'z' } })
		expect(synced.state.doc.toString()).toBe('Before\n$$\n1 + 1\n$$z')
		synced.destroy()
		const elsewhere = editor('Before\n$$\n1 + 1\n$$|', { before: [obsidianMathJax] })
		elsewhere.dispatch({ changes: { from: 0, insert: 'Q' }, userEvent: 'input.type' })
		expect(elsewhere.state.doc.toString()).toBe('QBefore\n$$\n1 + 1\n$$')
		elsewhere.destroy()
		// A read-only note: Enter below a block writes nothing.
		const readOnly = editor('Before\n$$\n1 + 1\n$$|', { before: [obsidianMathJax], readOnly: true })
		expect(keyInNote(readOnly, 'Enter')).toBe(false)
		expect(readOnly.state.doc.toString()).toBe('Before\n$$\n1 + 1\n$$')
		readOnly.destroy()
	})

	test('“Insert maths” and a palette pick on the line below a block start their formula on that line, its field open', async () => {
		const block = 'Before\n$$\n1 + 1\n$$'
		for (const [after, pick, written] of [
			['', undefined, '\n$$\n\n$$'],
			['', '\\frac{#?}{#?}', '\n$\\frac{}{}$'],
			['\nAfter', undefined, '\n$$\n\n$$'],
			['\nAfter', '\\frac{#?}{#?}', '\n$\\frac{}{}$']
		] as const) {
			const view = editor(`${block}${after}`, { before: [obsidianMathJax] })
			view.dispatch({ selection: { anchor: block.length }, userEvent: 'select.pointer' })
			const inserted = pick === undefined ? insertMaths(view) : insertLatex(view, pick)
			await settle()
			const label = `${JSON.stringify(after)} ${pick ?? 'Insert maths'}`
			expect([label, inserted, view.state.doc.toString()]).toEqual([label, true, `${block}${written}${after}`])
			// The note's cursor at the new formula, on the new line, and its field with the focus.
			expect([label, view.state.selection.main.head, focusIn(view), fieldsOf(view).length]).toEqual([label, block.length + 1, 'field', 1])
			view.destroy()
		}
	})

	test('in a table cell’s editor (no note), a lone block has no line below it, and typing and Enter after it stay Obsidian’s', async () => {
		const wrapper = window.document.createElement('div') as unknown as HTMLElement
		wrapper.className = 'table-cell-wrapper'
		body().appendChild(wrapper)
		const view = editor('$$x^2$$', { before: [obsidianMathJax], parent: wrapper })
		// (Known for one once CodeMirror has put it in its wrapper.)
		await settle()
		expect(lineAt(view, view.state.doc.length)).toBeNull()
		expect(keyInNote(view, 'Enter')).toBe(false)
		typeInNote(view, 'a')
		expect(view.state.doc.toString()).toBe('$$x^2$$a')
		view.destroy()
		wrapper.remove()
	})

	test('below a block in a list item, the new line starts with the item’s indentation (typing and Enter)', () => {
		const block = '- item\n  $$\n  1 + 1\n  $$'
		for (const [key, written] of [
			['x', '\n  x|'],
			['Enter', '\n  \n  |']
		]) {
			const view = editor(`${block}\n- next`, { before: [obsidianMathJax] })
			view.dispatch({ selection: { anchor: block.length } })
			expect([key, lineAtCursor(view)]).not.toEqual([key, null])
			if (key === 'Enter') keyInNote(view, key)
			else typeInNote(view, key)
			expect([key, shown(view)]).toEqual([key, `${block}${written}\n- next`])
			view.destroy()
		}
	})

	test('Backspace on the line below a block whose `$$` has spaces after it enters the block, as without them; Delete before one with spaces in front too', () => {
		for (const [marked, key, at] of [
			['Before\n$$\n1 + 1\n$$  |\nAfter', 'Backspace', 'end'],
			['Before\n|  $$\n1 + 1\n$$\nAfter', 'Delete', 'start']
		] as const) {
			const view = editor(marked, { before: [obsidianMathJax] })
			const text = view.state.doc.toString()
			expect([key, keyInNote(view, key)]).toEqual([key, true])
			const [field] = fieldsOf(view)
			expect([key, view.state.doc.toString(), field?.position]).toEqual([key, text, at === 'end' ? field?.lastOffset : 0])
			view.destroy()
		}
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

	test('Escape in a note’s field is MathLive’s (it starts LaTeX entry); where the editor asks, it leaves the field', async () => {
		const note = editor('Area $x$| now')
		keyInNote(note, 'ArrowLeft')
		const [inNote] = fieldsOf(note)
		await keyInField(inNote, 'Escape')
		// (While a field is open the note's cursor is at its formula's start: `cursorToFormula`.)
		expect(shown(note)).toBe('Area |$x$ now')
		expect(inNote.mode).toBe('latex')
		note.destroy()

		const drawing = editor('Area $x$| now', { before: [escapeLeavesField.of(true)] })
		keyInNote(drawing, 'ArrowLeft')
		const [field] = fieldsOf(drawing)
		await typeInField(field, '+1')
		await keyInField(field, 'Escape')
		expect(shown(drawing)).toBe('Area $x+1$| now')
		// In LaTeX entry, Escape stays MathLive's: it ends the entry, and the field stays open.
		keyInNote(drawing, 'ArrowLeft')
		const [again] = fieldsOf(drawing)
		again.mode = 'latex'
		await keyInField(again, 'Escape')
		expect(shown(drawing)).toBe('Area |$x+1$ now')
		// (Read past TypeScript's narrowing: the key changed it.)
		expect(again.mode as string).toBe('math')
		drawing.destroy()
	})

	test('Escape leaves a field in an editor inside one that asks for it (a table’s cell in a drawing’s text)', async () => {
		const drawing = editor('Text|', { before: [escapeLeavesField.of(true)] })
		const note = editor('Text|')
		for (const [outer, leaves] of [[drawing, true], [note, false]] as const) {
			// Obsidian's editor for one table cell, inside the text's editor, with only the plugins' extensions.
			// (In a widget there, which the outer editor leaves alone; here beside its content, for the same reason.)
			const cell = editor('Area $x$| now', { parent: outer.scrollDOM })
			keyInNote(cell, 'ArrowLeft')
			const [field] = fieldsOf(cell)
			await keyInField(field, 'Escape')
			// Left, the cursor after the formula; or MathLive's, which starts LaTeX entry.
			expect([shown(cell), field.mode]).toEqual(leaves ? ['Area $x$| now', 'math'] : ['Area |$x$ now', 'latex'])
			cell.destroy()
		}
		drawing.destroy()
		note.destroy()
	})

	test('→ out of an emptied formula deletes it and leaves the cursor where it was, also at the note’s end', async () => {
		for (const [marked, left] of [
			['Area | now', 'Area | now'],
			['Area |', 'Area |']
		]) {
			const view = editor(marked)
			// (As a browser does: focusing the note first closes the field, which deletes the emptied formula.)
			focusLeavesFieldsForNote(view)
			typeInNote(view, '$')
			typeInNote(view, '$')
			const [field] = fieldsOf(view)
			await keyInField(field, 'ArrowRight')
			expect([marked, shown(view)]).toEqual([marked, left])
			view.destroy()
		}
	})

	test('← out of a formula whose field changed it lands before it; → after it', async () => {
		for (const [key, left] of [
			['ArrowLeft', 'Area |$x+1$ now'],
			['ArrowRight', 'Area $x+1$| now']
		]) {
			const view = editor('Area $x$| now')
			focusLeavesFieldsForNote(view)
			keyInNote(view, 'ArrowLeft')
			const [field] = fieldsOf(view)
			await typeInField(field, '+1')
			field.position = key === 'ArrowLeft' ? 0 : field.lastOffset
			await keyInField(field, key)
			expect([key, shown(view)]).toEqual([key, left])
			view.destroy()
		}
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

	test('a press on static maths puts the caret at that spot of the maths, which the field draws elsewhere', () => {
		// happy-dom lays nothing out, so the boxes MathLive measures (`.ML__latex`) are set here, as measured in Obsidian:
		// the drawing's maths at (100, 50); an inline field's 5 px right and 6 px down; a display field's at the left,
		// where the drawing's is centred. An element off the page has no box, as in a browser: the drawing must be
		// measured before the cursor's move draws a formula starting its line anew. MathLive's own answer for a point
		// needs layout too, so it is a stand-in that keeps what it was asked.
		const asked: number[][] = []
		const stop = runtime.configureField((field) => {
			field.getOffsetFromPoint = (x: number, y: number) => {
				asked.push([x, y])
				return 7
			}
		})
		const elements = window.Element.prototype as unknown as { getBoundingClientRect(this: Element): DOMRect }
		const measure = elements.getBoundingClientRect
		let fieldMaths = { left: 0, top: 0 }
		elements.getBoundingClientRect = function () {
			if (!this.classList.contains('ML__latex') || !this.isConnected) return measure.call(this)
			const { left, top } = this.getRootNode() instanceof window.ShadowRoot ? fieldMaths : { left: 100, top: 50 }
			return { left, top, right: left + 52, bottom: top + 30, width: 52, height: 30, x: left, y: top, toJSON() {} } as DOMRect
		}
		try {
			for (const [note, field] of [
				['Area $\\dfrac12\\cdot\\dfrac34$ now|', { left: 105, top: 56 }],
				['Area\n$$\n\\dfrac12\\cdot\\dfrac34\n$$\nnow|', { left: 5, top: 56 }],
				['|Area\n$\\dfrac12\\cdot\\dfrac34$ now', { left: 105, top: 56 }]
			] as const) {
				asked.length = 0
				fieldMaths = field
				// Obsidian marks the cursor's line (`cm-active`) as CodeMirror's `highlightActiveLine` does.
				const view = editor(note, { before: [highlightActiveLine()] })
				view.focus()
				const drawn = hostsOf(view)[0].querySelector('.ML__latex')!
				// On the 3 of ¾: 25 px into the maths, its top 3 px above the maths' box (a numerator stands that high).
				drawn.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 125, clientY: 47 }) as unknown as Event)
				expect([note, asked, fieldsOf(view)[0]?.position]).toEqual([note, [[field.left + 25, field.top - 3]], 7])
				view.destroy()
			}
		} finally {
			elements.getBoundingClientRect = measure
			stop()
		}
	})

	test('a press on a formula starting its line opens its field from another line, which draws the formula anew as it becomes the active one', () => {
		// Obsidian marks the cursor's line (`cm-active`) as CodeMirror's `highlightActiveLine` does.
		for (const note of ['|Text\n\n$x+1$ after', '|Text\n\n$$\nx+1\n$$\nafter', '|Text\n\nbefore $x+1$ after']) {
			const view = editor(note, { before: [highlightActiveLine()] })
			view.focus()
			const pressed = hostsOf(view)[0]
			const event = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 })
			pressed.querySelector('.ML__latex')!.dispatchEvent(event as unknown as Event)
			const [field] = fieldsOf(view)
			expect([note, field?.hasFocus(), field?.isConnected, event.defaultPrevented]).toEqual([note, true, true, true])
			view.destroy()
		}
		// (Premise: the first's element was drawn anew as the press moved the cursor onto its line; the third's wasn't.)
		for (const [note, anew] of [
			['|Text\n\n$x+1$ after', true],
			['|Text\n\nbefore $x+1$ after', false]
		] as const) {
			const view = editor(note, { before: [highlightActiveLine()] })
			const before = hostsOf(view)[0]
			view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('$') } })
			expect([note, hostsOf(view)[0] !== before]).toEqual([note, anew])
			view.destroy()
		}
	})

	test('a pick for a field that closed goes into its formula at its caret, also where opening it draws the formula anew', async () => {
		// The palette's search took the focus, the field closed, and the note's cursor is on another line: opening the
		// field again moves the cursor onto the formula's line, which draws a formula starting it anew (see above).
		const view = editor('|Text\n$x$ after', { before: [highlightActiveLine()] })
		view.focus()
		const target = { host: hostsOf(view)[0], position: 1, anchor: null }
		expect(insertLatex(view, 'y', target)).toBe(true)
		await settle()
		expect([view.state.doc.toString(), target.host.isConnected]).toEqual(['Text\n$xy$ after', false])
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
	test('a word variable is one box: entered and left, the note is as it was; the arrows step over it', async () => {
		const view = editor('Area $\\mathit{budget}\\cdot 2$| now')
		expect(runtime.carries('\\mathit{budget}\\cdot 2')).toBe(true)
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		expect(field.getValue('latex')).toBe('\\oxidianName{budget}\\cdot2')
		field.position = field.lastOffset
		keyInNote(view, 'ArrowRight')
		expect(view.state.doc.toString()).toBe('Area $\\mathit{budget}\\cdot 2$ now')
		keyInNote(view, 'ArrowLeft')
		const [again] = fieldsOf(view)
		again.position = 0
		await keyInField(again, 'ArrowRight')
		await typeInField(again, 'x')
		expect(view.state.doc.toString()).toBe('Area $\\mathit{budget}x\\cdot2$ now')
		view.destroy()
	})

	test('Backspace takes a word variable’s box whole, as one step of the note’s undo', async () => {
		const view = editor('Area $2\\mathit{budget}$| now')
		keyInNote(view, 'ArrowLeft')
		await keyInField(fieldsOf(view)[0], 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $2$ now')
		undo(view)
		expect(view.state.doc.toString()).toBe('Area $2\\mathit{budget}$ now')
		view.destroy()
	})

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

	test('an edit in an augmented matrix keeps its column rule', async () => {
		const view = editor('Area |')
		// Dispatched: the `|` in it would be taken for the cursor (`editor`).
		view.dispatch({ changes: { from: 5, insert: '$\\begin{array}{c|c}1 & 2\\end{array}$' }, selection: { anchor: 5 } })
		keyInNote(view, 'ArrowRight')
		const [field] = fieldsOf(view)
		field.position = 1
		await typeInField(field, '9')
		expect(view.state.doc.toString()).toBe('Area $\\begin{array}{c|c}91 & 2\\end{array}$')
		view.destroy()
	})

	test('Backspace after a key of MathLive’s own keyboard deletes what it typed, not the letters typed before', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+ab')
		// What a keycap does: one of MathLive's commands, with no key of the field's.
		field.executeCommand(['insert', '\\alpha'])
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x+ab\\alpha$ now')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x+ab$ now')
		view.destroy()
	})

	test('Backspace after ordinary typing deletes one character (it isn’t a conversion to undo)', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+ab')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x+a$ now')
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

	test('the new field asks again whether the maths keyboard shows (a tablet’s keyboard may be off now)', () => {
		let touch = false
		const view = editor('Before\n$$\n\\begin{gather} a \\\\ b \\end{gather}\n$$\n|After', { mathsKeyboard: () => touch })
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('$$') } })
		keyInNote(view, 'ArrowRight')
		expect(fieldsOf(view)[0].mathVirtualKeyboardPolicy).toBe('manual')
		touch = true
		const from = view.state.doc.toString().indexOf('\\begin')
		view.dispatch({ changes: { from, to: view.state.doc.toString().indexOf('\n$$\nAfter'), insert: 'q' } })
		expect(fieldsOf(view)[0].mathVirtualKeyboardPolicy).toBe('auto')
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

describe('a pop-out window', () => {
	/** A note's editor in a window of its own, as a pop-out window has it (MathLive was loaded in the main one). */
	function popOut(marked: string) {
		const other = new (window.constructor as unknown as new () => typeof window)()
		expect(runtime.editsIn(other.document as unknown as Document)).toBe(false)
		expect(runtime.editsIn(window.document as unknown as Document)).toBe(true)
		return editor(marked, { parent: other.document.body as unknown as HTMLElement })
	}

	test('its formulas are drawn, and entered as LaTeX text: no field, the note’s cursor in the LaTeX', () => {
		const view = popOut('Area |$x^2$ now')
		expect(hostsOf(view).length).toBe(1)
		expect(keyInNote(view, 'ArrowRight')).toBe(true)
		expect(fieldsOf(view)).toEqual([])
		expect(shown(view)).toBe('Area $|x^2$ now')
		// The formula shows its text while the cursor is in it, as Obsidian's own does.
		expect(hostsOf(view).length).toBe(0)
		view.dispatch({ selection: { anchor: 0 } })
		expect(hostsOf(view).length).toBe(1)
		expect(keyInNote(view, 'ArrowRight')).toBe(false)
		view.dispatch({ selection: { anchor: 14 } })
		expect(keyInNote(view, 'ArrowLeft')).toBe(false)
		view.dispatch({ selection: { anchor: 10 } })
		expect(keyInNote(view, 'ArrowLeft')).toBe(true)
		expect(shown(view)).toBe('Area $x^2|$ now')
		view.destroy()
	})

	test('a new formula from `$$` has its empty group selected, to be typed over', () => {
		const view = popOut('Area |')
		typeInNote(view, '$')
		typeInNote(view, '$')
		expect(view.state.doc.toString()).toBe('Area ${}$')
		const { from, to } = view.state.selection.main
		expect(view.state.sliceDoc(from, to)).toBe('{}')
		typeInNote(view, 'x')
		expect(view.state.doc.toString()).toBe('Area $x$')
		view.destroy()
	})
})

describe('what a screen reader hears of a drawn formula', () => {
	/** The static drawing of an editor's first formula: its role and its label. */
	const heard = (view: View) => {
		const drawing = hostsOf(view)[0].firstElementChild
		return [drawing?.getAttribute('role'), drawing?.getAttribute('aria-label')]
	}

	test('a formula drawn where no field is open is `math`, labelled with its spoken form: as drawn, changed in the note, and when its field closes', async () => {
		const view = editor('Area $\\frac12$ and |')
		expect(heard(view)).toEqual(['math', 'half'])
		// Changed in the note (another device's edit): the same element, drawn again.
		const host = hostsOf(view)[0]
		view.dispatch({ changes: { from: 6, to: 13, insert: '\\sqrt{16}' } })
		expect([hostsOf(view)[0] === host, heard(view)]).toEqual([true, ['math', 'the square root of 16. End square root']])
		// Edited in its field, then left: drawn again from what the field wrote.
		view.dispatch({ selection: { anchor: view.state.doc.length - 5 } })
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.position = field.lastOffset
		await typeInField(field, '+1')
		await focusLeaves(view, field)
		expect([fieldsOf(view).length, heard(view)]).toEqual([0, ['math', 'the square root of 16. End square root plus 1']])
		view.destroy()
	})

	test('Obsidian shows no tooltip of that label on hover: the drawing opts out with `--no-tooltip`, as drawn and drawn again (mutant: the rule gone)', async () => {
		const view = editor('Area $\\frac12$ and |')
		/** Whether Obsidian's tooltip leaves the editor's first drawn formula alone: its `--no-tooltip`, as Obsidian reads it. */
		const noTooltip = () => {
			const drawing = hostsOf(view)[0].firstElementChild as HTMLElement
			return [drawing.getAttribute('aria-label'), window.getComputedStyle(drawing as never).getPropertyValue('--no-tooltip').trim()]
		}
		expect(noTooltip()).toEqual(['half', 'true'])
		view.dispatch({ changes: { from: 6, to: 13, insert: '\\sqrt{16}' } })
		expect(noTooltip()).toEqual(['the square root of 16. End square root', 'true'])
		view.destroy()
	})

	test('a formula MathLive can’t draw is its LaTeX as text, read as it is: no label', async () => {
		const mathlive = await importMathLive()
		const failing = await loadMathRuntime(async () => ({ ...mathlive, convertLatexToMarkup: () => { throw new Error('cannot draw') } }), styles)
		const consoleError = console.error
		console.error = () => {}
		const view = new EditorView({
			state: EditorState.create({
				doc: 'Area $x^2$ and ',
				extensions: [obsidianMaths, mathsEditorExtension({ runtime: failing, mathsKeyboard: () => false, mac: false, isLivePreview: () => true })]
			}),
			parent: body()
		})
		try {
			// (Premise: the drawing failed, so its text is the LaTeX.)
			expect(hostsOf(view)[0].textContent).toBe('x^2')
			expect(heard(view)).toEqual([null, null])
		} finally {
			view.destroy()
			console.error = consoleError
			failing.dispose()
		}
	})
})

describe('an editor’s own step in the making of its fields (`MathsWidgetContext.configureField`)', () => {
	test('runs on each field it opens, as the field is made: before its value, and before it is on the page (where it mounts)', async () => {
		const steps: [string, boolean][] = []
		const view = editor('Area $x$| and $y$ now', { configureField: (field) => steps.push([field.value, field.isConnected]) })
		expect(keyInNote(view, 'ArrowLeft')).toBe(true)
		await focusLeaves(view, fieldsOf(view)[0])
		view.dispatch({ selection: { anchor: 16 } })
		expect(keyInNote(view, 'ArrowLeft')).toBe(true)
		expect(steps).toEqual([
			['', false],
			['', false]
		])
		view.destroy()
	})

	test('and on a field made anew for the note’s value (an align environment undone)', async () => {
		let steps = 0
		const view = editor('Before\n$$\nq\n$$\n|After', { configureField: () => steps++ })
		view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('$$') } })
		keyInNote(view, 'ArrowRight')
		const [field] = fieldsOf(view)
		field.executeCommand('selectAll')
		field.insert('\\begin{align} a &= b \\\\ c &= d \\end{align}')
		await settle()
		await keyInField(field, 'z', { ctrlKey: true })
		// (Premise: the note's value took a new field.)
		expect(fieldsOf(view)[0] === field).toBe(false)
		expect(steps).toBe(2)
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

	test('the field has the page’s focus at once: what is typed straight after `$$` goes into it, never into the note', async () => {
		const view = editor('Area |')
		view.focus()
		typeInNote(view, '$')
		typeInNote(view, '$')
		// No waiting (the owner's keys came within MathLive's 60 ms): the next key goes where the focus is.
		expect(focusIn(view)).toBe('field')
		await typeWhereFocused(view, '123')
		expect(view.state.doc.toString()).toBe('Area $123$')
		expect(fieldsOf(view).map((field) => field.getValue('latex'))).toEqual(['123'])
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

	test('`$$` stays as typed on an empty line, after `\\$` or `$$`, inside `{{`, in code, after a formula, with a selection or several cursors, in a read-only note, and in Source mode', async () => {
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
			// (What an update queued runs before the next key: `emptyPairOpensField`.)
			await settle(0)
			expect(view.state.doc.toString()).not.toContain('{}')
			view.destroy()
		}
	})

	test('formulas typed by hand a key at a time stay as typed: display maths and its closing `$$`, after list and quote markers, in a table', async () => {
		for (const [before, typed] of [
			['Before\n', '$$E=mc^2$$'],
			['', '$$\nx+y\n$$'],
			['', '$$\nx+y$$'],
			['- ', '$$\nx\n$$'],
			['> ', '$$x$$'],
			['1. ', '$$x$$'],
			['> - [ ] ', '$$x$$'],
			['| a | b |\n| --- | --- |\n| c ', '$$x'],
			['Area ', '$x+y$ and $z$']
		]) {
			const view = editor('|')
			view.dispatch({ changes: { from: 0, insert: before }, selection: { anchor: before.length } })
			for (const key of typed) {
				typeInNote(view, key)
				// (What an update queued runs before the next key: `emptyPairOpensField`.)
				await settle(0)
			}
			expect(view.state.doc.toString()).toBe(before + typed)
			view.destroy()
		}
	})

	/**
	 * A stand-in for Easy Typing's rule "builtin-conv-formula" (6.0.10, the owner's): once a key has made `$$`
	 * before the cursor, its update listener writes `$|$` there, dispatching from inside the listener, with a
	 * user event of its own that is no `input` (`EasyTyping.change`). Registered before the maths editor, as
	 * Obsidian loads it before Oxidian in the owner's vault.
	 */
	const easyTyping = EditorView.updateListener.of((update) => {
		if (!update.docChanged || update.transactions.some((tr) => tr.isUserEvent('EasyTyping') || tr.isUserEvent('undo') || tr.isUserEvent('redo'))) return
		const at = update.state.selection.main.head
		if (update.state.sliceDoc(at - 2, at) !== '$$' || update.state.sliceDoc(at, at + 1) === '$') return
		update.view.dispatch({ changes: { from: at - 2, to: at, insert: '$$' }, selection: { anchor: at - 1 }, userEvent: 'EasyTyping.change' })
	})

	/** A plugin that pairs `$` as it is typed: `$|$`, in the key's own transaction (not after `$`). */
	const autoPair = EditorView.inputHandler.of((view, from, to, text) => {
		if (text !== '$' || from !== to || view.state.sliceDoc(from - 1, from) === '$') return false
		view.dispatch({ changes: { from, insert: '$$' }, selection: { anchor: from + 1 }, userEvent: 'input.type' })
		return true
	})

	/** Types `$$` into a note as keys, each a task of its own, and lets what the last one queued run. */
	async function typeDollars(view: View) {
		for (const key of '$$') {
			typeInNote(view, key)
			await settle(0)
		}
	}

	test('an empty pair `$|$` another plugin writes around the cursor (Easy Typing’s `$$`) opens a field, on an empty line, after `- ` and after `> `', async () => {
		for (const [line, opened] of [
			['|', '${}$'],
			['- |', '- ${}$'],
			['> |', '> ${}$'],
			['Area |', 'Area ${}$']
		]) {
			const view = editor(line, { before: [easyTyping] })
			await typeDollars(view)
			expect([line, view.state.doc.toString()]).toEqual([line, opened])
			const [field] = fieldsOf(view)
			expect([line, focusIn(view)]).toEqual([line, 'field'])
			await typeWhereFocused(view, '1')
			expect(view.state.doc.toString()).toBe(opened.replace('{}', '1'))
			view.destroy()
		}
	})

	test('one undo straight after gives back the pair as the other plugin wrote it, `$|$`, with no `{}` left, and leaves it so', async () => {
		const view = editor('- |', { before: [easyTyping] })
		await typeDollars(view)
		const [field] = fieldsOf(view)
		await keyInField(field, 'z', { ctrlKey: true })
		expect([shown(view), fieldsOf(view).length]).toEqual(['- $|$', 0])
		// (The undo is no new pair: nothing opens again.)
		await settle()
		expect(shown(view)).toBe('- $|$')
		view.destroy()
	})

	test('a redo that writes a pair back with the cursor in it gives back what the user had: it stays `$|$`', async () => {
		const view = editor('Area |')
		// A pair written, and the cursor moved on before anything opened it (CodeMirror's redo puts the cursor
		// back where the change left it only after such a move: its `selectionsAfter`).
		view.dispatch({ changes: { from: 5, insert: '$$' }, selection: { anchor: 6 }, userEvent: 'EasyTyping.change' })
		view.dispatch({ selection: { anchor: 7 }, userEvent: 'select' })
		await settle()
		undo(view)
		expect(shown(view)).toBe('Area |')
		redo(view)
		// (Premise: the redo wrote the pair around the cursor.)
		expect(shown(view)).toBe('Area $|$')
		await settle()
		expect([shown(view), fieldsOf(view).length]).toEqual(['Area $|$', 0])
		view.destroy()
	})

	/**
	 * A note `- `, synced as sync binds a note in one segment (`editor-binding.ts`, `configure`): its text a
	 * Y.Text, its undo Yjs's (which joins what is done within 500 ms), with Easy Typing's stand-in.
	 */
	function syncedNote() {
		const ytext = new Y.Doc().getText()
		ytext.insert(0, '- ')
		const undoManager = new Y.UndoManager(ytext)
		const sync = [
			yCollab(ytext, new Awareness(ytext.doc!), { undoManager }),
			Prec.highest(keymap.of(yUndoManagerKeymap)),
			EditorState.transactionExtender.of((tr) => (tr.annotation(ySyncAnnotation) ? { annotations: Transaction.addToHistory.of(false) } : null))
		]
		const view = editor('- |', { before: [...sync, easyTyping], startUndoStep: () => undoManager.stopCapturing() })
		return { view, ytext }
	}

	/** The undo key pressed in the note (its own keymaps, as the field's Ctrl+Z runs them). */
	const undoKeyInNote = (view: View) => runScopeHandlers(view, new window.KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true }) as unknown as KeyboardEvent, 'editor')

	test('in a synced note (Yjs’s undo, which joins what is done within 500 ms), one undo straight after gives back the pair too', async () => {
		const { view, ytext } = syncedNote()
		await typeDollars(view)
		expect(view.state.doc.toString()).toBe('- ${}$')
		await keyInField(fieldsOf(view)[0], 'z', { ctrlKey: true })
		await settle()
		expect([view.state.doc.toString(), ytext.toString(), fieldsOf(view).length]).toEqual(['- $$', '- $$', 0])
		view.destroy()
	})

	test('a pair another plugin writes in one transaction with the key (an auto-pair), and a `$` typed against a `$` already there', async () => {
		let view = editor('|', { before: [autoPair] })
		typeInNote(view, '$')
		await settle(0)
		expect(view.state.doc.toString()).toBe('${}$')
		expect(focusIn(view)).toBe('field')
		view.destroy()
		// One side typed, the other the opening `$` of a formula: that formula is left alone.
		view = editor('Area |$x$')
		typeInNote(view, '$')
		await settle(0)
		expect(view.state.doc.toString()).toBe('Area $$x$')
		view.destroy()
	})

	test('a pair written where no field would open, or not by the note’s own editing, stays as written', async () => {
		/** A note, its options, and how the pair is written around the cursor. */
		const kept = (insert: string, at: number) => ({ changes: { from: at, insert }, selection: { anchor: at + 1 } })
		const cases: [string, EditorOptions, (view: View) => void][] = [
			['Area |', { livePreview: false }, (view) => view.dispatch({ ...kept('$$', 5), userEvent: 'EasyTyping.change' })],
			['Area |', { readOnly: true }, (view) => view.dispatch({ ...kept('$$', 5), userEvent: 'EasyTyping.change' })],
			['Code `|`', {}, (view) => view.dispatch({ ...kept('$$', 6), userEvent: 'EasyTyping.change' })],
			['Total {{Note|', {}, (view) => view.dispatch({ ...kept('$$', 12), userEvent: 'EasyTyping.change' })],
			// Another device's change, or the disk's (sync keeps them out of the undo history).
			['Area |', {}, (view) => view.dispatch({ ...kept('$$', 5), annotations: Transaction.addToHistory.of(false) })],
			// The cursor moved between two `$` already there.
			['Area $$|', {}, (view) => view.dispatch({ selection: { anchor: 6 } })],
			// A pair at each of two cursors (one field can't take both).
			[
				'Area | and ',
				{},
				(view) =>
					view.dispatch({
						changes: [
							{ from: 5, insert: '$$' },
							{ from: 10, insert: '$$' }
						],
						selection: EditorSelection.create([EditorSelection.cursor(6), EditorSelection.cursor(13)], 0),
						userEvent: 'EasyTyping.change'
					})
			],
			// A selection, its head between the two `$`.
			['Area |', {}, (view) => view.dispatch({ changes: { from: 5, insert: '$$' }, selection: EditorSelection.range(5, 6), userEvent: 'EasyTyping.change' })]
		]
		for (const [marked, options, write] of cases) {
			const view = editor(marked, options)
			write(view)
			await settle(0)
			expect([marked, view.state.doc.toString().includes('{}'), fieldsOf(view).length]).toEqual([marked, false, 0])
			view.destroy()
		}
	})

	// The owner's choice: Easy Typing's third `$` made a display block of its `$|$` at a line's start; the pair
	// now opens a field, so `$` as the field's first key makes the block (`dollarMakesBlock`).
	test('`$` typed first into the new empty field of a pair alone on its line makes a display block, its field open, inside the line’s list item or quote', async () => {
		for (const [line, block] of [
			['|', '$$\n\n$$'],
			['- |', '- $$\n  \n  $$'],
			['> |', '> $$\n> \n> $$']
		]) {
			const view = editor(line, { before: [easyTyping] })
			await typeDollars(view)
			await typeWhereFocused(view, '$')
			await settle()
			expect([line, view.state.doc.toString()]).toEqual([line, block])
			const [field] = fieldsOf(view)
			expect([line, field?.defaultMode, focusIn(view)]).toEqual([line, 'math', 'field'])
			await typeWhereFocused(view, 'x')
			expect(view.state.doc.toString()).toBe(block.replace(/\$\$\n([^\n]*)\n/, (_, start: string) => `$$\n${start}x\n`))
			view.destroy()
		}
	})

	test('one undo after the display block gives back the pair, `$|$`', async () => {
		const view = editor('- |', { before: [easyTyping] })
		await typeDollars(view)
		await typeWhereFocused(view, '$')
		await settle()
		expect(view.state.doc.toString()).toBe('- $$\n  \n  $$')
		await keyInField(fieldsOf(view)[0], 'z', { ctrlKey: true })
		await settle()
		expect([shown(view), fieldsOf(view).length]).toEqual(['- $|$', 0])
		view.destroy()
	})

	test('a `$` key with Ctrl (a shortcut), or while an input method composes, makes no block', async () => {
		for (const modifiers of [{ ctrlKey: true }, { isComposing: true }]) {
			const view = editor('- |', { before: [easyTyping] })
			await typeDollars(view)
			pressInField(fieldsOf(view)[0], '$', modifiers)
			await settle()
			expect([JSON.stringify(modifiers), view.state.doc.toString().includes('\n')]).toEqual([JSON.stringify(modifiers), false])
			view.destroy()
		}
	})

	test('where the note’s undo key takes nothing back (bound to something else), the empty formula itself becomes the block', async () => {
		let pressed = 0
		const elsewhere = Prec.highest(
			keymap.of([
				{
					key: 'Mod-z',
					run: () => {
						pressed++
						return true
					}
				}
			])
		)
		const view = editor('- |', { before: [elsewhere, easyTyping] })
		await typeDollars(view)
		await typeWhereFocused(view, '$')
		await settle()
		// The start was undone through the note's own undo key, once (here bound to something else).
		expect([pressed, view.state.doc.toString(), focusIn(view)]).toEqual([1, '- $$\n  \n  $$', 'field'])
		view.destroy()
	})

	test('in a synced note, the block is undone through Yjs’s undo: once gives back `$|$`, twice what was there before the `$$`', async () => {
		const { view, ytext } = syncedNote()
		await typeDollars(view)
		await typeWhereFocused(view, '$')
		await settle()
		expect([view.state.doc.toString(), ytext.toString()]).toEqual(['- $$\n  \n  $$', '- $$\n  \n  $$'])
		await keyInField(fieldsOf(view)[0], 'z', { ctrlKey: true })
		await settle()
		expect([shown(view), ytext.toString()]).toEqual(['- $|$', '- $$'])
		undoKeyInNote(view)
		await settle()
		expect([view.state.doc.toString(), ytext.toString()]).toEqual(['- ', '- '])
		view.destroy()
	})

	test('a start that was no pair’s, or a note changed since the start, has its empty formula replaced: no other step is undone', async () => {
		// "Insert maths" over a selection of spaces on an empty line: a new formula alone on its line, no pair's.
		let view = editor('   ')
		view.dispatch({ selection: EditorSelection.range(0, 3) })
		expect(insertMaths(view)).toBe(true)
		expect(view.state.doc.toString()).toBe('   ${}$')
		await typeWhereFocused(view, '$')
		await settle()
		expect([view.state.doc.toString(), focusIn(view)]).toEqual(['   $$\n   \n   $$', 'field'])
		view.destroy()
		// `x` put in and taken out again without a key (the maths keyboard's buttons), each its own undo step.
		view = editor('- |', { before: [easyTyping] })
		await typeDollars(view)
		const [field] = fieldsOf(view)
		try {
			field.insert('x')
			await settle()
			expect(view.state.doc.toString()).toBe('- $x$')
			// (Past the history's 500 ms, so the removal is a step of its own.)
			setSystemTime(new Date(Date.now() + 1000))
			field.executeCommand('deleteBackward')
			await settle()
			expect(view.state.doc.toString()).toBe('- ${}$')
		} finally {
			setSystemTime()
		}
		await typeWhereFocused(view, '$')
		await settle()
		expect([view.state.doc.toString(), focusIn(view)]).toEqual(['- $$\n  \n  $$', 'field'])
		view.destroy()
	})

	test('a note made read-only after the field opened gets no block', async () => {
		const view = editor('- |', { before: [easyTyping] })
		await typeDollars(view)
		view.dispatch({ effects: readOnlySwitch.reconfigure(EditorState.readOnly.of(true)) })
		await typeWhereFocused(view, '$')
		await settle()
		expect(view.state.doc.toString()).toBe('- ${}$')
		view.destroy()
	})

	test('in an editor that holds no note (`editsNote`: a spreadsheet cell), `$` typed first into the new empty field is the field’s: no block', async () => {
		const view = editor('|', { before: [easyTyping, editsNote.of(false)] })
		await typeDollars(view)
		// (Premise: the pair opened its field, alone on its line, as where the block is made.)
		expect([view.state.doc.toString(), focusIn(view)]).toEqual(['${}$', 'field'])
		await typeWhereFocused(view, '$')
		await settle()
		expect([view.state.doc.toString().includes('\n'), fieldsOf(view).length, focusIn(view)]).toEqual([false, 1, 'field'])
		view.destroy()
	})

	test('`startInlineFormula` writes an empty inline formula in place of what it is given and opens its field, at a line’s start too; one undo gives back what was there', async () => {
		const view = editor('|')
		typeInNote(view, '$')
		// (Premise: `$$` at a line's start is left to a display block.)
		expect(view.state.doc.toString()).toBe('$')
		expect(startInlineFormula(view, 0, 1)).toBe(true)
		expect([shown(view), focusIn(view)]).toEqual(['|${}$', 'field'])
		await typeWhereFocused(view, '2')
		expect(view.state.doc.toString()).toBe('$2$')
		view.destroy()

		// The `$` just typed stays a step of its own: the start never joins it.
		const undone = editor('Area |')
		typeInNote(undone, '$')
		expect(startInlineFormula(undone, 5, 6)).toBe(true)
		expect(undone.state.doc.toString()).toBe('Area ${}$')
		await keyInField(fieldsOf(undone)[0], 'z', { ctrlKey: true })
		await settle()
		expect([shown(undone), fieldsOf(undone).length]).toEqual(['Area $|', 0])
		undone.destroy()
	})

	test('`startInlineFormula` writes nothing where no field would open: a read-only editor, Source mode, code, other maths', async () => {
		/** A note, its options, and the range the formula would replace. */
		const cases: [string, EditorOptions, number, number][] = [
			['$|', { readOnly: true }, 0, 1],
			['$|', { livePreview: false }, 0, 1],
			['Code `$|`', {}, 6, 7],
			['Area $x + |$', {}, 9, 9]
		]
		for (const [marked, options, from, to] of cases) {
			const view = editor(marked, options)
			const before = view.state.doc.toString()
			expect([marked, startInlineFormula(view, from, to), view.state.doc.toString()]).toEqual([marked, false, before])
			view.destroy()
		}
	})

	test('without Easy Typing (a plugin pairing `$` as it is typed), `$` in the new empty field makes the block too', async () => {
		const view = editor('|', { before: [autoPair] })
		typeInNote(view, '$')
		await settle(0)
		expect(focusIn(view)).toBe('field')
		await typeWhereFocused(view, '$')
		await settle()
		expect(view.state.doc.toString()).toBe('$$\n\n$$')
		view.destroy()
	})

	test('`$` is the field’s as before in a sentence, before text on its line, after another first key, and in a formula already there', async () => {
		/** What each case is, the note with its new formula's field open, and how that field was opened. */
		const cases: [string, string, Extension, (view: View) => Promise<void>][] = [
			// A block would split the line.
			['in a sentence', 'Area |', autoPair, async (view) => typeInNote(view, '$')],
			['in a sentence, by `$$`', 'Area |', easyTyping, typeDollars],
			['before text', '|then', autoPair, async (view) => typeInNote(view, '$')],
			// The `$` is no longer the first key.
			[
				'after a key taken back',
				'- |',
				easyTyping,
				async (view) => {
					await typeDollars(view)
					await typeWhereFocused(view, 'x')
					await keyInField(fieldsOf(view)[0], 'Backspace')
				}
			],
			// No formula was just started: an empty one already in the note, entered with the arrow keys.
			['a formula already there', '|${}$', [], async (view) => void keyInNote(view, 'ArrowRight')],
			// A formula just started, alone on its line, but not empty: a palette pick (as long as `${}$`), a template.
			['a pick just made', '|', [], async (view) => void insertLatex(view, 'xy')],
			['a template just picked', '|', [], async (view) => void insertLatex(view, '\\frac{#?}{#?}')]
		]
		for (const [name, marked, plugin, open] of cases) {
			const view = editor(marked, { before: [plugin] })
			await open(view)
			await settle(0)
			const before = view.state.doc.toString()
			// (Premise: a field is open on the new formula.)
			expect([name, focusIn(view)]).toEqual([name, 'field'])
			await typeWhereFocused(view, '$')
			await settle()
			const after = view.state.doc.toString()
			// The field took the `$` (as maths, `\$`), and no block was made.
			expect([name, after.includes('\\$'), after.includes('\n')]).toEqual([name, true, false])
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

	test('“Insert maths” on an empty line in a list or a quote writes the block inside it', async () => {
		for (const [marked, written] of [
			['- Item\n  |', '- Item\n  $$\n  \n  $$'],
			['- a\n  - b\n    |', '- a\n  - b\n    $$\n    \n    $$'],
			['- Item\n\t|', '- Item\n\t$$\n\t\n\t$$'],
			['- |', '- $$\n  \n  $$'],
			['> |', '> $$\n> \n> $$']
		]) {
			const view = editor(marked)
			expect([marked, insertMaths(view)]).toEqual([marked, true])
			expect(view.state.doc.toString()).toBe(written)
			const [field] = fieldsOf(view)
			await typeInField(field, 'y')
			// What is typed goes on the block's middle line, after its marks.
			expect(view.state.doc.toString()).toBe(written.replace(/\$\$\n([^\n]*)\n/, (_, start: string) => `$$\n${start}y\n`))
			view.destroy()
		}
	})
})
