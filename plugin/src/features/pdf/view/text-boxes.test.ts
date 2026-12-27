import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

/*
	Text boxes in the PDF view (2026-12-16, Arthur): typed in the drawings' own editor, so `$…$` maths, values
	and answers show live as they're typed, exactly as in a drawing; and a double-click never places one. Read
	from the source (nothing mounts the editor in tests, `drawings/drawn-hook.test.ts`); the editor's side of
	each is in `drawings/placed-text.test.ts`.
*/

const read = (file: string) => Bun.file(join(import.meta.dir, file)).text()

/** The PDF editor's host for the drawing editor, as written in `pdf-view.ts`. */
async function pdfHost(): Promise<string> {
	const view = (await read('pdf-view.ts')).replace(/\r\n/g, '\n')
	const editor = view.slice(view.indexOf('export class PdfEditor '), view.indexOf('export class PdfView '))
	const host = editor.slice(editor.indexOf('const host: DrawingHost = {'))
	return host.slice(0, host.indexOf('\n\t\t}\n'))
}

/** A drawing view's host, as written in `drawings/view.ts`. */
async function drawingHost(): Promise<string> {
	const view = (await read('../../drawings/view.ts')).replace(/\r\n/g, '\n')
	return view.slice(view.indexOf('renderText:'), view.indexOf('\n\t\t\t}', view.indexOf('renderText:')))
}

describe('a PDF’s text boxes are typed as a drawing’s are', () => {
	test('in Obsidian’s editor (live maths, `{{` values, answers), its note the companion note', async () => {
		const host = await pdfHost()
		expect(host).toContain('createTextEditor: (el, options) => createTextEditor(this.app, el, { ...options, sourcePath: this.#notePath() })')
		expect(host).toContain('plainFieldTyping: (before, typed) => plainFieldTyping(before, typed, typingRulesOf(this.plugin.settings.data))')
		// (Shown with the same renderer and note: what's typed looks as it will once done.)
		expect(host).toContain('renderText: (el, text, id, edit) => this.#renderText(el, text, id, edit)')
	})

	test('with the same editor and options as a drawing’s', async () => {
		const drawing = await drawingHost()
		expect(drawing).toContain('createTextEditor: (el, options) => createTextEditor(this.app, el, { ...options, sourcePath:')
		expect(drawing).toContain('plainFieldTyping: (before, typed) => plainFieldTyping(before, typed, typingRulesOf(plugin.settings.data))')
	})
})

test('pictures placed on the pages (a photographed signature) are shown, as a drawing’s are', async () => {
	expect(await pdfHost()).toContain("imageUrl: (src) => imageUrl(this.app, src, this.file?.path ?? '')")
})

// (What it is for: `drawings/live-wiring-component.test.ts`, "undo doesn’t bring back what somebody else deleted".)
test('the editor leaves the elements’ coordinates as the PDF’s host gives them, a drawing’s are rounded as its file has them', async () => {
	expect(await pdfHost()).toContain('ownCoordinates: true')
	expect(await drawingHost()).not.toContain('ownCoordinates')
})

describe('a double-click in a PDF', () => {
	test('never places a text box: the PDF’s host turns it off, a drawing’s leaves it on', async () => {
		expect(await pdfHost()).toContain('textOnDoubleClick: false')
		expect(await drawingHost()).not.toContain('textOnDoubleClick')
		const inline = await read('../../drawings/inline.ts')
		expect(inline).not.toContain('textOnDoubleClick')
	})
})
