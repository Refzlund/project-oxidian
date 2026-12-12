/*
	──────────────────────────────
	  Interpolation and the DFT
	──────────────────────────────
	INTERPOLATE, FFT and IFFT: functions of sampled data, a range or an array in and a value or an array
	out. The algorithms are `math/numerics/interpolate.ts` and `math/numerics/fft.ts`.

	→ KEY: INTERPOLATE reads its data as SLOPE does: a pair with a blank, text or a boolean on either side is
	  left out, an error is the answer. Its x may be a range or an array: the answer has its shape, one value
	  per cell, as Sheets' functions answer for arrays.
	→ KEY: FFT and IFFT take one row or one column and answer in the same orientation. They read what the IM
	  functions read (Oxidian's complex values, Sheets' complex text `"3+4i"`, numbers, a blank as 0) and
	  answer Oxidian's complex values in every dialect, as EIGENVALUES does: these are Oxidian's functions,
	  so no Sheets answer binds them (Math Q7). A part that is rounding noise is 0 (`fft.ts` `transform`), so a
	  real answer is a plain number.
	→ NOTE: they run while a note is typed, so FFT takes at most `maxTransformLength` values. Measured here,
	  the transform of 65,536 takes about 6 ms (a power of two) to 40 ms (the slowest other lengths), and the
	  whole formula, reading and answering 65,536 cells, 70–200 ms (two measurements, under different loads). A maths job wouldn't help: the job cache
	  keeps an answer of at most 1 MB (`math/jobs.ts`), and its estimate counts 118 bytes per complex value, so
	  about 8,500 of them.
*/

import { isCellError, type CellError } from '../../sheets/model'
import { define, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { err, mapScalars, toMatrix, toScalar, type Scalar, type Value } from '../../sheets/engine/values'
import { transform } from '../numerics/fft'
import { interpolant, interpolationMethods, type Interpolant, type InterpolationMethod } from '../numerics/interpolate'
import { complex } from '../value'
import { complexArgument } from './complex'
import { dataNumber, numberOf } from './formula-of'

/** The most values FFT and IFFT take while a note is typed (see the header). */
export const maxTransformLength = 65_536

/*
	──────────────────────────────
	        INTERPOLATE
	──────────────────────────────
*/

/** The method argument, in any case; `linear` when left out. */
function methodArgument(args: Value[]): InterpolationMethod | CellError {
	if (args.length < 4) return 'linear'
	const scalar = toScalar(args[3])
	if (isCellError(scalar)) return scalar
	const method = typeof scalar === 'string' ? scalar.trim().toLowerCase() : ''
	if ((interpolationMethods as readonly string[]).includes(method)) return method as InterpolationMethod
	return err('#VALUE!', 'Function INTERPOLATE parameter 4 must be "linear", "polynomial" or "spline".')
}

/**
 * @description The known points as SLOPE reads them: paired cell by cell, a pair with a non-number left out.
 * @returns the points, `#N/A` when the two have different sizes, or the first error in them
 */
function knownPoints(xValue: Value, yValue: Value, fn: string): { xs: number[]; ys: number[] } | CellError {
	const xCells = toMatrix(xValue).flat()
	const yCells = toMatrix(yValue).flat()
	if (xCells.length !== yCells.length)
		return err('#N/A', `Function ${fn} needs as many known x values as known y values: it has ${xCells.length} and ${yCells.length}.`)
	const xs: number[] = []
	const ys: number[] = []
	for (let i = 0; i < xCells.length; i++) {
		const x = dataNumber(xCells[i], fn, 1)
		if (isCellError(x)) return x
		const y = dataNumber(yCells[i], fn, 2)
		if (isCellError(y)) return y
		if (x === 'skip' || y === 'skip') continue
		xs.push(x)
		ys.push(y)
	}
	return { xs, ys }
}

/** INTERPOLATE: the curve through the known points, read at x (each cell of x). */
function interpolate(args: Value[]): Value {
	const method = methodArgument(args)
	if (isCellError(method)) return method
	const points = knownPoints(args[0], args[1], 'INTERPOLATE')
	if (isCellError(points)) return points
	const curve: Interpolant | CellError = curveThrough(points.xs, points.ys, method)
	if (isCellError(curve)) return curve
	return mapScalars([args[2]], ([x]) => {
		const at = numberOf(x, 'INTERPOLATE', 3)
		if (isCellError(at)) return at
		const y = curve(at)
		if (Number.isNaN(y)) {
			return err(
				'#NUM!',
				`Function INTERPOLATE: the polynomial through these points can't be read accurately at ${at}: rounding in the data grows too much there. Use "spline".`
			)
		}
		return Number.isFinite(y) ? y + 0 : err('#NUM!', `Function INTERPOLATE has no finite value at ${at}.`)
	})
}

/** The curve, or the error for why there is none. */
function curveThrough(xs: number[], ys: number[], method: InterpolationMethod): Interpolant | CellError {
	const made = interpolant(xs, ys, method)
	if (typeof made === 'function') return made
	if (made.problem === 'too-few') return err('#N/A', `Function INTERPOLATE needs at least ${made.needed} known points with numbers on both sides.`)
	if (made.problem === 'too-many') return err('#NUM!', `Function INTERPOLATE takes up to ${made.most} points for "polynomial". Use "spline".`)
	return err('#VALUE!', `Function INTERPOLATE: two known points have the same x, ${made.x}, so no curve goes through both.`)
}

/*
	──────────────────────────────
	          FFT, IFFT
	──────────────────────────────
*/

/** FFT or IFFT of one row or one column. */
function discreteFourier(inverse: boolean) {
	const fn = inverse ? 'IFFT' : 'FFT'
	return ([values]: Value[]): Value => {
		const matrix = toMatrix(values)
		const column = matrix.length > 1
		if (column && matrix[0].length > 1) {
			return err('#VALUE!', `Function ${fn} parameter 1 must be one row or one column. It has ${matrix.length} rows and ${matrix[0].length} columns.`)
		}
		const cells = matrix.flat()
		if (cells.length > maxTransformLength) {
			return err(
				'#NUM!',
				`Function ${fn} takes up to ${maxTransformLength.toLocaleString('en')} values while a note is typed. This has ${cells.length.toLocaleString('en')}.`
			)
		}
		const re = new Float64Array(cells.length)
		const im = new Float64Array(cells.length)
		for (let k = 0; k < cells.length; k++) {
			const read = complexArgument(cells[k], fn, 1)
			if (isCellError(read)) return read
			re[k] = read.value.re
			im[k] = read.value.im
		}
		const out = transform({ re, im }, inverse)
		const answers: Scalar[] = []
		for (let k = 0; k < cells.length; k++) {
			if (!Number.isFinite(out.re[k]) || !Number.isFinite(out.im[k])) return err('#NUM!', `Function ${fn}'s answer is too large for a number.`)
			// (`+ 0` turns a negative zero into 0, which shows as "0", not "-0".)
			answers.push(out.im[k] === 0 ? out.re[k] + 0 : complex(out.re[k] + 0, out.im[k] + 0))
		}
		if (answers.length === 1) return answers[0]
		return column ? answers.map((a) => [a]) : [answers]
	}
}

/*
	──────────────────────────────
	        The definitions
	──────────────────────────────
*/

/** INTERPOLATE, FFT and IFFT, for the registry. */
export const sampleFunctions: FunctionDefinition[] = [
	define(
		'Statistical',
		'INTERPOLATE(known_x, known_y, x, [method])',
		'Returns the value at x of the curve through known points: method "linear" (the default), "polynomial" or "spline".',
		interpolate
	),
	define('Engineering', 'FFT(values)', 'Returns the discrete Fourier transform of a row or column of numbers, complex where it is.', discreteFourier(false)),
	define('Engineering', 'IFFT(values)', 'Returns the inverse discrete Fourier transform, so IFFT(FFT(values)) gives the values back.', discreteFourier(true))
]
