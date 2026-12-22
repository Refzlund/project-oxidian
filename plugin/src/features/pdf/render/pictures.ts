import type { UserRect } from '../core/types'

/*
	──────────────────────────────
	   Where a page's pictures are
	──────────────────────────────
	Reads a page's operator list (PDF.js's drawing operations) for the pictures it paints and where: each
	image is drawn into the unit square under the current transformation, so its corners through that
	transformation give its box in user space. Used to keep pictures in colour in Theme mode (a box holds
	paper too: `picture-outline.ts` finds the picture in it), and to tell scans (one picture covering the
	page, no text) from text pages.

	→ GOTCHA: image MASKS (`paintImageMaskXObject…`) are stencils painted in the fill colour (often text in
	  scanned-then-OCR'd files or glyph-like icons), not pictures: they take the theme like ink.
*/

/** A 2D affine transformation, as PDF writes them: a, b, c, d, e, f. */
export type Matrix = [number, number, number, number, number, number]

const identity: Matrix = [1, 0, 0, 1, 0, 0]

/** `m` then `n` (PDF order: n applied to m's output). */
function multiply(m: Matrix, n: Matrix): Matrix {
	return [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]]
}

/** The user-space box of the unit square under `m`. */
function unitBox(m: Matrix): UserRect {
	const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]]
	const ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]]
	return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

/** A matrix as PDF.js hands it over: numbers in an array, or (a form's) a typed one. */
function asMatrix(value: unknown): Matrix | null {
	const numbers = Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value as ArrayLike<unknown>).slice(0, 6) : []
	return numbers.length === 6 && numbers.every((n) => typeof n === 'number' && Number.isFinite(n)) ? (numbers as Matrix) : null
}

/** The operator numbers this reads (`pdfjsLib.OPS`). */
export type Ops = Record<string, number>

/**
 * Goes through a page's drawing operations, keeping track of the transformation each is under.
 * @param ops - `pdfjsLib.OPS`, so the numbers come from the running PDF.js.
 * @param visit - told each operation, with its arguments and the transformation to user space it's drawn under
 */
export function walkOperations(fnArray: readonly number[], argsArray: readonly unknown[], ops: Ops, visit: (fn: number, args: unknown[], ctm: Matrix) => void): void {
	const stack: Matrix[] = []
	let ctm = identity
	for (let i = 0; i < fnArray.length; i++) {
		const fn = fnArray[i]
		const args = (argsArray[i] ?? []) as unknown[]
		visit(fn, args, ctm)
		if (fn === ops.save) stack.push(ctm)
		else if (fn === ops.restore) ctm = stack.pop() ?? ctm
		else if (fn === ops.transform) ctm = multiply(asMatrix(args) ?? identity, ctm)
		else if (fn === ops.paintFormXObjectBegin) {
			// A form is drawn under its own matrix, undone at its end.
			stack.push(ctm)
			ctm = multiply(asMatrix(args[0]) ?? identity, ctm)
		} else if (fn === ops.paintFormXObjectEnd) ctm = stack.pop() ?? ctm
	}
}

/**
 * The boxes (user space) of every picture a page paints, in drawing order.
 * @param masks - image masks too: a black and white scan can be one, over the whole page
 */
export function pictureRects(fnArray: readonly number[], argsArray: readonly unknown[], ops: Ops, masks = false): UserRect[] {
	const rects: UserRect[] = []
	walkOperations(fnArray, argsArray, ops, (fn, args, ctm) => {
		if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || (masks && fn === ops.paintImageMaskXObject)) rects.push(unitBox(ctm))
		else if (fn === ops.paintImageXObjectRepeat) {
			// One image at several places: [id, scaleX, scaleY, positions (x, y pairs)].
			const [, scaleX, scaleY, positions] = args as [unknown, number, number, ArrayLike<number>]
			for (let p = 0; p + 1 < (positions?.length ?? 0); p += 2) rects.push(unitBox(multiply([scaleX, 0, 0, scaleY, positions[p], positions[p + 1]], ctm)))
		} else if (fn === ops.paintInlineImageXObjectGroup) {
			// Small inline images merged into one: each part keeps its own transform.
			const map = args[1] as { transform?: unknown }[] | undefined
			for (const part of map ?? []) {
				const m = asMatrix(part.transform)
				if (m) rects.push(unitBox(multiply(m, ctm)))
			}
		}
	})
	return rects
}

/**
 * How much of a page boxes cover, 0 to 1: their areas on it added up, so a scan saved in strips counts whole.
 * Boxes over each other count twice, which errs towards "covered".
 */
export function coveredShare(boxes: readonly UserRect[], [left, bottom, right, top]: readonly number[]): number {
	const covered = boxes.reduce((sum, [x0, y0, x1, y1]) => sum + Math.max(0, Math.min(x1, right) - Math.max(x0, left)) * Math.max(0, Math.min(y1, top) - Math.max(y0, bottom)), 0)
	const area = (right - left) * (top - bottom)
	return area > 0 ? Math.min(1, covered / area) : 0
}

/** The size of a box, for the `images` of `core/paper.ts`'s `PageOpsSummary`. */
export function sizeOf([left, bottom, right, top]: UserRect): { w: number; h: number } {
	return { w: right - left, h: top - bottom }
}
