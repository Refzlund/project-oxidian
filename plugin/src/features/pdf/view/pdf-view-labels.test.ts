import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

/*
	What only the view connects: the PDF's own page labels, read once it's open, are kept in its companion note for
	links to show (`own/read.ts` `readPageLabelsFor`). Nothing can open a view here, so this reads the source: it
	sees the call is made where the view reads the PDF's own things, not that it works (`own/read.test.ts` grades
	that).
*/

describe('the PDF’s own page labels', () => {
	test('are read through readPageLabelsFor, which keeps them for links, each time the view opens a PDF', async () => {
		const view = await Bun.file(join(import.meta.dir, 'pdf-view.ts')).text()
		const readOwn = view.slice(view.indexOf('\t#readOwn(opened: OpenedPdf): void {'))
		expect(readOwn.slice(0, readOwn.indexOf('\n\t}'))).toContain('readPageLabelsFor(opened)')
		expect(view).toContain('this.#readOwn(opened)')
	})
})
