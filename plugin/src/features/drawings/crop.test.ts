import { describe, expect, test } from 'bun:test'
import { cropOf, croppedTo, dragCrop, isCropped, minimumCrop, wholePictureRect } from './crop'
import { center, rotate } from './geometry'
import type { BoxElement } from './model'

const image = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 'i', type: 'image', x: 100, y: 50, w: 200, h: 100, src: 'a.png', ...over })

/** Where a point of the image's own frame lands on screen (turned about its box's centre). */
const onScreen = (el: BoxElement, p: { x: number; y: number }) => rotate(p, center(el), el.angle ?? 0)

describe('cropping images', () => {
	test('an image without a crop shows its whole picture, at its box', () => {
		expect(cropOf(image())).toEqual([0, 0, 1, 1])
		expect(isCropped(image())).toBe(false)
		expect(wholePictureRect(image())).toEqual({ x: 100, y: 50, w: 200, h: 100 })
	})

	test('a nonsense crop counts as the whole picture', () => {
		expect(cropOf(image({ crop: [0, 0, 0, 1] }))).toEqual([0, 0, 1, 1])
		expect(cropOf(image({ crop: [0, 0, Number.NaN, 1] as [number, number, number, number] }))).toEqual([0, 0, 1, 1])
		expect(cropOf(image({ crop: 'x' as unknown as [number, number, number, number] }))).toEqual([0, 0, 1, 1])
	})

	test('cropping keeps the picture where it was and records the part shown', () => {
		const el = image()
		const next = croppedTo(el, { x: 150, y: 50, w: 100, h: 50 })
		expect(next).toMatchObject({ x: 150, y: 50, w: 100, h: 50, crop: [0.25, 0, 0.5, 0.5] })
		// The whole picture is still where it was.
		expect(wholePictureRect(next)).toEqual({ x: 100, y: 50, w: 200, h: 100 })
	})

	test('a crop back to the whole picture leaves no crop', () => {
		const cropped = croppedTo(image(), { x: 150, y: 60, w: 50, h: 40 })
		const whole = croppedTo(cropped, wholePictureRect(cropped))
		expect(whole.crop).toBeUndefined()
		expect(whole).toMatchObject({ x: 100, y: 50, w: 200, h: 100 })
	})

	test('the part shown stays inside the picture and keeps a least size', () => {
		const outside = croppedTo(image(), { x: 0, y: 0, w: 1000, h: 1000 })
		expect(outside.crop).toBeUndefined()
		const tiny = croppedTo(image(), { x: 120, y: 60, w: 1, h: 1 })
		expect(tiny.w).toBe(minimumCrop)
		expect(tiny.h).toBe(minimumCrop)
	})

	test('a turned image keeps every visible point where it was on screen', () => {
		const el = image({ angle: 30 })
		const part = { x: 180, y: 70, w: 60, h: 40 }
		const next = croppedTo(el, part)
		// A corner of the part, in the old frame, and the same corner of the new box, in the new frame.
		const before = onScreen(el, { x: part.x, y: part.y })
		const after = onScreen(next, { x: next.x, y: next.y })
		expect(after.x).toBeCloseTo(before.x, 6)
		expect(after.y).toBeCloseTo(before.y, 6)
		expect(next.angle).toBe(30)
	})

	test('a crop of a cropped image is worked out against the whole picture', () => {
		const once = croppedTo(image(), { x: 150, y: 50, w: 100, h: 100 })
		const twice = croppedTo(once, { x: 175, y: 75, w: 50, h: 50 })
		expect(twice.crop).toEqual([0.375, 0.25, 0.25, 0.5])
	})
})

describe('dragging the crop box', () => {
	const whole = { x: 0, y: 0, w: 200, h: 100 }
	const start = { x: 50, y: 25, w: 100, h: 50 }

	test('a side follows the pointer', () => {
		expect(dragCrop(start, 'e', { x: 0, y: 0 }, { x: 20, y: 99 }, whole)).toEqual({ x: 50, y: 25, w: 120, h: 50 })
		expect(dragCrop(start, 'nw', { x: 0, y: 0 }, { x: -10, y: 5 }, whole)).toEqual({ x: 40, y: 30, w: 110, h: 45 })
	})

	test('a side dragged past the opposite one stops there', () => {
		expect(dragCrop(start, 'w', { x: 0, y: 0 }, { x: 500, y: 0 }, whole)).toEqual({ x: 150, y: 25, w: 0, h: 50 })
	})

	test('moving slides the same part over the picture and stops at its edges', () => {
		expect(dragCrop(start, 'move', { x: 0, y: 0 }, { x: 30, y: -10 }, whole)).toEqual({ x: 80, y: 15, w: 100, h: 50 })
		expect(dragCrop(start, 'move', { x: 0, y: 0 }, { x: 999, y: 999 }, whole)).toEqual({ x: 100, y: 50, w: 100, h: 50 })
	})
})
