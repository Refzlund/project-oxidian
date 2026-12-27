import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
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

describe('a picture of text the font lacks', () => {
	/** What was drawn: the last canvas's size and its lines, each letter being as wide as it is tall. */
	let drawn: { width: number; height: number; lines: [text: string, y: number][]; lefts: number[] }

	/** Makes one, on a canvas that only notes what's drawn on it. */
	async function picture(item: { text: string; align?: 'left' | 'center' | 'right'; width: number; height: number; maxHeight?: number }) {
		globals.document = doc
		const { deps, close } = await copyRuntime({ app: vaultWith('a.png'), pdfFile: { path: 'Form.pdf' } } as unknown as SaveContext, false)
		globals.document = {
			createElement: () => {
				const canvas = { width: 0, height: 0, toBlob: (done: (blob: Blob) => void) => done(new Blob([png])), getContext: () => context }
				const lines: [string, number][] = []
				const lefts: number[] = []
				const context = {
					font: '',
					measureText: (line: string) => ({ width: [...new Intl.Segmenter().segment(line)].length * Number.parseFloat(context.font) }),
					fillText: (line: string, x: number, y: number) => {
						lines.push([line, Math.round(y)])
						lefts.push(x)
						drawn = { width: canvas.width, height: canvas.height, lines, lefts }
					}
				}
				return canvas
			}
		}
		const bytes = await deps.textPicture!({ fontSize: 10, color: '#000000', ...item })
		await close()
		return bytes
	}

	test('is as tall as its lines where it may be, its words cut between letters', async () => {
		expect(await picture({ text: '漢字漢字漢字漢 字e\u0301👩‍👩‍👧漢字\n', width: 40, height: 14, maxHeight: 200 })).toBeDefined()
		expect(drawn).toMatchObject({ width: 80, height: 96, lines: [['漢字漢字', 0], ['漢字漢', 24], ['字e\u0301👩‍👩‍👧漢', 48], ['字', 72]] })
		// (Tall enough already, as it was asked for; and narrower than a letter.)
		await picture({ text: '漢字', width: 40, height: 14, maxHeight: 200 })
		expect(drawn).toMatchObject({ width: 80, height: 28, lines: [['漢字', 0]] })
		await picture({ text: '漢字', width: 3, height: 14, maxHeight: 200 })
		expect(drawn).toMatchObject({ width: 6, height: 48, lines: [['漢', 0], ['字', 24]] })
	})

	test('has the size asked for when it may not be taller', async () => {
		expect(await picture({ text: '漢 字 漢\n字', width: 20, height: 14 })).toBeDefined()
		expect(drawn).toMatchObject({ width: 40, height: 28, lines: [['漢', 0], ['字', 24], ['漢', 48], ['字', 72]] })
	})

	test('has its lines aligned as the text is', async () => {
		for (const [align, lefts] of [[undefined, [0, 0]], ['left', [0, 0]], ['center', [10, 30]], ['right', [20, 60]]] as const) {
			await picture({ text: '漢字漢 字', align, width: 40, height: 14, maxHeight: 200 })
			expect({ align, lefts: drawn.lefts }).toEqual({ align, lefts: [...lefts] })
		}
		// (Not wrapped: to its longest line, not to the room it has.)
		await picture({ text: '漢字漢\n字', align: 'right', width: 90, height: 28 })
		expect(drawn.lefts).toEqual([0, 40])
	})

	test('isn’t made of a text that needs more than it may have, or more than a canvas holds', async () => {
		expect(await picture({ text: '漢字漢字', width: 10, height: 14, maxHeight: 40 })).toBeUndefined()
		expect(await picture({ text: '漢'.repeat(100_000), width: 40, height: 14, maxHeight: 1e9 })).toBeUndefined()
		expect(await picture({ text: '漢'.repeat(1000), width: 10_000, height: 14 })).toBeUndefined()
	})
})
