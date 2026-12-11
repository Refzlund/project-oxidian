import { describe, expect, test } from 'bun:test'
import { initialImageSize, isImagePath, isShownImage, maxImageSide, pastedImageName } from './images'

describe('image files', () => {
	test('which files are images Obsidian shows', () => {
		expect(isImagePath('a/b.PNG')).toBe(true)
		expect(isImagePath('photo.jpeg')).toBe(true)
		expect(isImagePath('notes.md')).toBe(false)
		expect(isImagePath('no-extension')).toBe(false)
	})

	test('pictures Obsidian can show, by name or else by type', () => {
		expect(isShownImage({ name: 'cat.png', type: 'image/png' })).toBe(true)
		expect(isShownImage({ name: '', type: 'image/webp' })).toBe(true)
		expect(isShownImage({ name: 'photo.heic', type: 'image/heic' })).toBe(false)
		expect(isShownImage({ name: '', type: 'image/tiff' })).toBe(false)
		expect(isShownImage({ name: 'notes.txt', type: 'text/plain' })).toBe(false)
		// A name says it even when the type is blank (some systems give dropped files none).
		expect(isShownImage({ name: 'cat.png', type: '' })).toBe(true)
	})

	test("a pasted picture is named as Obsidian names it, by its type", () => {
		const at = new Date(2026, 11, 10, 9, 5, 7)
		expect(pastedImageName('image/png', at)).toBe('Pasted image 20261210090507.png')
		expect(pastedImageName('image/jpeg', at)).toBe('Pasted image 20261210090507.jpg')
		expect(pastedImageName('image/svg+xml', at)).toBe('Pasted image 20261210090507.svg')
	})
})

describe("an image's first size", () => {
	test('its own size when it fits', () => {
		expect(initialImageSize(200, 100)).toEqual({ w: 200, h: 100 })
	})

	test('shrunk to fit on its larger side, aspect kept', () => {
		expect(initialImageSize(1920, 1080)).toEqual({ w: maxImageSide, h: 270 })
		expect(initialImageSize(1000, 2000)).toEqual({ w: 240, h: maxImageSide })
	})

	test('an unknown size (an image that failed to load) gets a square', () => {
		expect(initialImageSize(0, 0)).toEqual({ w: maxImageSide / 2, h: maxImageSide / 2 })
		expect(initialImageSize(Number.NaN, 100)).toEqual({ w: maxImageSide / 2, h: maxImageSide / 2 })
	})
})
