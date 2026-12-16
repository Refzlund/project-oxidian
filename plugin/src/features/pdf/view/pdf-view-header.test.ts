import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

/*
	The PDF view's header action back to Obsidian's viewer (design → Opening PDFs). A merge once dropped it with
	every test green, because nothing could see a view's header. This reads the source: it sees the action is
	added on `PdfView` (which has a header) and not on `PdfEditor` (which embeds mount too), not that it works.
*/

describe("the PDF view's header", () => {
	test("has an action that opens Obsidian's viewer, on the view and not the editor", async () => {
		const source = await Bun.file(join(import.meta.dir, 'pdf-view.ts')).text()
		const view = source.slice(source.indexOf('export class PdfView '))
		const editor = source.slice(source.indexOf('export class PdfEditor '), source.indexOf('export class PdfView '))
		expect(view).toMatch(/this\.addAction\([^)]*Open in Obsidian’s viewer[^)]*\)\s*=>\s*this\.modes\.openOriginal\(this\.leaf\)\)/)
		expect(editor).not.toContain('addAction(')
	})
})
