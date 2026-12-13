import { TFile } from 'obsidian'
import { loadPdfLib } from '../render/pdfjs'
import type { CopyDeps } from '../write/copy'
import type { CanvasAndContext, PdfjsLike } from '../write/render'
import { lightColour, lightFill } from './light-colours'
import type { SaveContext } from './save-context'
import { strokeOutline } from './stroke-outline'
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

/** Liberation Sans (SIL OFL 1.1), as Obsidian's PDF.js ships it: Latin, Greek, Cyrillic and maths signs. */
const fontUrl = `${pdfjsAssets.standardFontDataUrl}LiberationSans-Regular.ttf`

/** What a copy's run of `buildCopy` needs, and what to free afterwards. */
export interface CopyRuntime {
	deps: CopyDeps
	/** What the copy will lack (the font couldn't be read), in words for the person. */
	notes: string[]
	/** Frees the renderer's documents. */
	close(): Promise<void>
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
 * A picture of text in a colour, wrapped to a width, at twice its size (for print): the copy's fallback
 * for letters its font doesn't have (`ExportOptions.pictureText`).
 */
async function textPicture(item: { text: string; fontSize: number; color: string; width: number; height: number }): Promise<Uint8Array | undefined> {
	const scale = 2
	const { canvas, context: ctx } = domCanvas(Math.max(1, Math.ceil(item.width * scale)), Math.max(1, Math.ceil(item.height * scale)))
	ctx.font = `${item.fontSize * scale}px sans-serif`
	ctx.fillStyle = item.color
	ctx.textBaseline = 'top'
	const lineHeight = item.fontSize * scale * 1.2
	let y = 0
	for (const paragraph of item.text.split('\n')) {
		let line = ''
		for (const word of paragraph.split(/(\s+)/)) {
			const next = line + word
			if (line && ctx.measureText(next).width > canvas.width) {
				ctx.fillText(line.trimEnd(), 0, y)
				y += lineHeight
				line = word.trimStart()
			} else line = next
		}
		ctx.fillText(line, 0, y)
		y += lineHeight
	}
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
	let font: Uint8Array | undefined
	try {
		const response = await fetch(fontUrl)
		if (response.ok) font = new Uint8Array(await response.arrayBuffer())
	} catch (error) {
		console.warn('[Oxidian] PDFs: Liberation Sans couldn’t be read for a copy', error)
	}
	if (!font) notes.push('Text is written in Helvetica (Latin letters only): the font Obsidian’s PDF reader ships couldn’t be read. Other letters are written as pictures.')

	const vault = ctx.app.vault
	const imageBytes = async (src: string) => {
		const file = vault.getFileByPath(src) ?? ctx.app.metadataCache.getFirstLinkpathDest(src, ctx.pdfFile.path)
		if (!(file instanceof TFile)) return undefined
		const bytes = new Uint8Array(await vault.readBinary(file))
		if (embeddable(bytes)) return bytes
		const type = imageTypes[file.extension.toLowerCase()]
		return type ? asPng(bytes, type) : undefined
	}

	const renderer = render
		? (await import('../write/render')).pdfjsRenderer({ pdfjs: (await loadPdfLib()) as unknown as PdfjsLike, makeCanvas, documentParams: pdfjsAssets })
		: undefined
	return {
		deps: {
			colour: (stored) => lightColour(stored, palette),
			fillColour: (stored) => lightFill(stored, palette),
			strokeOutline,
			imageBytes,
			font,
			textPicture,
			renderPage: renderer?.renderPage,
			renderArea: renderer?.renderArea
		},
		notes,
		close: async () => {
			await renderer?.close()
		}
	}
}
