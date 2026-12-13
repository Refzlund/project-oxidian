import type { BoxElement } from './model'
import { center, rotate, type Point, type Rect } from './geometry'

/*
	──────────────────────────────
	        Cropping images
	──────────────────────────────
	An image element's `crop` is the part of its picture that shows, as fractions of the whole picture
	(left, top, width, height). The element's box is that part, so moving, resizing and turning a cropped
	image work as for any shape; the hidden rest comes back with a wider crop.

	→ KEY: while cropping, everything is worked out in the image's own (unturned) frame: the frame its box
	  is drawn in before its turn about its centre. A new crop moves that centre, so the new box is placed
	  where the turn about the OLD centre puts the new part, and the picture doesn't jump on screen.
*/

/** The whole picture shown: the crop an image without one has. */
export const wholePicture: readonly [number, number, number, number] = [0, 0, 1, 1]

/** The smallest part of a picture a crop keeps, in drawing units on each side. */
export const minimumCrop = 8

/** An image's crop, or the whole picture when it has none (or a crop that makes no sense). */
export function cropOf(el: Pick<BoxElement, 'crop'>): [number, number, number, number] {
	const crop = el.crop
	if (!Array.isArray(crop) || crop.length !== 4 || crop.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return [...wholePicture]
	const [x, y, w, h] = crop
	if (!(w > 0) || !(h > 0)) return [...wholePicture]
	return [x, y, w, h]
}

/** Whether an image shows only part of its picture. */
export function isCropped(el: Pick<BoxElement, 'crop'>): boolean {
	const [x, y, w, h] = cropOf(el)
	return x !== 0 || y !== 0 || w !== 1 || h !== 1
}

/**
 * Where an image's whole picture lies, in the image's own (unturned) frame: its box is the cropped part of
 * this rectangle.
 * @param el - the image, with its box and crop
 */
export function wholePictureRect(el: Pick<BoxElement, 'x' | 'y' | 'w' | 'h' | 'crop'>): Rect {
	const [cx, cy, cw, ch] = cropOf(el)
	const w = el.w / cw
	const h = el.h / ch
	return { x: el.x - cx * w, y: el.y - cy * h, w, h }
}

/**
 * The image showing the part `visible` of its picture: its new box and crop. `visible` is kept inside the
 * whole picture and at least `minimumCrop` on each side; the picture stays where it is on screen, turned
 * or not. The crop is left out when it shows the whole picture.
 * @param el - the image as it was when cropping started
 * @param visible - the part to show, in the image's own (unturned) frame (as `wholePictureRect` gives)
 */
export function croppedTo<T extends BoxElement>(el: T, visible: Rect): T {
	const whole = wholePictureRect(el)
	const part = clampInside(visible, whole)

	// The new box's centre, turned about the old centre as the whole image is.
	// (Unturned, as it is: turning by 0° would still leave float dust in the box.)
	const turnedCentre = el.angle ? rotate(center(part), center(el), el.angle) : center(part)
	const box = { x: turnedCentre.x - part.w / 2, y: turnedCentre.y - part.h / 2, w: part.w, h: part.h }

	const crop: [number, number, number, number] = [(part.x - whole.x) / whole.w, (part.y - whole.y) / whole.h, part.w / whole.w, part.h / whole.h]
	const next: T = { ...el, ...box, crop }
	if (!isCropped(next)) delete (next as BoxElement).crop
	return next
}

/**
 * `visible` kept inside `whole`, and at least `minimumCrop` on a side (or the whole side, for a picture
 * smaller than that). Each edge stays where it was dragged unless that breaks one of those rules.
 */
function clampInside(visible: Rect, whole: Rect): Rect {
	const axis = (start: number, size: number, from: number, span: number): [number, number] => {
		const least = Math.min(minimumCrop, span)
		let a = Math.max(from, Math.min(start, start + size))
		let b = Math.min(from + span, Math.max(start, start + size))
		if (b - a < least) {
			// Too narrow: grown about its middle, then pushed back inside.
			const middle = (a + b) / 2
			a = Math.max(from, Math.min(middle - least / 2, from + span - least))
			b = a + least
		}
		return [a, b - a]
	}
	const [x, w] = axis(visible.x, visible.w, whole.x, whole.w)
	const [y, h] = axis(visible.y, visible.h, whole.y, whole.h)
	return { x, y, w, h }
}

/** A handle on the crop box: a corner or side (as `n`, `se`, …), or `move` to slide the part over the picture. */
export type CropHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move'

/**
 * The part shown after dragging a crop handle from `from` to `to` (both in the image's own frame).
 * Sides follow the pointer; `move` slides the same-sized part over the picture, stopping at its edges.
 * @param start - the part shown when the drag began
 * @param whole - the whole picture (`wholePictureRect`), which `move` keeps the part inside
 */
export function dragCrop(start: Rect, handle: CropHandle, from: Point, to: Point, whole: Rect): Rect {
	const dx = to.x - from.x
	const dy = to.y - from.y
	if (handle === 'move') {
		const x = Math.max(whole.x, Math.min(start.x + dx, whole.x + whole.w - start.w))
		const y = Math.max(whole.y, Math.min(start.y + dy, whole.y + whole.h - start.h))
		return { x, y, w: start.w, h: start.h }
	}
	let { x, y, w, h } = start
	if (handle.includes('w')) {
		x += dx
		w -= dx
	}
	if (handle.includes('e')) w += dx
	if (handle.includes('n')) {
		y += dy
		h -= dy
	}
	if (handle.includes('s')) h += dy
	// (A side dragged past the opposite one stops there; `croppedTo` keeps the least size.)
	if (w < 0) {
		if (handle.includes('w')) x = start.x + start.w
		w = 0
	}
	if (h < 0) {
		if (handle.includes('n')) y = start.y + start.h
		h = 0
	}
	return { x, y, w, h }
}
