/*
	──────────────────────────────
	     Photos in, pictures out
	──────────────────────────────
	The browser half of *Scan to PDF*: photos decoded into pixels (from picked files or a webcam frame),
	and processed pages encoded again (JPEG for photos, PNG for black and white, which compresses far
	better that way). The straightening and filters are pure (`scan.ts`).

	→ GOTCHA: a phone photo is 12–50 megapixels; decoded at full size it is 50–200 MB of pixels, which a
	  phone's web view kills. Photos are scaled to `maxPhotoPixels` on their longer side as they decode.
*/

import type { RgbaImage } from '../convert/perspective'
import type { EncodedPage } from './scan'

/** The longest side a photo keeps once decoded: enough for a sharp A4 page at 300 dpi. */
export const maxPhotoPixels = 3600

/** A canvas of a size with its 2D context. */
function canvasOf(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
	const canvas = createEl('canvas')
	canvas.width = width
	canvas.height = height
	const context = canvas.getContext('2d', { willReadFrequently: true })
	if (!context) throw new Error('No canvas to draw the photo on')
	return { canvas, context }
}

/** Pixels of anything a canvas can draw, scaled down to `most` on the longer side. */
function pixelsOf(source: CanvasImageSource, width: number, height: number, most = maxPhotoPixels): RgbaImage {
	const k = Math.min(1, most / Math.max(width, height))
	const w = Math.max(1, Math.round(width * k))
	const h = Math.max(1, Math.round(height * k))
	const { context } = canvasOf(w, h)
	context.drawImage(source, 0, 0, w, h)
	const data = context.getImageData(0, 0, w, h).data
	return { width: w, height: h, data }
}

/**
 * A photo file decoded into pixels, upright as its camera meant it (EXIF orientation applied).
 *
 * @param most - the longest side it keeps
 * @throws when the browser can't decode it (not a picture, or a format it doesn't read, such as HEIC on
 *   Windows)
 */
export async function decodePhoto(blob: Blob, most = maxPhotoPixels): Promise<RgbaImage> {
	const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
	try {
		return pixelsOf(bitmap, bitmap.width, bitmap.height, most)
	} finally {
		bitmap.close()
	}
}

/** The current frame of a playing video (the webcam) as pixels. */
export function grabFrame(video: HTMLVideoElement): RgbaImage {
	return pixelsOf(video, video.videoWidth, video.videoHeight)
}

/**
 * Starts the camera, preferring the one facing away (a phone's back camera; a laptop has only one).
 *
 * @throws the browser's error when there is no camera or the person refused it
 */
export function startCamera(): Promise<MediaStream> {
	return navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
}

/** Stops every track of a camera stream (the camera's light goes off). */
export const stopCamera = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop())

/** Whether every pixel is black or white (the *Black and white* filter's output), which PNG stores far smaller. */
export function isBlackAndWhite(image: RgbaImage): boolean {
	for (let i = 0; i < image.data.length; i += 4) {
		const v = image.data[i]
		if ((v !== 0 && v !== 255) || image.data[i + 1] !== v || image.data[i + 2] !== v) return false
	}
	return true
}

/** A processed page encoded for the PDF: PNG when black and white, JPEG otherwise. */
export async function encodePage(image: RgbaImage, quality = 0.85): Promise<EncodedPage> {
	const { canvas, context } = canvasOf(image.width, image.height)
	context.putImageData(new ImageData(image.data.slice(), image.width, image.height), 0, 0)
	const kind = isBlackAndWhite(image) ? 'png' : 'jpeg'
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, kind === 'png' ? 'image/png' : 'image/jpeg', quality))
	if (!blob) throw new Error('The scanned page couldn’t be encoded')
	return { bytes: new Uint8Array(await blob.arrayBuffer()), kind, width: image.width, height: image.height }
}

/** A small picture of pixels for the scan screen's list: a canvas no larger than `size` on its longer side. */
export function thumbnailOf(image: RgbaImage, size: number): HTMLCanvasElement {
	const full = canvasOf(image.width, image.height)
	full.context.putImageData(new ImageData(image.data.slice(), image.width, image.height), 0, 0)
	const k = Math.min(1, size / Math.max(image.width, image.height))
	const small = canvasOf(Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)))
	small.context.drawImage(full.canvas, 0, 0, small.canvas.width, small.canvas.height)
	return small.canvas
}
