import { afterAll, expect, mock, spyOn, test } from 'bun:test'
import { closedAlone, closedThenQuit, closedWhile, closings, pluginStandIn, type NoteKind } from '../../testing/closing-panes'
import { TextFileViewStandIn } from '../../testing/text-file-view'
import { drawingBlock, readDrawingNote, type ParsedDrawing } from './format'
import type { DrawingElement } from './model'

/*
	A drawing closed on her device while he goes on drawing, through the real view, client and server
	(`testing/closing-panes.ts`): every stroke is there, once, on every device.
*/

/** The session, without runes: the drawing shown, and a change made in the editor. */
class SessionStandIn {
	drawing: ParsedDrawing = { version: 1, elements: [] }
	file: string | null = null
	path: string | null = null
	finishTyping: (() => void) | null = null
	static last: SessionStandIn
	constructor(
		public host: unknown,
		public onChange: (drawing: ParsedDrawing) => void
	) {
		SessionStandIn.last = this
	}
	/** A stroke drawn here. */
	draw(id: string) {
		this.drawing = { ...this.drawing, elements: [...this.drawing.elements, stroke(id)] }
		this.onChange(this.drawing)
	}
}

const preloaded = await import('obsidian')
/** Every notice shown. */
const notices: string[] = []
mock.module('obsidian', () => ({
	...preloaded,
	TextFileView: TextFileViewStandIn,
	Component: class {},
	Scope: class {
		register() {}
	},
	Notice: class {
		containerEl = { classList: { add() {} }, ownerDocument: { createElement: () => ({ addEventListener() {} }) }, insertBefore() {} }
		messageEl = { addEventListener() {} }
		constructor(message: string) {
			notices.push(message)
		}
		hide() {}
	},
	setIcon: () => {},
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
mock.module('./mount', () => ({ mountDrawing: () => () => {} }))
const realSession = await import('./session.svelte')
mock.module('./session.svelte', () => ({ ...realSession, DrawingSession: SessionStandIn }))
const { DrawingView } = await import('./view')

const stroke = (id: string): DrawingElement => ({ id, type: 'rectangle', x: 0, y: 0, w: 10, h: 10 }) as DrawingElement

// (What the console gets are the saves that fail here.)
const said = spyOn(console, 'error').mockImplementation(() => {})
afterAll(() => said.mockRestore())

const drawingNote: NoteKind = {
	path: 'Sketch.md',
	start: `---\noxidian-drawing: true\n---\n${drawingBlock({ version: 1, elements: [stroke('first')] })}\n`,
	names: (text) => readDrawingNote(text).drawing.elements.map(({ id }) => id),
	async open(app, file) {
		const view = new DrawingView({ app } as never, pluginStandIn(app) as never, {} as never, { openAsMarkdown() {} })
		const session = SessionStandIn.last
		await view.onOpen()
		await (view as unknown as TextFileViewStandIn).loadFile(file)
		return { view: view as unknown as TextFileViewStandIn, add: (id) => session.draw(id), has: (id) => session.drawing.elements.some((one) => one.id === id) }
	}
}

// Mutants killed: Obsidian's own close left out of the view's (the waiting save then runs after it); the save after a close
// that failed writes without reading the file first; the waiting save, or a last one behind an earlier one, writes what the
// pane had over what came since.
test.each([...closings])('she closes it $when: every stroke stays, and she is told nothing', async (closing) => {
	notices.length = 0
	const { have, want } = await closedWhile(drawingNote, closing)
	expect(have).toEqual(want)
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: the save waiting for her change left to run, while the file is still held, in place of the second try.
test('without sync, long after a change of hers and while another program holds the file for a moment: it is saved after, and she is told nothing', async () => {
	notices.length = 0
	expect(await closedAlone(drawingNote)).toEqual(['first', 'hers1'])
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: left to the save that waits two seconds.
test('without sync, closed right after a change of hers, and Obsidian quits at once: it is saved', async () => {
	expect(await closedThenQuit(drawingNote)).toEqual(['first', 'hers1'])
}, 30_000)
