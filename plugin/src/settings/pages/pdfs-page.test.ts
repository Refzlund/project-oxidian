import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { defaultSettings } from '../settings'

/*
	The PDFs page has a control for every PDF setting: a field added to `PdfSettings` without one fails here
	by name. (A census of the page's `setPdf('…'` calls: it sees a control is wired, not how it looks.)
*/

describe('the PDFs settings page', () => {
	test('sets every PDF setting', async () => {
		const page = await Bun.file(join(import.meta.dir, 'PdfsPage.svelte')).text()
		const missing = Object.keys(defaultSettings.pdf).filter((key) => !page.includes(`setPdf('${key}'`))
		expect(missing).toEqual([])
	})
})
