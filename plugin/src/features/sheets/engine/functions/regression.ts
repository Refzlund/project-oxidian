/*
	──────────────────────────────
	      Linear regression
	──────────────────────────────
	CORREL, SLOPE, INTERCEPT and FORECAST over paired data: the y and x arguments are read side by
	side, cell by cell, and a pair counts only when both of its values are numbers (as in Sheets).
*/

import { isCellError, type CellError } from '../../model'
import { dimensions, err, flatten, mapScalars, rangeNumber, toNumber, type Value } from '../values'
import { define, type FunctionDefinition } from './definition'

/** The numeric pairs of two same-sized arguments, with their means and sums of squares and products. */
interface Fit {
	/** How many pairs counted. */
	count: number
	/** Mean of the x values. */
	meanX: number
	/** Mean of the y values. */
	meanY: number
	/** Σ(x − mean x)². */
	xx: number
	/** Σ(y − mean y)². */
	yy: number
	/** Σ(x − mean x)(y − mean y). */
	xy: number
}

/**
 * Reads `data_y` and `data_x` as pairs. Different sizes are `#N/A`; an error in either propagates.
 * @param name - the function, for messages
 */
function fit(dataY: Value, dataX: Value, name: string): Fit | CellError {
	const ys = flatten(dataY)
	const xs = flatten(dataX)
	if (ys.length !== xs.length) {
		const y = dimensions(dataY)
		const x = dimensions(dataX)
		return err('#N/A', `${name} has mismatched range sizes. Expected row count: ${y.rows}. column count: ${y.cols}. Actual row count: ${x.rows}, column count: ${x.cols}.`)
	}
	const pairs: [number, number][] = []
	for (let i = 0; i < ys.length; i++) {
		const y = ys[i]
		const x = xs[i]
		if (isCellError(y)) return y
		if (isCellError(x)) return x
		const yNumber = rangeNumber(y)
		const xNumber = rangeNumber(x)
		if (yNumber !== null && xNumber !== null) pairs.push([xNumber, yNumber])
	}
	const count = pairs.length
	const meanX = pairs.reduce((total, [x]) => total + x, 0) / count
	const meanY = pairs.reduce((total, [, y]) => total + y, 0) / count
	let xx = 0
	let yy = 0
	let xy = 0
	for (const [x, y] of pairs) {
		xx += (x - meanX) ** 2
		yy += (y - meanY) ** 2
		xy += (x - meanX) * (y - meanY)
	}
	return { count, meanX, meanY, xx, yy, xy }
}

/** `#DIV/0!` naming the function. */
const divideByZero = (name: string) => err('#DIV/0!', `Evaluation of function ${name} caused a divide by zero error.`)

/** The slope and intercept of the least-squares line, or `#DIV/0!` when x doesn't vary. */
function line(dataY: Value, dataX: Value, name: string): { slope: number; intercept: number } | CellError {
	const result = fit(dataY, dataX, name)
	if (isCellError(result)) return result
	if (result.count === 0 || result.xx === 0) return divideByZero(name)
	const slope = result.xy / result.xx
	return { slope, intercept: result.meanY - slope * result.meanX }
}

/** FORECAST / FORECAST.LINEAR: the y the least-squares line gives at x (each x of an array). */
function forecast(name: string) {
	return (args: Value[]): Value => {
		const fitted = line(args[1], args[2], name)
		if (isCellError(fitted)) return fitted
		return mapScalars([args[0]], ([scalar]) => {
			const x = toNumber(scalar, name, 1)
			return isCellError(x) ? x : fitted.intercept + fitted.slope * x
		})
	}
}

/** The regression functions. */
export const regressionFunctions: FunctionDefinition[] = [
	define('Statistical', 'CORREL(data_y, data_x)', 'Returns the Pearson correlation coefficient of two data sets.', (args) => {
		const result = fit(args[0], args[1], 'CORREL')
		if (isCellError(result)) return result
		if (result.count < 2 || result.xx === 0 || result.yy === 0) return divideByZero('CORREL')
		return result.xy / Math.sqrt(result.xx * result.yy)
	}),
	define('Statistical', 'SLOPE(data_y, data_x)', 'Returns the slope of the least-squares line through paired data.', (args) => {
		const fitted = line(args[0], args[1], 'SLOPE')
		return isCellError(fitted) ? fitted : fitted.slope
	}),
	define('Statistical', 'INTERCEPT(data_y, data_x)', 'Returns where the least-squares line through paired data crosses the y axis.', (args) => {
		const fitted = line(args[0], args[1], 'INTERCEPT')
		return isCellError(fitted) ? fitted : fitted.intercept
	}),
	define('Statistical', 'FORECAST(x, data_y, data_x)', 'Returns the y the least-squares line through paired data gives at x.', forecast('FORECAST')),
	define('Statistical', 'FORECAST.LINEAR(x, data_y, data_x)', 'Returns the y the least-squares line through paired data gives at x.', forecast('FORECAST.LINEAR'))
]
