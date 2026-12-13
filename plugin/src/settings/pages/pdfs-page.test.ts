import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { defaultSettings } from '../settings'

/*
	The PDFs page has a control for every PDF setting: a field added to `PdfSettings` without one fails here
	by name. (A census of the page's `setPdf('…'` calls: it sees a control is wired, not how it looks.)
*/

/**
 * Saved in the PDF settings but not settings: what the plugin remembers it did, which the page must not offer.
 * `snippetsSharing` records which snippets folder was marked private on which server (`snippets/sharing.ts`).
 */
const bookkeeping = new Set(['snippetsSharing'])

describe('the PDFs settings page', () => {
	test('sets every PDF setting', async () => {
		const page = await Bun.file(join(import.meta.dir, 'PdfsPage.svelte')).text()
		const missing = Object.keys(defaultSettings.pdf).filter((key) => !bookkeeping.has(key) && !page.includes(`setPdf('${key}'`))
		expect(missing).toEqual([])
	})

	test('leaves out only the bookkeeping it names', () => {
		// Each must really be a PDF setting, or this list hides nothing and grows stale.
		for (const key of bookkeeping) expect(Object.keys(defaultSettings.pdf)).toContain(key)
	})
})
