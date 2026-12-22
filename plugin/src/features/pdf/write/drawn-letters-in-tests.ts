/*
	Pages whose letters aren't text, for the tests: a scan's (a picture of the page) and those of a page "printed" to a
	PDF by a program that draws each letter's shape. Nothing in the file says there are any words.
*/

import fontkit from '@cantoo/fontkit'
import type { PDFPage } from '@cantoo/pdf-lib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pictureEngine } from './redact'
import type { RenderPage } from './render'

/** A font's letters as outlines (the parts of fontkit used here). */
interface OutlineFont {
	unitsPerEm: number
	layout(text: string): { glyphs: { advanceWidth: number; path: { commands: { command: string; args: number[] }[] } }[] }
}

const fontFile = join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts', 'LiberationSans-Regular.ttf')
let sans: Promise<OutlineFont> | undefined

/** The font the outlines are of, which has Helvetica's widths. */
export const outlineFont = (): Promise<OutlineFont> => (sans ??= Bun.file(fontFile).bytes().then((bytes) => fontkit.create(bytes as never) as unknown as OutlineFont))

/** The operators that draw a line of text as filled shapes, its baseline starting at (x, y). */
export function outlined(font: OutlineFont, text: string, x: number, y: number, size: number): string {
	const scale = size / font.unitsPerEm
	const names: Record<string, string> = { moveTo: 'm', lineTo: 'l', bezierCurveTo: 'c', closePath: 'h' }
	let along = x
	return font
		.layout(text)
		.glyphs.map((glyph) => {
			let at = [0, 0]
			const path = glyph.path.commands.map(({ command, args }) => {
				let to = args
				// (PDF has no quadratic curves: the same one as a cubic.)
				if (command === 'quadraticCurveTo') to = [0, 1].map((i) => at[i] + (2 / 3) * (args[i] - at[i])).concat([0, 1].map((i) => args[i + 2] + (2 / 3) * (args[i] - args[i + 2])), args.slice(2))
				if (args.length) at = args.slice(-2)
				return `${to.map((n, i) => (n * scale + (i % 2 ? y : along)).toFixed(3)).join(' ')} ${names[command] ?? 'c'}`
			})
			along += glyph.advanceWidth * scale
			return path.length ? `${path.join(' ')} f` : ''
		})
		.join('\n')
}

/** Draws text on a page as outlines. */
export async function drawOutlined(page: PDFPage, text: string, at: { x: number; y: number; size: number }): Promise<void> {
	const { context } = page.doc
	page.node.addContentStream(context.register(context.flateStream(outlined(await outlineFont(), text, at.x, at.y, at.size))))
}

/** Draws pages as `renderPage` does, on paper as a scanner sees it: a little grey, and speckled, the same each run. */
export function speckled(renderPage: RenderPage, seed = 7): RenderPage {
	let state = seed
	const noise = () => {
		state = (state * 48271) % 2147483647
		const [a, b] = [state / 2147483647, ((state * 7) % 1000) / 1000]
		return (a + b - 1) * 10
	}
	return async (...of) => {
		const pixels = await renderPage(...of)
		return { ...pixels, data: pixels.data.map((value, i) => (i % 4 === 3 ? value : value * 0.92 + noise())) }
	}
}

/** The PDF with page `number` a picture of itself, as a scanner makes one. */
export async function scanned(bytes: Uint8Array, number: number, renderPage: RenderPage, dpi = 200): Promise<Uint8Array> {
	const beside: [number, number, number, number] = [-9000, -9000, -8999, -8999]
	return pictureEngine(renderPage, dpi)(bytes, [{ page: number, rect: beside }])
}

