import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import type { App } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import { imageUrl } from '../../drawings/media'
import { copyRuntime } from './copy-deps'
import type { SaveContext } from './save-context'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

/** What `copyRuntime` reads of the running app: the theme's colours from the page, and PDF.js's font (there is none here). */
const globals = globalThis as unknown as Record<string, unknown>
const before = { document: globals.document, getComputedStyle: globals.getComputedStyle }
let fetching: ReturnType<typeof spyOn>
let warned: ReturnType<typeof spyOn>
beforeEach(() => {
	globals.document = doc
	globals.getComputedStyle = (el: Element) => doc.defaultView!.getComputedStyle(el)
	fetching = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no Obsidian here'))
	warned = spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
	Object.assign(globals, before)
	fetching.mockRestore()
	warned.mockRestore()
})

/** A vault holding one picture, its links resolved as Obsidian does: a path by its end, a name anywhere. */
function vaultWith(path: string): App {
	const file = { path, extension: 'png' }
	return {
		vault: {
			getFileByPath: (asked: string) => (asked === path ? file : null),
			getResourcePath: () => `app://${path}`,
			readBinary: async () => png.slice().buffer
		},
		metadataCache: { getFirstLinkpathDest: (link: string) => (`/${path}`.endsWith(`/${link}`) ? file : null) }
	} as unknown as App
}

test('a signature whose folder was moved is in the copy, as it is in the view', async () => {
	const app = vaultWith('Private/Signature.png')
	const src = 'Oxidian/Snippets/Signature.png'
	expect(imageUrl(app, src, 'Form.pdf')).toBe('app://Private/Signature.png')
	// (What a copy is made with, not only the function that finds a picture.)
	const { deps, close } = await copyRuntime({ app, pdfFile: { path: 'Form.pdf' } } as unknown as SaveContext, false)
	expect(await deps.imageBytes?.(src)).toEqual(png)
	expect(await deps.imageBytes?.('Oxidian/Snippets/Gone.png')).toBeUndefined()
	await close()
})
