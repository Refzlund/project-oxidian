import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { PdfDocument } from '../render/pdfjs-types'
import { installDomGlobals } from '../../../testing/obsidian-dom'
import { ocrDpi, pagePicture, pictureScale } from './run'

describe('how large a page is pictured', () => {
	const a4 = { width: 595, height: 842 }
	const pixels = (size: { width: number; height: number }, phone: boolean) => size.width * size.height * pictureScale(size, phone) ** 2

	test('at 300 dpi on a computer, up to what a canvas may hold; no more than the view’s own canvases on a phone', () => {
		expect(pictureScale(a4, false)).toBe(ocrDpi / 72)
		expect(pixels({ width: 2384, height: 3370 }, false)).toBeCloseTo(16_777_216, 0)
		expect(pixels(a4, true)).toBeCloseTo(4_194_304, 0)
		// Ordinary type is still over 200 dpi there.
		expect(pictureScale(a4, true) * 72).toBeGreaterThan(200)
		// A small page is never pictured larger than it need be.
		expect(pictureScale({ width: 200, height: 200 }, true)).toBe(ocrDpi / 72)
	})
})

describe('a page’s picture', () => {
	/** The canvases made, as `renderPage` makes them. */
	const canvases: { width: number; height: number; toBlob?: unknown }[] = []
	const globals = globalThis as unknown as { createEl: unknown }
	beforeEach(() => {
		canvases.length = 0
		globals.createEl = () => {
			const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {} }), toBlob: (done: (blob: Blob) => void) => done(new Blob([Uint8Array.of(1, 2, 3)])) }
			canvases.push(canvas)
			return canvas
		}
	})
	afterEach(() => installDomGlobals())

	/** A document of one A4 page, whose drawing goes as `drawn` does. */
	const docOf = (drawn: Promise<void>) =>
		({ getPage: async () => ({ rotate: 0, getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }), render: () => ({ promise: drawn }), cleanup: () => true }) }) as unknown as PdfDocument

	test('its canvas’s memory is given back once it’s encoded, its size told as it was', async () => {
		const picture = await pagePicture(docOf(Promise.resolve()), 1)
		expect([picture.width, picture.height, [...picture.png]]).toEqual([2479, 3508, [1, 2, 3]])
		expect(canvases.map(({ width, height }) => [width, height])).toEqual([[0, 0]])
	})

	test('and when the page can’t be drawn', async () => {
		const failed = Promise.reject(new Error('bad page'))
		await expect(pagePicture(docOf(failed as Promise<void>), 1)).rejects.toThrow('bad page')
		expect(canvases.map(({ width, height }) => [width, height])).toEqual([[0, 0]])
	})
})
