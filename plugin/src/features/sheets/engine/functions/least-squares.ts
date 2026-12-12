/*
	──────────────────────────────
	   Least-squares regression
	──────────────────────────────
	Google Sheets' LINEST and TREND (y = m₁x₁ + … + mₖxₖ + b) and LOGEST and GROWTH
	(y = b·m₁^x₁·…·mₖ^xₖ, fitted as a line through ln y), with one or more x variables. A
	polynomial fit is LINEST with x raised to powers: `LINEST(B1:B9, A1:A9^{1,2})`.

	How x is read, as in Sheets: when y is a column, each column of x is a variable (one row per
	observation); when y is a row, each row of x is; when y is a block, x has its shape and is one
	variable. Without x, x is 1, 2, 3…

	→ Solved by Householder QR rather than the normal equations, which square the condition number
	  and lose digits on polynomial fits.
	→ GOTCHA: x columns that are linear combinations of each other are `#NUM!` here. Excel instead
	  drops the redundant columns and reports 0 for them; that is not done.
*/

import { isCellError, type CellError } from '../../model'
import { err, rangeNumber, simplify, toBoolean, toMatrix, toScalar, toText, type Matrix, type Scalar, type Value } from '../values'
import { failed } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** Paired data read for a fit. */
interface Data {
	/** The y of each observation (ln y for LOGEST and GROWTH). */
	ys: number[]
	/** The x variables of each observation: `xs[observation][variable]`. */
	xs: number[][]
	/** How the variables lie in x, which decides how new x is read in TREND and GROWTH. */
	layout: 'columns' | 'rows' | 'cells'
}

/** A fitted model and its statistics. */
interface Fit {
	/** m₁…mₖ in the order of the x variables. */
	slopes: number[]
	/** b (0 when it was forced). */
	intercept: number
	/** Standard errors of m₁…mₖ, then of b (NaN when b was forced). */
	errors: number[]
	/** Coefficient of determination. */
	r2: number
	/** Standard error of the y estimate. */
	standardError: number
	/** The F statistic. */
	f: number
	/** Residual degrees of freedom. */
	degrees: number
	/** Regression sum of squares. */
	ssRegression: number
	/** Residual sum of squares. */
	ssResidual: number
}

/** A range or array of numbers for a fit: errors propagate, anything else that isn't a number is `#VALUE!`. */
function numbersOf(value: Value, name: string, position: number): number[][] | CellError {
	const rows: number[][] = []
	for (const row of toMatrix(value)) {
		const numbers: number[] = []
		for (const cell of row) {
			if (isCellError(cell)) return cell
			// A rich value counts by the number it stands for (an exact fraction's float), as in the aggregates.
			const number = cell === null ? null : rangeNumber(cell)
			if (number === null) return err('#VALUE!', `Function ${name} parameter ${position} expects number values. But '${cell === null ? '' : toText(cell)}' is not a number.`)
			numbers.push(number)
		}
		rows.push(numbers)
	}
	return rows
}

/** Whether an optional argument was left out (missing, or empty as in `TREND(B1:B9,,A10)`). */
const omitted = (args: readonly Value[], index: number) => index >= args.length || args[index] === null

/** An optional TRUE/FALSE argument, TRUE when omitted. */
function flag(args: readonly Value[], index: number, name: string): boolean | CellError {
	return omitted(args, index) ? true : toBoolean(toScalar(args[index]), name, index + 1)
}

/** `#REF!` for x and y that don't line up. */
const mismatched = (name: string) => err('#REF!', `${name} has mismatched range sizes for known_data_y and known_data_x.`)

/**
 * Reads y and x as observations.
 * @param logarithm - fit ln y (LOGEST, GROWTH): y must be positive
 */
function readData(args: readonly Value[], name: string, logarithm: boolean): Data | CellError {
	const yMatrix = numbersOf(args[0], name, 1)
	if (isCellError(yMatrix)) return yMatrix
	let ys = yMatrix.flat()
	if (logarithm) {
		if (ys.some((y) => y <= 0)) return err('#NUM!', `Function ${name} parameter 1 values should be positive.`)
		ys = ys.map(Math.log)
	}

	if (omitted(args, 1)) return { ys, xs: ys.map((_, i) => [i + 1]), layout: 'cells' }
	const xMatrix = numbersOf(args[1], name, 2)
	if (isCellError(xMatrix)) return xMatrix
	const yRows = yMatrix.length
	const yCols = yMatrix[0].length
	const xRows = xMatrix.length
	const xCols = xMatrix[0].length
	if (xRows === yRows && xCols === yCols) return { ys, xs: xMatrix.flat().map((x) => [x]), layout: yCols === 1 ? 'columns' : yRows === 1 ? 'rows' : 'cells' }
	if (yCols === 1 && xRows === yRows) return { ys, xs: xMatrix, layout: 'columns' }
	if (yRows === 1 && xCols === yCols) return { ys, xs: xMatrix[0].map((_, col) => xMatrix.map((row) => row[col])), layout: 'rows' }
	return mismatched(name)
}

/**
 * Least squares by Householder QR: the coefficients and the diagonal of (XᵀX)⁻¹, or null when
 * the columns of X are (numerically) dependent.
 * @param design - one row per observation, one column per coefficient
 */
function solve(design: number[][], ys: number[]): { coefficients: number[]; inverseDiagonal: number[] } | null {
	const rows = design.length
	const cols = design[0].length
	const a = design.map((row) => [...row])
	const b = [...ys]
	// Each column is judged against its own size, so GDP in the trillions beside rates of 0.01
	// isn't called dependent (a cut-off from the largest value in all of x did that).
	const columnNorms = a[0].map((_, col) => Math.sqrt(a.reduce((total, row) => total + row[col] ** 2, 0)))

	for (let col = 0; col < cols; col++) {
		let norm = 0
		for (let row = col; row < rows; row++) norm += a[row][col] ** 2
		norm = Math.sqrt(norm)
		if (norm <= columnNorms[col] * 1e-12) return null
		const alpha = a[col][col] > 0 ? -norm : norm
		const v = a.slice(col).map((row) => row[col])
		v[0] -= alpha
		const vv = v.reduce((total, x) => total + x * x, 0)
		for (let k = col; k < cols; k++) {
			const dot = v.reduce((total, x, i) => total + x * a[col + i][k], 0)
			for (let i = 0; i < v.length; i++) a[col + i][k] -= (2 * dot * v[i]) / vv
		}
		const dot = v.reduce((total, x, i) => total + x * b[col + i], 0)
		for (let i = 0; i < v.length; i++) b[col + i] -= (2 * dot * v[i]) / vv
	}

	const coefficients = new Array<number>(cols).fill(0)
	for (let i = cols - 1; i >= 0; i--) {
		let total = b[i]
		for (let k = i + 1; k < cols; k++) total -= a[i][k] * coefficients[k]
		coefficients[i] = total / a[i][i]
	}

	// (XᵀX)⁻¹ = R⁻¹R⁻ᵀ, so its diagonal is the squared row norms of R⁻¹.
	const inverseR: number[][] = Array.from({ length: cols }, () => new Array<number>(cols).fill(0))
	for (let col = 0; col < cols; col++) {
		inverseR[col][col] = 1 / a[col][col]
		for (let i = col - 1; i >= 0; i--) {
			let total = 0
			for (let k = i + 1; k <= col; k++) total += a[i][k] * inverseR[k][col]
			inverseR[i][col] = -total / a[i][i]
		}
	}
	const inverseDiagonal = inverseR.map((row) => row.reduce((total, x) => total + x * x, 0))
	return { coefficients, inverseDiagonal }
}

/** Fits y on x, with an intercept unless `withIntercept` is false. */
function fit(data: Data, withIntercept: boolean, name: string): Fit | CellError {
	const variables = data.xs[0].length
	const parameters = variables + (withIntercept ? 1 : 0)
	const count = data.ys.length
	if (count < parameters) return err('#NUM!', `${name} needs at least ${parameters} data points for ${variables} variables.`)

	const design = data.xs.map((row) => (withIntercept ? [...row, 1] : row))
	const solved = solve(design, data.ys)
	if (!solved) return err('#NUM!', `${name} cannot fit: the x values are linearly dependent.`)
	const { coefficients, inverseDiagonal } = solved

	const fitted = design.map((row) => row.reduce((total, x, i) => total + x * coefficients[i], 0))
	const meanY = withIntercept ? data.ys.reduce((total, y) => total + y, 0) / count : 0
	const ssResidual = data.ys.reduce((total, y, i) => total + (y - fitted[i]) ** 2, 0)
	const ssRegression = fitted.reduce((total, y) => total + (y - meanY) ** 2, 0)
	const degrees = count - parameters
	// No residual degrees of freedom: the error statistics are undefined (#NUM!), not 0 or ∞.
	const variance = degrees === 0 ? Number.NaN : ssResidual / degrees
	const errors = inverseDiagonal.map((d) => Math.sqrt(variance * d))
	return {
		slopes: coefficients.slice(0, variables),
		intercept: withIntercept ? coefficients[variables] : 0,
		errors: withIntercept ? errors : [...errors, Number.NaN],
		r2: ssRegression / (ssRegression + ssResidual),
		standardError: Math.sqrt(variance),
		f: ssRegression / variables / variance,
		degrees,
		ssRegression,
		ssResidual
	}
}

/** A statistic as a cell: `#NUM!` when it isn't finite (no residual degrees of freedom). */
const statistic = (value: number): Scalar => (Number.isFinite(value) ? value : err('#NUM!', 'The statistic is undefined for this data.'))

/**
 * LINEST / LOGEST: one row of m (last variable first) and b, and with `verbose` four more rows:
 * standard errors; r² and the y standard error; F and degrees of freedom; the sums of squares.
 * @param logarithm - LOGEST: m and b are e to the fitted line's coefficients
 */
function estimate(name: string, logarithm: boolean) {
	return (args: Value[]): Value => {
		const data = readData(args, name, logarithm)
		if (isCellError(data)) return data
		const withIntercept = flag(args, 2, name)
		if (failed(withIntercept)) return withIntercept
		const verbose = omitted(args, 3) ? false : toBoolean(toScalar(args[3]), name, 4)
		if (failed(verbose)) return verbose
		const model = fit(data, withIntercept, name)
		if (isCellError(model)) return model

		const shown = (x: number) => (logarithm ? Math.exp(x) : x)
		const firstRow: Scalar[] = [...model.slopes.map(shown).reverse(), withIntercept ? shown(model.intercept) : shown(0)]
		if (!verbose) return [firstRow]

		const width = firstRow.length
		const padded = (cells: Scalar[]) => [...cells, ...new Array<Scalar>(width - cells.length).fill(err('#N/A'))]
		const slopeErrors = model.errors.slice(0, -1).reverse().map(statistic)
		const interceptError = withIntercept ? statistic(model.errors[model.errors.length - 1]) : err('#N/A')
		const rows: Matrix = [
			firstRow,
			[...slopeErrors, interceptError],
			padded([statistic(model.r2), statistic(model.standardError)]),
			padded([statistic(model.f), model.degrees]),
			padded([model.ssRegression, model.ssResidual])
		]
		return rows
	}
}

/**
 * TREND / GROWTH: the fitted y at new x (or at the known x).
 * @param logarithm - GROWTH: fit ln y and return e to the fitted value
 */
function predict(name: string, logarithm: boolean) {
	return (args: Value[]): Value => {
		const data = readData(args, name, logarithm)
		if (isCellError(data)) return data
		const withIntercept = flag(args, 3, name)
		if (failed(withIntercept)) return withIntercept
		const model = fit(data, withIntercept, name)
		if (isCellError(model)) return model

		const variables = model.slopes.length
		const at = (xs: number[]) => {
			const y = xs.reduce((total, x, i) => total + x * model.slopes[i], model.intercept)
			return logarithm ? Math.exp(y) : y
		}

		if (omitted(args, 2)) {
			const fitted = data.xs.map(at)
			const shape = toMatrix(args[0])
			let i = 0
			return simplify(shape.map((row) => row.map(() => fitted[i++])))
		}
		const newX = numbersOf(args[2], name, 3)
		if (isCellError(newX)) return newX
		if (variables === 1) return simplify(newX.map((row) => row.map((x) => at([x]))))
		if (data.layout === 'columns') {
			if (newX[0].length !== variables) return mismatched(name)
			return simplify(newX.map((row) => [at(row)]))
		}
		if (newX.length !== variables) return mismatched(name)
		return [newX[0].map((_, col) => at(newX.map((row) => row[col])))]
	}
}

/** The regression functions that fit lines and exponential curves. */
export const leastSquaresFunctions: FunctionDefinition[] = [
	define('Array', 'LINEST(known_data_y, [known_data_x], [calculate_b], [verbose])', 'Returns the least-squares line (or plane) through data: slopes, intercept and optional statistics.', estimate('LINEST', false)),
	define('Array', 'LOGEST(known_data_y, [known_data_x], [b], [verbose])', 'Returns the best-fit exponential curve y = b·m^x through data: m values, b and optional statistics.', estimate('LOGEST', true)),
	define('Array', 'TREND(known_data_y, [known_data_x], [new_data_x], [b])', 'Returns the values the least-squares line through data gives at new x values.', predict('TREND', false)),
	define('Array', 'GROWTH(known_data_y, [known_data_x], [new_data_x], [b])', 'Returns the values the best-fit exponential curve through data gives at new x values.', predict('GROWTH', true))
]
