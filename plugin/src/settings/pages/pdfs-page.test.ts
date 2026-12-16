import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { defaultSettings } from '../settings'

/*
	The PDFs page has a control for every PDF setting: a field added to `PdfSettings` without one fails here
	by name. (A census of the page's `setPdf('…'` calls: it sees a control is wired, not how it looks.)
*/

/**
 * Saved in the PDF settings but not settings: what the plugin remembers it did, which the page must not offer.
 * `snippetsSharing` records which snippets folder was marked private on which server (`snippets/sharing.ts`);
 * `pdfjsNoticed`, which newer PDF.js was already named in a notice (`render/pdfjs.ts`); `originalByDefault`,
 * that the page looks were read once after Original became the default (`settings.ts` `withOriginalPages`).
 */
const bookkeeping = new Set(['snippetsSharing', 'pdfjsNoticed', 'originalByDefault'])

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

	test("no setting the PDF feature reads is described as not available yet", async () => {
		const page = await Bun.file(join(import.meta.dir, 'PdfsPage.svelte')).text()
		const glob = new Bun.Glob('**/*.{ts,svelte}')
		const features = join(import.meta.dir, '../../features/pdf')
		let code = ''
		for await (const path of glob.scan(features)) if (!path.endsWith('.test.ts')) code += await Bun.file(join(features, path)).text()
		const claims: string[] = []
		for (const key of Object.keys(defaultSettings.pdf)) {
			// The description is the last one before the setting's control.
			const control = page.indexOf(`setPdf('${key}'`)
			const description = page.lastIndexOf('description=', control)
			const read = new RegExp(`\\bpdf\\??\\.${key}\\b`).test(code)
			const text = page.slice(description, control)
			// A claim chosen at run time by an availability check (OCR's `ocrAvailable()`) stays true.
			const checked = /\w+Available\(\)\s*\?/.test(text)
			if (read && !checked && /available yet/.test(text)) claims.push(key)
		}
		// (Read: copy formats, by the selection pop-up, which a description once said wasn't built.)
		expect(new RegExp('\\bpdf\\??\\.copyFormats\\b').test(code)).toBe(true)
		expect(claims).toEqual([])
	})
})
