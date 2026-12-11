/*
	Handwriting is SHOWN scaled evenly to fit its day box ("contain"): never stretched, never cut,
	centred in whichever direction has room. A day note records the shape it was written in
	(`[100, H]`), and every box it's shown in may have another shape.
*/

/** How a day's units map onto a box on screen: screen = unit × scale + offset. */
export interface Fit {
	scale: number
	x: number
	y: number
}

/**
 * @description The even scale and centring that fit a day of `shape` inside a `width` × `height` box.
 * @param shape - the day's recorded shape `[100, H]`, in day units
 * @param width - the box's width, in screen units
 * @param height - the box's height, in screen units
 */
export function containFit(shape: readonly [number, number], width: number, height: number): Fit {
	const [w, h] = shape
	if (w <= 0 || h <= 0 || width <= 0 || height <= 0) return { scale: 0, x: 0, y: 0 }
	const scale = Math.min(width / w, height / h)
	return { scale, x: (width - w * scale) / 2, y: (height - h * scale) / 2 }
}

/** A point in day units → the box's units. */
export const toBox = (fit: Fit, x: number, y: number) => ({ x: x * fit.scale + fit.x, y: y * fit.scale + fit.y })

/** A point in the box's units → day units. */
export const toDay = (fit: Fit, x: number, y: number) => ({ x: (x - fit.x) / fit.scale, y: (y - fit.y) / fit.scale })
