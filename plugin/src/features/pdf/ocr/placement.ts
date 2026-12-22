/*
	──────────────────────────────
	   Recognised words on the page
	──────────────────────────────
	Turns words read from a picture of a page (`words.ts`, pixels) into the page's user space, where an
	invisible text layer writes them (`write/ocr-layer.ts`) and where *PDF to Markdown* reads text items
	(`convert/markdown-lines.ts`). One placement serves both, so the two can't disagree about where a
	word is.

	→ KEY: the picture shows the page as a reader displays it: the visible box (crop box clipped to the
	  media box), turned by `/Rotate`, scaled to the picture's size (what `renderPage` draws). Words run
	  left to right in the PICTURE, so on a turned page they run along a turned direction in user space.
*/

import { applyMatrix, displayMatrix, displaySize, invertMatrix } from '../core/coords'
import type { PageGeometry, UserPoint } from '../core/types'
import type { TextItem } from '../convert/markdown'
import type { OcrWord } from './words'

/** A recognised word placed on its page. */
export interface PlacedWord {
	/** The word, without spaces around it. */
	word: string
	/** The start of its baseline, in user space. */
	origin: UserPoint
	/** Unit vectors in user space: along its baseline (reading direction) and towards the tops of its letters. */
	along: UserPoint
	up: UserPoint
	/** Its length along the baseline, in points: from its box's left edge to its right edge. */
	width: number
	/** Its line's height in points, used as its font size. */
	size: number
	/** Whether it is the last word of its line. */
	endsLine: boolean
}

/** How a picture of a page lies on it: pixels to points along each side, and the picture's axes in user space. */
export interface PictureOnPage {
	/** Points per pixel, across and down. */
	sx: number
	sy: number
	/** Unit vectors in user space: the picture's right, and its up. */
	along: UserPoint
	up: UserPoint
	/** Where a point of the picture (pixels, y down) is in user space. */
	at(x: number, y: number): UserPoint
}

/**
 * How a picture lies on the page it shows.
 *
 * @param picture - the picture's size in pixels; it shows the whole visible box, turned by `/Rotate`
 */
export function pictureOnPage(picture: { width: number; height: number }, geometry: PageGeometry): PictureOnPage {
	const shown = displaySize(geometry)
	const sx = shown.w / picture.width
	const sy = shown.h / picture.height
	const toUser = invertMatrix(displayMatrix(geometry))
	return {
		sx,
		sy,
		// Display space's right and up as user-space directions (the map's linear part is a quarter turn and a
		// flip); `|| 0` turns the flip's -0 into 0.
		along: { x: toUser.a || 0, y: toUser.b || 0 },
		up: { x: -toUser.c || 0, y: -toUser.d || 0 },
		at: (x, y) => applyMatrix(toUser, { x: x * sx, y: y * sy })
	}
}

/**
 * Places a picture's words on the page the picture shows.
 *
 * @param picture - the picture's size in pixels; it shows the whole visible box, turned by `/Rotate`
 * @returns the words with a width and height, in order; empty or flat ones are left out
 */
export function placeWords(words: readonly OcrWord[], picture: { width: number; height: number }, geometry: PageGeometry): PlacedWord[] {
	const { sx, sy, along, up, at } = pictureOnPage(picture, geometry)
	const placed: PlacedWord[] = []
	for (const [i, word] of words.entries()) {
		const width = (word.box.x1 - word.box.x0) * sx
		const size = word.lineHeight * sy
		if (!word.text || !(width > 0) || !(size > 0)) continue
		placed.push({
			word: word.text,
			origin: at(word.box.x0, word.baseline),
			along,
			up,
			width,
			size,
			endsLine: words[i + 1]?.line !== word.line
		})
	}
	return placed
}

/**
 * Placed words as PDF.js text items, for *PDF to Markdown*: the transform is the word's font size along
 * its baseline and up, from its origin, as PDF.js reports a word drawn there.
 *
 * @param fontName - the id the items carry as `fontName` (a recognised page has no fonts of its own)
 */
export function textItemsOf(placed: readonly PlacedWord[], fontName = 'oxidian-ocr'): TextItem[] {
	return placed.map((word) => ({
		str: word.word,
		transform: [word.along.x * word.size, word.along.y * word.size, word.up.x * word.size, word.up.y * word.size, word.origin.x, word.origin.y],
		width: word.width,
		height: word.size,
		fontName,
		hasEOL: word.endsLine
	}))
}
