/*
	For tests: a real CodeMirror editor with the maths editor, on happy-dom, with MathLive's real browser
	build, and the ways a user's keys and focus reach it. The parser is a stand-in for Obsidian's: it marks
	formulas with the same token classes Obsidian's HyperMD layer gives them (`formatting-math-begin` …
	`formatting-math-end`, `math-block` for `$$`, `hmd-codeblock` in code blocks, `inline-code` in
	backticks), which is all the editor reads.

	→ GOTCHA: MathLive reads a keystroke by its `code` (the physical key) and `shiftKey`, not only its
	  `key`: a `<` sent without `code: 'Comma', shiftKey: true` breaks its model. `typeInField` sends the
	  US layout's.
*/

import { importMathLive, settle, useTestDom, window } from './test-dom'

useTestDom()
const { EditorView, runScopeHandlers } = await import('@codemirror/view')
const { Compartment, EditorSelection, EditorState } = await import('@codemirror/state')
const { StreamLanguage } = await import('@codemirror/language')
const { history } = await import('@codemirror/commands')
const { Tag } = await import('@lezer/highlight')
const { mathsEditorExtension } = await import('./live-preview')
const { fieldIn, mathsClass } = await import('./field-widget')
const { dollarDollar, emptyPairOpensField } = await import('./insert-maths')
const { mathsEditorCss } = await import('./maths-css')
const { loadMathRuntime } = await import('./mathlive-runtime')

/** An editor in the tests. */
export type View = InstanceType<typeof EditorView>
/** A maths field in the tests. */
export type Field = NonNullable<ReturnType<typeof fieldIn>>
type Extension = import('@codemirror/state').Extension
type Runtime = Awaited<ReturnType<typeof loadMathRuntime>>

/** The stand-in parser's state. */
interface MathsState {
	/** The delimiter of the formula being read, or null outside maths. */
	math: '$' | '$$' | null
	code: boolean
}

const classNames = ['formatting', 'formatting-math', 'formatting-math-begin', 'formatting-math-end', 'math', 'math-block', 'hmd-codeblock', 'inline-code']
const classes = (...list: string[]) => list.sort().join(' ')

/** Obsidian's maths tokens, simplified: `$…$` closes on its line, `$$…$$` may span lines, fences and backticks are code. */
export const obsidianMaths = StreamLanguage.define<MathsState>({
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

/** Stand-ins for the stylesheets the runtime puts into a document. */
export const testStyles = { fontCss: '@font-face{font-family:KaTeX_Main;src:url(data:font/woff2;base64,AA==)}', staticCss: '.ML__latex{}', editorCss: mathsEditorCss }

/** The runtime every test editor shares (MathLive loaded once). */
export const runtime: Runtime = await loadMathRuntime(importMathLive, testStyles)

/** How an editor is set up. */
export interface EditorOptions {
	/** Extensions before the maths editor's (stand-ins for Obsidian's and sync's). */
	before?: Extension[]
	readOnly?: boolean
	livePreview?: boolean
	/** Where the editor goes (the page's body by default): a table cell's wrapper, say. */
	parent?: HTMLElement
	/** Whether a field shows the maths keyboard (`MathsWidgetContext.mathsKeyboard`); never by default. */
	mathsKeyboard?: () => boolean
	/** The fields' hold on Obsidian's hotkeys (`MathsWidgetContext.scope`); none by default. */
	scope?: import('./field-scope').FieldScope
	/** Ends the note's undo step in sync's history (`MathsEditorConfig.startUndoStep`); none by default. */
	startUndoStep?: (view: View) => void
	/** The editor's own step in the making of each field (`MathsWidgetContext.configureField`); none by default. */
	configureField?: (field: Field) => void
}

/** Switches a test editor's read-only state. */
export const readOnlySwitch = new Compartment()

/**
 * @description An editor with the maths editor, holding `marked`.
 * → GOTCHA: the FIRST `|` is the cursor, so a note holding a `|` of its own (`\begin{array}{c|c}`, a
 *   table) needs the cursor marked before it, or the note dispatched in.
 * @param marked - the note, the cursor at `|` (at the end without one)
 */
export function editor(marked: string, options: EditorOptions = {}): View {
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
			mathsEditorExtension({
				runtime,
				mathsKeyboard: options.mathsKeyboard ?? (() => false),
				mac: false,
				scope: options.scope,
				isLivePreview,
				startUndoStep: options.startUndoStep,
				configureField: options.configureField
			}),
			dollarDollar(),
			emptyPairOpensField()
		]
	})
	return new EditorView({ state, parent: options.parent ?? (window.document.body as unknown as HTMLElement) })
}

/** The test document's body, typed as the DOM's. */
export const body = () => window.document.body as unknown as HTMLElement

/** The formulas Oxidian draws in an editor, in order. */
export const hostsOf = (view: View): HTMLElement[] => [...view.contentDOM.querySelectorAll<HTMLElement>(`.${mathsClass}`)]

/** The fields open in an editor, in order. */
export const fieldsOf = (view: View): Field[] => hostsOf(view).map((host) => fieldIn(host)!).filter(Boolean)

/** MathLive's keyboard sink: where a real keystroke in the field lands. */
export const sinkOf = (field: Field) => field.shadowRoot!.querySelector('.ML__keyboard-sink') as unknown as HTMLElement

/** The physical key and Shift of a character on a US keyboard, as a browser reports them. */
const usKeys: Record<string, [code: string, shift: boolean]> = {
	'<': ['Comma', true],
	'>': ['Period', true],
	'!': ['Digit1', true],
	$: ['Digit4', true],
	'=': ['Equal', false],
	'+': ['Equal', true],
	'-': ['Minus', false],
	_: ['Minus', true],
	'~': ['Backquote', true],
	'.': ['Period', false],
	',': ['Comma', false],
	'(': ['Digit9', true],
	')': ['Digit0', true],
	'/': ['Slash', false],
	'^': ['Digit6', true],
	'*': ['Digit8', true],
	'\\': ['Backslash', false],
	' ': ['Space', false]
}

/** A keyboard event's `code` and `shiftKey` for a key: a character on a US keyboard, or a named key as it is. */
function physical(key: string): { code: string; shiftKey: boolean } {
	const known = usKeys[key]
	if (known) return { code: known[0], shiftKey: known[1] }
	if (/^[a-z]$/i.test(key)) return { code: `Key${key.toUpperCase()}`, shiftKey: key !== key.toLowerCase() }
	if (/^\d$/.test(key)) return { code: `Digit${key}`, shiftKey: false }
	return { code: key, shiftKey: false }
}

/**
 * @description Types into a focused field as a browser would: each key a task of its own, `keydown` on its
 * keyboard sink (after Shift's own `keydown` for a character that needs it), then, unless that was handled
 * (a conversion, a fraction), `keypress` and `input` with the character, then `keyup`. Waits for
 * MathLive's deferred notifications (`setTimeout`) only at the end, or after each key with `settleEach`.
 */
export async function typeInField(field: Field, text: string, settleEach = false) {
	for (const key of text) {
		// Each keystroke is a task of its own: what a field queued as a microtask (its `mount`) has run.
		await Promise.resolve()
		const sink = sinkOf(field)
		const keys = { key, ...physical(key), bubbles: true, composed: true, cancelable: true }
		if (keys.shiftKey) sink.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true, bubbles: true, composed: true, cancelable: true }) as unknown as Event)
		const down = new window.KeyboardEvent('keydown', keys)
		sink.dispatchEvent(down as unknown as Event)
		if (!down.defaultPrevented) {
			sink.dispatchEvent(new window.KeyboardEvent('keypress', keys) as unknown as Event)
			sink.textContent = key
			sink.dispatchEvent(new window.InputEvent('input', { data: key, inputType: 'insertText', bubbles: true, composed: true }) as unknown as Event)
		}
		sink.dispatchEvent(new window.KeyboardEvent('keyup', keys) as unknown as Event)
		if (settleEach) await settle()
	}
	await settle()
}

/** The keys held with a key (and whether an input method is composing). */
export type KeyModifiers = { ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean }

/** A key on a focused field's sink (arrows, Backspace, shortcuts), without waiting for anything. */
export function pressInField(field: Field, key: string, modifiers: KeyModifiers = {}) {
	const down = new window.KeyboardEvent('keydown', { key, ...physical(key), bubbles: true, composed: true, cancelable: true, ...modifiers })
	// (happy-dom's KeyboardEvent takes no isComposing from its init.)
	if (modifiers.isComposing) Object.defineProperty(down, 'isComposing', { value: true })
	return sinkOf(field).dispatchEvent(down as unknown as Event)
}

/** A key on a focused field's sink, down and up, then MathLive's deferred notifications. */
export async function keyInField(field: Field, key: string, modifiers: KeyModifiers = {}) {
	pressInField(field, key, modifiers)
	sinkOf(field).dispatchEvent(new window.KeyboardEvent('keyup', { key, ...physical(key), bubbles: true, composed: true, ...modifiers }) as unknown as Event)
	await settle()
}

/**
 * @description The `focusout` a browser sends when the focus leaves a field for the note: at the field, from
 * where it bubbles to the widget's element. happy-dom never moves the focus out of a shadow root
 * (`field.focus()` doesn't even change `activeElement`), so it sends none.
 */
export async function focusLeaves(view: View, field: Field) {
	view.focus()
	field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: view.contentDOM as never }) as unknown as Event)
	await settle()
}

/**
 * @description Makes the note's `focus()` send the focused field's `focusout` first, as a browser does when
 * the focus moves from a field (in the note or floating) to the note; happy-dom sends none (see
 * `focusLeaves`). For the editor's whole life.
 * @param view - the editor
 */
export function focusLeavesFieldsForNote(view: View) {
	const content = view.contentDOM
	const focus = content.focus.bind(content)
	content.focus = (options?: FocusOptions) => {
		const focused = [...(window.document.querySelectorAll('math-field') as unknown as Iterable<Field>)].find((field) => field.hasFocus())
		focused?.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: content as never }) as unknown as Event)
		focus(options)
	}
}

/** A key through the note editor's keymap; whether a binding took it. */
export const keyInNote = (view: View, key: string) =>
	runScopeHandlers(view, new window.KeyboardEvent('keydown', { key }) as unknown as KeyboardEvent, 'editor')

/**
 * Types `text` at the note's cursor as CodeMirror does: its input handlers first, then plain insertion, as
 * the user's typing (`input.type`, CodeMirror's user event for it).
 */
export function typeInNote(view: View, text: string) {
	const { from, to } = view.state.selection.main
	const insert = () => view.state.update({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' })
	for (const handler of view.state.facet(EditorView.inputHandler)) if (handler(view, from, to, text, insert)) return
	view.dispatch(insert())
}

/** The note's text with `|` at the cursor. */
export const shown = (view: View) => {
	const text = view.state.doc.toString()
	const at = view.state.selection.main.head
	return `${text.slice(0, at)}|${text.slice(at)}`
}

/** A field on its own on the page, mounted, for what MathLive does by itself. */
export async function looseField(): Promise<Field> {
	const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
	body().appendChild(field)
	await settle()
	return field
}
