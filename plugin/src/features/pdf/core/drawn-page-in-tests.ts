import { lookDpi, type DrawnPage } from './drawn-past'
import { parseHex } from './paper'
import type { UserRect } from './types'

/** Something drawn on a page of a test: a rectangle in user space, black unless told otherwise. */
export type Ink = UserRect | { rect: UserRect; colour: string }

/** What a box of a page looks like with rectangles drawn on white paper, the later ones over the others. */
export function drawnWith(box: UserRect, ink: readonly Ink[]): DrawnPage {
	const scale = lookDpi / 72
	const [width, height] = [Math.round((box[2] - box[0]) * scale), Math.round((box[3] - box[1]) * scale)]
	const data = new Uint8ClampedArray(width * height * 4).fill(255)
	for (const each of ink) {
		const { rect, colour } = 'rect' in each ? each : { rect: each, colour: '#000000' }
		const [red, green, blue] = parseHex(colour)
		const [left, right] = [rect[0], rect[2]].map((x) => Math.min(width, Math.max(0, Math.round((x - box[0]) * scale))))
		const [top, bottom] = [rect[3], rect[1]].map((y) => Math.min(height, Math.max(0, Math.round((box[3] - y) * scale))))
		for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) data.set([red, green, blue], (y * width + x) * 4)
	}
	return { width, height, data, box }
}
