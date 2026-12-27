import { afterAll, expect, mock, spyOn, test } from 'bun:test'
import { closedAlone, closedThenQuit, closedWhile, closings, pluginStandIn, type NoteKind } from '../../testing/closing-panes'
import { playedSlowly, savesBeforeLive, savesOfNewPanes, savesOfTwoPanes, type SlowKind } from '../../testing/slow-disk'
import { allClosedAtOnce, closedThenReplaced, quitWhileClosing, quitWhileSaving, quitWhileTyping, readsOfTwoPanes } from '../../testing/two-panes'
import { TextFileViewStandIn } from '../../testing/text-file-view'
import { drawingBlock, readDrawingNote, writeDrawingNote, type ParsedDrawing } from './format'
import type { DrawingElement } from './model'

/*
	A drawing closed on her device while he goes on drawing, or whose saves take their time (`testing/closing-panes.ts`,
	`testing/slow-disk.ts`), through the real view, client and server: every stroke is there, once, on every device.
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
	/** A stroke drawn here, or taken out. */
	draw(id: string, out = false) {
		const { elements } = this.drawing
		this.drawing = { ...this.drawing, elements: out ? elements.filter((one) => one.id !== id) : [...elements, stroke(id)] }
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

const drawingNote: NoteKind & SlowKind = {
	path: 'Sketch.md',
	start: `---\noxidian-drawing: true\n---\n${drawingBlock({ version: 1, elements: [stroke('first')] })}\n`,
	names: (text) => readDrawingNote(text).drawing.elements.map(({ id }) => id),
	put(text, id) {
		const { drawing } = readDrawingNote(text)
		return writeDrawingNote(text, { ...drawing, elements: [...drawing.elements, stroke(id)] })
	},
	async open(app, file) {
		const view = new DrawingView({ app } as never, pluginStandIn(app) as never, {} as never, { openAsMarkdown() {} })
		const session = SessionStandIn.last
		await view.onOpen()
		await (view as unknown as TextFileViewStandIn).loadFile(file)
		return { view: view as unknown as TextFileViewStandIn, add: (id) => session.draw(id), remove: (id) => session.draw(id, true), types: (id) => void (session.finishTyping = () => ((session.finishTyping = null), session.draw(id))), has: (id) => session.drawing.elements.some((one) => one.id === id) }
	}
}

// Mutants killed: Obsidian's own close left out of the view's (the waiting save then runs after it); the waiting save, or a
// last one behind an earlier one, writes what the pane had over what came since. (That the save after a close that failed reads
// the file first is seen in `view.test.ts`: here it is written only over what the pane knows, and reads it then.)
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

// Mutant killed: another pane's save, landed late, taken for an edit from outside.
test.each([...savesOfTwoPanes, ...savesBeforeLive, ...savesOfNewPanes])('$when: every stroke stays as they left it, on every device', async (slow) => {
	const { have, want } = await playedSlowly(drawingNote, slow)
	expect(have).toEqual(want)
}, 30_000)

// Mutants killed: one pane taking in once more what the other did; a save forgotten as its pane is let go of; a read taken for
// new though the other pane went on meanwhile.
test.each([...readsOfTwoPanes])('$when: every stroke stays as they left it, on every device', async (slow) => {
	const { have, want } = await playedSlowly(drawingNote, slow)
	expect(have).toEqual(want)
}, 30_000)

// Mutants killed: Obsidian gone while the save after a close that failed is being written; or before it was asked for.
test.each([['the save after that is being written', quitWhileSaving], ['the last save is still being tried', quitWhileClosing]] as const)('closed while another program holds the file, and Obsidian quits as %s: it is saved', async (_, quits) => {
	expect(await quits(drawingNote)).toEqual(['first', 'hers1'])
}, 30_000)

// Mutant killed: lost without a word, as nothing failed.
test('closed while another program holds the file, and that puts another file in its place: she is told', async () => {
	notices.length = 0
	await closedThenReplaced(drawingNote, ({ file }: { file: { deleted?: boolean } }) => file)
	expect(notices).toHaveLength(1)
}, 30_000)

// Mutant killed: left to Obsidian's own save as it quits, which knows of no typing.
test.each([['', true], [', without sync', false]] as const)('Obsidian quits while she is still typing in it%s: that is saved too', async (_, live) => {
	expect(await quitWhileTyping(drawingNote, live)).toEqual(['first', 'hers1'])
}, 30_000)

// Mutant killed: a save under way taken for what the file holds, against which another pane's save took out what was typed last.
test('she closes one, two or three panes of it at once, in any order, their saves landing early or late: all of hers is in it, and what she took out isn’t', async () => {
	expect(await allClosedAtOnce(drawingNote)).toEqual([])
}, 60_000)
