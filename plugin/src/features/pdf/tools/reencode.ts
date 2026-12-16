/*
	──────────────────────────────
	   Re-encoding pictures (canvas)
	──────────────────────────────
	*Compress*'s picture re-encoder in the plugin: no library downsamples pictures, so the browser does
	(Docs/PDFs (design).md → Libraries). A picture is decoded (`createImageBitmap` for JPEGs, the raw
	samples for the rest), drawn at the target size and encoded as JPEG. The write layer checks the result
	(size and colours read from the JPEG itself) and keeps the original when it isn't smaller.

	→ NOTE: the tests use their own re-encoder on a Node canvas (`write/pdfjs-in-tests.ts`), since Bun
	  has no `createImageBitmap`; this one is checked by hand in Obsidian. Last checked in 1.15.1
	  (2026-12-13): at *E-book*, a 2400 × 3100 JPEG and a 1600 × 1600 raw picture came out as 1275 × 1650
	  and 600 × 600 JPEGs with the same average colours.
*/

import type { ImageForReencode, ReencodeImage, ReencodeTarget } from '../write/compress'

/** 8-bit grey or RGB samples as the RGBA a canvas takes. */
export function samplesToRgba(image: ImageForReencode): Uint8ClampedArray<ArrayBuffer> {
	const pixels = image.width * image.height
	const rgba = new Uint8ClampedArray(pixels * 4)
	for (let i = 0, j = 0; i < pixels; i++, j += image.components) {
		rgba[i * 4] = image.bytes[j]
		rgba[i * 4 + 1] = image.bytes[image.components === 3 ? j + 1 : j]
		rgba[i * 4 + 2] = image.bytes[image.components === 3 ? j + 2 : j]
		rgba[i * 4 + 3] = 255
	}
	return rgba
}

/** A canvas of a size: an `OffscreenCanvas` where there is one (no DOM needed), a DOM canvas otherwise. */
function canvasOf(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
	if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
	const canvas = document.createElement('canvas')
	canvas.width = width
	canvas.height = height
	return canvas
}

/** A canvas's picture as JPEG bytes. */
async function jpegOf(canvas: OffscreenCanvas | HTMLCanvasElement, quality: number): Promise<Uint8Array | undefined> {
	const blob =
		canvas instanceof HTMLCanvasElement
			? await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
			: await canvas.convertToBlob({ type: 'image/jpeg', quality })
	return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined
}

/**
 * Re-encodes one picture as a JPEG of the target size, through the browser's decoder and canvas.
 *
 * @returns the JPEG, or undefined when the browser can't decode the picture (the write layer then
 *   leaves it as it was)
 */
export const canvasReencoder: ReencodeImage = async (image: ImageForReencode, target: ReencodeTarget) => {
	let source: ImageBitmap
	try {
		source =
			image.kind === 'jpeg'
				? await createImageBitmap(new Blob([image.bytes.slice()], { type: 'image/jpeg' }), { imageOrientation: 'none' })
				: await createImageBitmap(new ImageData(samplesToRgba(image), image.width, image.height))
	} catch (error) {
		// A picture the browser can't decode is left as it is; compressing the rest is still worth it.
		console.warn('[Oxidian] PDF tools: a picture couldn’t be decoded for compressing and was kept as it was', error)
		return undefined
	}
	const canvas = canvasOf(target.width, target.height)
	const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
	if (!context) return undefined
	context.imageSmoothingQuality = 'high'
	context.drawImage(source, 0, 0, target.width, target.height)
	source.close()
	return jpegOf(canvas, target.quality)
}
