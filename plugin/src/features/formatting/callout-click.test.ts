import { describe, expect, test } from 'bun:test'
import { keymap, type EditorView } from '@codemirror/view'
import { Window } from 'happy-dom'
import { clickIntoCallout, editRenderedSelection } from './callout-click'
import { measureRenderedCallout } from './callout-look'
import { editorState } from './test-editor'

/** Obsidian's rendered callout widget inside an editor's content, as Live Preview draws it. */
function setup(source: string) {
	const window = new Window()
	const doc = window.document as unknown as Document
	doc.body.innerHTML = `<div class="cm-editor"><div class="cm-content">
		<div class="cm-embed-block cm-callout"><div class="callout" data-callout="note">
			<div class="callout-title"><div class="callout-icon"></div><div class="callout-title-inner">Title</div></div>
			<div class="callout-content"><p>Contents <a href="#">link</a></p></div>
		</div></div></div></div>`
	const contentDOM = doc.querySelector<HTMLElement>('.cm-content')!
	const view = {
		state: editorState(source, [], true),
		dom: doc.querySelector<HTMLElement>('.cm-editor')!,
		contentDOM,
		posAtDOM: () => 0,
		focus() {},
		dispatch(spec: Parameters<EditorView['dispatch']>[0]) {
			this.state = this.state.update(spec as never).state
		}
	}
	return { window, doc, view }
}

function click(doc: Document, target: Element, caret?: { node: Node; offset: number }) {
	Object.assign(doc, { caretPositionFromPoint: () => (caret ? { offsetNode: caret.node, offset: caret.offset } : null) })
	const event = new (doc.defaultView as unknown as typeof globalThis).MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
	target.dispatchEvent(event)
	return event
}

describe('clicking a rendered callout', () => {
	const source = '> [!note] Title\n> Contents [link](x)'

	test('puts the cursor where the click was, and keeps Obsidian from selecting the whole callout', () => {
		const { doc, view } = setup(source)
		const text = doc.querySelector('p')!.firstChild!
		let handled = false
		view.contentDOM.addEventListener(
			'click',
			(e) => {
				handled = clickIntoCallout(view as unknown as EditorView, e as MouseEvent)
			},
			true
		)
		const event = click(doc, doc.querySelector('p')!, { node: text, offset: 4 })
		expect(handled).toBe(true)
		expect(event.defaultPrevented).toBe(true)
		const { head, empty } = view.state.selection.main
		expect(empty).toBe(true)
		expect(view.state.doc.sliceString(head - 6, head)).toBe('> Cont')
	})

	test('in the title', () => {
		const { doc, view } = setup(source)
		const text = doc.querySelector('.callout-title-inner')!.firstChild!
		const event = click(doc, doc.querySelector('.callout-title-inner')!, { node: text, offset: 2 })
		expect(clickIntoCallout(view as unknown as EditorView, event)).toBe(true)
		const { head } = view.state.selection.main
		expect(view.state.doc.sliceString(head - 2, head + 3)).toBe('Title')
	})

	const key = (doc: Document, init: KeyboardEventInit) =>
		new (doc.defaultView as unknown as typeof globalThis).KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })

	test('text selected in it is left for copying; an editing key edits it in the source', () => {
		const { doc, view } = setup(source)
		const text = doc.querySelector('p')!.firstChild!
		doc.defaultView!.getSelection()!.setBaseAndExtent(text, 3, text, 8)
		expect(clickIntoCallout(view as unknown as EditorView, click(doc, doc.querySelector('p')!, { node: text, offset: 8 }))).toBe(false)
		expect(editRenderedSelection(view as unknown as EditorView, key(doc, { key: 'c', ctrlKey: true }))).toBe(false)
		const typed = key(doc, { key: 'X' })
		expect(editRenderedSelection(view as unknown as EditorView, typed)).toBe(true)
		expect(typed.defaultPrevented).toBe(true)
		expect(view.state.doc.toString()).toBe('> [!note] Title\n> ConX [link](x)')
	})

	test("other editing keys run the editor's own bindings on the selection; AltGr characters type", () => {
		const { doc, view } = setup(source)
		// Obsidian's Enter continues the callout.
		view.state = editorState(
			source,
			[keymap.of([{ key: 'Enter', run: (v) => (v.dispatch(v.state.replaceSelection('\n> ')), true) }])],
			true
		)
		const text = doc.querySelector('p')!.firstChild!
		doc.defaultView!.getSelection()!.setBaseAndExtent(text, 3, text, 8)
		const enter = key(doc, { key: 'Enter' })
		expect(editRenderedSelection(view as unknown as EditorView, enter)).toBe(true)
		expect(enter.defaultPrevented).toBe(true)
		expect(view.state.doc.toString()).toBe('> [!note] Title\n> Con\n>  [link](x)')
		const again = setup(source)
		const word = again.doc.querySelector('p')!.firstChild!
		again.doc.defaultView!.getSelection()!.setBaseAndExtent(word, 0, word, 3)
		expect(editRenderedSelection(again.view as unknown as EditorView, Object.assign(key(again.doc, { key: '@', ctrlKey: true, altKey: true }), { getModifierState: (k: string) => k === 'AltGraph' }))).toBe(true)
		expect(again.view.state.doc.toString()).toBe('> [!note] Title\n> @tents [link](x)')
	})

	test("a selection's ends keep hidden marks outside it", () => {
		const select = (source: string, html: string, from: number, to: number) => {
			const { doc, view } = setup(source)
			doc.querySelector('.callout-content')!.innerHTML = html
			const text = doc.querySelector('p')!.firstChild!
			doc.defaultView!.getSelection()!.setBaseAndExtent(text, from, text, to)
			// Ctrl+X: selected in the source, then cut by the editor's own cut event.
			editRenderedSelection(view as unknown as EditorView, key(doc, { key: 'x', ctrlKey: true }))
			const { from: a, to: b } = view.state.selection.main
			return view.state.sliceDoc(a, b)
		}
		// "foo " and " baz" around a bold word, and a link's alias.
		expect(select('> [!note] T\n> foo **bar** baz', '<p>foo bar baz</p>', 0, 4)).toBe('foo ')
		expect(select('> [!note] T\n> foo **bar** baz', '<p>foo bar baz</p>', 7, 11)).toBe(' baz')
		expect(select('> [!note] T\n> see [[Page|alias]] now', '<p>see alias now</p>', 0, 4)).toBe('see ')
		expect(select('> [!note] T\n> see [[Page|alias]] now', '<p>see alias now</p>', 9, 13)).toBe(' now')
	})

	test('links in it keep their own clicks', () => {
		const { doc, view } = setup(source)
		const event = click(doc, doc.querySelector('a')!)
		expect(clickIntoCallout(view as unknown as EditorView, event)).toBe(false)
		expect(event.defaultPrevented).toBe(false)
	})
})

describe('measuring a rendered callout', () => {
	type R = [number, number, number, number]
	const rect = (r: R) => ({ left: r[0], top: r[1], right: r[2], bottom: r[3], width: r[2] - r[0], height: r[3] - r[1] })
	/** Element boxes by class (or tag), and text glyph boxes by text. */
	function layout(doc: Document, boxes: Record<string, R>, texts: Record<string, R>) {
		for (const el of doc.querySelectorAll('*')) {
			const key = [...el.classList].find((c) => c in boxes) ?? el.tagName
			if (boxes[key]) Object.assign(el, { getBoundingClientRect: () => rect(boxes[key]) })
		}
		const createRange = doc.createRange.bind(doc)
		Object.assign(doc, {
			createRange: () => {
				const range = createRange()
				let text = ''
				return Object.assign(range, {
					selectNodeContents: (n: Node) => (text = n.textContent ?? ''),
					getClientRects: () => (texts[text] ? [rect(texts[text])] : []),
					getBoundingClientRect: () => rect(texts[text] ?? [0, 0, 0, 0])
				})
			}
		})
	}
	// Edited lines: the title's glyphs start 4px into a 24px line, a text line's 4px in and end 4px early.
	const edited = { titleText: 4, titleHeight: 24, text: 4, textBottom: 4, icon: null }

	test('the text, the box and the space around it end up where they were', () => {
		const { doc, view } = setup('> [!note] Title\n> Contents')
		layout(
			doc,
			{ 'cm-callout': [0, 0, 400, 130], callout: [0, 10, 400, 100], 'callout-title': [24, 22, 388, 43] },
			{ Title: [44, 24, 80, 41], 'Contents ': [24, 58, 90, 74], link: [92, 58, 120, 74] }
		)
		expect(measureRenderedCallout(view.contentDOM, edited)).toEqual({
			'--oxidian-callout-outer-top': '10px',
			'--oxidian-callout-top': '10px',
			'--oxidian-callout-gap': '10px',
			'--oxidian-callout-bottom': '22px',
			'--oxidian-callout-outer-bottom': '30px',
			'--oxidian-callout-inset': '24px',
			'--oxidian-callout-inset-end': '12px',
			'--oxidian-callout-header-width': '20px',
			'--oxidian-callout-header-margin': '0px'
		})
	})

	test('paragraph breaks and a list after a paragraph take the rendered spacing', () => {
		const { doc, view } = setup('> [!note] Title\n> One\n>\n> Two\n> - Three')
		doc.querySelector('.callout-content')!.innerHTML = '<p class="a">One</p><p class="b">Two</p><ul class="c"><li>Three</li></ul>'
		layout(
			doc,
			{ 'cm-callout': [0, 0, 400, 200], callout: [0, 0, 400, 190], 'callout-title': [24, 12, 388, 33] },
			// One ends at 66, Two starts 16px later (a paragraph margin), Three 16px after Two.
			{ Title: [44, 14, 80, 31], One: [24, 50, 60, 66], Two: [24, 82, 60, 98], Three: [40, 114, 80, 130] }
		)
		const spacing = measureRenderedCallout(view.contentDOM, edited)!
		expect(spacing['--oxidian-callout-para-gap']).toBe('8px')
		expect(spacing['--oxidian-callout-list-gap']).toBe('8px')
	})

	test('a callout with only a title sets no gap or bottom', () => {
		const { doc, view } = setup('> [!note] Title')
		doc.querySelector('.callout-content')!.remove()
		layout(doc, { 'cm-callout': [0, 0, 400, 50], callout: [0, 0, 400, 50], 'callout-title': [24, 12, 388, 32] }, { Title: [44, 14, 80, 30] })
		const spacing = measureRenderedCallout(view.contentDOM, edited)!
		expect(spacing['--oxidian-callout-top']).toBe('10px')
		expect('--oxidian-callout-gap' in spacing).toBe(false)
		expect('--oxidian-callout-bottom' in spacing).toBe(false)
	})

	test("the icon gets the rendered icon's size and place next to the title", () => {
		const { doc, view } = setup('> [!note] Title\n> Contents')
		doc.querySelector('.callout-icon')!.innerHTML = '<svg class="svg-icon"></svg>'
		layout(
			doc,
			{ 'cm-callout': [0, 0, 400, 130], callout: [0, 10, 400, 100], 'callout-title': [24, 22, 388, 43], 'svg-icon': [24, 25, 42, 43] },
			{ Title: [44, 24, 80, 41], 'Contents ': [24, 58, 90, 74], link: [92, 58, 120, 74] }
		)
		// Edited, the icon sits 20px left of the title's text and 3px below its top.
		const spacing = measureRenderedCallout(view.contentDOM, { ...edited, icon: { x: -20, y: 3 } })!
		expect(spacing['--oxidian-callout-icon-size']).toBe('18px')
		expect(spacing['--oxidian-callout-icon-x']).toBe('0px')
		expect(spacing['--oxidian-callout-icon-y']).toBe('-2px')
	})
})