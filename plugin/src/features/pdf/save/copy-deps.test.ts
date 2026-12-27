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

describe('the part of a picture that is shown', () => {
	const jpeg = new Uint8Array([0xff, 0xd8, 0xff])
	/** What was made: the canvas's size, the type of its file, and each thing drawn: what of, and where. */
	let made: { size: number[]; type: string; drawn: [what: string, ...where: number[]][] } | undefined

	/** A part of a picture `size` large, by a browser that only notes what it's asked to draw. */
	async function part(path: string, bytes: Uint8Array, [naturalWidth, naturalHeight]: number[], crop?: [number, number, number, number]) {
		made = undefined
		globals.document = doc
		const extension = path.split('.').at(-1)!
		const app = { vault: { getFileByPath: () => ({ path, extension }), readBinary: async () => bytes.slice().buffer }, metadataCache: { getFirstLinkpathDest: () => null } }
		const { deps, close } = await copyRuntime({ app, pdfFile: { path: 'Form.pdf' } } as unknown as SaveContext, false)
		const keep = { Image: globals.Image, createImageBitmap: globals.createImageBitmap }
		globals.Image = class {
			naturalWidth = naturalWidth
			naturalHeight = naturalHeight
			async decode() {
				if (!naturalWidth) throw new Error('Not a picture')
			}
		}
		globals.createImageBitmap = async (_image: unknown, x: number, y: number, width: number, height: number) => ({ what: `cut ${x} ${y} ${width} ${height}`, width, height, close: () => {} })
		globals.document = {
			createElement: () => {
				const drawn: [string, ...number[]][] = []
				const context = { drawImage: (image: { what?: string }, ...where: number[]) => drawn.push([image.what ?? 'whole', ...where.map((n) => +n.toFixed(2) + 0)]) }
				const canvas = { width: 0, height: 0, getContext: () => context, toBlob: (done: (blob: Blob) => void, type: string) => ((made = { size: [canvas.width, canvas.height], type, drawn }), done(new Blob([png]))) }
				return canvas
			}
		}
		const out = await (crop ? deps.croppedImage!(path, crop) : deps.imageBytes!(path))
		Object.assign(globals, keep)
		await close()
		return out
	}

	test('is as large as it is in its file, and a JPEG’s is a JPEG', async () => {
		expect(await part('a.jpg', jpeg, [400, 200], [0.25, 0.5, 0.5, 0.25])).toEqual(png)
		expect(made).toEqual({ size: [200, 50], type: 'image/jpeg', drawn: [['whole', -100, -100, 400, 200]] })
		for (const path of ['a.png', 'a.webp', 'a.svg']) {
			await part(path, path === 'a.png' ? png : new Uint8Array([1, 2]), [400, 200], [0.25, 0.5, 0.5, 0.25])
			expect(made).toEqual({ size: [200, 50], type: 'image/png', drawn: [['whole', -100, -100, 400, 200]] })
		}
	})

	test('is whole pixels: those more than half shown, and one at least', async () => {
		await part('a.png', png, [10, 10], [0.14, 0.16, 0.5, 0.5])
		expect(made).toMatchObject({ size: [5, 5], drawn: [['whole', -1, -2, 10, 10]] })
		await part('a.png', png, [10, 10], [0.999, 0.26, 1e-6, 1e-6])
		expect(made).toMatchObject({ size: [1, 1], drawn: [['whole', -9, -2, 10, 10]] })
	})

	test('has nothing drawn where it goes past the picture', async () => {
		await part('a.jpg', jpeg, [100, 100], [-0.5, 0, 1, 1.5])
		expect(made).toEqual({ size: [100, 150], type: 'image/png', drawn: [['whole', 50, 0, 100, 100]] })
	})

	test('larger than a canvas can be, is cut out before it’s made smaller', async () => {
		await part('a.jpg', jpeg, [40_000, 8000], [0.25, 0, 0.5, 1])
		expect(made!.type).toBe('image/jpeg')
		const [width, height] = made!.size
		expect(width * height).toBeLessThanOrEqual(16_777_216)
		expect(width * height).toBeGreaterThan(16_700_000)
		expect(width / height).toBeCloseTo(20_000 / 8000, 2)
		expect(made!.drawn).toEqual([['cut 10000 0 20000 8000', 0, 0, width, height]])
		await part('a.png', png, [100_000, 10], [0, 0, 0.5, 1])
		expect(made).toMatchObject({ size: [16_384, 3], drawn: [['cut 0 0 50000 10', 0, 0, 16_384, 3]] })
		// (Its first quarter is past the picture's left and top.)
		await part('a.jpg', jpeg, [40_000, 8000], [-0.25, -0.5, 0.5, 1])
		expect(made).toEqual({ size: [width, height], type: 'image/png', drawn: [['cut 0 0 10000 4000', width / 2, height / 2, width / 2, height / 2]] })
		// (A drawing has no pixels to cut out; and a picture past a canvas's size that is shown whole.)
		await part('a.svg', new Uint8Array([1]), [100_000, 10], [0, 0, 0.5, 1])
		expect(made).toMatchObject({ size: [16_384, 3], drawn: [['whole', 0, 0, 32_768, 3]] })
		await part('a.webp', new Uint8Array([1]), [32_768, 100])
		expect(made!.size).toEqual([16_384, 50])
	})

	test('isn’t made of what can’t be read; and a whole PNG or JPEG is its file’s bytes', async () => {
		expect(await part('a.jpg', jpeg, [0, 0], [0, 0, 0.5, 1])).toBeUndefined()
		expect(await part('a.heic', new Uint8Array([1]), [4, 4], [0, 0, 0.5, 1])).toBeUndefined()
		for (const bytes of [jpeg, png]) expect(await part('a.jpg', bytes, [4, 4])).toEqual(bytes)
		expect(made).toBeUndefined()
	})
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
