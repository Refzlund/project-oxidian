import { expect, test } from 'bun:test'
import { isInkPicture } from './ink-picture'
import type { DrawingElement } from './model'

const image = (fields: Record<string, unknown>) => ({ id: 'i', type: 'image', x: 0, y: 0, w: 10, h: 10, ...fields }) as DrawingElement

test('a picture is ink when marked so, or placed from a photographed snippet older than the mark', () => {
	expect(isInkPicture(image({ src: 'a.png', ink: true }))).toBe(true)
	expect(isInkPicture(image({ src: 'S/Signature.png', snippet: 'S/Signature.md' }))).toBe(true)
	expect(isInkPicture(image({ src: 'S/Signature 2.png', snippet: 'S/Signature.md' }))).toBe(true)
	// Kept as it is, a picture put in a snippet by hand, and any other picture: as they are.
	expect(isInkPicture(image({ src: 'S/Signature.png', snippet: 'S/Signature.md', ink: false }))).toBe(false)
	expect(isInkPicture(image({ src: 'Attachments/logo.png', snippet: 'S/Stamp.md' }))).toBe(false)
	expect(isInkPicture(image({ src: 'S/Signature.png' }))).toBe(false)
})
