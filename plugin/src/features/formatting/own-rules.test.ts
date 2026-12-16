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
const { EditorView } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const { markNotation, ownRulesEditor, sectionDecorations } = await import('./format-section')
const { formattingExtension } = await import('./live-preview')
const { styleMarksByOwnRules, whenInDrawing } = await import('./section-commands')
const { findSection, stringLines } = await import('./marks')
const { splitOwnRules } = await import('../drawings/format')
const { defaultSettings } = await import('../../settings/settings')

const options = { wysiwyg: () => ({ ...defaultSettings.wysiwyg }), textStyles: () => ({ ...defaultSettings.textStyles }) }
const section = '\n\n<!-- oxidian-format\no-1: fill red\n-->'

/** An editor in `parent`, with the formatting extension. */
const editorIn = (parent: Element, doc = '') =>
	new EditorView({ state: EditorState.create({ doc, extensions: [livePreview, markNotation.of('marks'), formattingExtension(options)] }), parent: parent as unknown as HTMLElement })

/** A div with `cls`, in `parent`. */
function div(parent: Element, cls = ''): HTMLElement {
	const el = window.document.createElement('div') as unknown as HTMLElement
	el.className = cls
	parent.appendChild(el as unknown as Node)
	return el
}

describe("a drawing text box's own rules", () => {
	test("its table cells' editors find the text box's editor, not their own", () => {
		const drawing = div(window.document.body as unknown as Element, 'oxidian-drawing-view')
		const box = editorIn(drawing, '| a |\n| - |\n| <o-1>1</o-1> |' + section)
		const cell = editorIn(div(box.dom, 'table-cell-wrapper'), '<o-1>1</o-1>')
		expect(ownRulesEditor(cell.contentDOM)).toBe(box)
		expect(ownRulesEditor(box.contentDOM)).toBe(box)
	})

	test("in a drawing shown inside a note, it stops at the drawing: the note's editor isn't the box's", () => {
		const note = editorIn(window.document.body as unknown as Element, 'Note')
		const inline = div(note.dom, 'oxidian-drawing-inline')
		const box = editorIn(inline)
		expect(ownRulesEditor(box.contentDOM)).toBe(box)
		expect(ownRulesEditor(note.contentDOM)).toBeNull()
	})

	test("in a PDF embed edited in place (no drawing host's class around it), the drawing editor's root stops it", () => {
		const note = editorIn(window.document.body as unknown as Element, 'Note')
		const pdf = div(div(div(note.dom, 'oxidian-pdf-embed is-editing'), 'oxidian-pdf-embed-editor oxidian-pdf-view oxidian-pdf-embed-view'), 'oxidian-pdf-editor')
		const box = editorIn(div(div(pdf, 'oxidian-drawing-editor'), 'oxidian-drawing-md-editor'))
		expect(ownRulesEditor(box.contentDOM)).toBe(box)
	})

	test('outside a drawing there is none', () => {
		const note = editorIn(window.document.body as unknown as Element, 'Note')
		expect(ownRulesEditor(note.contentDOM)).toBeNull()
	})
})

describe('the hidden section', () => {
	/** The decorations hiding the section: where, and whether as a block of lines. */
	const hidden = (doc: string, cursor?: number) => {
		const state = EditorState.create({ doc, selection: cursor === undefined ? undefined : { anchor: cursor }, extensions: [livePreview, markNotation.of('marks'), formattingExtension(options)] })
		const found: [number, number, boolean][] = []
		sectionDecorations(state).between(0, doc.length, (from, to, value) => void found.push([from, to, !!value.spec.block]))
		return found
	}

	test("after a line of text, the lines below it are hidden as a block (so they don't show as an empty line)", () => {
		const doc = '| a |\n| - |\n| 1 |' + section
		expect(hidden(doc)).toEqual([[doc.indexOf('| 1 |') + 6, doc.length, true]])
	})

	test('a blank line holding the cursor stays, and the block starts after it', () => {
		const doc = 'text\n' + section
		expect(hidden(doc, 5)).toEqual([[6, doc.length, true]])
	})

	test("a section on the note's first line is hidden inline (no line above it to end at)", () => {
		const doc = section.trimStart()
		expect(hidden(doc)).toEqual([[0, doc.length, false]])
	})
})

describe("which marks a text box's own rules style", () => {
	const ownAttribute = 'data-oxidian-own-rules'

	/** A mark `<o-1>` in `parent`. */
	function mark(parent: Element): HTMLElement {
		const el = window.document.createElement('o-1') as unknown as HTMLElement
		el.textContent = 'x'
		parent.appendChild(el as unknown as Node)
		return el
	}

	test("a rendered box: its own marks, not those of a note embedded in it (even when the drawing is embedded itself)", () => {
		const outerEmbed = div(window.document.body as unknown as Element, 'internal-embed')
		const root = div(outerEmbed, 'oxidian-drawing-md-inner')
		const own = mark(div(root))
		const embedded = mark(div(div(root, 'internal-embed'), 'markdown-embed'))
		styleMarksByOwnRules(root, '<o-1>x</o-1>' + section)
		expect(own.hasAttribute(ownAttribute)).toBe(true)
		expect(embedded.hasAttribute(ownAttribute)).toBe(false)
	})

	test("a box being edited: its table's marks are claimed; a note embedded in it keeps its own", () => {
		const drawing = div(window.document.body as unknown as Element, 'oxidian-drawing-view')
		const box = editorIn(drawing, '| a |\n| - |\n| <o-1>1</o-1> |' + section)
		const table = div(box.dom)
		const own = mark(table)
		const embed = div(box.dom, 'internal-embed')
		const embedded = mark(embed)
		expect(whenInDrawing(table, [own])).toBe(true)
		expect(own.hasAttribute(ownAttribute)).toBe(true)
		expect(whenInDrawing(embed, [embedded])).toBe(false)
		expect(embedded.hasAttribute(ownAttribute)).toBe(false)
	})

	test('outside a drawing nothing is claimed', () => {
		const note = div(window.document.body as unknown as Element)
		const m = mark(note)
		expect(whenInDrawing(note, [m])).toBe(false)
		expect(m.hasAttribute(ownAttribute)).toBe(false)
	})
})

describe("a text box's rules section is read as a note's is", () => {
	test.each([
		['plain', 'words\n\n<!-- oxidian-format\no-1: fill red\n-->'],
		['spaces after the opening', 'words\n<!-- oxidian-format  \no-1: fill red\n-->'],
		['indented', 'words\n   <!-- oxidian-format\no-1: fill red\n  -->  '],
		['closing not on its own line', 'words\n<!-- oxidian-format\no-1: fill red -->'],
		['text after it', 'words\n<!-- oxidian-format\no-1: fill red\n-->\nmore'],
		['an example earlier, the real one last', '```\n<!-- oxidian-format\no-9: red\n-->\n```\n<!-- oxidian-format\no-1: fill red\n-->'],
		['empty', 'words\n<!-- oxidian-format\n-->']
	])('%s', (_name, text) => {
		const section = findSection(stringLines(text))
		const atEnd = !!section && !text.slice(section.to).trim()
		const { body, rules } = splitOwnRules(text)
		expect(rules !== '').toBe(atEnd)
		expect(body + rules).toBe(text)
	})
})
