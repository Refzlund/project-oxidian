import type { BoxElement } from '@oxidian/drawing/model'
import type { App } from 'obsidian'
import { imageFile } from '../../drawings/media'
import { loadPdfLib, readLiberationSans } from '../render/pdfjs'
import type { CopyDeps } from '../write/copy'
import { labelId, type PlacedElement } from '../write/drawing-items'
import type { CanvasAndContext, PdfjsLike } from '../write/render'
import { wrapLines } from '../write/wrap'
import { lightColour, lightFill } from './light-colours'
import type { SaveContext } from './save-context'
import { strokeOutline, strokeShades } from './stroke-outline'
import { readLightPalette } from './theme-palette'

/*
	──────────────────────────────
	  What a copy needs, in Obsidian
	──────────────────────────────
	`buildCopy`'s dependencies made from the running app: the theme's light colours, the drawing engine's
	ink, pictures from the vault, Obsidian's PDF.js for the font, the redaction's renderers and pictures of
	text the font can't show.

	→ KEY: `render.ts` is imported for its types only: the writing layer loads on first use.
	→ NOTE: the PDF.js data paths repeat `render/pdfjs.ts`'s `assets` (not exported there): Obsidian serves
	  PDF.js's files from `/lib/pdfjs/`. Keep the two the same.
*/

/** Where Obsidian keeps PDF.js's data files (`render/pdfjs.ts`). */
const pdfjsAssets = { cMapUrl: '/lib/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/lib/pdfjs/standard_fonts/' }

/** What a copy's run of `buildCopy` needs, and what to free afterwards. */
export interface CopyRuntime {
	deps: CopyDeps
	/** What the copy will lack (the font couldn't be read), in words for the person. */
	notes: string[]
	/** What to say of the texts written (`textNotes`), without the items that were left out (`CopyResult.leftOut`). */
	texts(leftOut: readonly string[]): WrittenTexts
	/** Frees the renderer's documents. */
	close(): Promise<void>
}

/** What the texts written into a copy were (`ShownText`), over all of them. */
export interface WrittenTexts {
	/** The pages with a value that wasn't ready. */
	notReady: Set<number>
	/** Some value is from another note. */
	fromOtherNotes: boolean
}

/** A DOM canvas of a size, with a 2D context that is read back from (pixels, pictures). */
function domCanvas(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
	const canvas = document.createElement('canvas')
	canvas.width = width
	canvas.height = height
	const context = canvas.getContext('2d', { willReadFrequently: true })
	if (!context) throw new Error('A canvas couldn’t be made')
	return { canvas, context }
}

/** The redaction's renderer's canvases. */
const makeCanvas = (width: number, height: number): CanvasAndContext => domCanvas(width, height)

/** A canvas as PNG bytes. */
async function pngOf(canvas: HTMLCanvasElement): Promise<Uint8Array> {
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
	if (!blob) throw new Error('A picture couldn’t be made')
	return new Uint8Array(await blob.arrayBuffer())
}

/** Whether bytes are a PNG or JPEG, the two kinds a PDF takes as they are. */
const embeddable = (bytes: Uint8Array) => (bytes[0] === 0x89 && bytes[1] === 0x50) || (bytes[0] === 0xff && bytes[1] === 0xd8)

/** A picture of another kind (WebP, GIF, SVG…) as PNG, through the browser's own decoder. */
async function asPng(bytes: Uint8Array, type: string): Promise<Uint8Array | undefined> {
	const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }))
	try {
		const image = new Image()
		image.src = url
		await image.decode()
		const { canvas, context } = domCanvas(image.naturalWidth || 1, image.naturalHeight || 1)
		context.drawImage(image, 0, 0)
		return await pngOf(canvas)
	} catch {
		// A picture the browser can't decode is left out of the copy, which says so (`drawing-items.ts`).
		return undefined
	} finally {
		URL.revokeObjectURL(url)
	}
}

/** MIME types of picture extensions, for decoding ones a PDF can't hold. */
const imageTypes: Record<string, string> = { webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' }

/**
 * A placed picture's bytes, as a PDF takes them (PNG or JPEG). Its file is found as the view finds it, so a picture
 * shown on the page (a signature whose folder was moved since) is in the copy too.
 * @param pdfPath - the PDF it's placed in
 * @returns undefined when its file isn't in the vault or can't be decoded; the copy then says so
 */
export async function pictureBytes(app: App, src: string, pdfPath: string): Promise<Uint8Array | undefined> {
	const file = imageFile(app, src, pdfPath)
	if (!file) return undefined
	const bytes = new Uint8Array(await app.vault.readBinary(file))
	if (embeddable(bytes)) return bytes
	const type = imageTypes[file.extension.toLowerCase()]
	return type ? asPng(bytes, type) : undefined
}

/**
 * The most pixels a picture of text may have (as many as a page is drawn with, `render/page-layer.ts`), and the most
 * along a side: a larger canvas can come out blank.
 */
const largestPicture = { pixels: 16_777_216, side: 16_384 }

/**
 * A picture of text in a colour, wrapped to a width, at twice its size (for print): the copy's fallback
 * for letters its font doesn't have (`ExportOptions.pictureText`).
 * @returns undefined for a text that needs more than `maxHeight`, or a larger picture than can be drawn
 */
async function textPicture(item: Parameters<NonNullable<CopyDeps['textPicture']>>[0]): Promise<Uint8Array | undefined> {
	const scale = 2
	const font = `${item.fontSize * scale}px sans-serif`
	const lineHeight = item.fontSize * scale * 1.2
	const width = Math.max(1, Math.ceil(item.width * scale))
	const asked = Math.max(1, Math.ceil(item.height * scale))
	const grows = item.maxHeight !== undefined

	const { context: ruler } = domCanvas(1, 1)
	ruler.font = font
	const lines = wrapLines(grows ? item.text.trimEnd() : item.text, width, (line) => ruler.measureText(line).width, grows)
	const height = grows ? Math.max(asked, Math.ceil(lines.length * lineHeight)) : asked
	const isTooTall = grows && height > Math.max(asked, item.maxHeight! * scale)
	if (isTooTall || width * height > largestPicture.pixels || Math.max(width, height) > largestPicture.side) return undefined

	const { canvas, context: ctx } = domCanvas(width, height)
	ctx.font = font
	ctx.fillStyle = item.color
	ctx.textBaseline = 'top'
	const widths = lines.map((line) => ruler.measureText(line).width)
	// (One that isn't wrapped is asked for with room to spare on its right: its lines are aligned to its longest.)
	const room = grows ? width : Math.min(width, Math.max(...widths))
	const share = { left: 0, center: 0.5, right: 1 }[item.align ?? 'left']
	lines.forEach((line, i) => ctx.fillText(line, (room - widths[i]) * share, i * lineHeight))
	return pngOf(canvas)
}

/**
 * The dependencies of one `buildCopy` run.
 *
 * @param render - make the redaction's renderers (only a copy with something to redact needs them)
 */
export async function copyRuntime(ctx: SaveContext, render: boolean): Promise<CopyRuntime> {
	const palette = readLightPalette()
	const notes: string[] = []
	const font = await readLiberationSans()
	if (!font) notes.push('Text is written in Helvetica (Latin letters only): the font Obsidian’s PDF reader ships couldn’t be read. Other letters are written as pictures.')

	const renderer = render
		? (await import('../write/render')).pdfjsRenderer({ pdfjs: (await loadPdfLib()) as unknown as PdfjsLike, makeCanvas, documentParams: pdfjsAssets })
		: undefined
	// (Last: the texts are of the moment the annotations are read, `SaveContext.shownTexts`.)
	const texts: { id: string; page: number; ready: boolean; fromOtherNotes: boolean }[] = []
	const shown = ctx.shownTexts?.()
	const plainText = (element: BoxElement): string => {
		const { text, ready, fromOtherNotes } = shown!(element)
		texts.push({ id: element.type === 'text' ? element.id : labelId(element.id), page: (element as PlacedElement).page, ready, fromOtherNotes })
		return text
	}

	return {
		deps: {
			colour: (stored) => lightColour(stored, palette),
			fillColour: (stored) => lightFill(stored, palette),
			strokeOutline,
			strokeShades,
			...(shown ? { plainText } : {}),
			imageBytes: (src) => pictureBytes(ctx.app, src, ctx.pdfFile.path),
			font,
			textPicture,
			renderPage: renderer?.renderPage,
			renderArea: renderer?.renderArea
		},
		notes,
		texts: (leftOut) => {
			const written = texts.filter(({ id }) => !leftOut.includes(id))
			return { notReady: new Set(written.filter(({ ready }) => !ready).map(({ page }) => page)), fromOtherNotes: written.some((each) => each.fromOtherNotes) }
		},
		close: async () => {
			await renderer?.close()
		}
	}
}
