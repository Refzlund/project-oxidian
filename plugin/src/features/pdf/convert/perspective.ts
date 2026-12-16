/*
	──────────────────────────────
	   Scan straightening & filters
	──────────────────────────────
	The pure half of *Scan to PDF* (see `Docs/PDFs (design).md` → Scan to PDF): the four corners someone
	drags over a photo become a homography, the photo is resampled into a flat rectangle, and one of the
	page filters (grey, black and white, enhance) is applied. Everything works on plain RGBA buffers, so the
	view decodes the photo into an `ImageData` and hands its fields over; nothing here touches a canvas.

	→ KEY: coordinates are CONTINUOUS pixel coordinates: pixel (i, j) covers [i, i+1) × [j, j+1), so its
	  centre is (i + 0.5, j + 0.5). Corners are given in the same space (a corner dragged onto the very
	  edge of a 100 px photo sits at 100, not 99).
	→ GOTCHA: corners must be in reading order (top-left, top-right, bottom-right, bottom-left) or the page
	  comes out mirrored or folded. `orderCorners` puts four dragged points into that order.
*/

/** A point in continuous pixel coordinates (x right, y down). */
export interface Point {
	x: number
	y: number
}

/** A page's four corners on the photo, in reading order. */
export type Corners = [topLeft: Point, topRight: Point, bottomRight: Point, bottomLeft: Point]

/** A 3 × 3 projective transform, row-major, with the last entry fixed at 1. */
export type Homography = [number, number, number, number, number, number, number, number, number]

/** Decoded pixels, laid out like `ImageData`: four bytes (RGBA) per pixel, rows top to bottom. */
export interface RgbaImage {
	data: Uint8ClampedArray
	width: number
	height: number
}

/** A size in whole pixels. */
export interface Size {
	width: number
	height: number
}

/** The page filters offered after straightening. */
export const scanFilters = ['original', 'grey', 'bw', 'enhance'] as const
export type ScanFilter = (typeof scanFilters)[number]

/**
 * @description Solves `a · x = b` by Gaussian elimination with partial pivoting.
 * @param a - a square matrix, given as rows; it is not modified.
 * @param b - the right-hand side, one entry per row of `a`.
 * @returns the solution vector.
 * @throws when the matrix is singular (or so close to it that the answer would be noise).
 */
export function solveLinear(a: number[][], b: number[]): number[] {
	const n = b.length
	const m = a.map((row, i) => [...row, b[i]])

	for (let col = 0; col < n; col++) {
		let pivot = col
		for (let row = col + 1; row < n; row++) if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row
		// The tolerance is absolute because callers work in pixels, where entries are at most ~1e8.
		if (Math.abs(m[pivot][col]) < 1e-10) throw new Error('solveLinear: the system has no single solution')
		;[m[col], m[pivot]] = [m[pivot], m[col]]

		for (let row = col + 1; row < n; row++) {
			const factor = m[row][col] / m[col][col]
			for (let k = col; k <= n; k++) m[row][k] -= factor * m[col][k]
		}
	}

	const x = new Array<number>(n).fill(0)
	for (let row = n - 1; row >= 0; row--) {
		let sum = m[row][n]
		for (let k = row + 1; k < n; k++) sum -= m[row][k] * x[k]
		x[row] = sum / m[row][row]
	}
	return x
}

/**
 * @description The projective transform that sends each of four points to its partner.
 * @param from - four source points, no three on one line.
 * @param to - the four points they should land on, in the same order.
 * @returns the homography `H` with `H · from[i] = to[i]`.
 * @throws when the points are degenerate (three in a line, or two the same).
 */
export function homography(from: readonly Point[], to: readonly Point[]): Homography {
	if (from.length !== 4 || to.length !== 4) throw new Error('homography: needs exactly four point pairs')
	const a: number[][] = []
	const b: number[] = []
	for (let i = 0; i < 4; i++) {
		const { x, y } = from[i]
		const { x: u, y: v } = to[i]
		a.push([x, y, 1, 0, 0, 0, -u * x, -u * y])
		b.push(u)
		a.push([0, 0, 0, x, y, 1, -v * x, -v * y])
		b.push(v)
	}
	const h = solveLinear(a, b)
	const matrix: Homography = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]

	// Three TARGET points on one line still give a solvable system, but its answer squashes the plane onto
	// that line; only the determinant shows it. Compared against the entries' scale so pixels and units agree.
	const det = matrix[0] * (matrix[4] * matrix[8] - matrix[5] * matrix[7]) - matrix[1] * (matrix[3] * matrix[8] - matrix[5] * matrix[6]) + matrix[2] * (matrix[3] * matrix[7] - matrix[4] * matrix[6])
	const scale = Math.max(...matrix.map(Math.abs))
	if (!Number.isFinite(det) || Math.abs(det) < 1e-12 * scale ** 3) throw new Error('homography: the points are degenerate')
	return matrix
}

/**
 * @description Applies a homography to one point.
 * @returns the transformed point; non-finite when the point maps to infinity (it lies on the horizon line).
 */
export function applyHomography(h: Homography, p: Point): Point {
	const w = h[6] * p.x + h[7] * p.y + h[8]
	return { x: (h[0] * p.x + h[1] * p.y + h[2]) / w, y: (h[3] * p.x + h[4] * p.y + h[5]) / w }
}

/** Euclidean distance between two points. */
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/**
 * @description The flat page size for four corners: the longer of each pair of opposite edges, so the
 * straightened page never loses resolution along its better-sampled side.
 * @returns at least 1 × 1.
 */
export function outputSize(corners: Corners): Size {
	const [tl, tr, br, bl] = corners
	const width = Math.max(distance(tl, tr), distance(bl, br))
	const height = Math.max(distance(tl, bl), distance(tr, br))
	return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
}

/**
 * @description The starting guess shown over a new photo: a rectangle inset from the edges, so every
 * handle is visibly on the photo and can be grabbed.
 * @param width - the photo's width in pixels.
 * @param height - the photo's height in pixels.
 * @param inset - the share of each side left outside the guess (0–0.45).
 */
export function guessCorners(width: number, height: number, inset = 0.08): Corners {
	const share = Math.min(0.45, Math.max(0, inset))
	const dx = width * share
	const dy = height * share
	return [
		{ x: dx, y: dy },
		{ x: width - dx, y: dy },
		{ x: width - dx, y: height - dy },
		{ x: dx, y: height - dy }
	]
}

/**
 * @description Puts four points in reading order (top-left, top-right, bottom-right, bottom-left), so
 * handles dragged past one another still describe the page rather than a folded bow-tie.
 * @param points - exactly four points, in any order.
 */
export function orderCorners(points: readonly Point[]): Corners {
	if (points.length !== 4) throw new Error('orderCorners: needs exactly four points')
	const cx = points.reduce((sum, p) => sum + p.x, 0) / 4
	const cy = points.reduce((sum, p) => sum + p.y, 0) / 4
	// Clockwise on screen (y down) starting from the top-left quadrant: the angle from the centroid,
	// measured so that the top-left direction (−x, −y) comes first.
	const angle = (p: Point) => {
		const a = Math.atan2(p.y - cy, p.x - cx) + (3 * Math.PI) / 4
		return a < 0 ? a + 2 * Math.PI : a >= 2 * Math.PI ? a - 2 * Math.PI : a
	}
	const sorted = [...points].sort((a, b) => angle(a) - angle(b) || a.x - b.x || a.y - b.y)
	return [sorted[0], sorted[1], sorted[2], sorted[3]]
}

/**
 * @description Maps each output pixel to where it comes from on the photo.
 * @param corners - the page's corners on the photo, in reading order.
 * @param size - the straightened page's size.
 * @returns a function from an output pixel's index (column, row) to the source point under that pixel's
 * centre, in continuous coordinates.
 * @throws when the corners are degenerate.
 */
export function warpSampler(corners: Corners, size: Size): (column: number, row: number) => Point {
	const rect: Point[] = [
		{ x: 0, y: 0 },
		{ x: size.width, y: 0 },
		{ x: size.width, y: size.height },
		{ x: 0, y: size.height }
	]
	const h = homography(rect, corners)
	return (column, row) => applyHomography(h, { x: column + 0.5, y: row + 0.5 })
}

/**
 * @description Straightens a photographed page: resamples the quadrilateral under `corners` into a flat
 * rectangle with bilinear filtering. Samples outside the photo clamp to its edge pixels.
 * @param src - the photo.
 * @param corners - the page's corners on the photo, in reading order.
 * @param size - the output size; `outputSize(corners)` by default.
 * @returns a new image; `src` is untouched.
 */
export function warpImage(src: RgbaImage, corners: Corners, size: Size = outputSize(corners)): RgbaImage {
	const sample = warpSampler(corners, size)
	const out = new Uint8ClampedArray(size.width * size.height * 4)
	const maxX = src.width - 1
	const maxY = src.height - 1

	for (let row = 0; row < size.height; row++) {
		for (let column = 0; column < size.width; column++) {
			const p = sample(column, row)
			// Back from continuous coordinates to pixel-centre coordinates, where pixel i sits at i.
			const u = Math.min(maxX, Math.max(0, p.x - 0.5))
			const v = Math.min(maxY, Math.max(0, p.y - 0.5))
			const x0 = Math.floor(u)
			const y0 = Math.floor(v)
			const x1 = Math.min(maxX, x0 + 1)
			const y1 = Math.min(maxY, y0 + 1)
			const fx = u - x0
			const fy = v - y0
			const i00 = (y0 * src.width + x0) * 4
			const i10 = (y0 * src.width + x1) * 4
			const i01 = (y1 * src.width + x0) * 4
			const i11 = (y1 * src.width + x1) * 4
			const o = (row * size.width + column) * 4
			for (let c = 0; c < 4; c++) {
				const top = src.data[i00 + c] * (1 - fx) + src.data[i10 + c] * fx
				const bottom = src.data[i01 + c] * (1 - fx) + src.data[i11 + c] * fx
				out[o + c] = top * (1 - fy) + bottom * fy
			}
		}
	}
	return { data: out, width: size.width, height: size.height }
}

/** Perceived lightness (Rec. 601 luma, 0–255) of the pixel starting at byte `i`. */
export function luma(data: Uint8ClampedArray, i: number): number {
	return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
}

/**
 * @description Greyscale by perceived lightness; alpha is kept.
 * @returns a new image.
 */
export function greyFilter(img: RgbaImage): RgbaImage {
	const out = new Uint8ClampedArray(img.data.length)
	for (let i = 0; i < img.data.length; i += 4) {
		const l = luma(img.data, i)
		out[i] = out[i + 1] = out[i + 2] = l
		out[i + 3] = img.data[i + 3]
	}
	return { data: out, width: img.width, height: img.height }
}

/** Tuning for the black-and-white filter. */
export interface ThresholdOptions {
	/** Half the side of the square neighbourhood a pixel is compared with, in pixels; ~1/32 of the longer side by default. */
	radius?: number
	/** How much darker than its neighbourhood (0–255) a pixel must be to turn black; keeps paper grain white. */
	offset?: number
}

/**
 * @description Black and white by ADAPTIVE threshold: each pixel is compared with the mean lightness of
 * its neighbourhood rather than one global cut-off, so a photo lit unevenly (a shadow over half the page)
 * still comes out as clean black text on white.
 * @returns a new image whose colour channels are 0 or 255; alpha is kept.
 */
export function blackAndWhiteFilter(img: RgbaImage, options: ThresholdOptions = {}): RgbaImage {
	const { width, height } = img
	const radius = Math.max(1, Math.round(options.radius ?? Math.max(4, Math.max(width, height) / 32)))
	const offset = options.offset ?? 10

	// A summed-area table makes every neighbourhood mean O(1), whatever the radius.
	const stride = width + 1
	const sums = new Float64Array(stride * (height + 1))
	const light = new Float64Array(width * height)
	for (let y = 0; y < height; y++) {
		let rowSum = 0
		for (let x = 0; x < width; x++) {
			const l = luma(img.data, (y * width + x) * 4)
			light[y * width + x] = l
			rowSum += l
			sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + rowSum
		}
	}

	const out = new Uint8ClampedArray(img.data.length)
	for (let y = 0; y < height; y++) {
		const top = Math.max(0, y - radius)
		const bottom = Math.min(height, y + radius + 1)
		for (let x = 0; x < width; x++) {
			const left = Math.max(0, x - radius)
			const right = Math.min(width, x + radius + 1)
			const total = sums[bottom * stride + right] - sums[top * stride + right] - sums[bottom * stride + left] + sums[top * stride + left]
			const mean = total / ((bottom - top) * (right - left))
			const value = light[y * width + x] < mean - offset ? 0 : 255
			const i = (y * width + x) * 4
			out[i] = out[i + 1] = out[i + 2] = value
			out[i + 3] = img.data[i + 3]
		}
	}
	return { data: out, width, height }
}

/** Tuning for the enhance filter. */
export interface EnhanceOptions {
	/** The share of darkest values clipped to black, per channel. */
	low?: number
	/** The share of values below the point clipped to white, per channel (0.99 clips the lightest 1%). */
	high?: number
}

/**
 * @description *Enhance*: a contrast stretch per channel between two percentiles. Stretching each channel
 * on its own also removes a colour cast (yellow indoor light), so the paper comes out white.
 * A channel whose spread is tiny (a blank photo) is left alone rather than turning noise into contrast.
 * @returns a new image; alpha is kept.
 */
export function enhanceFilter(img: RgbaImage, options: EnhanceOptions = {}): RgbaImage {
	const low = options.low ?? 0.01
	const high = options.high ?? 0.99
	const pixels = img.width * img.height
	const out = new Uint8ClampedArray(img.data.length)

	for (let c = 0; c < 3; c++) {
		const histogram = new Uint32Array(256)
		for (let i = c; i < img.data.length; i += 4) histogram[img.data[i]]++
		const lo = percentile(histogram, pixels, low)
		const hi = percentile(histogram, pixels, high)
		const spread = hi - lo
		for (let i = c; i < img.data.length; i += 4) {
			out[i] = spread < 16 ? img.data[i] : ((img.data[i] - lo) * 255) / spread
		}
	}
	for (let i = 3; i < img.data.length; i += 4) out[i] = img.data[i]
	return { data: out, width: img.width, height: img.height }
}

/** The value below which `share` of the `count` histogram entries fall. */
function percentile(histogram: Uint32Array, count: number, share: number): number {
	const target = Math.min(count - 1, Math.max(0, Math.floor(share * count)))
	let seen = 0
	for (let v = 0; v < 256; v++) {
		seen += histogram[v]
		if (seen > target) return v
	}
	return 255
}

/**
 * @description Applies one of the scan filters by name.
 * @returns the image itself for `original`, otherwise a new image.
 */
export function applyScanFilter(img: RgbaImage, filter: ScanFilter): RgbaImage {
	if (filter === 'grey') return greyFilter(img)
	if (filter === 'bw') return blackAndWhiteFilter(img)
	if (filter === 'enhance') return enhanceFilter(img)
	return img
}
