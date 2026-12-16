import { describe, expect, test } from 'bun:test'
import { window } from '../../../maths-editor/test-dom'
import { droppedRows, isListDrag, listDragType, startListDrag, whenDragsEnd } from './list-drag'

/** An empty drag store, as a browser hands one to `dragstart`. */
const transfer = () => new window.DataTransfer() as unknown as DataTransfer

describe('what a row dragged in a sidebar list carries', () => {
	test('only the private type: no text, link or HTML a note would insert, even when some was set before', () => {
		const data = transfer()
		data.setData('text/plain', '![](https://attacker.example/t.png) [[Secret]]')
		startListDrag(data, 'list-1', [3, 4])
		expect([...data.types]).toEqual([listDragType])
		expect(data.getData('text/plain')).toBe('')
		expect(data.effectAllowed).toBe('move')
	})

	test('a drop reads the rows back, only in the list the drag started in', () => {
		const data = transfer()
		startListDrag(data, 'list-1', [3, 4])
		expect(droppedRows(data, 'list-1')).toEqual([3, 4])
		// (Another PDF's sidebar, or another tab: its own list.)
		expect(droppedRows(data, 'list-2')).toBeUndefined()
	})

	test('anything else dropped is no list drag: text, a file, data that isn’t a list drag’s, or no data at all', () => {
		const text = transfer()
		text.setData('text/plain', 'Notes.md')
		expect(isListDrag(text)).toBe(false)
		expect(droppedRows(text, 'list-1')).toBeUndefined()
		expect(isListDrag(null)).toBe(false)
		expect(droppedRows(null, 'list-1')).toBeUndefined()
		for (const garbage of ['{', '"rows"', '{"list":"list-1"}', '{"list":"list-1","rows":"3"}']) {
			const data = transfer()
			data.setData(listDragType, garbage)
			// (Its type alone, while dragged over: the data can be read only at the drop.)
			expect(isListDrag(data)).toBe(true)
			expect(droppedRows(data, 'list-1')).toBeUndefined()
		}
	})
})

describe('a list’s drag ends', () => {
	test('when any drag in the document starts, ends, or is dropped anywhere; and no longer once let go', () => {
		const doc = window.document as unknown as Document
		let ended = 0
		const stop = whenDragsEnd(doc, () => ended++)
		for (const type of ['dragstart', 'dragend', 'drop']) doc.body.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event)
		// (A drag over the list doesn't end it.)
		doc.body.dispatchEvent(new window.Event('dragover', { bubbles: true }) as unknown as Event)
		expect(ended).toBe(3)
		stop()
		doc.body.dispatchEvent(new window.Event('drop', { bubbles: true }) as unknown as Event)
		expect(ended).toBe(3)
	})

	test('before the row the event reaches: a new drag is set by its row after the old one ends, not ended with it', () => {
		const doc = window.document as unknown as Document
		const order: string[] = []
		const row = doc.createElement('div')
		doc.body.appendChild(row)
		for (const type of ['dragstart', 'drop']) row.addEventListener(type, () => order.push(type))
		const stop = whenDragsEnd(doc, () => order.push('ended'))
		row.dispatchEvent(new window.Event('dragstart', { bubbles: true }) as unknown as Event)
		row.dispatchEvent(new window.Event('drop', { bubbles: true }) as unknown as Event)
		expect(order).toEqual(['ended', 'dragstart', 'ended', 'drop'])
		stop()
		row.remove()
	})
})
