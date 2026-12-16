import { describe, expect, test } from 'bun:test'
import { compressPresets, estimateJpegBytes, type PdfImageInfo, planCompression, planImage, targetSize } from './compress-plan'

/** A full-page A4 scan at 300 dpi, stored as a 2.4 MB JPEG. */
const scan: PdfImageInfo = {
	id: '7 0 R',
	pixelWidth: 2480,
	pixelHeight: 3508,
	placedWidth: 595,
	placedHeight: 842,
	filter: 'DCTDecode',
	bytes: 2_400_000,
	bitsPerComponent: 8,
	components: 3
}

describe('targetSize', () => {
	test('brings a 300 dpi scan down to the preset resolution, keeping the aspect ratio', () => {
		const size = targetSize(scan, 150)
		expect(size.width).toBe(Math.round(2480 * ((595 / 72) * 150) / 2480))
		expect(Math.abs(size.width / size.height - 2480 / 3508)).toBeLessThan(0.002)
	})

	test('never upscales an image already below the target resolution', () => {
		expect(targetSize({ ...scan, pixelWidth: 400, pixelHeight: 566 }, 300)).toEqual({ width: 400, height: 566 })
	})

	test('a stretched image keeps the target resolution on the axis that needs more pixels', () => {
		// 1000 × 1000 pixels drawn 72 pt wide and 360 pt tall: at 72 dpi the height needs 360 px, the width only 72.
		const size = targetSize({ ...scan, pixelWidth: 1000, pixelHeight: 1000, placedWidth: 72, placedHeight: 360 }, 72)
		expect(size).toEqual({ width: 360, height: 360 })
	})

	test('an image of unknown placement keeps its pixels', () => {
		expect(targetSize({ ...scan, placedWidth: 0 }, 72)).toEqual({ width: 2480, height: 3508 })
		expect(targetSize({ ...scan, placedWidth: undefined, placedHeight: undefined }, 72)).toEqual({ width: 2480, height: 3508 })
	})

	test('a tiny placement never yields a zero-pixel target', () => {
		expect(targetSize({ ...scan, placedWidth: 0.01, placedHeight: 0.01 }, 72)).toEqual({ width: 1, height: 1 })
	})
})

describe('estimateJpegBytes', () => {
	test('grows with pixels and quality, and grey costs less than colour', () => {
		expect(estimateJpegBytes(1_000_000, 0.85, false)).toBeGreaterThan(estimateJpegBytes(1_000_000, 0.6, false))
		expect(estimateJpegBytes(2_000_000, 0.6, false)).toBeGreaterThan(estimateJpegBytes(1_000_000, 0.6, false))
		expect(estimateJpegBytes(1_000_000, 0.6, true)).toBeLessThan(estimateJpegBytes(1_000_000, 0.6, false))
		// The header is paid even for one pixel.
		expect(estimateJpegBytes(1, 0.6, false)).toBeGreaterThanOrEqual(600)
	})
})

describe('planImage', () => {
	test('a large scan is re-encoded for screen and ebook, smaller for the smaller preset', () => {
		const screen = planImage(scan, compressPresets.screen)
		const ebook = planImage(scan, compressPresets.ebook)
		expect(screen.action).toBe('reencode')
		expect(ebook.action).toBe('reencode')
		if (screen.action !== 'reencode' || ebook.action !== 'reencode') return
		expect(screen.width).toBe(Math.round((595 / 72) * 72))
		expect(screen.quality).toBe(0.6)
		expect(screen.estimate).toBeLessThan(ebook.estimate)
		expect(ebook.estimate).toBeLessThan(scan.bytes)
	})

	test('print leaves a 300 dpi JPEG alone: same pixels at a higher quality would not be smaller', () => {
		expect(planImage(scan, compressPresets.print)).toEqual({ id: scan.id, action: 'skip', reason: 'not-smaller' })
	})

	test('an image the estimate would not shrink is skipped', () => {
		// A small, already well-compressed JPEG: re-encoding it would only lose quality.
		const small = { ...scan, pixelWidth: 200, pixelHeight: 200, placedWidth: 200, placedHeight: 200, bytes: 6000 }
		expect(planImage(small, compressPresets.ebook)).toEqual({ id: scan.id, action: 'skip', reason: 'not-smaller' })
	})

	test('a saving below the minimum is not worth a lossy re-encode', () => {
		const pixels = 1000 * 1000
		const estimate = estimateJpegBytes(pixels, 0.75, false)
		const image = { ...scan, pixelWidth: 1000, pixelHeight: 1000, placedWidth: 1000, placedHeight: 1000, bytes: Math.round(estimate * 1.05) }
		expect(planImage(image, compressPresets.ebook).action).toBe('skip')
		expect(planImage(image, compressPresets.ebook, { minSaving: 0 }).action).toBe('reencode')
	})

	test('bilevel images and stencil masks are never re-encoded, however large', () => {
		expect(planImage({ ...scan, filter: 'CCITTFaxDecode', bytes: 9e9 }, compressPresets.screen)).toMatchObject({ action: 'skip', reason: 'bilevel' })
		expect(planImage({ ...scan, filter: 'JBIG2Decode', bytes: 9e9 }, compressPresets.screen)).toMatchObject({ reason: 'bilevel' })
		expect(planImage({ ...scan, filter: 'FlateDecode', bitsPerComponent: 1, bytes: 9e9 }, compressPresets.screen)).toMatchObject({ reason: 'bilevel' })
		expect(planImage({ ...scan, isMask: true }, compressPresets.screen)).toMatchObject({ reason: 'mask' })
	})

	test('an image with no pixels or no bytes is skipped rather than divided by', () => {
		expect(planImage({ ...scan, pixelWidth: 0 }, compressPresets.screen)).toMatchObject({ reason: 'empty' })
		expect(planImage({ ...scan, bytes: 0 }, compressPresets.screen)).toMatchObject({ reason: 'empty' })
	})

	test('an uncompressed (Flate) photo is re-encoded even without scaling down', () => {
		const raw = { ...scan, filter: 'FlateDecode', pixelWidth: 600, pixelHeight: 800, placedWidth: 600, placedHeight: 800, bytes: 600 * 800 * 3 }
		const plan = planImage(raw, compressPresets.print)
		expect(plan).toMatchObject({ action: 'reencode', width: 600, height: 800 })
	})
})

describe('planCompression', () => {
	test('totals the bytes, counting skipped images at their current size', () => {
		const stamp: PdfImageInfo = { id: '9 0 R', pixelWidth: 100, pixelHeight: 100, placedWidth: 100, placedHeight: 100, filter: 'DCTDecode', bytes: 2000, components: 3 }
		const plan = planCompression([scan, stamp], compressPresets.screen)
		expect(plan.bytesBefore).toBe(2_402_000)
		const reencoded = plan.images[0]
		expect(reencoded.action).toBe('reencode')
		if (reencoded.action !== 'reencode') return
		expect(plan.images[1]).toMatchObject({ action: 'skip' })
		expect(plan.bytesAfter).toBe(reencoded.estimate + 2000)
		expect(plan.bytesAfter).toBeLessThan(plan.bytesBefore)
	})

	test('a PDF without images plans nothing', () => {
		expect(planCompression([], compressPresets.print)).toEqual({ images: [], bytesBefore: 0, bytesAfter: 0 })
	})
})
