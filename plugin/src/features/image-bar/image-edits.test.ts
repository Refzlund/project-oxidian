import { describe, expect, mock, test } from 'bun:test'
import { EditorSelection, StateField } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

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

const { FakeView, editorState } = await import('../formatting/test-editor')
const { markNotation, formatSectionExtension } = await import('../formatting/format-section')
const { editCaption, imageTargetAt, leaveCaption, removeCaption, setImageLook, setReferenceShape } = await import('./image-edits')

const section = (...rules: string[]) => `\n\n<!-- oxidian-format\n${rules.join('\n')}\n-->`

function view(doc: string, cursor = doc.indexOf('![')) {
	const state = editorState(doc, [livePreview, markNotation.of('marks'), formatSectionExtension(() => true)], true)
	return new FakeView(state.update({ selection: EditorSelection.cursor(cursor) }).state)
}
const asView = (v: InstanceType<typeof FakeView>) => v as unknown as EditorView
const target = (v: InstanceType<typeof FakeView>, pos = v.state.selection.main.head) => {
	const found = imageTargetAt(v.state, pos)
	if (!found) throw new Error('no image there')
	return found
}

describe('an image’s look', () => {
	test('the first change wraps the image in a mark and writes its rule', () => {
		const v = view('Text\n![[cell.png]]\nMore')
		setImageLook(asView(v), target(v), { align: 'centre' })
		expect(v.state.doc.toString()).toBe('Text\n<o-1>![[cell.png]]</o-1>\nMore' + section('o-1: image centre'))
	})

	test('turning the shadow off writes no-shadow; turning it on again goes back to the theme’s', () => {
		const v = view('![[cell.png]]')
		setImageLook(asView(v), target(v), { shadow: false })
		expect(v.state.doc.toString()).toBe('<o-1>![[cell.png]]</o-1>' + section('o-1: image; no-shadow'))
		setImageLook(asView(v), target(v), { shadow: undefined })
		expect(v.state.doc.toString()).toBe('![[cell.png]]')
	})

	test('a later change rewrites the rule; the old one goes', () => {
		const v = view('<o-1>![[cell.png]]</o-1>' + section('o-1: image centre'))
		setImageLook(asView(v), target(v), { shadow: true })
		expect(v.state.doc.toString()).toBe('<o-2>![[cell.png]]</o-2>' + section('o-2: image centre; shadow'))
	})

	test('two images sharing a rule: restyling one leaves the other’s', () => {
		const v = view('<o-1>![[a.png]]</o-1>\n<o-1>![[b.png]]</o-1>' + section('o-1: image right'))
		setImageLook(asView(v), target(v), { shape: 'circle' })
		expect(v.state.doc.toString()).toBe('<o-2>![[a.png]]</o-2>\n<o-1>![[b.png]]</o-1>' + section('o-1: image right', 'o-2: image right; shape circle'))
	})

	test('an image looking as another already does reuses that mark', () => {
		const v = view('<o-1>![[a.png]]</o-1>\n![[b.png]]' + section('o-1: image right'), 30)
		setImageLook(asView(v), target(v), { align: 'right' })
		expect(v.state.doc.toString()).toBe('<o-1>![[a.png]]</o-1>\n<o-1>![[b.png]]</o-1>' + section('o-1: image right'))
	})

	test('back to how Obsidian shows it: the mark and its rule go', () => {
		const v = view('a <o-3>![alt](x.png)</o-3> b' + section('o-3: image left'))
		setImageLook(asView(v), target(v), { align: undefined })
		expect(v.state.doc.toString()).toBe('a ![alt](x.png) b')
	})

	test('a mark with a colour as well keeps its colour when the look is reset', () => {
		const v = view('<o-1>![[a.png]]</o-1>' + section('o-1: red; image left'))
		setImageLook(asView(v), target(v), { align: undefined })
		expect(v.state.doc.toString()).toBe('<o-2>![[a.png]]</o-2>' + section('o-2: red'))
	})

	test('a crop', () => {
		const v = view('![[cell.png|300]]')
		setImageLook(asView(v), target(v), { crop: { top: 10, right: 0, bottom: 12.25, left: 5 } })
		expect(v.state.doc.toString()).toBe('<o-1>![[cell.png|300]]</o-1>' + section('o-1: image; crop 10% 0% 12.3% 5%'))
	})

	test('a drawing’s text (no section possible) is left alone', () => {
		const state = editorState('![[cell.png]]', [livePreview, markNotation.of('legacy'), formatSectionExtension(() => true)], true)
		const v = new FakeView(state)
		expect(setImageLook(asView(v), target(v, 0), { align: 'centre' })).toBe(false)
		expect(v.state.doc.toString()).toBe('![[cell.png]]')
	})
})

describe('captions', () => {
	test('adding one: a marked line under the image, its placeholder selected', () => {
		const v = view('![[cell.png]]\nNext')
		editCaption(asView(v), target(v))
		const doc = v.state.doc.toString()
		expect(doc).toBe('![[cell.png]]\n<o-1>Caption</o-1>\nNext' + section('o-1: caption'))
		const { from, to } = v.state.selection.main
		expect(doc.slice(from, to)).toBe('Caption')
	})

	test('typing replaces the placeholder; the caption belongs to the image', () => {
		const v = view('<o-1>![[cell.png]]</o-1>' + section('o-1: image centre'))
		editCaption(asView(v), target(v))
		const { from, to } = v.state.selection.main
		v.dispatch({ changes: { from, to, insert: 'Photo by [Ada](https://example.com)' }, userEvent: 'input.type' })
		expect(v.state.doc.toString()).toBe('<o-1>![[cell.png]]</o-1>\n<o-2>Photo by [Ada](https://example.com)</o-2>' + section('o-1: image centre', 'o-2: caption'))
		const image = target(v, 3)
		expect(v.state.sliceDoc(image.caption!.openTo, image.caption!.closeFrom)).toBe('Photo by [Ada](https://example.com)')
		// From the caption line, the bar still works on the image above it.
		expect(imageTargetAt(v.state, image.caption!.openTo + 2)?.from).toBe(image.from)
	})

	test('in a quote or list item, the caption line continues it; never in a table row', () => {
		const quote = view('> ![[cell.png]]')
		editCaption(asView(quote), target(quote))
		expect(quote.state.doc.toString()).toBe('> ![[cell.png]]\n> <o-1>Caption</o-1>' + section('o-1: caption'))
		const list = view('- ![[cell.png]]')
		editCaption(asView(list), target(list))
		expect(list.state.doc.toString()).toBe('- ![[cell.png]]\n  <o-1>Caption</o-1>' + section('o-1: caption'))
		const table = view('| ![[cell.png]] |')
		expect(editCaption(asView(table), target(table))).toBe(false)
		expect(table.state.doc.toString()).toBe('| ![[cell.png]] |')
	})

	test('with one already, the button selects its text', () => {
		const v = view('![[cell.png]]\n<o-1>The [[Animal Kingdom]]</o-1>' + section('o-1: caption'))
		editCaption(asView(v), target(v))
		const { from, to } = v.state.selection.main
		expect(v.state.sliceDoc(from, to)).toBe('The [[Animal Kingdom]]')
	})

	test('removing one removes its line and its rule', () => {
		const v = view('![[cell.png]]\n<o-1>The nucleus</o-1>\nNext' + section('o-1: caption'))
		removeCaption(asView(v), target(v))
		expect(v.state.doc.toString()).toBe('![[cell.png]]\nNext')
	})

	test('Enter in a caption starts a new line after it, keeping the mark whole', () => {
		const doc = '> ![[cell.png]]\n> <o-1>The caption</o-1>\n> More' + section('o-1: caption')
		const v = view(doc, doc.indexOf('caption<') + 'caption'.length)
		expect(leaveCaption(asView(v))).toBe(true)
		const after = '> ![[cell.png]]\n> <o-1>The caption</o-1>\n> \n> More'
		expect(v.state.doc.toString()).toBe(after + section('o-1: caption'))
		expect(v.state.selection.main.head).toBe(after.indexOf('\n> \n') + 3)
	})

	test('Enter elsewhere, or on a line that only looks like a caption, does what it always does', () => {
		const doc = '![[cell.png]]\n<o-1>Cap</o-1>\nText' + section('o-1: caption')
		expect(leaveCaption(asView(view(doc, doc.indexOf('Text') + 2)))).toBe(false)
		expect(leaveCaption(asView(view(doc, 3)))).toBe(false)
		const red = '![[cell.png]]\n<o-1>Red</o-1>' + section('o-1: red')
		expect(leaveCaption(asView(view(red, red.indexOf('Red'))))).toBe(false)
	})
})

describe('a referenced picture’s shape', () => {
	const referenceAt = (v: InstanceType<typeof FakeView>) => {
		const at = v.state.doc.toString().indexOf('{{')
		const found = imageTargetAt(v.state, at, at)
		if (!found) throw new Error('no picture there')
		return found
	}

	test('is written into the reference, replacing the one it had and keeping its size', () => {
		const v = view('# {{Picture|200|Square}} Malte', 0)
		setReferenceShape(asView(v), referenceAt(v), 'circle')
		expect(v.state.doc.toString()).toBe('# {{Picture|200|circle}} Malte')
	})

	test('none takes it out, so the property’s Picture Style shows', () => {
		const v = view('{{Picture|round|200}}', 0)
		setReferenceShape(asView(v), referenceAt(v), undefined)
		expect(v.state.doc.toString()).toBe('{{Picture|200}}')
	})

	test('its alignment goes in a mark around the reference, as an image’s does', () => {
		const v = view('{{Picture|200}}', 0)
		setImageLook(asView(v), referenceAt(v), { align: 'right' })
		expect(v.state.doc.toString()).toBe('<o-1>{{Picture|200}}</o-1>' + section('o-1: image right'))
	})
})
