import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'

/*
	`createTextEditor` on a stand-in for Obsidian's Markdown editor class (found, as in the app, through a
	throwaway embed from `app.embedRegistry`), around a real CodeMirror view on happy-dom's DOM.
*/

// A real editor needs a DOM: happy-dom's, as globals, before CodeMirror's view is loaded.
const window = new Window()
Object.assign(globalThis, {
	window,
	document: window.document,
	activeDocument: window.document,
	navigator: window.navigator,
	MutationObserver: window.MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
const { EditorView } = await import('@codemirror/view')
const { createTextEditor } = await import('./markdown-editor')
const { suppliedBraceVariables } = await import('../variables/brace-editor')
const { escapeLeavesField } = await import('../maths-editor/escape-leaves-field')

/** Obsidian's Markdown editor class, as far as `createTextEditor` uses it. */
class MarkdownEditorStandIn {
	editor: { cm: InstanceType<typeof EditorView> }
	constructor(_app: unknown, container: HTMLElement) {
		// As Obsidian's does: its extensions are built in its constructor (see markdown-editor.ts).
		this.editor = { cm: new EditorView({ parent: container, extensions: this.buildLocalExtensions() }) }
	}
	set(text: string) {
		const { cm } = this.editor
		cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: text } })
	}
	onUpdate() {}
	buildLocalExtensions() {
		return []
	}
	destroy() {
		this.editor.cm.destroy()
	}
}
/** The class of an embed's editor, whose base `createTextEditor` takes. */
class EmbedEditMode extends MarkdownEditorStandIn {}

const app = {
	embedRegistry: {
		embedByExtension: {
			md: () => ({
				editable: false,
				editMode: undefined as object | undefined,
				load() {},
				unload() {},
				showEditor() {
					this.editMode = Object.create(EmbedEditMode.prototype)
				}
			})
		}
	},
	vault: { getFileByPath: () => null },
	workspace: { on: () => ({}), offref() {}, activeEditor: null }
}

/** A container as Obsidian's DOM helpers give elements (`empty`, which closing the editor calls). */
function container(): HTMLElement {
	const el = window.document.createElement('div') as unknown as HTMLElement & { empty(): void }
	el.empty = () => el.replaceChildren()
	return el
}

describe('a drawing text’s editor', () => {
	test('is given what a `{{` in it reads from the rest of the note, as the drawing says', () => {
		const variables = (own: { name: string; value: string }[]) => [{ name: 'price', value: '5' }, ...own]
		const opened = createTextEditor(app as never, container(), { value: 'Price: ', sourcePath: 'Note.md', onUpdate() {}, onDone() {}, variables })
		expect(opened).not.toBeNull()
		expect(suppliedBraceVariables(opened!.view)).toBe(variables)
		opened!.destroy()
	})

	test('Escape in a maths field leaves the field, so the next one ends editing (`escapeLeavesField`)', () => {
		const opened = createTextEditor(app as never, container(), { value: '$x$', sourcePath: 'Note.md', onUpdate() {}, onDone() {} })
		expect(opened!.view.state.facet(escapeLeavesField)).toBe(true)
		opened!.destroy()
	})

	test('a text editor given nothing (the hidden one formatting is done in) lists from its own text alone', () => {
		const opened = createTextEditor(app as never, container(), { value: '', sourcePath: 'Note.md', onUpdate() {}, onDone() {} })
		expect(suppliedBraceVariables(opened!.view)).toBeUndefined()
		opened!.destroy()
	})
})
