/*
	──────────────────────────────
	   The discrete Fourier transform
	──────────────────────────────
	FFT and its inverse for a vector of any length: radix-2 for a power of two, Bluestein's chirp
	z-transform (three power-of-two transforms) for any other length. Pure, on plain float arrays.

	→ KEY: the convention is the usual one (numpy, MATLAB, mathjs): X[k] = Σ x[n]·e^(−2πi·kn/N), no scaling
	  forward, 1/N on the way back, so IFFT(FFT(x)) is x.
	→ KEY: every twiddle and chirp angle is reduced to its octant before `Math.cos`/`Math.sin` see it
	  (`turn`), so quarter turns are exactly 0 and ±1 and a large k·n never loses digits to 2π·k·n/N:
	  FFT({1, 0, −1, 0}) is exactly {0, 2, 0, 2}.
	→ NOTE: what is left is rounding noise, a few ε of the vector's size. `transform` sets a part below that
	  to exactly 0, so FFT({1, 2, 3})'s first value is 6 with no imaginary part, where a transform without it
	  (mathjs's, measured) gives 6.000000000000001 − 9.2E−17i (as `math/kinds/complex.ts` gives exact answers
	  where Sheets shows noise). A real part far from 0 keeps its last-digit rounding, which a shown answer's 12
	  digits hide.
*/

/** A complex vector, its real and imaginary parts in two arrays of one length. */
export interface ComplexVector {
	re: Float64Array
	im: Float64Array
}

/**
 * @description cos and sin of a fraction of a whole turn, 2π·k/n, reduced to the first octant first, so
 * quarter turns are exact and the angle `Math.cos` sees is never larger than π/4.
 * @param k - any integer (negative too); only k mod n matters
 * @param n - the turn's divisions, at least 1
 * @returns [cos, sin] of 2πk/n
 * @example turn(1, 4) // [0, 1]
 */
export function turn(k: number, n: number): [number, number] {
	// k/n of a turn as eighths: octant o and the remainder r (in eighths, 0 ≤ r < 1).
	const m = ((k % n) + n) % n
	const eighths = (8 * m) / n
	const octant = Math.floor(eighths)
	// Exactly m·8 − octant·n over n, so the remainder carries no rounding from the division above.
	const rest = (8 * m - octant * n) / n
	const angle = (rest * Math.PI) / 4
	const c = Math.cos(angle)
	const s = Math.sin(angle)
	// The whole angle is octant·π/4 + angle. Even octants map (cos, sin) of `angle` by symmetry; odd ones
	// use t = π/4 − angle, measured back from the next octant's start, so the reduced angle is t's.
	const t = Math.PI / 4 - angle
	const [cos, sin] = octantValues(octant, c, s, t)
	// (`+ 0` turns a negative zero from a negated sine into 0, which shows as "0", not "-0".)
	return [cos + 0, sin + 0]
}

/** cos and sin of octant·π/4 + angle, from the small angle's (c, s) or, for odd octants, from t = π/4 − angle. */
function octantValues(octant: number, c: number, s: number, t: number): [number, number] {
	switch (octant) {
		case 0:
			return [c, s]
		case 1:
			return [Math.sin(t), Math.cos(t)]
		case 2:
			return [-s, c]
		case 3:
			return [-Math.cos(t), Math.sin(t)]
		case 4:
			return [-c, -s]
		case 5:
			return [-Math.sin(t), -Math.cos(t)]
		case 6:
			return [s, -c]
		default:
			return [Math.cos(t), -Math.sin(t)]
	}
}

/** Whether n is a power of two (1 included). */
export function isPowerOfTwo(n: number): boolean {
	return n >= 1 && (n & (n - 1)) === 0
}

/**
 * @description The forward DFT, X[k] = Σ x[n]·e^(−2πi·kn/N), of any length; the input is not changed.
 * @param input - the vector; an empty one gives an empty one
 * @returns a new vector of the same length
 */
export function fft(input: ComplexVector): ComplexVector {
	const n = input.re.length
	if (n <= 1) return { re: Float64Array.from(input.re), im: Float64Array.from(input.im) }
	if (isPowerOfTwo(n)) {
		const out = { re: Float64Array.from(input.re), im: Float64Array.from(input.im) }
		radix2InPlace(out.re, out.im)
		return out
	}
	return bluestein(input)
}

/**
 * @description The inverse DFT, x[n] = (1/N)·Σ X[k]·e^(+2πi·kn/N), as the conjugate of the forward transform
 * of the conjugate, scaled.
 * @param input - the spectrum; not changed
 * @returns a new vector of the same length
 */
export function ifft(input: ComplexVector): ComplexVector {
	const n = input.re.length
	const conjugated = { re: Float64Array.from(input.re), im: input.im.map((v) => -v) }
	const forward = fft(conjugated)
	for (let k = 0; k < n; k++) {
		forward.re[k] = forward.re[k] / n
		// (−0 / n would leave a negative zero that shows as "-0".)
		forward.im[k] = forward.im[k] === 0 ? 0 : -forward.im[k] / n
	}
	return forward
}

/** Radix-2 decimation in time, in place, on a power-of-two length. */
function radix2InPlace(re: Float64Array, im: Float64Array): void {
	const n = re.length
	// Bit-reversal permutation.
	for (let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1
		for (; j & bit; bit >>= 1) j ^= bit
		j ^= bit
		if (i < j) {
			const tr = re[i]
			re[i] = re[j]
			re[j] = tr
			const ti = im[i]
			im[i] = im[j]
			im[j] = ti
		}
	}

	// One table of e^(−2πi·k/n) for the largest stage; a stage of size `size` uses every (n/size)-th entry.
	const cos = new Float64Array(n / 2)
	const sin = new Float64Array(n / 2)
	for (let k = 0; k < n / 2; k++) {
		const [c, s] = turn(k, n)
		cos[k] = c
		sin[k] = -s
	}

	for (let size = 2; size <= n; size <<= 1) {
		const half = size >> 1
		const step = n / size
		for (let start = 0; start < n; start += size) {
			for (let k = 0; k < half; k++) {
				const wr = cos[k * step]
				const wi = sin[k * step]
				const a = start + k
				const b = a + half
				const tr = re[b] * wr - im[b] * wi
				const ti = re[b] * wi + im[b] * wr
				re[b] = re[a] - tr
				im[b] = im[a] - ti
				re[a] += tr
				im[a] += ti
			}
		}
	}
}

/**
 * Bluestein's algorithm: the DFT of any length as a convolution with a chirp, worked out by power-of-two
 * transforms of at least 2N − 1 points. kn = (k² + n² − (k−n)²)/2 turns the transform into
 * X[k] = c̄[k]·Σ (x[n]·c̄[n])·c[k−n] with the chirp c[m] = e^(iπm²/N).
 */
function bluestein(input: ComplexVector): ComplexVector {
	const n = input.re.length
	let m = 1
	while (m < 2 * n - 1) m <<= 1

	// c[j] = e^(iπ·j²/N) = turn(j² mod 2N, 2N): the square reduced exactly, so the angle keeps every digit.
	const chirpRe = new Float64Array(n)
	const chirpIm = new Float64Array(n)
	for (let j = 0; j < n; j++) {
		const [c, s] = turn((j * j) % (2 * n), 2 * n)
		chirpRe[j] = c
		chirpIm[j] = s
	}

	// a[j] = x[j]·c̄[j], zero-padded to m.
	const aRe = new Float64Array(m)
	const aIm = new Float64Array(m)
	for (let j = 0; j < n; j++) {
		aRe[j] = input.re[j] * chirpRe[j] + input.im[j] * chirpIm[j]
		aIm[j] = input.im[j] * chirpRe[j] - input.re[j] * chirpIm[j]
	}
	// b[j] = c[j] for −(N−1) ≤ j ≤ N−1, wrapped around m.
	const bRe = new Float64Array(m)
	const bIm = new Float64Array(m)
	bRe[0] = chirpRe[0]
	bIm[0] = chirpIm[0]
	for (let j = 1; j < n; j++) {
		bRe[j] = bRe[m - j] = chirpRe[j]
		bIm[j] = bIm[m - j] = chirpIm[j]
	}

	radix2InPlace(aRe, aIm)
	radix2InPlace(bRe, bIm)
	for (let j = 0; j < m; j++) {
		const r = aRe[j] * bRe[j] - aIm[j] * bIm[j]
		aIm[j] = aRe[j] * bIm[j] + aIm[j] * bRe[j]
		aRe[j] = r
	}
	// The inverse of the product: conjugate, transform, conjugate, divide by m.
	for (let j = 0; j < m; j++) aIm[j] = -aIm[j]
	radix2InPlace(aRe, aIm)

	const out = { re: new Float64Array(n), im: new Float64Array(n) }
	for (let k = 0; k < n; k++) {
		const r = aRe[k] / m
		const i = -aIm[k] / m
		out.re[k] = r * chirpRe[k] + i * chirpIm[k]
		out.im[k] = i * chirpRe[k] - r * chirpIm[k]
	}
	return out
}

/**
 * @description The transform with rounding noise set to 0: a part smaller than the transform's attainable
 * accuracy (a few ε of the input's size, growing with log N) is exactly 0, so a real answer comes out real.
 * @param input - the vector
 * @param inverse - IFFT rather than FFT
 * @returns the transformed vector
 */
export function transform(input: ComplexVector, inverse: boolean): ComplexVector {
	const out = inverse ? ifft(input) : fft(input)
	const n = input.re.length
	if (n <= 1) return out
	let energy = 0
	for (let j = 0; j < n; j++) energy += input.re[j] * input.re[j] + input.im[j] * input.im[j]
	// Each output part errs by at most about c·ε·log2(M)·√N·‖x‖₂ (M the power-of-two length actually
	// transformed, 4N for Bluestein); the inverse's 1/N scales its answer and its error alike.
	let m = 1
	while (m < (isPowerOfTwo(n) ? n : 2 * n - 1)) m <<= 1
	const noise = 8 * Number.EPSILON * (Math.log2(m) + 1) * Math.sqrt(n * energy) * (inverse ? 1 / n : 1)
	for (let k = 0; k < n; k++) {
		if (Math.abs(out.re[k]) <= noise) out.re[k] = 0
		if (Math.abs(out.im[k]) <= noise) out.im[k] = 0
	}
	return out
}
