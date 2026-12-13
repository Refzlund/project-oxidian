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
const { writeUntrackedTo } = await import('../../sync/editor-binding')
const { noteEditorRefusal, NotOnDevice, writeNoteComments } = await import('./note-comments')
const { claimWrite } = await import('../claim-local')
const { registerCommentRenames } = await import('./note-renames')
const { claimEdits } = await import('@oxidian/comments/claim')
const { TFile } = await import('obsidian')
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
function pluginWith(
	view: View | null,
	bindings?: { writeUntracked(cm: View, edits: readonly { from: number; to: number; insert: string }[]): void; startUndoStep(cm: View): void },
	engine?: { placeholderOf(path: string): unknown; placeholderMayChange(path: string): boolean; downloadNow(path: string): Promise<boolean> }
) {
	const disk = { text: view ? view.state.doc.toString() : NOTE, writes: 0 }
	const file = { path: 'Plan.md' }
	const events: Record<string, (file: unknown, oldPath: string) => void> = {}
	const app = {
		workspace: { getLeavesOfType: () => (view ? [{ view: new MarkdownViewStandIn(file, { cm: view }) }] : []) },
		vault: {
			getFileByPath: (path: string) => (path === file.path ? file : null),
			getMarkdownFiles: () => [file],
			cachedRead: async () => (view ? view.state.doc.toString() : disk.text),
			on: (name: string, callback: (file: unknown, oldPath: string) => void) => ((events[name] = callback), {}),
			process: async (_file: unknown, change: (text: string) => string) => {
				disk.writes++
				disk.text = change(disk.text)
				return disk.text
			}
		}
	}
	const sync = bindings || engine ? { bindings: bindings ?? { writeUntracked: (cm: View, edits: readonly { from: number; to: number; insert: string }[]) => writeUntrackedTo(cm, null, edits), startUndoStep: () => {} }, engine } : undefined
	return { plugin: { app, sync, register: () => {}, registerEvent: () => {} } as never, disk, events }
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

/** A note whose comments were written before sync (`local`), and link to `Old plan`. */
const LOCAL_NOTE = `Plan\n\n<!-- oxidian-comments\n${JSON.stringify({ id: 'tttttt01', type: 'thread', by: 'local', name: 'Ada', at: '2026-12-12T10:00:00.000Z' })}\n${JSON.stringify({ id: 'mmmmmm01', type: 'message', thread: 'tttttt01', by: 'local', name: 'Ada', at: '2026-12-12T10:00:00.000Z', text: 'See [[Old plan]]' })}\n-->\n`

describe('claiming and renames write an open note through its editor, outside undo (mutant: `vault.process`)', () => {
	test('claiming: Ctrl+Z in the note can’t put the lines back to `local`', async () => {
		const view = new EditorView({ state: EditorState.create({ doc: LOCAL_NOTE, extensions: [history()] }), parent: window.document.body as unknown as HTMLElement })
		const { plugin, disk } = pluginWith(view)
		typeAtFirstLineEnd(view, '!')
		await claimWrite(plugin)('Plan.md', (text) => claimEdits(text, 'Ada', 'p-ada'))
		undo(view)
		const text = view.state.doc.toString()
		expect(text.split('\n')[0]).toBe('Plan')
		expect(readLines(text).map((line) => line.by)).toEqual(['p-ada', 'p-ada'])
		expect(disk.writes).toBe(0)
		view.destroy()
	})

	test('a rename: the link is rewritten in the editor, and undo there keeps it', async () => {
		const view = new EditorView({ state: EditorState.create({ doc: LOCAL_NOTE, extensions: [history()] }), parent: window.document.body as unknown as HTMLElement })
		const { plugin, disk, events } = pluginWith(view)
		registerCommentRenames(plugin, () => null, () => false)
		typeAtFirstLineEnd(view, '!')
		events.rename(Object.assign(new TFile(), { path: 'New plan.md' }), 'Old plan.md')
		await new Promise((resolve) => setTimeout(resolve, 400))
		undo(view)
		const text = view.state.doc.toString()
		expect(text.split('\n')[0]).toBe('Plan')
		expect(messages(text)).toEqual(['See [[New plan]]'])
		expect(disk.writes).toBe(0)
		view.destroy()
	})
})

describe('a note sync keeps on demand (only its placeholder here) is never written on disk', () => {
	test('a placeholder sync’s record shows refuses; nothing is written, and sync isn’t asked to download it', async () => {
		let downloads = 0
		const { plugin, disk } = pluginWith(null, undefined, { placeholderOf: () => ({ size: 10 }), placeholderMayChange: () => true, downloadNow: async () => (downloads++, true) })
		await expect(writeNoteComments(plugin, 'Plan.md', newThread('First').section)).rejects.toBeInstanceOf(NotOnDevice)
		expect([disk.writes, downloads]).toEqual([0, 0])
	})

	test('a move still in sync’s queue (its record says whole, the queue makes it a placeholder) refuses too', async () => {
		let placeholder = false
		const engine = {
			placeholderOf: () => (placeholder ? { size: 10 } : null),
			placeholderMayChange: (path: string) => path === 'Plan.md',
			// The queue runs the move first (now a placeholder), then can't download it (offline).
			downloadNow: async () => ((placeholder = true), false)
		}
		const { plugin, disk } = pluginWith(null, undefined, engine)
		await expect(writeNoteComments(plugin, 'Plan.md', newThread('First').section)).rejects.toBeInstanceOf(NotOnDevice)
		expect(disk.writes).toBe(0)
	})

	test('a move in sync’s queue that left a whole file is written once the queue has run it', async () => {
		let asked = 0
		const { plugin, disk } = pluginWith(null, undefined, { placeholderOf: () => null, placeholderMayChange: () => true, downloadNow: async () => (asked++, true) })
		await writeNoteComments(plugin, 'Plan.md', newThread('First').section)
		expect([asked, disk.writes]).toEqual([1, 1])
	})

	test('a note whole here, nothing queued for it, is written without waiting behind sync’s queue (mutant: the queue always asked)', async () => {
		// Sync's queue is busy with other files (a first sync, a big upload): asking it would hang the Send.
		const busy = { placeholderOf: () => null, placeholderMayChange: (path: string) => path !== 'Plan.md', downloadNow: () => new Promise<boolean>(() => {}) }
		const { plugin, disk } = pluginWith(null, undefined, busy)
		await writeNoteComments(plugin, 'Plan.md', newThread('First').section)
		expect(disk.writes).toBe(1)
	})
})

/** The block of `NOTE` with a pin for `thread` in it: what a block's new comment writes, as whole text. */
const withPin = (text: string, thread: string) => text.replace('{"type":"header","version":1}', `{"type":"header","version":1}\n{"id":"pin${thread}","type":"comment","thread":"${thread}"}`)
/** A block's anchor: its rewrite with the pin, as the block hosts make it (one edit over the block). */
const pinAnchor = (thread: string) => ({
	kind: 'add' as const,
	edits: (text: string) => {
		const from = text.indexOf('```oxidian-drawing')
		const to = text.indexOf('```\n', from + 3) + 3
		const next = withPin(text.slice(from, to), thread)
		return [{ from, to, insert: next }]
	}
})

describe("a block's new comment: its pin and its first lines are ONE undo step of the note (mutant: the block written as its own edit)", () => {
	test('without sync: one undo takes back both, the typing before stays; a later reply stays, detached and readable', async () => {
		const view = new EditorView({ state: EditorState.create({ doc: NOTE, extensions: [history()] }), parent: window.document.body as unknown as HTMLElement })
		const { plugin, disk } = pluginWith(view)
		typeAtFirstLineEnd(view, '!')
		const { thread, section } = newThread('First')
		await writeNoteComments(plugin, 'Plan.md', section, pinAnchor(thread))
		expect(view.state.doc.toString()).toContain(`"id":"pin${thread}"`)
		expect(messages(view.state.doc.toString())).toEqual(['First'])
		await writeNoteComments(plugin, 'Plan.md', replying(thread, 'A reply'))

		undo(view)
		const text = view.state.doc.toString()
		expect(text).not.toContain(`"id":"pin${thread}"`)
		expect(text.split('\n')[0]).toBe('Plan!')
		expect(messages(text)).toEqual(['A reply'])
		expectReadable(text)
		expect(disk.writes).toBe(0)
		view.destroy()
	})

	test('with sync: Yjs’s undo takes back the pin and the first lines together, and leaves a collaborator’s reply readable', async () => {
		const mine = new Y.Doc()
		const theirs = new Y.Doc()
		mine.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(theirs, update, 'remote'))
		theirs.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(mine, update, 'remote'))
		const ytext = mine.getText('note')
		ytext.insert(0, NOTE)
		const undoManager = new Y.UndoManager(ytext, { captureTimeout: 0 })
		const view = new EditorView({ state: EditorState.create({ doc: NOTE, extensions: [yCollab(ytext, new Awareness(mine), { undoManager })] }), parent: window.document.body as unknown as HTMLElement })
		const bindings = { writeUntracked: (cm: View, edits: readonly { from: number; to: number; insert: string }[]) => writeUntrackedTo(cm, ytext, edits), startUndoStep: () => undoManager.stopCapturing() }
		const { plugin } = pluginWith(view, bindings)
		const theirText = theirs.getText('note')

		const { thread, section } = newThread('First')
		await writeNoteComments(plugin, 'Plan.md', section, pinAnchor(thread))
		const at = appendLines(theirText.toString(), []).from
		theirText.insert(at, `${JSON.stringify(reply(them, thread, 'Theirs', '2026-12-12T10:04:00.000Z', makeId))}\n`)

		undoManager.undo()
		for (const text of [view.state.doc.toString(), theirText.toString()]) {
			expect(text).not.toContain(`"id":"pin${thread}"`)
			expect(messages(text)).toEqual(['Theirs'])
			expectReadable(text)
		}
		expect(undoManager.undoStack).toHaveLength(0)
		view.destroy()
	})

	test('no editor shows the note: the pin and the lines are one write on disk; a block gone refuses and writes nothing', async () => {
		const { plugin, disk } = pluginWith(null)
		const { thread, section } = newThread('First')
		await writeNoteComments(plugin, 'Plan.md', section, pinAnchor(thread))
		expect(disk.writes).toBe(1)
		expect(disk.text).toContain(`"id":"pin${thread}"`)
		expect(messages(disk.text)).toEqual(['First'])
		await expect(writeNoteComments(plugin, 'Plan.md', newThread('Second').section, { kind: 'add', edits: () => null })).rejects.toThrow("can't be found")
		expect(messages(disk.text)).toEqual(['First'])
	})
})
