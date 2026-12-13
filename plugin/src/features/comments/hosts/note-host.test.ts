import { describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'
import { Window } from 'happy-dom'
import { startThread, reply } from '@oxidian/comments/ops'
import { foldThreads } from '@oxidian/comments/fold'
import { appendLines, findSections, readLines } from '@oxidian/comments/section'
import { anchoredThreads } from '../anchored'
import { defaultSettings } from '../../../settings/settings'
import type { CommentWrite, Draft } from '../host'

/*
	The Live Preview host in a real editor (happy-dom): adding a comment is one undo step; a reply never is,
	without sync (the editor's history) and with sync (two Y.Docs, yCollab and Yjs's undo, through
	`writeUntrackedTo`); and "Add comment" is offered only where a comment may go.
*/

// Obsidian's Live Preview flag, always on (as the formatting tests: Bun shares module mocks between files).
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
const { formattingExtension } = await import('../../formatting/live-preview')
const { markNotation } = await import('../../formatting/format-section')
const { commentThreadAction, formatBar, threadButtonState } = await import('../../formatting/format-bar')
// (Obsidian's DOM helpers, which the format bar builds itself with.)
await import('../../../testing/obsidian-dom')
const { writeUntrackedTo } = await import('../../sync/editor-binding')
const { addComment, anchorsOf, canAddComment, noteComments, noteHostOf, threadLooks } = await import('./note-host')
const { commentsPresent } = await import('./note-anchor')
type NoteHost = import('./note-host').NoteHost
type NoteHostServices = Parameters<typeof noteComments>[0]
type View = InstanceType<typeof EditorView>

const options = { wysiwyg: () => defaultSettings.wysiwyg, textStyles: () => defaultSettings.textStyles }
const me = { by: 'p1', name: 'Ada' }
let ids = 0
const makeId = () => `id${String(++ids).padStart(6, '0')}`

/** A note editor with comments, and what its host asked of the UI. */
function noteEditor(
	doc: string,
	sync?: { ytext: InstanceType<typeof Y.Text>; undo: InstanceType<typeof Y.UndoManager> },
	settings = () => defaultSettings.comments,
	more: { mountButton?: NoteHostServices['mountButton']; formatBar?: boolean } = {}
) {
	const drafts: Draft[] = []
	const told: string[] = []
	const services = {
		settings,
		gate: () => null,
		color: () => '#ff0000',
		writeUntracked: (view: View, edits: readonly { from: number; to: number; insert: string }[]) => writeUntrackedTo(view, sync?.ytext ?? null, edits),
		startUndoStep: () => sync?.undo.stopCapturing(),
		tell: (message: string) => void told.push(message),
		attach: () => () => {},
		draft: (_host: NoteHost, draft: Draft) => void drafts.push(draft),
		open: () => {},
		hover: () => {},
		noteOf: () => ({ path: 'Note.md', owner: {} }),
		openPanel: () => void told.push('panel'),
		mountButton: more.mountButton
	}
	const extensions = [livePreview, markNotation.of('marks'), formattingExtension(options), noteComments(services)]
	if (more.formatBar) extensions.push(formatBar(options))
	if (sync) extensions.push(yCollab(sync.ytext, new Awareness(sync.ytext.doc!), { undoManager: sync.undo }))
	else extensions.push(history())
	const view = new EditorView({ state: EditorState.create({ doc, extensions }), parent: window.document.body as unknown as HTMLElement })
	return { view, drafts, told, services }
}

/** Waits for the host the plugin makes once the editor is known (a microtask later). */
async function hostOf(view: View): Promise<NoteHost> {
	await Promise.resolve()
	const host = noteHostOf(view)
	if (!host) throw new Error('no note host')
	return host
}

/** Selects `word` (its first occurrence) in the editor. */
function select(view: View, word: string) {
	const from = view.state.doc.toString().indexOf(word)
	view.dispatch({ selection: { anchor: from, head: from + word.length } })
}

/** A note's text with the empty comments section a first comment leaves behind when it is undone. */
const EMPTY_SECTION_AFTER = (text: string) => `${text}\n\n<!-- oxidian-comments\n-->\n`

/** The write the store makes for a new thread (`FileThreads.start`). */
function startWrite(draft: Draft, text: string): { write: CommentWrite; thread: string } {
	const { threadId, lines } = startThread(me, text, '2026-12-12T10:00:00.000Z', makeId)
	return { thread: threadId, write: { section: (current) => [appendLines(current, lines)], anchor: { kind: 'add', thread: threadId, draft }, undoable: true } }
}

/** The write the store makes for a reply (`FileThreads.reply`). */
const replyWrite = (thread: string, text: string): CommentWrite => ({
	section: (current) => [appendLines(current, [reply(me, thread, text, '2026-12-12T10:05:00.000Z', makeId)])],
	undoable: false
})

/** Types `text` at the end of the note's first line, as the keyboard does. */
function typeAtFirstLineEnd(view: View, text: string) {
	const at = view.state.doc.line(1).to
	view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' })
}

describe('adding a comment', () => {
	test('opens a draft on the selection, and writing it is one undo step', async () => {
		const { view, drafts } = noteEditor('Hello world')
		const host = await hostOf(view)
		select(view, 'world')
		expect(addComment(view, { draft: (_h, d) => drafts.push(d), tell: () => {}, settings: () => defaultSettings.comments })).toBe(true)
		const { write, thread } = startWrite(drafts[0], 'Check this')
		await host.write(write)

		const text = view.state.doc.toString()
		expect(text.startsWith(`Hello <oc-${thread}>world</oc-${thread}>`)).toBe(true)
		expect(readLines(text).map((line) => line.type)).toEqual(['thread', 'message'])
		expect(host.text()).toBe(text)

		// The tags and the thread's lines go in one step; the empty section it needed stays (outside undo).
		undo(view)
		expect(view.state.doc.toString()).toBe(EMPTY_SECTION_AFTER('Hello world'))
		view.destroy()
	})

	test('the tags land on the selected words even when the text before them changed meanwhile', async () => {
		const { view, drafts } = noteEditor('Hello world')
		const host = await hostOf(view)
		select(view, 'world')
		addComment(view, { draft: (_h, d) => drafts.push(d), tell: () => {}, settings: () => defaultSettings.comments })
		view.dispatch({ changes: { from: 0, insert: 'Oh. ' }, userEvent: 'input.type' })
		const { write, thread } = startWrite(drafts[0], 'Hi')
		await host.write(write)
		expect(view.state.doc.toString().startsWith(`Oh. Hello <oc-${thread}>world</oc-${thread}>`)).toBe(true)
		view.destroy()
	})

	test('is refused, with the reason, in code, maths, the frontmatter and headings', async () => {
		const { view, told } = noteEditor('---\ntitle: A\n---\n# Heading\n```\ncode\n```\n$$\nx\n$$\ntext')
		await hostOf(view)
		const services = { draft: () => {}, tell: (m: string) => void told.push(m), settings: () => defaultSettings.comments }
		for (const word of ['title', 'Heading', 'code', 'x\n']) {
			select(view, word)
			expect(canAddComment(view, defaultSettings.comments)).toBe(false)
			expect(view.state.facet(commentThreadAction)!.available(view)).toBe(false)
			expect(addComment(view, services)).toBe(false)
		}
		expect(told).toHaveLength(4)
		select(view, 'text')
		expect(canAddComment(view, defaultSettings.comments)).toBe(true)
		view.destroy()
	})
})

describe('typing in a note', () => {
	/**
	 * Types `count` characters one keystroke at a time, half at the first line's end and half at the note's end
	 * (where a comments section would start); resolves once the editor has measured.
	 */
	async function typeKeys(view: View, count: number) {
		for (let i = 0; i < count; i++) {
			if (i % 2) typeAtFirstLineEnd(view, 'x')
			else view.dispatch({ changes: { from: view.state.doc.length, insert: 'y' }, userEvent: 'input.type' })
		}
		await new Promise((resolve) => setTimeout(resolve, 20))
	}

	test('without comments: no text copied, no anchor scan, no measure, nothing redrawn per keystroke', async () => {
		const { view } = noteEditor('A note with no comments at all.\n\nMore text.')
		const host = await hostOf(view)
		await new Promise((resolve) => setTimeout(resolve, 20))
		const events: string[] = []
		host.subscribe((what) => void events.push(what))
		const looks = view.state.field(threadLooks)
		const anchors = anchorsOf(view.state)

		await typeKeys(view, 20)
		expect(view.state.field(commentsPresent)).toBe(false)
		expect(events).toEqual([])
		// The same objects: nothing was read again, and the highlight has nothing to redraw.
		expect(view.state.field(threadLooks)).toBe(looks)
		expect(anchorsOf(view.state)).toBe(anchors)
		view.destroy()
	})

	test('with comments: each keystroke still reports the text and measures', async () => {
		const T = 'k3a9x2m1'
		const section = `\n\n<!-- oxidian-comments\n{"id":"${T}","type":"thread","by":"p1","name":"Ada","at":"2026-12-12T10:00:00.000Z"}\n{"id":"m0000001","type":"message","thread":"${T}","by":"p1","name":"Ada","at":"2026-12-12T10:00:00.000Z","text":"Look"}\n-->\n`
		const { view } = noteEditor(`Some <oc-${T}>words</oc-${T}> here${section}`)
		const host = await hostOf(view)
		const events: string[] = []
		host.subscribe((what) => void events.push(what))
		await typeKeys(view, 4)
		expect(events.filter((what) => what === 'text')).toHaveLength(4)
		expect(events).toContain('layout')
		view.destroy()
	})

	test('typing a mark, or deleting the last one, is noticed without reading the note per keystroke', () => {
		const { view } = noteEditor('Plain text')
		expect(view.state.field(commentsPresent)).toBe(false)
		typeAtFirstLineEnd(view, ' <o')
		typeAtFirstLineEnd(view, 'c-')
		expect(view.state.field(commentsPresent)).toBe(true)
		const at = view.state.doc.toString().indexOf('oc-')
		view.dispatch({ changes: { from: at, to: at + 3 } })
		expect(view.state.field(commentsPresent)).toBe(false)
		view.destroy()
	})

	test('words with "oc-" in them ("doc-", "ad-hoc-") are not marks: such a note costs nothing per keystroke either', () => {
		const { view } = noteEditor('See the doc-string and an ad-hoc-fix')
		expect(view.state.field(commentsPresent)).toBe(false)
		typeAtFirstLineEnd(view, ' proc-')
		expect(view.state.field(commentsPresent)).toBe(false)
		view.destroy()
	})
})

describe('the "Add comment" button beside the formatting button', () => {
	test('it follows the selection: dimmed with nothing selected, lit once text is, dimmed again after (mutant: always lit)', async () => {
		const { view } = noteEditor('Some text here')
		await hostOf(view)
		expect(threadButtonState(view)).toEqual({ hidden: false, disabled: true })
		select(view, 'text')
		expect(threadButtonState(view)).toEqual({ hidden: false, disabled: false })
		view.dispatch({ selection: { anchor: 0 } })
		expect(threadButtonState(view)).toEqual({ hidden: false, disabled: true })
		view.destroy()
	})

	test("the format bar mounts it, and lights and dims it as the selection goes (mutants: no mount, no refresh)", async () => {
		const shown: string[] = []
		const mountButton = (target: HTMLElement) => {
			shown.push(`mounted in ${target.className}`)
			return { update: ({ dimmed }: { dimmed: boolean }) => void shown.push(dimmed ? 'dimmed' : 'lit'), destroy: () => void shown.push('gone') }
		}
		const { view } = noteEditor('Some text here', undefined, undefined, { mountButton, formatBar: true })
		await hostOf(view)
		expect(shown[0]).toBe('mounted in oxidian-comment-corner is-hidden')
		shown.length = 0
		select(view, 'text')
		expect(shown.at(-1)).toBe('lit')
		view.dispatch({ selection: { anchor: 0 } })
		expect(shown.at(-1)).toBe('dimmed')
		view.destroy()
		expect(shown.at(-1)).toBe('gone')
	})

	test('notes get the button: the plugin hands the note host its mount', async () => {
		const source = await Bun.file(new URL('./register-notes.ts', import.meta.url)).text()
		expect(source).toMatch(/mountButton: \(target, on\) => mountCommentButton\(target, \{ look: 'round', onadd: on\.add, onpanel: on\.panel \}\)/)
	})

	test('its right-click opens the comments panel (mutant: the action opens nothing)', async () => {
		const { view, told } = noteEditor('Some text here')
		await hostOf(view)
		view.state.facet(commentThreadAction)!.panel(view)
		expect(told).toEqual(['panel'])
		view.destroy()
	})
})

describe('with comments turned off', () => {
	test('the format bar shows no "Add comment" button, and the action does nothing', async () => {
		let comments = defaultSettings.comments
		const { view, drafts } = noteEditor('Some text here', undefined, () => comments)
		await hostOf(view)
		select(view, 'text')
		expect(threadButtonState(view)).toEqual({ hidden: false, disabled: false })

		comments = { ...defaultSettings.comments, enabled: false }
		expect(threadButtonState(view)).toEqual({ hidden: true, disabled: true })
		expect(canAddComment(view, comments)).toBe(false)
		view.state.facet(commentThreadAction)!.run(view)
		expect(drafts).toHaveLength(0)
		view.destroy()
	})
})

describe('a reply stays out of undo', () => {
	test('without sync: Ctrl+Z after a reply takes back the typing, not the reply', async () => {
		const { view, drafts } = noteEditor('Hello world')
		const host = await hostOf(view)
		select(view, 'world')
		addComment(view, { draft: (_h, d) => drafts.push(d), tell: () => {}, settings: () => defaultSettings.comments })
		const { write, thread } = startWrite(drafts[0], 'First')
		await host.write(write)
		typeAtFirstLineEnd(view, '!')
		await host.write(replyWrite(thread, 'A reply'))
		expect(readLines(view.state.doc.toString()).filter((line) => line.type === 'message')).toHaveLength(2)

		undo(view)
		const text = view.state.doc.toString()
		expect(text.split('\n')[0]).toBe(`Hello <oc-${thread}>world</oc-${thread}>`)
		expect(readLines(text).some((line) => line.type === 'message' && line.text === 'A reply')).toBe(true)
		view.destroy()
	})

	test('with sync: through the Y.Text, Yjs’s undo takes back the typing, not the reply, on both devices', async () => {
		const mine = new Y.Doc()
		const theirs = new Y.Doc()
		mine.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(theirs, update, 'remote'))
		theirs.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(mine, update, 'remote'))
		const ytext = mine.getText('note')
		ytext.insert(0, 'Hello world')
		const undoManager = new Y.UndoManager(ytext)
		const { view, drafts } = noteEditor('Hello world', { ytext, undo: undoManager })
		const host = await hostOf(view)
		const theirText = () => theirs.getText('note').toString()

		select(view, 'world')
		addComment(view, { draft: (_h, d) => drafts.push(d), tell: () => {}, settings: () => defaultSettings.comments })
		const { write, thread } = startWrite(drafts[0], 'First')
		await host.write(write)
		expect(theirText()).toBe(view.state.doc.toString())

		typeAtFirstLineEnd(view, '!')
		undoManager.stopCapturing()
		await host.write(replyWrite(thread, 'A reply'))
		expect(view.state.doc.toString()).toBe(ytext.toString())
		expect(theirText()).toContain('A reply')

		undoManager.undo()
		for (const text of [view.state.doc.toString(), theirText()]) {
			expect(text.split('\n')[0]).toBe(`Hello <oc-${thread}>world</oc-${thread}>`)
			expect(text).toContain('A reply')
		}

		// The comment itself: one more step takes back its tags and its first lines together; the reply stays, in a
		// section that still reads.
		undoManager.undo()
		expectDetachedWithReply(view.state.doc.toString(), thread)
		expectDetachedWithReply(theirText(), thread)
		view.destroy()
	})
})

/** The note after undoing a comment someone replied to: no tag, a readable section, the thread detached with the reply. */
function expectDetachedWithReply(text: string, thread: string) {
	expect(text.split('\n')[0]).toBe('Hello world')
	expect(anchoredThreads(text).has(thread)).toBe(false)
	expect(findSections(text)).toHaveLength(1)
	expect(text.split('\n').filter((line) => line.startsWith('{'))).toHaveLength(readLines(text).length)
	const folded = foldThreads(readLines(text))
	expect(folded.map((t) => [t.id, t.messages.map((m) => m.text)])).toEqual([[thread, ['A reply']]])
}

describe('undoing a comment after a reply', () => {
	test('without sync: the tag and the first lines go; the reply stays in a readable section, its thread detached', async () => {
		const { view, drafts } = noteEditor('Hello world')
		const host = await hostOf(view)
		select(view, 'world')
		addComment(view, { draft: (_h, d) => drafts.push(d), tell: () => {}, settings: () => defaultSettings.comments })
		const { write, thread } = startWrite(drafts[0], 'First')
		await host.write(write)
		await host.write(replyWrite(thread, 'A reply'))

		undo(view)
		expectDetachedWithReply(view.state.doc.toString(), thread)
		view.destroy()
	})

	test('with sync: the same on both devices, through the Y.Text', async () => {
		const mine = new Y.Doc()
		const theirs = new Y.Doc()
		mine.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(theirs, update, 'remote'))
		theirs.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(mine, update, 'remote'))
		const ytext = mine.getText('note')
		ytext.insert(0, 'Hello world')
		const undoManager = new Y.UndoManager(ytext)
		const { view, drafts } = noteEditor('Hello world', { ytext, undo: undoManager })
		const host = await hostOf(view)

		select(view, 'world')
		addComment(view, { draft: (_h, d) => drafts.push(d), tell: () => {}, settings: () => defaultSettings.comments })
		const { write, thread } = startWrite(drafts[0], 'First')
		await host.write(write)
		await host.write(replyWrite(thread, 'A reply'))

		undoManager.undo()
		expectDetachedWithReply(view.state.doc.toString(), thread)
		expectDetachedWithReply(theirs.getText('note').toString(), thread)
		view.destroy()
	})
})

describe('deleting the commented text', () => {
	test('detaches the thread (its lines stay); undo brings the anchor back', async () => {
		const { view, drafts } = noteEditor('Hello world and more')
		const host = await hostOf(view)
		select(view, 'world')
		addComment(view, { draft: (_h, d) => drafts.push(d), tell: () => {}, settings: () => defaultSettings.comments })
		const { write, thread } = startWrite(drafts[0], 'First')
		await host.write(write)
		const line = view.state.doc.line(1)
		view.dispatch({ changes: { from: line.from + 'Hello '.length, to: line.to - ' and more'.length }, userEvent: 'delete.selection' })
		expect(view.state.doc.line(1).text).toBe('Hello  and more')
		expect(readLines(view.state.doc.toString()).some((l) => l.id === thread)).toBe(true)
		undo(view)
		expect(view.state.doc.line(1).text).toBe(`Hello <oc-${thread}>world</oc-${thread}> and more`)
		view.destroy()
	})
})

describe('a note ending inside an unclosed code block', () => {
	test('refuses every write (a section there would be code), and allows them again once it is closed', async () => {
		const { view } = noteEditor('Some words\n```\ncode')
		const host = await hostOf(view)
		const { unclosedFence } = await import('./note-refusal')
		expect(host.cannotWrite()).toBe(unclosedFence)
		await expect(host.write(replyWrite('k3a9x2m1', 'hi'))).rejects.toThrow(unclosedFence)
		expect(view.state.doc.toString()).toBe('Some words\n```\ncode')
		view.dispatch({ changes: { from: view.state.doc.length, insert: '\n```' } })
		expect(host.cannotWrite()).toBeNull()
		view.destroy()
	})
})

/** Selects `text` in the editor and fires its own `cut`, as the browser does; returns the clipboard's text. */
function domCut(view: View, text: string): string {
	const from = view.state.doc.toString().indexOf(text)
	view.focus()
	// (CodeMirror cuts only while the page's selection is in the editor: put it there, as a browser has it.)
	window.document.getSelection()!.selectAllChildren(view.contentDOM as never)
	;(view as unknown as { observer: { readSelectionRange(): void } }).observer.readSelectionRange()
	view.dispatch({ selection: { anchor: from, head: from + text.length } })
	const event = new window.Event('cut', { bubbles: true, cancelable: true })
	const data = new window.DataTransfer()
	Object.defineProperty(event, 'clipboardData', { value: data })
	view.contentDOM.dispatchEvent(event as unknown as Event)
	return data.getData('text/plain')
}

/** Fires the editor's own `paste` of `text` at the end of its first line, as the browser does. */
function domPaste(view: View, text: string) {
	view.dispatch({ selection: { anchor: view.state.doc.line(1).to } })
	const event = new window.Event('paste', { bubbles: true, cancelable: true })
	const data = new window.DataTransfer()
	data.setData('text/plain', text)
	Object.defineProperty(event, 'clipboardData', { value: data })
	view.contentDOM.dispatchEvent(event as unknown as Event)
}

describe('undoing a cut’s paste into another note after a reply there', () => {
	/** Note A with a comment on "world", cut and pasted into note B ("Hello "), then a reply in B. */
	async function cutPasteReply(sync?: { ytext: InstanceType<typeof Y.Text>; undo: InstanceType<typeof Y.UndoManager> }) {
		const a = noteEditor('Some world here')
		const hostA = await hostOf(a.view)
		select(a.view, 'world')
		addComment(a.view, { draft: (_h, d) => a.drafts.push(d), tell: () => {}, settings: () => defaultSettings.comments })
		const { write, thread } = startWrite(a.drafts[0], 'First')
		await hostA.write(write)

		const b = noteEditor('Hello ', sync)
		const hostB = await hostOf(b.view)
		const clip = domCut(a.view, `<oc-${thread}>world</oc-${thread}>`)
		expect(clip).toBe(`<oc-${thread}>world</oc-${thread}>`)
		domPaste(b.view, clip)
		expect(b.view.state.doc.line(1).text).toBe(`Hello <oc-${thread}>world</oc-${thread}>`)
		expect(readLines(b.view.state.doc.toString()).map((line) => line.type)).toEqual(['thread', 'message'])
		await hostB.write(replyWrite(thread, 'A reply'))
		a.view.destroy()
		return { view: b.view, thread }
	}

	/** Note B after the paste is undone: as `expectDetachedWithReply`, on "Hello " instead of "Hello world". */
	function expectPasteUndone(text: string, thread: string) {
		expect(text.split('\n')[0]).toBe('Hello ')
		expect(anchoredThreads(text).has(thread)).toBe(false)
		expect(findSections(text)).toHaveLength(1)
		expect(text.split('\n').filter((line) => line.startsWith('{'))).toHaveLength(readLines(text).length)
		expect(foldThreads(readLines(text)).map((t) => [t.id, t.messages.map((m) => m.text)])).toEqual([[thread, ['A reply']]])
	}

	test('without sync: B keeps a readable section, the thread detached with its reply', async () => {
		const { view, thread } = await cutPasteReply()
		undo(view)
		expectPasteUndone(view.state.doc.toString(), thread)
		view.destroy()
	})

	test('with sync: the same on both devices', async () => {
		const mine = new Y.Doc()
		const theirs = new Y.Doc()
		mine.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(theirs, update, 'remote'))
		theirs.on('update', (update: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(mine, update, 'remote'))
		const ytext = mine.getText('note')
		ytext.insert(0, 'Hello ')
		const undoManager = new Y.UndoManager(ytext)
		const { view, thread } = await cutPasteReply({ ytext, undo: undoManager })
		undoManager.undo()
		expectPasteUndone(view.state.doc.toString(), thread)
		expectPasteUndone(theirs.getText('note').toString(), thread)
		view.destroy()
	})
})
