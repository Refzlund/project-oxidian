import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { clickTarget, endsEditing, type KeyPress } from './table-cells'

const key = (over: Partial<KeyPress>): KeyPress => ({
	key: 'Escape',
	ctrlKey: false,
	metaKey: false,
	altKey: false,
	shiftKey: false,
	defaultPrevented: false,
	isComposing: false,
	...over
})

describe('keys in a table cell', () => {
	test('Escape and Ctrl/Cmd+Enter end editing', () => {
		expect(endsEditing(key({}))).toBe(true)
		expect(endsEditing(key({ key: 'Enter', ctrlKey: true }))).toBe(true)
		expect(endsEditing(key({ key: 'Enter', metaKey: true }))).toBe(true)
	})

	test('other keys, and Escape with a modifier, do not', () => {
		expect(endsEditing(key({ key: 'Enter' }))).toBe(false)
		expect(endsEditing(key({ key: 'a', ctrlKey: true }))).toBe(false)
		expect(endsEditing(key({ shiftKey: true }))).toBe(false)
		expect(endsEditing(key({ altKey: true }))).toBe(false)
	})

	test('not a key already taken (a suggestion list closing), nor one ending an IME composition', () => {
		expect(endsEditing(key({ defaultPrevented: true }))).toBe(false)
		expect(endsEditing(key({ isComposing: true }))).toBe(false)
		expect(endsEditing(key({ key: 'Enter', ctrlKey: true, defaultPrevented: true }))).toBe(false)
	})
})

/** A Live Preview table as Obsidian draws it, with a link, a checkbox, handles and + buttons. */
function table() {
	const doc = new Window().document as unknown as Document
	doc.body.innerHTML = `<div class="cm-content">
		<div class="cm-line">before</div>
		<div class="cm-embed-block cm-table-widget"><div class="table-wrapper"><table>
			<thead><tr><th><div class="table-cell-wrapper"><span id="head">Head</span></div><div class="table-col-drag-handle"><svg id="col-handle"></svg></div></th></tr></thead>
			<tbody><tr><td id="cell"><div class="table-cell-wrapper"><span id="text">plain</span> <a id="link" href="#"><span id="link-text">Note</span></a> <input id="box" type="checkbox"></div><div class="table-row-drag-handle" id="row-handle"></div></td></tr></tbody>
		</table><div class="table-row-btn" id="row-btn"></div></div></div>
	</div>`
	return (id: string) => doc.getElementById(id) as unknown as Element
}

describe('where a click into a table is played', () => {
	test('to the text clicked, in a cell', () => {
		const at = table()
		expect(clickTarget(at('text'))).toBe(at('text'))
		expect(clickTarget(at('head'))).toBe(at('head'))
	})

	test('never to a link or a checkbox: to their cell', () => {
		const at = table()
		expect(clickTarget(at('link-text'))).toBe(at('cell'))
		expect(clickTarget(at('link'))).toBe(at('cell'))
		expect(clickTarget(at('box'))).toBe(at('cell'))
	})

	test("never to a table's handles: to their cell", () => {
		const at = table()
		expect(clickTarget(at('row-handle'))).toBe(at('cell'))
		expect(clickTarget(at('col-handle'))?.tagName).toBe('TH')
	})

	test('nowhere outside the cells (the + buttons, text around the table)', () => {
		const at = table()
		expect(clickTarget(at('row-btn'))).toBeNull()
		const line = at('text').ownerDocument.querySelector('.cm-line')!
		expect(clickTarget(line)).toBeNull()
	})
})
