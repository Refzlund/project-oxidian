/*
	──────────────────────────────
	          Crop geometry
	──────────────────────────────
	The crop dialog draws a page as it is shown (turned by its `/Rotate`) and lets the person draw a box
	on it; the writer takes the box in user space (`write/pages.ts` `cropPages`). These turn one into the
	other, and find the content's bounds for *Auto-crop*.

	→ KEY: the box is converted through the page's own display matrix (`core/coords.ts`), so a box drawn
	  on a page shown turned lands on the same paper in user space, which is where crops and stored
	  annotations live.
*/

import { applyMatrix, displayMatrix, invertMatrix, normalizeRect } from '../core/coords'
import type { PageGeometry, UserRect } from '../core/types'

/** A box on the preview: top-left corner and size, in the preview's pixels. */
export interface PixelBox {
	x: number
	y: number
	width: number
	height: number
}

/** The smallest box a crop may leave, in points: a smaller one is almost surely a slipped click. */
export const minimumCrop = 18

/**
 * The box between two points of a drag, kept inside the preview.
 *
 * @param size - the preview's size in pixels
 */
export function dragBox(from: { x: number; y: number }, to: { x: number; y: number }, size: { width: number; height: number }): PixelBox {
	const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v))
	const x0 = clamp(Math.min(from.x, to.x), size.width)
	const y0 = clamp(Math.min(from.y, to.y), size.height)
	const x1 = clamp(Math.max(from.x, to.x), size.width)
	const y1 = clamp(Math.max(from.y, to.y), size.height)
	return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/**
 * A box drawn on a preview of the page as shown, in user space.
 *
 * @param scale - preview pixels per point
 */
export function pixelBoxToUser(geometry: PageGeometry, box: PixelBox, scale: number): UserRect {
	const toUser = invertMatrix(displayMatrix(geometry))
	const a = applyMatrix(toUser, { x: box.x / scale, y: box.y / scale })
	const b = applyMatrix(toUser, { x: (box.x + box.width) / scale, y: (box.y + box.height) / scale })
	return normalizeRect([a.x, a.y, b.x, b.y]).map((n) => Math.round(n * 100) / 100) as UserRect
}

/** A user-space box as drawn on a preview of the page as shown (the inverse of `pixelBoxToUser`). */
export function userToPixelBox(geometry: PageGeometry, rect: UserRect, scale: number): PixelBox {
	const toDisplay = displayMatrix(geometry)
	const a = applyMatrix(toDisplay, { x: rect[0], y: rect[1] })
	const b = applyMatrix(toDisplay, { x: rect[2], y: rect[3] })
	const x = Math.min(a.x, b.x) * scale
	const y = Math.min(a.y, b.y) * scale
	return { x, y, width: Math.abs(a.x - b.x) * scale, height: Math.abs(a.y - b.y) * scale }
}

/** Whether a user-space crop is big enough to keep. */
export const cropIsUsable = (rect: UserRect) => rect[2] - rect[0] >= minimumCrop && rect[3] - rect[1] >= minimumCrop

/**
 * The bounds of what is drawn on a rendered page: every pixel darker than near-white, plus a margin.
 * Rendered on white, so paper is white and anything else is content.
 *
 * @param data - RGBA rows from the top, `width × height`
 * @param margin - pixels kept around the content
 * @param threshold - 0–255: a pixel counts as content when any channel is below it
 * @returns the box, or null for a blank page
 */
export function contentBounds(data: Uint8ClampedArray, width: number, height: number, margin = 6, threshold = 245): PixelBox | null {
	let left = width
	let right = -1
	let top = height
	let bottom = -1
	for (let y = 0; y < height; y++) {
		const row = y * width * 4
		for (let x = 0; x < width; x++) {
			const i = row + x * 4
			if (data[i + 3] === 0) continue
			if (data[i] >= threshold && data[i + 1] >= threshold && data[i + 2] >= threshold) continue
			if (x < left) left = x
			if (x > right) right = x
			if (y < top) top = y
			if (y > bottom) bottom = y
		}
	}
	if (right < 0) return null
	const x0 = Math.max(0, left - margin)
	const y0 = Math.max(0, top - margin)
	const x1 = Math.min(width, right + 1 + margin)
	const y1 = Math.min(height, bottom + 1 + margin)
	return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/** The union of user-space boxes (auto-crop over several pages keeps everything any of them shows). */
export function unionRect(rects: readonly UserRect[]): UserRect | null {
	if (!rects.length) return null
	return rects.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])])
}
