import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { defaultSettings } from '../settings'

/*
	The PDFs page has a control for every PDF setting: a field added to `PdfSettings` without one fails here
	by name. (A census of the page's `setPdf('…'` calls: it sees a control is wired, not how it looks.)
*/

/** Fields of `PdfSettings` that are the plugin's own bookkeeping, not a choice for the person: no control. */
const bookkeeping = new Set([
	// Which snippets folders were made Private, per sync account (`snippets/sharing.ts`).
	'snippetsSharing'
])

describe('the PDFs settings page', () => {
	test('sets every PDF setting', async () => {
		const page = await Bun.file(join(import.meta.dir, 'PdfsPage.svelte')).text()
		const missing = Object.keys(defaultSettings.pdf).filter((key) => !bookkeeping.has(key) && !page.includes(`setPdf('${key}'`))
		expect(missing).toEqual([])
	})

	test('every field it leaves out is one the settings have', () => {
		for (const key of bookkeeping) expect([key, key in defaultSettings.pdf]).toEqual([key, true])
	})
})
