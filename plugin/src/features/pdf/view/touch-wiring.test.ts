import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

/*
	What fixes "when I try to scroll on my phone, it selects" (Arthur, 2026-12-20) is the PDF view switching on the
	editor's and Obsidian's touch behaviour: each line below, deleted, brings the complaint back with every other
	test green (the editor's side is `drawings/finger-pan.test.ts`, the gestures' `touch-input.test.ts`). Read from
	the source, as `text-boxes.test.ts` reads the host's other switches: nothing mounts the editor in tests.
*/

const read = (file: string) => Bun.file(join(import.meta.dir, file)).text()

/** The PDF editor (`PdfEditor` in `pdf-view.ts`), its line endings made `\n`. */
async function pdfEditor(): Promise<string> {
	const view = (await read('pdf-view.ts')).replace(/\r\n/g, '\n')
	return view.slice(view.indexOf('export class PdfEditor '), view.indexOf('export class PdfView '))
}

/** The PDF editor's host for the drawing editor. */
async function pdfHost(): Promise<string> {
	const editor = await pdfEditor()
	const host = editor.slice(editor.indexOf('const host: DrawingHost = {'))
	return host.slice(0, host.indexOf('\n\t\t}\n'))
}

describe('a finger on the PDF view’s pages', () => {
	test('pans with the pointer tool, and flings: the host asks the editor for both', async () => {
		const host = await pdfHost()
		expect(host).toContain('fingerPans: true')
		expect(host).toContain('panReleased: (e) => this.#touch.panReleased(e)')
	})

	test('a drawing’s host leaves the editor as it was (a finger’s drag selects there)', async () => {
		const drawing = await read('../../drawings/view.ts')
		expect(drawing).not.toContain('fingerPans')
		expect(drawing).not.toContain('panReleased')
	})

	test('is never taken by Obsidian as its swipe (the pull-down command palette, the side drawers)', async () => {
		const editor = await pdfEditor()
		expect(editor).toContain("this.#editor.dataset.ignoreSwipe = 'true'")
	})

	test('its gestures and its text selection listen, with palm rejection, before the pages’ clicks', async () => {
		const editor = await pdfEditor()
		const order = ['this.#pens.listen(this, this.#editor)', 'this.#touchText.listen(this)', 'this.#touch.listen(this)', 'this.#pointer.listen(this)'].map((line) => editor.indexOf(line))
		expect(order.every((at) => at > 0)).toBe(true)
		expect([...order].sort((a, b) => a - b)).toEqual(order)
	})
})
