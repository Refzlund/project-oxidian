import type { BoxElement } from '@oxidian/drawing/model'
import type { App } from 'obsidian'
import { wholePicture } from '../../drawings/crop'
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

/** A canvas as a picture file's bytes: a PNG, or a JPEG hardly different from it. */
async function fileOf(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg' = 'image/png'): Promise<Uint8Array> {
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.95))
	if (!blob) throw new Error('A picture couldn’t be made')
	return new Uint8Array(await blob.arrayBuffer())
}

/** The type of bytes that are a PNG or JPEG, the two kinds a PDF takes as they are. */
function embeddableType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | undefined {
	if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
	if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
	return undefined
}

/**
 * The most pixels a canvas may have (as many as a page is drawn with, `render/page-layer.ts`), and the most along a side:
 * a larger one can come out blank.
 */
const largestPicture = { pixels: 16_777_216, side: 16_384 }

/** The pixels a crop shows along a side `size` long: from the one nearest its start to the one nearest its end, and one at least. */
function pixelsShown(from: number, share: number, size: number): [first: number, end: number] {
	const first = Math.min(Math.round(from * size), Math.ceil((from + share) * size) - 1)
	return [first, Math.max(first + 1, Math.round((from + share) * size))]
}

/**
 * A picture, or the part of it a crop shows, drawn anew through the browser's own decoder, seen as the view shows it (a photo
 * turned as it says it is). As large as the browser takes it for, or as a canvas can hold. A part of a JPEG is a JPEG, anything else
 * a PNG; where a crop goes past its picture, nothing is drawn.
 */
async function drawnPicture(bytes: Uint8Array, type: string, crop: readonly [number, number, number, number]): Promise<Uint8Array | undefined> {
	const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }))
	try {
		const image = new Image()
		image.src = url
		await image.decode()
		const [wide, high] = [image.naturalWidth || 1, image.naturalHeight || 1]
		const [left, right] = pixelsShown(crop[0], crop[2], wide)
		const [top, bottom] = pixelsShown(crop[1], crop[3], high)
		const [width, height] = [right - left, bottom - top]
		const scale = Math.min(1, largestPicture.side / Math.max(width, height), Math.sqrt(largestPicture.pixels / (width * height)))
		const { canvas, context } = domCanvas(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)))
		const [across, down] = [canvas.width / width, canvas.height / height]

		// What there is of the picture in it.
		const [l, t, r, b] = [Math.max(0, left), Math.max(0, top), Math.min(wide, right), Math.min(high, bottom)]
		const isFull = l === left && t === top && r === right && b === bottom
		context.imageSmoothingQuality = 'high'
		if (scale < 1 && type !== 'image/svg+xml' && r > l && b > t) {
			// (Cut out before it's made smaller: a canvas mixes what is beside a part into its edges.)
			const part = await createImageBitmap(image, l, t, r - l, b - t)
			context.drawImage(part, (l - left) * across, (t - top) * down, part.width * across, part.height * down)
			part.close()
		} else context.drawImage(image, -left * across, -top * down, wide * across, high * down)
		return await fileOf(canvas, type === 'image/jpeg' && isFull ? 'image/jpeg' : 'image/png')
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
 * @param crop - the part of it that is shown (`cropOf`), and all that comes back; the whole when not given
 * @returns undefined when its file isn't in the vault or can't be decoded; the copy then says so
 */
export async function pictureBytes(app: App, src: string, pdfPath: string, crop?: [number, number, number, number]): Promise<Uint8Array | undefined> {
	const file = imageFile(app, src, pdfPath)
	if (!file) return undefined
	const bytes = new Uint8Array(await app.vault.readBinary(file))
	const embeddable = embeddableType(bytes)
	if (embeddable && !crop) return bytes
	const type = embeddable ?? imageTypes[file.extension.toLowerCase()]
	return type ? drawnPicture(bytes, type, crop ?? wholePicture) : undefined
}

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
	return fileOf(canvas)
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
			croppedImage: (src, crop) => pictureBytes(ctx.app, src, ctx.pdfFile.path, crop),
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
