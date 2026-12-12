/*
	──────────────────────────────
	        Compress: the plan
	──────────────────────────────
	Decides, before any pixel is decoded, which images of a PDF the *Compress* tool re-encodes and at what
	pixel size (see `Docs/PDFs (design).md` → PDF tools → Compress). The caller decodes each chosen image
	through PDF.js, scales it on a canvas, encodes it as JPEG at the preset's quality and keeps the result
	only if it really came out smaller.

	→ NOTE: the size ESTIMATE is a rule of thumb for JPEG (bits per pixel by quality, a fixed header) and
	  only decides what is worth trying. The design asks for it to be measured on the corpus's scanned
	  files; the caller's real byte count is what decides what gets written.
	→ GOTCHA: bilevel images (CCITT, JBIG2, 1 bit per pixel) are always skipped: they are already tiny,
	  and JPEG would make them both bigger and blurry.
*/

/** A preset's target: the resolution images are brought down to, and the JPEG quality. */
export interface CompressPreset {
	/** Pixels per inch at the image's placed size; images above it are scaled down to it. */
	dpi: number
	/** JPEG quality, 0–1, as the canvas's `toBlob` takes it. */
	quality: number
}

/** The three presets the dialog offers. */
export const compressPresets = {
	screen: { dpi: 72, quality: 0.6 },
	ebook: { dpi: 150, quality: 0.75 },
	print: { dpi: 300, quality: 0.85 }
} as const satisfies Record<string, CompressPreset>
export type CompressPresetName = keyof typeof compressPresets

/** What the plan needs to know about one image XObject in the PDF. */
export interface PdfImageInfo {
	/** The caller's handle on it (an object reference such as `12 0 R`). */
	id: string
	/** Its stored size in pixels. */
	pixelWidth: number
	pixelHeight: number
	/**
	 * The LARGEST size it is drawn at on any page, in points; 0 or missing when unknown (an image only used
	 * inside a pattern), in which case it is never scaled down, since its real resolution can't be judged.
	 */
	placedWidth?: number
	placedHeight?: number
	/** The stream's last filter (`DCTDecode`, `FlateDecode`, `JPXDecode`, `CCITTFaxDecode`, `JBIG2Decode` …); missing for an unfiltered stream. */
	filter?: string
	/** Its stream's size in bytes now. */
	bytes: number
	/** Bits per colour component (1 for bilevel images). */
	bitsPerComponent?: number
	/** Colour components per pixel: 1 for grey, 3 for RGB, 4 for CMYK. */
	components?: number
	/** True for an image mask (`/ImageMask true`): a stencil, not a picture. */
	isMask?: boolean
}

/** Why an image is left as it is. */
export type SkipReason = 'bilevel' | 'mask' | 'not-smaller' | 'empty'

/** The plan for one image. */
export type ImagePlan =
	| {
			id: string
			action: 'reencode'
			/** The pixel size to scale to: never larger than the image already is. */
			width: number
			height: number
			quality: number
			/** The estimated JPEG size in bytes. */
			estimate: number
	  }
	| { id: string; action: 'skip'; reason: SkipReason }

/** The plan for a whole PDF. */
export interface CompressPlan {
	images: ImagePlan[]
	/** The image bytes now, over every image. */
	bytesBefore: number
	/** The estimated image bytes after: skipped images count at their current size. */
	bytesAfter: number
}

/** Tuning for the plan. */
export interface PlanOptions {
	/** The share an estimate must save to be worth a lossy re-encode (re-encoding a JPEG always costs quality). */
	minSaving?: number
}

/** JPEG's fixed cost: markers, quantisation and Huffman tables. */
const JPEG_HEADER_BYTES = 600

/**
 * @description A rule-of-thumb JPEG size: colour photos run about 1.4 bits per pixel at quality 0.6 and
 * 3 at 0.85; grey images carry no colour channels, about 60% of that.
 * @param pixels - width × height after scaling.
 * @param quality - JPEG quality, 0–1.
 * @param grey - whether the result has one channel.
 * @returns bytes.
 */
export function estimateJpegBytes(pixels: number, quality: number, grey: boolean): number {
	const q = Math.min(1, Math.max(0, quality))
	const bitsPerPixel = (0.5 + 4 * q ** 3) * (grey ? 0.6 : 1)
	return Math.round(JPEG_HEADER_BYTES + (pixels * bitsPerPixel) / 8)
}

/**
 * @description The pixel size an image should have at the preset's resolution, keeping its aspect ratio.
 * Scaled by whichever axis needs MORE pixels, so neither axis drops below the target resolution; never
 * scaled up.
 * @returns the current size when the placed size is unknown.
 */
export function targetSize(image: PdfImageInfo, dpi: number): { width: number; height: number } {
	const { pixelWidth, pixelHeight } = image
	const placedWidth = image.placedWidth ?? 0
	const placedHeight = image.placedHeight ?? 0
	if (!(placedWidth > 0 && placedHeight > 0)) return { width: pixelWidth, height: pixelHeight }

	const wantWidth = (placedWidth / 72) * dpi
	const wantHeight = (placedHeight / 72) * dpi
	const scale = Math.min(1, Math.max(wantWidth / pixelWidth, wantHeight / pixelHeight))
	return {
		width: Math.max(1, Math.min(pixelWidth, Math.round(pixelWidth * scale))),
		height: Math.max(1, Math.min(pixelHeight, Math.round(pixelHeight * scale)))
	}
}

/**
 * @description Plans one image: re-encode it at the preset's resolution and quality, or leave it.
 */
export function planImage(image: PdfImageInfo, preset: CompressPreset, options: PlanOptions = {}): ImagePlan {
	const { id } = image
	const minSaving = options.minSaving ?? 0.1
	if (!(image.pixelWidth > 0 && image.pixelHeight > 0) || !(image.bytes > 0)) return { id, action: 'skip', reason: 'empty' }
	if (image.isMask) return { id, action: 'skip', reason: 'mask' }

	const filter = image.filter ?? ''
	if (filter === 'CCITTFaxDecode' || filter === 'JBIG2Decode' || image.bitsPerComponent === 1) return { id, action: 'skip', reason: 'bilevel' }

	const { width, height } = targetSize(image, preset.dpi)
	const estimate = estimateJpegBytes(width * height, preset.quality, image.components === 1)
	if (estimate > image.bytes * (1 - minSaving)) return { id, action: 'skip', reason: 'not-smaller' }
	return { id, action: 'reencode', width, height, quality: preset.quality, estimate }
}

/**
 * @description Plans every image of a PDF and totals the estimate.
 * @param images - each image once, even if it is drawn on many pages (give its largest placement).
 */
export function planCompression(images: readonly PdfImageInfo[], preset: CompressPreset, options: PlanOptions = {}): CompressPlan {
	const plans = images.map((image) => planImage(image, preset, options))
	let bytesBefore = 0
	let bytesAfter = 0
	images.forEach((image, i) => {
		const plan = plans[i]
		bytesBefore += image.bytes
		bytesAfter += plan.action === 'reencode' ? plan.estimate : image.bytes
	})
	return { images: plans, bytesBefore, bytesAfter }
}
