import type { RgbaImage } from '../convert/perspective'
import { decodePhoto } from '../tools/scan-capture'

/*
	Pictures for snippets, in and out: a file read into pixels (upright, at a size a phone can hold), made smaller,
	and written as a file again. The browser's half of `convert/ink-extract.ts`.
*/

/** The longest side a picture is worked on at: a signature on a photographed A4 page is still a few hundred pixels wide. */
const mostRead = 2400
/** The longest side a snippet's picture keeps: far sharper than print at a signature's size. */
export const mostSaved = 1200

/**
 * Reads a picture file into pixels.
 * @throws an error a person can act on, when this device can't read it (HEIC on a computer, a broken file)
 */
export async function readPicture(file: Blob, name = ''): Promise<RgbaImage> {
	try {
		return await decodePhoto(file, mostRead)
	} catch (cause) {
		// (`createImageBitmap` takes no SVG file; an image element draws one.)
		if (file.type === 'image/svg+xml' || /\.svg$/i.test(name)) return drawnPicture(file, name)
		const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(name)
		throw new Error(
			heic
				? 'This device can’t read HEIC photos. Save the photo as JPEG or PNG first, then use that.'
				: `${name || 'This file'} can’t be read as a picture. JPEG, PNG, WebP, GIF, BMP and SVG work.`,
			{ cause }
		)
	}
}

/** An SVG file's pixels, drawn as wide as a snippet's picture is kept. */
async function drawnPicture(file: Blob, name: string): Promise<RgbaImage> {
	const url = URL.createObjectURL(new Blob([file], { type: 'image/svg+xml' }))
	try {
		const image = createEl('img')
		image.src = url
		await image.decode()
		// (An SVG with no size of its own has none here either: a signature's shape, then.)
		const [w, h] = [image.naturalWidth || 300, image.naturalHeight || 120]
		const scale = mostSaved / Math.max(w, h)
		return drawnAt(image, w * scale, h * scale)
	} catch (cause) {
		throw new Error(`${name || 'This SVG'} can’t be drawn.`, { cause })
	} finally {
		URL.revokeObjectURL(url)
	}
}

/** Anything a canvas can draw, as pixels of a size. */
function drawnAt(source: CanvasImageSource, w: number, h: number): RgbaImage {
	const canvas = createEl('canvas')
	canvas.width = Math.max(1, Math.round(w))
	canvas.height = Math.max(1, Math.round(h))
	const context = canvas.getContext('2d', { willReadFrequently: true })
	if (!context) throw new Error('No canvas to draw the picture on')
	context.imageSmoothingQuality = 'high'
	context.drawImage(source, 0, 0, canvas.width, canvas.height)
	const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
	return { data, width, height }
}

/** Pixels on a canvas (the preview's, or one to encode from). */
export function onCanvas(image: RgbaImage, canvas: HTMLCanvasElement = createEl('canvas')): HTMLCanvasElement {
	canvas.width = image.width
	canvas.height = image.height
	const context = canvas.getContext('2d')
	if (!context) throw new Error('No canvas to draw the picture on')
	context.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
	return canvas
}

/** A picture no larger than `most` on its longer side; itself when it's small enough. */
export function atMost(image: RgbaImage, most: number): RgbaImage {
	const scale = most / Math.max(image.width, image.height)
	return scale >= 1 ? image : drawnAt(onCanvas(image), image.width * scale, image.height * scale)
}

/** Whether any pixel is see-through. */
const seeThrough = (image: RgbaImage) => {
	for (let i = 3; i < image.data.length; i += 4) if (image.data[i] < 255) return true
	return false
}

/** A picture as a file: PNG when it has clear pixels to keep, else JPEG (a photo as PNG is ten times as large). */
export async function encodePicture(image: RgbaImage): Promise<{ bytes: ArrayBuffer; extension: 'png' | 'jpg' }> {
	const clear = seeThrough(image)
	const blob = await new Promise<Blob | null>((resolve) => onCanvas(image).toBlob(resolve, clear ? 'image/png' : 'image/jpeg', 0.92))
	if (!blob) throw new Error('The picture could not be written')
	return { bytes: await blob.arrayBuffer(), extension: clear ? 'png' : 'jpg' }
}
