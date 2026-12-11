import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'

/*
	The note editor's `{{` pairing (`braceAutoClose`) in a real CodeMirror editor on happy-dom's DOM: typed
	text goes through the editor's input handlers as CodeMirror sends it, Backspace through its keymap.
*/

// A real editor needs a DOM: happy-dom's, as globals, before CodeMirror's view is loaded.
const window = new Window()
Object.assign(globalThis, {
	window,
	document: window.document,
	navigator: window.navigator,
	MutationObserver: window.MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
const { EditorView, runScopeHandlers } = await import('@codemirror/view')
const { EditorSelection, EditorState } = await import('@codemirror/state')
const { StreamLanguage } = await import('@codemirror/language')
const { tags } = await import('@lezer/highlight')
const { braceAutoClose, BraceSuggest, supplyBraceVariables } = await import('./brace-editor')
const { scan } = await import('./scan')
const { evaluateNote } = await import('./evaluate')

/** A language whose `` `…` `` spans are `inlineCode` nodes, as Markdown's inline code is to `isInCode`. */
const inlineCode = StreamLanguage.define({
	token(stream) {
		if (stream.match(/^`[^`]*`?/)) return 'inlineCode'
		stream.next()
		return null
	},
	tokenTable: { inlineCode: tags.monospace }
})

/** An editor holding `marked` with the caret at each `|`, the pairing on (or off with `on`). */
function editor(marked: string, options: { on?: boolean; readOnly?: boolean } = {}) {
	const carets: number[] = []
	let doc = ''
	for (const part of marked.split('|')) {
		if (doc || carets.length || part !== marked) carets.push(doc.length)
		doc += part
	}
	carets.shift()
	const state = EditorState.create({
		doc,
		selection: EditorSelection.create(carets.map((at) => EditorSelection.cursor(at))),
		extensions: [EditorState.allowMultipleSelections.of(true), EditorState.readOnly.of(!!options.readOnly), inlineCode, braceAutoClose(() => options.on ?? true)]
	})
	return new EditorView({ state, parent: window.document.body as unknown as HTMLElement })
}

/** Types `text` at the main caret as CodeMirror does: its input handlers first, then plain insertion. Returns whether one took it. */
function type(view: InstanceType<typeof EditorView>, text: string): boolean {
	const { from, to } = view.state.selection.main
	const insert = () => view.state.update({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } })
	for (const handler of view.state.facet(EditorView.inputHandler)) if (handler(view, from, to, text, insert)) return true
	view.dispatch(insert())
	return false
}

/** Backspace through the editor's keymap; whether a binding took it. */
const backspace = (view: InstanceType<typeof EditorView>) => runScopeHandlers(view, new window.KeyboardEvent('keydown', { key: 'Backspace' }) as unknown as KeyboardEvent, 'editor')

/** The text with `|` at the main caret. */
const shown = (view: InstanceType<typeof EditorView>) => {
	const text = view.state.doc.toString()
	const at = view.state.selection.main.head
	return `${text.slice(0, at)}|${text.slice(at)}`
}

describe('`{{` in a note’s editor', () => {
	test('the second `{` brings `}}`, `}` steps over, Backspace takes both pairs', () => {
		const view = editor('Total: {|')
		expect(type(view, '{')).toBe(true)
		expect(shown(view)).toBe('Total: {{|}}')
		type(view, '$')
		type(view, 'x')
		expect(type(view, '}')).toBe(true)
		expect(type(view, '}')).toBe(true)
		expect(shown(view)).toBe('Total: {{$x}}|')

		const empty = editor('a {{|}}')
		expect(backspace(empty)).toBe(true)
		expect(shown(empty)).toBe('a |')
	})

	test('a calculation holding a reference types out without a doubled `}}`', () => {
		const view = editor('|')
		for (const key of '{{=ROUND({{$a}}, 2)}}') type(view, key)
		expect(shown(view)).toBe('{{=ROUND({{$a}}, 2)}}|')
	})

	test('not with the setting off, in code, with several carets, read-only, or while an input method composes', () => {
		expect(type(editor('{|', { on: false }), '{')).toBe(false)
		expect(type(editor('`{|`'), '{')).toBe(false)
		expect(type(editor('{| and {|'), '{')).toBe(false)
		expect(type(editor('{|', { readOnly: true }), '{')).toBe(false)
		const composing = editor('{|')
		Object.defineProperty(composing, 'composing', { get: () => true })
		expect(type(composing, '{')).toBe(false)
	})

	test('Backspace in Vim’s normal mode moves left as Vim does; in its insert mode it takes both pairs', () => {
		const normal = editor('{{|}}')
		Object.assign(normal, { cm: { state: { vim: { insertMode: false } } } })
		expect(backspace(normal)).toBe(false)
		const insert = editor('{{|}}')
		Object.assign(insert, { cm: { state: { vim: { insertMode: true } } } })
		expect(backspace(insert)).toBe(true)
	})
})

/**
 * The `{{` list for an editor holding `marked` (the cursor at its `|`): `BraceSuggest` on a stand-in for
 * Obsidian's editor around the real CodeMirror view, with a note evaluated as Variables evaluates one.
 */
function listed(view: InstanceType<typeof EditorView>): string[] {
	const doc = () => view.state.doc.toString()
	const editor = {
		cm: view,
		getLine: (line: number) => view.state.doc.line(line + 1).text,
		getValue: doc,
		posToOffset: (pos: { line: number; ch: number }) => view.state.doc.line(pos.line + 1).from + pos.ch
	}
	const service = {
		scan: (text: string) => scan(text),
		evaluate: (noteScan: ReturnType<typeof scan>) => evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false }),
		frontmatterOf: () => ({})
	}
	const plugin = { app: {}, settings: { data: { variables: { enabled: true } } } }
	const suggest = new BraceSuggest(plugin as never, service as never)
	const head = view.state.selection.main.head
	const line = view.state.doc.lineAt(head)
	const end = { line: line.number - 1, ch: head - line.from }
	return suggest.getSuggestions({ editor, end, start: end, query: '', file: null } as never).map((entry) => `${entry.label} ${entry.detail}`)
}

describe('the `{{` list in a note’s editor', () => {
	test('the variables assigned above the cursor, valued there', () => {
		expect(listed(editor('$a = 2\n\n{{$|}}\n\n$b = 3'))).toEqual(['$a 2'])
	})

	test('in a drawing text: what its editor is given, handed the text’s own variables to value with the rest', () => {
		const view = editor('$t = 4\n\n{{$|}}')
		const handed: unknown[] = []
		supplyBraceVariables(view, (own) => {
			handed.push(own)
			return [{ name: 'price', value: '5' }, ...own.map((v) => ({ ...v, value: `${v.value}!` }))]
		})
		expect(listed(view)).toEqual(['$price 5', '$t 4!'])
		expect(handed).toEqual([[{ name: 't', value: '4' }]])
	})
})
