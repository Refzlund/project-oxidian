import { expect, test } from 'bun:test'
import { isScannedPage } from '../core/paper'
import { coveredShare, pictureRects, sizeOf } from './pictures'

/** PDF.js's operator numbers, as `pdfjsLib.OPS` gives them. */
const OPS = { save: 10, restore: 11, transform: 12, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, paintImageMaskXObject: 83, paintImageXObject: 85, paintInlineImageXObject: 86, paintInlineImageXObjectGroup: 87, paintImageXObjectRepeat: 88 }

test('a picture placed by its transformation gets its box in user space', () => {
	// q 200 0 0 100 50 600 cm /Im1 Do Q: a 200×100 picture at (50, 600).
	const rects = pictureRects([OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore], [[], [200, 0, 0, 100, 50, 600], ['img_1', 10, 10], []], OPS)
	expect(rects).toEqual([[50, 600, 250, 700]])
})

test('save and restore undo transformations, and forms are drawn under their own matrix', () => {
	const fns = [OPS.save, OPS.transform, OPS.restore, OPS.paintFormXObjectBegin, OPS.transform, OPS.paintImageXObject, OPS.paintFormXObjectEnd, OPS.transform, OPS.paintInlineImageXObject]
	const args = [[], [5, 0, 0, 5, 0, 0], [], [[1, 0, 0, 1, 100, 100], [0, 0, 10, 10]], [10, 0, 0, 20, 0, 0], ['img'], [], [30, 0, 0, 40, 1, 2], [{}]]
	expect(pictureRects(fns, args, OPS)).toEqual([
		[100, 100, 110, 120],
		[1, 2, 31, 42]
	])
})

test('turned pictures get the box around them', () => {
	// Turned a quarter: (0, 0) → (0, 0), (1, 0) → (0, 100), (0, 1) → (-50, 0).
	expect(pictureRects([OPS.transform, OPS.paintImageXObject], [[0, 100, -50, 0, 300, 300], ['img']], OPS)).toEqual([[250, 300, 300, 400]])
})

test('image masks are ink, not pictures; repeats and merged inline images give one box each', () => {
	expect(pictureRects([OPS.paintImageMaskXObject], [[{}]], OPS)).toEqual([])
	// (Asked for: a black and white scan is one.)
	expect(pictureRects([OPS.transform, OPS.paintImageMaskXObject], [[612, 0, 0, 792, 0, 0], [{}]], OPS, true)).toEqual([[0, 0, 612, 792]])
	expect(pictureRects([OPS.paintImageXObjectRepeat], [['img', 10, 20, [0, 0, 100, 0]]], OPS)).toEqual([
		[0, 0, 10, 20],
		[100, 0, 110, 20]
	])
	expect(pictureRects([OPS.paintInlineImageXObjectGroup], [[{}, [{ transform: [4, 0, 0, 4, 1, 1] }]]], OPS)).toEqual([[1, 1, 5, 5]])
})

test('how much of a page pictures cover: strips of a scan added up, what hangs over its edges left out', () => {
	const page = [0, 0, 600, 800]
	expect(coveredShare([[0, 0, 600, 400], [0, 400, 600, 800]], page)).toBe(1)
	expect(coveredShare([[-600, 0, 300, 800]], page)).toBe(0.5)
	expect(coveredShare([[700, 0, 900, 800], [0, 900, 600, 1000]], page)).toBe(0)
	expect(coveredShare([[0, 0, 600, 800], [0, 0, 600, 800]], page)).toBe(1)
	expect(coveredShare([[0, 0, 1, 1]], [0, 0, 0, 0])).toBe(0)
})

test('a page is a scan when it has no visible text and one picture covers 90% of it', () => {
	const pageArea = 612 * 792
	const full = sizeOf([0, 0, 612, 792])
	expect(isScannedPage({ textItems: 0, images: [full], pageArea })).toBe(true)
	expect(isScannedPage({ textItems: 0, images: [{ w: 612, h: 700 }], pageArea })).toBe(false)
	expect(isScannedPage({ textItems: 4, images: [full], pageArea })).toBe(false)
	// OCR'd scans carry invisible text: still scans.
	expect(isScannedPage({ textItems: 40, visibleTextItems: 0, images: [full], pageArea })).toBe(true)
	expect(isScannedPage({ textItems: 0, images: [], pageArea })).toBe(false)
})
