import { describe, expect, mock, test } from 'bun:test'
import { EditorSelection, EditorState, StateField } from '@codemirror/state'

// Obsidian's Live Preview flag, always on (as the formatting tests do: Bun shares module mocks between files).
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

const { markNotation, formatSectionExtension } = await import('../formatting/format-section')
const { chooseImage, chosenImage, clickedImage, lineLooks } = await import('./image-bar')

const section = (...rules: string[]) => `\n\n<!-- oxidian-format\n${rules.join('\n')}\n-->`

const stateOf = (doc: string, cursor = 0) =>
	EditorState.create({
		doc,
		selection: EditorSelection.cursor(cursor),
		extensions: [livePreview, markNotation.of('marks'), formatSectionExtension(() => true), clickedImage]
	})

const sourceOf = (state: EditorState) => {
	const image = chosenImage(state)
	return image ? state.sliceDoc(image.from, image.to) : null
}

describe('the chosen image', () => {
	const doc = 'Text\n![[a.png]]\nMore text\n![[b.png]]'

	test('the cursor’s image, or none', () => {
		expect(sourceOf(stateOf(doc, doc.indexOf('a.png')))).toBe('![[a.png]]')
		expect(sourceOf(stateOf(doc, 1))).toBeNull()
	})

	test('a clicked image is chosen wherever the cursor is, and kept through edits before it', () => {
		let state = stateOf(doc, 1)
		state = state.update({ effects: chooseImage.of(doc.indexOf('![[b.png]]')) }).state
		expect(sourceOf(state)).toBe('![[b.png]]')
		state = state.update({ changes: { from: 0, insert: 'More ' } }).state
		expect(sourceOf(state)).toBe('![[b.png]]')
	})

	test('moving the cursor or typing forgets the click', () => {
		const clicked = stateOf(doc, 1).update({ effects: chooseImage.of(doc.indexOf('![[b.png]]')) }).state
		expect(sourceOf(clicked.update({ selection: EditorSelection.cursor(2), userEvent: 'select.pointer' }).state)).toBeNull()
		expect(sourceOf(clicked.update({ changes: { from: 1, insert: 'x' }, userEvent: 'input.type' }).state)).toBeNull()
	})

	test('a clicked image whose text is gone isn’t chosen', () => {
		const at = doc.indexOf('![[b.png]]')
		const clicked = stateOf(doc, 1).update({ effects: chooseImage.of(at) }).state
		const gone = clicked.update({ changes: { from: at, to: doc.length, insert: 'plain' } }).state
		expect(sourceOf(gone)).toBeNull()
	})
})

describe('looks in Live Preview', () => {
	/** Each decorated line's number and classes. */
	function lineClasses(state: EditorState) {
		const result: [number, string][] = []
		lineLooks(state, 0, state.doc.length).between(0, state.doc.length, (from, _to, deco) => {
			result.push([state.doc.lineAt(from).number, deco.spec.class as string])
		})
		return result
	}

	test('an image’s line takes its look, and its caption’s line its alignment', () => {
		const state = stateOf('<o-1>![[a.png]]</o-1>\n<o-2>Cap</o-2>\nText' + section('o-1: image centre; shadow; crop 10%', 'o-2: caption'))
		expect(lineClasses(state)).toEqual([
			[1, 'oxidian-image-line oxidian-image-line--centre oxidian-image-line--shadow oxidian-image-line--cropped'],
			[2, 'oxidian-caption-line oxidian-image-line--centre']
		])
	})

	test('an unstyled image’s caption still gets a caption line; a line with two images gets nothing', () => {
		const state = stateOf('![[a.png]]\n<o-2>Cap</o-2>\n<o-1>![[a.png]]</o-1> <o-1>![[b.png]]</o-1>' + section('o-1: image right', 'o-2: caption'))
		expect(lineClasses(state)).toEqual([[2, 'oxidian-caption-line']])
	})
})

describe('a picture shown by a {{reference}}', () => {
	const doc = '# {{Picture|200|Square}} Malte\nText {{Name}}'
	const at = doc.indexOf('{{Picture')

	test('isn’t chosen by the cursor alone: its text doesn’t say it’s a picture', () => {
		expect(sourceOf(stateOf(doc, doc.indexOf('Malte')))).toBeNull()
	})

	test('a click chooses it, with its text and the shape its own options give it', () => {
		const clicked = stateOf(doc, 1).update({ effects: chooseImage.of(at) }).state
		const image = chosenImage(clicked)
		expect(sourceOf(clicked)).toBe('{{Picture|200|Square}}')
		expect(image?.reference).toEqual({ raw: 'Picture|200|Square', shape: 'square' })
		// The cursor on another reference's line doesn't make that one a picture.
		expect(sourceOf(clicked.update({ selection: EditorSelection.cursor(doc.indexOf('Name')), userEvent: 'select.pointer' }).state)).toBeNull()
	})

	test('one styled as an image is one without a click, and its line takes its look', () => {
		const styled = stateOf('# <o-1>{{Picture|200}}</o-1> Malte' + section('o-1: image centre'), 3)
		expect(chosenImage(styled)?.reference?.raw).toBe('Picture|200')
		expect(lineClasses(styled)).toEqual([[1, 'oxidian-image-line oxidian-image-line--centre']])
	})

	test('a value’s mark without an image look doesn’t make it a picture', () => {
		expect(sourceOf(stateOf('<o-1>{{Name}}</o-1>' + section('o-1: bold'), 2))).toBeNull()
	})
})

/** Each decorated line's number and classes. */
function lineClasses(state: EditorState) {
	const result: [number, string][] = []
	lineLooks(state, 0, state.doc.length).between(0, state.doc.length, (from, _to, deco) => {
		result.push([state.doc.lineAt(from).number, deco.spec.class as string])
	})
	return result
}
