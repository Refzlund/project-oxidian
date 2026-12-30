import { afterEach, describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'
import { Window } from 'happy-dom'
import { readLines } from '@oxidian/comments/section'
import { defaultSettings } from '../../../settings/settings'
import { workHeld } from '../../../shared/held-work'

/*
	Cut versus copy of commented text, through a real editor's own `copy` and `cut` events (happy-dom) and
	CodeMirror's clipboard filter: a copy carries no anchors; a cut's first paste keeps them and, in another
	note, brings the thread's lines, in one undo step; the note cut from keeps its lines (detached).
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
const { formattingExtension } = await import('../../formatting/live-preview')
const { markNotation, rememberCopied } = await import('../../formatting/format-section')
const { resetClipboard, withoutAnchors } = await import('./note-clipboard')
const { commentsWriteGate, unclosedFence } = await import('./note-refusal')
type View = InstanceType<typeof EditorView>
type Extension = import('@codemirror/state').Extension

const options = { wysiwyg: () => defaultSettings.wysiwyg, textStyles: () => defaultSettings.textStyles }
const T = 'k3a9x2m1'
const o = `<oc-${T}>`
const c = `</oc-${T}>`
const threadLine = `{"id":"${T}","type":"thread","by":"p1","name":"Ada","at":"2026-12-12T10:00:00.000Z"}`
const messageLine = `{"id":"m0000001","type":"message","thread":"${T}","by":"p1","name":"Ada","at":"2026-12-12T10:00:00.000Z","text":"Look"}`
const section = `\n\n<!-- oxidian-comments\n${threadLine}\n${messageLine}\n-->\n`

function editor(doc: string, more: Extension[] = []): View {
	const extensions = [livePreview, markNotation.of('marks'), formattingExtension(options), history(), ...more]
	return new EditorView({ state: EditorState.create({ doc, extensions }), parent: window.document.body as unknown as HTMLElement })
}

/** Selects `text` (its first occurrence) and fires the editor's own `copy` or `cut`; returns the clipboard's text. */
function clip(view: View, kind: 'copy' | 'cut', text: string): string {
	const from = view.state.doc.toString().indexOf(text)
	view.focus()
	view.dispatch({ selection: { anchor: from, head: from + text.length } })
	// (CodeMirror copies only while the page's selection is in the editor: put it there, as a browser has it.)
	const selection = window.document.getSelection()!
	selection.selectAllChildren(view.contentDOM as never)
	;(view as unknown as { observer: { readSelectionRange(): void } }).observer.readSelectionRange()
	view.dispatch({ selection: { anchor: from, head: from + text.length } })
	const event = new window.Event(kind, { bubbles: true, cancelable: true })
	const data = new window.DataTransfer()
	Object.defineProperty(event, 'clipboardData', { value: data })
	view.contentDOM.dispatchEvent(event as unknown as Event)
	return data.getData('text/plain')
}

/** Pastes `text` at the end of the note's first line, as CodeMirror does. */
function paste(view: View, text: string) {
	const at = view.state.doc.line(1).to
	view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.paste' })
}

afterEach(() => resetClipboard())

describe('copying commented text', () => {
	test('the clipboard holds the words without the anchor, and the note is unchanged', () => {
		const doc = `Some ${o}commented words${c} here${section}`
		const view = editor(doc)
		expect(clip(view, 'copy', `${o}commented words${c}`)).toBe('commented words')
		expect(view.state.doc.toString()).toBe(doc)
		view.destroy()
	})

	test('pasting it into another note brings no tags and no lines', () => {
		const from = editor(`Some ${o}words${c} here${section}`)
		const text = clip(from, 'copy', `${o}words${c}`)
		const to = editor('Other note: ')
		paste(to, text)
		expect(to.state.doc.toString()).toBe('Other note: words')
		from.destroy()
		to.destroy()
	})

	test('text with tags pasted from anywhere but a cut loses them', () => {
		const to = editor('Note: ')
		paste(to, `${o}words${c}`)
		expect(to.state.doc.toString()).toBe('Note: words')
		to.destroy()
	})
})

describe('cutting commented text', () => {
	test('the clipboard keeps the anchor; the note cut from keeps the thread’s lines, detached', () => {
		const view = editor(`Some ${o}words${c} here${section}`)
		expect(clip(view, 'cut', `${o}words${c}`)).toBe(`${o}words${c}`)
		const text = view.state.doc.toString()
		expect(text).not.toContain(o)
		expect(readLines(text).map((line) => line.id)).toEqual([T, 'm0000001'])
		// Undoing the cut brings the tag back: the thread is anchored again.
		undo(view)
		expect(view.state.doc.toString()).toContain(`${o}words${c}`)
		view.destroy()
	})

	test('the first paste into another note keeps the anchor and brings the lines, as one undo step', () => {
		const from = editor(`Some ${o}words${c} here${section}`)
		const text = clip(from, 'cut', `${o}words${c}`)
		const to = editor('Other note: ')
		paste(to, text)
		const pasted = to.state.doc.toString()
		expect(pasted.split('\n')[0]).toBe(`Other note: ${o}words${c}`)
		expect(readLines(pasted).map((line) => line.id)).toEqual([T, 'm0000001'])

		undo(to)
		expect(to.state.doc.toString()).toBe('Other note: ')
		from.destroy()
		to.destroy()
	})

	test('a second paste of the same cut arrives without the anchor, so the thread is never anchored twice', () => {
		const from = editor(`Some ${o}words${c} here${section}`)
		const text = clip(from, 'cut', `${o}words${c}`)
		const to = editor('Other note: ')
		paste(to, text)
		paste(to, text)
		expect(to.state.doc.toString().split('\n')[0]).toBe(`Other note: ${o}words${c}words`)
		from.destroy()
		to.destroy()
	})

	test('pasting back into the same note moves the anchor and adds no lines', () => {
		const view = editor(`Some ${o}words${c} here${section}`)
		const text = clip(view, 'cut', `${o}words${c}`)
		paste(view, text)
		const after = view.state.doc.toString()
		expect(after.split('\n')[0]).toBe(`Some  here${o}words${c}`)
		expect(readLines(after)).toHaveLength(2)
		view.destroy()
	})
})

describe('a cut’s paste into a note that refuses comment lines', () => {
	/** A gate that refuses (or not) and records what the person is told. */
	function gate(reason: string | null) {
		const told: string[] = []
		return { told, extension: commentsWriteGate.of({ gate: () => reason, tell: (message) => void told.push(message) }) }
	}
	const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve))

	test('the build gate holding back: the text arrives without its tags or lines, the person is told why, and the cut still pastes elsewhere', async () => {
		const from = editor(`Some ${o}words${c} here${section}`)
		const text = clip(from, 'cut', `${o}words${c}`)
		const held = gate('Waiting for 1 device to update')
		const to = editor('Other note: ', [held.extension])
		paste(to, text)
		await settle()
		expect(to.state.doc.toString()).toBe('Other note: words')
		expect(held.told).toHaveLength(1)
		expect(held.told[0]).toContain('Waiting for 1 device to update')

		const open = editor('Third note: ')
		paste(open, text)
		expect(readLines(open.state.doc.toString()).map((line) => line.id)).toEqual([T, 'm0000001'])
		for (const view of [from, to, open]) view.destroy()
	})

	test('a note ending inside an unclosed code block: no section goes into the code, and the person is told why', async () => {
		const from = editor(`Some ${o}words${c} here${section}`)
		const text = clip(from, 'cut', `${o}words${c}`)
		const told = gate(null)
		const to = editor('Other note: \n\n```js\nlet x = 1\n', [told.extension])
		paste(to, text)
		await settle()
		const after = to.state.doc.toString()
		expect(after).toBe('Other note: words\n\n```js\nlet x = 1\n')
		expect(after).not.toContain('oxidian-comments')
		expect(told.told).toEqual([expect.stringContaining(unclosedFence)])
		from.destroy()
		to.destroy()
	})
})

test('what only Oxidian knows of words that were cut is held until they are pasted: their comments, and their looks', () => {
	const held = () => workHeld().filter((what) => what.includes('cut'))
	const red = '<o-1>red words</o-1>'
	const looks = '\n\n<!-- oxidian-format\no-1: red\n-->'
	const to = editor('Other note: ')
	const from = editor(`Some ${o}words${c} here${section}`)
	const coloured = editor(`Some ${red} here${looks}`)

	clip(from, 'copy', `${o}words${c}`)
	clip(coloured, 'copy', red)
	expect(held()).toEqual([])

	const commented = clip(from, 'cut', `${o}words${c}`)
	expect(held()).toEqual(['comments on words that were cut'])
	paste(to, 'something else')
	expect(held()).toEqual(['comments on words that were cut'])
	paste(to, commented)
	expect(held()).toEqual([])

	const cut = clip(coloured, 'cut', red)
	expect(held()).toEqual(['the looks of words that were cut'])
	paste(to, cut)
	expect(held()).toEqual([])
	expect(to.state.doc.toString()).toContain('o-1: red')

	// Something else is copied, or cut, since: the clipboard hasn't got them any more.
	for (const kind of ['copy', 'cut'] as const) {
		const again = editor(`Some ${red} here${looks}`)
		clip(again, 'cut', red)
		expect(held()).toHaveLength(1)
		clip(again, kind, 'here')
		expect(held()).toEqual([])
		again.destroy()
	}
	// (What is dragged is remembered in the place of the cut, without passing the clipboard.)
	const dragged = editor(`Some ${red} here${looks}`)
	clip(dragged, 'cut', red)
	rememberCopied('<o-1>here</o-1>', dragged.state)
	expect(held()).toEqual([])
	for (const view of [from, coloured, to, dragged]) view.destroy()
})

test('withoutAnchors leaves formatting marks and escaped tags', () => {
	expect(withoutAnchors(`<o-1>${o}a${c}</o-1> \\${o}`)).toBe(`<o-1>a</o-1> \\${o}`)
})
