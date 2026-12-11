import { describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'
import { Window } from 'happy-dom'

// Obsidian's Live Preview flag, always on (as the other formatting tests: Bun shares module mocks between files).
const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
mock.module('obsidian', () => ({
	editorLivePreviewField: livePreview,
	editorInfoField: livePreview,
	setIcon: () => {},
	Menu: class {},
	Modal: class {},
	Notice: class {},
	TFile: class {},
	TFolder: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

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
const { Decoration, EditorView, WidgetType } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const { dragSelectionWithImages, dragsSelection } = await import('./drag-selection')

const doc = 'top\n\n![[pic.gif]]\ncap\n\nend'

/** The embed as Obsidian draws it: a widget holding an image, which (like Obsidian's) ignores events. */
class Embed extends WidgetType {
	toDOM() {
		const span = window.document.createElement('span')
		span.appendChild(window.document.createElement('img'))
		return span as unknown as HTMLElement
	}
}
const embed = EditorView.decorations.of(Decoration.set([Decoration.replace({ widget: new Embed() }).range(doc.indexOf('![['), doc.indexOf('\ncap'))]))

/** An editor with `anchor..head` selected, and a drag started on the embedded image. */
function dragImage(anchor: number, head: number) {
	const view = new EditorView({
		state: EditorState.create({ doc, selection: { anchor, head }, extensions: [dragSelectionWithImages, embed] }),
		parent: window.document.body as unknown as HTMLElement
	})
	// (Not CodeMirror's own spacer images beside the widget: on those, its own drag handling runs.)
	const img = view.contentDOM.querySelector('img:not(.cm-widgetBuffer)')!
	let reachedWindow = false
	const listener = () => (reachedWindow = true)
	window.addEventListener('dragstart', listener)
	// What the browser puts on a drag of an image: its address, as a URL and as HTML. (happy-dom's drag event is a
	// plain Event, so the data is attached by hand.)
	const event = new window.Event('dragstart', { bubbles: true })
	const data = new window.DataTransfer()
	data.setData('text/uri-list', 'app://x/pic.gif')
	data.setData('text/html', '<img src="app://x/pic.gif">')
	// (The browser may also add the image itself as a file, which Obsidian would import as a copy.)
	data.items.add(new window.File(['gif'], 'pic.gif', { type: 'image/gif' }))
	Object.defineProperty(event, 'dataTransfer', { value: data })
	img.dispatchEvent(event as unknown as Event)
	window.removeEventListener('dragstart', listener)
	const dragged = (view as unknown as { inputState: { draggedContent: { from: number; to: number } | null } }).inputState.draggedContent
	view.destroy()
	return { reachedWindow, dragged, data }
}

describe('dragging a selection that holds an image', () => {
	test('a drag starting on the image inside the selection moves the selection, and Obsidian never sees it', () => {
		const { reachedWindow, dragged } = dragImage(doc.indexOf('![['), doc.indexOf('\n\nend'))
		expect(reachedWindow).toBe(false)
		expect(dragged).toMatchObject({ from: doc.indexOf('![['), to: doc.indexOf('\n\nend') })
	})

	test('the drag carries only the selected text, not the image the browser offered (Obsidian would drop that instead)', () => {
		const { data } = dragImage(doc.indexOf('![['), doc.indexOf('\n\nend'))
		expect(data.getData('text/uri-list')).toBe('')
		expect(data.getData('text/html')).toBe('')
		expect(data.files.length).toBe(0)
		expect(data.getData('text/plain')).toBe(doc.slice(doc.indexOf('![['), doc.indexOf('\n\nend')))
		expect(data.effectAllowed).toBe('copyMove')
	})

	test('a drag outside the selection keeps what the browser offered', () => {
		const { data } = dragImage(0, 3)
		expect(data.getData('text/uri-list')).toBe('app://x/pic.gif')
		expect(data.files.length).toBe(1)
	})

	test('a drag on an image outside the selection is left to Obsidian', () => {
		expect(dragImage(0, 3).reachedWindow).toBe(true)
	})

	test('an image starting where the selection ends is outside it', () => {
		const state = EditorState.create({ doc, selection: { anchor: 0, head: doc.indexOf('![[') } })
		expect(dragsSelection(state, doc.indexOf('![['))).toBe(false)
		expect(dragsSelection(state, 0)).toBe(true)
	})
})
