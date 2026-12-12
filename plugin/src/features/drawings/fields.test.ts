import { describe, expect, test } from 'bun:test'
import { doc } from '../../testing/obsidian-dom'
import { inField } from './fields'

/*
	Keys typed into a field inside the editor stay there (`Drawing.svelte` `onKeyDown` leaves them alone):
	a form field or comment card in a host's background layer, as the properties and values panels.
*/

/** An editor with a host's background layer holding `inner`, and the element itself. */
function editorWith(inner: string): { root: HTMLElement; target: HTMLElement } {
	const root = doc.createElement('div')
	root.className = 'oxidian-drawing-editor'
	root.innerHTML = `<div class="oxidian-drawing-background"><div class="page">${inner}</div></div><svg class="oxidian-drawing-canvas"></svg>`
	doc.body.append(root)
	return { root, target: root.querySelector('[data-target]') as HTMLElement }
}

describe('a field in the editor keeps its keys', () => {
	test("a PDF form's fields, and a comment card being written", () => {
		for (const inner of [
			'<input data-target type="text">',
			'<textarea data-target></textarea>',
			'<select data-target><option>A</option></select>',
			'<div data-target contenteditable="true">A comment</div>',
			'<div data-target contenteditable="">A comment</div>',
			'<div data-target contenteditable="plaintext-only">A comment</div>'
		]) {
			const { root, target } = editorWith(inner)
			expect(inField(target, root)).toBe(true)
		}
	})

	test('the canvas, the editor itself, a button and a read-only card are not fields', () => {
		const { root, target } = editorWith('<button data-target>Go</button>')
		expect(inField(target, root)).toBe(false)
		expect(inField(root, root)).toBe(false)
		expect(inField(root.querySelector('svg'), root)).toBe(false)
		const card = editorWith('<div data-target contenteditable="false">A comment</div>')
		expect(inField(card.target, card.root)).toBe(false)
	})

	test("a field outside the editor isn't its to guard", () => {
		const { root } = editorWith('')
		const outside = doc.createElement('input')
		doc.body.append(outside)
		expect(inField(outside, root)).toBe(false)
		expect(inField(null, root)).toBe(false)
		expect(inField(outside, undefined)).toBe(false)
	})
})
