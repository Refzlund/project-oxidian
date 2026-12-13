import { describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'
import { Window } from 'happy-dom'
import { reply, startThread } from '@oxidian/comments/ops'
import { appendLines, findSections, readLines } from '@oxidian/comments/section'

/*
	Comments written into a note from a drawing or spreadsheet shown inside it (`note-comments.ts`), against a
	real editor (happy-dom): with the note open, nothing they write enters its undo, without sync (CodeMirror's
	history) or with it (two Y.Docs, yCollab and Yjs's undo, through `writeUntrackedTo`); a read-only note
	refuses; with no editor open, the note is written on disk.
*/

// (As the note host's tests: Bun shares module mocks between files, so the names its imports reach for.)
const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
class MarkdownViewStandIn {
	constructor(
		public file: { path: string },
		public editor: { cm: unknown }
	) {}
}
mock.module('obsidian', () => ({
	editorLivePreviewField: livePreview,
	editorInfoField: livePreview,
	MarkdownView: MarkdownViewStandIn,
	setIcon: () => {},
	Menu: class {},
	Modal: class {},
	Notice: class {},
	TFile: class {},
	TFolder: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const window = new Window()
Object.assign(globalThis, {
	window,
	Window,
	document: window.document,
	navigator: window.navigator,
	MutationObserver: window.MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
const { EditorView } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const { history, undo } = await import('@codemirror/commands')
const Y = await import('yjs')
const { Awareness } = await import('y-protocols/awareness')
const { yCollab } = await import('y-codemirror.next')
const { writeUntrackedTo } = await import('../sync/editor-binding')
const { noteEditorRefusal, writeNoteComments } = await import('./note-comments')
/** The note host's refusal for a read-only note (`noteStateRefusal`). */
const readOnlyNote = 'This note is read-only.'
type View = InstanceType<typeof EditorView>

const me = { by: 'p1', name: 'Ada' }
const them = { by: 'p2', name: 'Bo' }
let ids = 0
const makeId = () => `id${String(++ids).padStart(6, '0')}`

/** A note holding an `oxidian-drawing` block, as the block's comments find it. */
const NOTE = 'Plan\n\n```oxidian-drawing\n{"type":"header","version":1}\n```\n'

/** A plugin whose vault holds `Plan.md` (on disk: `disk`), open in `view` when given, with sync's bindings when given. */
function pluginWith(view: View | null, bindings?: { writeUntracked(cm: View, edits: readonly { from: number; to: number; insert: string }[]): void; startUndoStep(cm: View): void }) {
	const disk = { text: NOTE, writes: 0 }
	const file = { path: 'Plan.md' }
	const app = {
		workspace: { getLeavesOfType: () => (view ? [{ view: new MarkdownViewStandIn(file, { cm: view }) }] : []) },
		vault: {
			getFileByPath: (path: string) => (path === file.path ? file : null),
			process: async (_file: unknown, change: (text: string) => string) => {
				disk.writes++
				disk.text = change(disk.text)
				return disk.text
			}
		}
	}
	return { plugin: { app, sync: bindings ? { bindings } : undefined } as never, disk }
}

/** The section edits the store makes for a new thread (`FileThreads.start`), and its id. */
function newThread(text: string) {
	const { threadId, lines } = startThread(me, text, '2026-12-12T10:00:00.000Z', makeId)
	return { thread: threadId, section: (current: string) => [appendLines(current, lines)] }
}

/** The section edits for a reply by `author` (`FileThreads.reply`). */
const replying = (thread: string, text: string, author = me) => (current: string) => [appendLines(current, [reply(author, thread, text, '2026-12-12T10:05:00.000Z', makeId)])]

/** Messages in the text's comments section. */
const messages = (text: string) => readLines(text).flatMap((line) => (line.type === 'message' ? [line.text] : []))

/** Every line of the text that is JSON is a line of a comments section: none is left as note text. */
function expectReadable(text: string) {
	expect(findSections(text)).toHaveLength(1)
	expect(text.split('\n').filter((line) => line.startsWith('{"id"'))).toHaveLength(readLines(text).length)
}

/** Types `text` at the end of the note's first line, as the keyboard does. */
function typeAtFirstLineEnd(view: View, text: string) {
	const at = view.state.doc.line(1).to
	view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' })
}

describe('a block’s comments, with the note open in an editor (mutant: written as an ordinary editor change)', () => {
	test('without sync: undo in the note takes back the typing, never the new thread or a reply', async () => {
		const view = new EditorView({ state: EditorState.create({ doc: NOTE, extensions: [history()] }), parent: window.document.body as unknown as HTMLElement })
		const { plugin, disk } = pluginWith(view)

		const { thread, section } = newThread('First')
		const written = await writeNoteComments(plugin, 'Plan.md', section)
		expect(written).toBe(view.state.doc.toString())
		typeAtFirstLineEnd(view, '!')
		await writeNoteComments(plugin, 'Plan.md', replying(thread, 'A reply'))

		undo(view)
		undo(view)
		undo(view)
		const text = view.state.doc.toString()
		expect(text.split('\n')[0]).toBe('Plan')
		expect(messages(text)).toEqual(['First', 'A reply'])
		expectReadable(text)
		// (Never on disk while the note is open: the editor saves it.)
		expect(disk.writes).toBe(0)
		view.destroy()
	})

	test('with sync: Yjs’s undo takes back neither the thread nor a reply, and a collaborator’s reply is never left as bare JSON', async () => {
		const mine = new Y.Doc()
		const theirs = new Y.Doc()
		mine.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(theirs, update, 'remote'))
		theirs.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(mine, update, 'remote'))
		const ytext = mine.getText('note')
		ytext.insert(0, NOTE)
		const undoManager = new Y.UndoManager(ytext)
		const extensions = [yCollab(ytext, new Awareness(mine), { undoManager })]
		const view = new EditorView({ state: EditorState.create({ doc: NOTE, extensions }), parent: window.document.body as unknown as HTMLElement })
		const bindings = { writeUntracked: (cm: View, edits: readonly { from: number; to: number; insert: string }[]) => writeUntrackedTo(cm, ytext, edits), startUndoStep: () => undoManager.stopCapturing() }
		const { plugin } = pluginWith(view, bindings)
		const theirText = theirs.getText('note')

		// The review's case: the block's first comment, a collaborator's reply inside its section, ours, then Ctrl+Z twice.
		const { thread, section } = newThread('First')
		await writeNoteComments(plugin, 'Plan.md', section)
		const at = appendLines(theirText.toString(), []).from
		theirText.insert(at, `${JSON.stringify(reply(them, thread, 'Theirs', '2026-12-12T10:04:00.000Z', makeId))}\n`)
		await writeNoteComments(plugin, 'Plan.md', replying(thread, 'Ours'))
		expect(view.state.doc.toString()).toBe(theirText.toString())

		undoManager.undo()
		undoManager.undo()
		for (const text of [view.state.doc.toString(), theirText.toString()]) {
			expect(messages(text)).toEqual(['First', 'Theirs', 'Ours'])
			expectReadable(text)
		}
		view.destroy()
	})
})

describe('a read-only note (mutant: a share this person may only read taking comments from a block)', () => {
	test('refuses, as the note host does, and writes nothing', async () => {
		const view = new EditorView({ state: EditorState.create({ doc: NOTE, extensions: [history(), EditorState.readOnly.of(true)] }), parent: window.document.body as unknown as HTMLElement })
		const { plugin, disk } = pluginWith(view)
		const { app } = plugin as unknown as { app: never }
		expect(noteEditorRefusal(app, 'Plan.md')).toBe(readOnlyNote)
		await expect(writeNoteComments(plugin, 'Plan.md', newThread('First').section)).rejects.toThrow(readOnlyNote)
		expect(view.state.doc.toString()).toBe(NOTE)
		expect(disk.writes).toBe(0)
		view.destroy()
	})

	test('an editable note open, or none open: nothing refuses', () => {
		const view = new EditorView({ state: EditorState.create({ doc: NOTE }), parent: window.document.body as unknown as HTMLElement })
		expect(noteEditorRefusal((pluginWith(view).plugin as unknown as { app: never }).app, 'Plan.md')).toBeNull()
		expect(noteEditorRefusal((pluginWith(null).plugin as unknown as { app: never }).app, 'Plan.md')).toBeNull()
		view.destroy()
	})
})

describe('a note no editor shows', () => {
	test('is written on disk', async () => {
		const { plugin, disk } = pluginWith(null)
		const written = await writeNoteComments(plugin, 'Plan.md', newThread('First').section)
		expect(disk.writes).toBe(1)
		expect(written).toBe(disk.text)
		expect(messages(disk.text)).toEqual(['First'])
	})

	test('one that can’t be found refuses', async () => {
		const { plugin } = pluginWith(null)
		await expect(writeNoteComments(plugin, 'Gone.md', newThread('First').section)).rejects.toThrow('can’t be found'.replace('’', "'"))
	})
})
