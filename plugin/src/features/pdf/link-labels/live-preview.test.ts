import { describe, expect, mock, test } from 'bun:test'
import { StreamLanguage } from '@codemirror/language'
import { EditorSelection, EditorState, StateField } from '@codemirror/state'
import { EditorView, type DecorationSet, type WidgetType } from '@codemirror/view'
import { Tag } from '@lezer/highlight'
import * as obsidian from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'

/*
	PDF link labels in Live Preview: which links get a label, and what the label does when clicked. Obsidian's
	Markdown parser is stood in for by a small stream parser that names its nodes as Obsidian's does
	(`hmd-internal-link` for a link's text, `inline-code` for code).
*/

/** Obsidian's Live Preview flag, on unless a test says otherwise. */
const livePreview = StateField.define<boolean>({ create: () => true, update: (value) => value })
/** Obsidian's editor info: the note shown. */
const editorInfo = StateField.define<{ file: { path: string } }>({ create: () => ({ file: { path: 'Notes/Reading.md' } }), update: (value) => value })
mock.module('obsidian', () => ({
	...obsidian,
	editorLivePreviewField: livePreview,
	editorInfoField: editorInfo,
	Keymap: { isModEvent: (event: MouseEvent) => (event.ctrlKey ? 'tab' : false) }
}))
const { labels, pdfLinkLabelExtension } = await import('./live-preview')

/** The token classes the stand-in parser gives, each its own node name. */
const tokenTable = Object.fromEntries(['formatting-link', 'hmd-internal-link', 'inline-code'].map((name) => [name, Tag.define()]))

/** Links (`[[…]]`, their text `hmd-internal-link`) and inline code, as Obsidian's parser names them. */
const markdown = StreamLanguage.define<{ link: boolean }>({
	startState: () => ({ link: false }),
	copyState: (state) => ({ ...state }),
	tokenTable,
	token(stream, state) {
		if (stream.match(/^`[^`]*`/)) return 'inline-code'
		if (stream.match('[[')) {
			state.link = true
			return 'formatting-link'
		}
		if (state.link && stream.match(']]')) {
			state.link = false
			return 'formatting-link'
		}
		if (state.link) {
			stream.eatWhile(/[^\]]/)
			return 'hmd-internal-link'
		}
		stream.next()
		stream.eatWhile(/[^`[]/)
		return null
	}
})

/** The vault's files, by link path. */
const files: Record<string, { name: string; extension: string }> = {
	'Paper.pdf': { name: 'Paper.pdf', extension: 'pdf' },
	Notes: { name: 'Notes.md', extension: 'md' }
}

/** Links opened, and the app the labels use. */
const opened: unknown[][] = []
const app = {
	metadataCache: { getFirstLinkpathDest: (linkpath: string) => files[linkpath] ?? null },
	workspace: { openLinkText: (...args: unknown[]) => void opened.push(args), trigger: () => {} }
} as unknown as obsidian.App

/** The labels for a note's text, the cursor at `cursor` (the end by default), all of it on screen. */
function labelled(text: string, options: { cursor?: number; livePreview?: boolean; enabled?: boolean; pageLabels?: string[] } = {}) {
	const state = EditorState.create({
		doc: text,
		selection: EditorSelection.cursor(options.cursor ?? text.length),
		extensions: [markdown, livePreview.init(() => options.livePreview ?? true), editorInfo]
	})
	const decorations: DecorationSet = labels(app, { state, visibleRanges: [{ from: 0, to: text.length }] }, () => options.enabled ?? true, () => null, { now: () => options.pageLabels ?? null })
	const found: { text: string; widget: WidgetType }[] = []
	decorations.between(0, text.length, (from, to, value) => void found.push({ text: text.slice(from, to), widget: value.spec.widget }))
	return found
}

/** What a label's element reads. */
const read = (widget: WidgetType) => (widget.toDOM(undefined as never) as HTMLElement).textContent

describe('which links get a label', () => {
	test('an unaliased link to a place in a PDF reads its label; the brackets stay', () => {
		const [label, ...rest] = labelled('See [[Paper.pdf#page=3]] here.')
		expect(rest).toEqual([])
		expect(label.text).toBe('Paper.pdf#page=3')
		expect(read(label.widget)).toBe('Paper, p. 3')
	})

	test('a page reads as the PDF’s own label, kept in its companion note; a hostile one as one plain line', () => {
		const [label] = labelled('See [[Paper.pdf#page=3]] here.', { pageLabels: ['i', 'ii', 'iii'] })
		expect(read(label.widget)).toBe('Paper, p. iii')
		const [hostile] = labelled('See [[Paper.pdf#page=1]] here.', { pageLabels: ['{{$a}}\n<img src="https://example.invalid/l.png">'] })
		expect(read(hostile.widget)).toBe('Paper, p. \u200c{\u200c{$a}} <img src="https://example.invalid/l.png">')
	})

	test('not while the cursor is in the link, so its source can be edited', () => {
		expect(labelled('See [[Paper.pdf#page=3]] here.', { cursor: 10 })).toEqual([])
		// (Touching either end counts.)
		expect(labelled('See [[Paper.pdf#page=3]] here.', { cursor: 4 })).toEqual([])
	})

	test('not in code, nor for an aliased link, a note, or a link without a place', () => {
		expect(labelled('`[[Paper.pdf#page=3]]` and [[Paper.pdf#page=3|my label]], [[Notes#Heading]], [[Paper.pdf]].')).toEqual([])
	})

	test('only in Live Preview, and while PDFs are on', () => {
		expect(labelled('[[Paper.pdf#page=3]] x', { livePreview: false })).toEqual([])
		expect(labelled('[[Paper.pdf#page=3]] x', { enabled: false })).toEqual([])
	})
})

describe('a label clicked', () => {
	/** A mouse event of happy-dom's page. */
	const mouse = (type: string, init: MouseEventInit) => new (doc.defaultView as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent(type, { bubbles: true, cancelable: true, ...init })

	test('opens the link once, in a new tab with Ctrl/Cmd, from the note it is in', () => {
		const [label] = labelled('[[Paper.pdf#page=3]] x')
		const el = label.widget.toDOM(undefined as never) as HTMLElement
		opened.length = 0
		el.dispatchEvent(mouse('click', { ctrlKey: true }))
		el.dispatchEvent(mouse('click', {}))
		el.dispatchEvent(mouse('auxclick', { button: 1 }))
		expect(opened).toEqual([
			['Paper.pdf#page=3', 'Notes/Reading.md', 'tab'],
			['Paper.pdf#page=3', 'Notes/Reading.md', false],
			['Paper.pdf#page=3', 'Notes/Reading.md', 'tab']
		])
	})

	test('is not editable, so Obsidian’s own click handling leaves it alone (no second tab)', () => {
		// CodeMirror marks a widget that isn't editable `contentEditable="false"`, and Obsidian's editor click
		// handler stops at such an element: else Ctrl+click would open the link twice (live-preview.ts's notes).
		const [label] = labelled('[[Paper.pdf#page=3]] x')
		// (`editable` is CodeMirror's own, not in its typings.)
		expect((label.widget as { editable?: boolean }).editable).toBeFalsy()
		expect(label.widget.ignoreEvent(mouse('click', {}))).toBe(true)
	})
})

describe('labels read after a link was drawn', () => {
	test('the link is drawn again with them; a closed editor hears no more', () => {
		// A real editor needs the page's globals (CodeMirror reads them as it draws); put back after.
		const window = doc.defaultView as unknown as Window & typeof globalThis
		const globals = { window, document: doc, MutationObserver: window.MutationObserver, getComputedStyle: window.getComputedStyle.bind(window), requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout }
		const before = Object.fromEntries(Object.keys(globals).map((key) => [key, (globalThis as Record<string, unknown>)[key]]))
		Object.assign(globalThis, globals)
		try {
			let pageLabels: string[] | null = null
			const listeners = new Set<() => void>()
			const source = {
				version: 0,
				now: () => pageLabels,
				fresh: async () => pageLabels,
				onChange: (listener: () => void) => {
					listeners.add(listener)
					return () => void listeners.delete(listener)
				}
			}
			const text = '[[Paper.pdf#page=3]] x'
			const view = new EditorView({
				state: EditorState.create({ doc: text, selection: EditorSelection.cursor(text.length), extensions: [markdown, livePreview, editorInfo, pdfLinkLabelExtension(app, () => true, () => null, source)] }),
				parent: doc.body
			})
			const shown = () => view.contentDOM.querySelector('.oxidian-pdf-link-label')?.textContent
			expect(shown()).toBe('Paper, p. 3')

			pageLabels = ['i', 'ii', 'iii']
			source.version++
			for (const listener of [...listeners]) listener()
			expect(shown()).toBe('Paper, p. iii')

			view.destroy()
			expect(listeners.size).toBe(0)
		} finally {
			Object.assign(globalThis, before)
		}
	})
})
