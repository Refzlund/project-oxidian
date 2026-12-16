import { expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { MarkdownView } from 'obsidian'

/*
	`EditorBindings` over a real CodeMirror editor (happy-dom) in a stand-in Markdown leaf, bound to a stand-in
	live note: the editor's read-only state follows the note's level, also when the level arrives after binding.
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
const { EditorView } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const Y = await import('yjs')
const { Awareness } = await import('y-protocols/awareness')
const { EditorBindings } = await import('./editor-binding')

/** A live note in one segment, whose level can change after it was opened (`setLevel`). */
function liveNote(text: string) {
	const doc = new Y.Doc()
	const ytext = doc.getText('content')
	ytext.insert(0, text)
	const levelFns: (() => void)[] = []
	const note = {
		fileId: 'f',
		doc,
		text: ytext,
		segments: () => [ytext],
		keys: () => ['f'],
		onLayout() {},
		onClosed() {},
		onLevel: (fn: () => void) => levelFns.push(fn),
		awareness: new Awareness(new Y.Doc()),
		level: 'edit' as 'edit' | 'read',
		close() {}
	}
	return {
		note,
		setLevel(level: 'edit' | 'read') {
			note.level = level
			for (const fn of levelFns) fn()
		}
	}
}

test("a reader who opened a note offline gets a read-only editor once the server's level arrives", async () => {
	const live = liveNote('Hello\n')
	const engine = { openNote: async () => live.note }
	const bindings = new EditorBindings({} as never, () => engine as never)
	const cm = new EditorView({ state: EditorState.create({ doc: 'Hello\n', extensions: [bindings.extension()] }), parent: window.document.body as unknown as HTMLElement })
	const view = Object.assign(Object.create(MarkdownView.prototype), { file: { path: 'Note.md' }, editor: { cm } })
	;(bindings as unknown as { app: unknown }).app = { workspace: { getLeavesOfType: () => [{ view }] } }
	await bindings.refresh()
	expect(cm.state.readOnly).toBe(false)
	live.setLevel('read')
	expect(cm.state.readOnly).toBe(true)
	// Still bound to the note (not unbound and not bound twice): a change in it reaches the editor.
	live.note.text.insert(0, 'Hi. ')
	expect(cm.state.doc.toString()).toBe('Hi. Hello\n')
	live.setLevel('edit')
	expect(cm.state.readOnly).toBe(false)
	bindings.unbindAll()
	cm.destroy()
})
