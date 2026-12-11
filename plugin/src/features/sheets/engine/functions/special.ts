/*
	──────────────────────────────
	      Special functions
	──────────────────────────────
	The error function, gamma, beta, zeta and Bessel functions. ERF, ERFC, GAMMA and GAMMALN are
	Google Sheets'; the rest are not in Sheets:
	- BESSELJ, BESSELY, BESSELI and BESSELK are Excel's, with Excel's arguments and answers
	  (formula.js, whose results match Excel's published examples to 9 digits).
	- BETA and ZETA are Oxidian's own (the beta and Riemann zeta functions).

	→ NOTE: ERF, ERFC and GAMMA don't use formula.js; see `special-math.ts` for why. Its ERF also
	  ignores the upper bound: `ERF(-2.3, -0.7)` gives -0.9988568 where Sheets gives 0.3210556296.
*/

import * as formulajs from '@formulajs/formulajs'
import { err } from '../values'
import { numeric } from './arguments'
import { define, type FunctionDefinition } from './definition'
import { fromFormulajs } from './formulajs'
import { betaFunction, erf, erfc, gamma, zeta } from './special-math'

/** ERF / ERF.PRECISE: the integral of the error function from 0 to a bound, or between two bounds. */
const errorIntegral = (name: string) => numeric(name, (lower, upper?: number) => (upper === undefined ? erf(lower) : erf(upper) - erf(lower)))

/** GAMMALN / GAMMALN.PRECISE: ln Γ of a positive number. */
const logGamma = (name: string) =>
	numeric(name, (value) =>
		value <= 0 ? err('#NUM!', `Function ${name} parameter 1 value is ${value}. It should be greater than 0.`) : fromFormulajs(formulajs.GAMMALN(value), name)
	)

/**
 * A Bessel function of an order truncated to a whole number, from formula.js.
 * @param positiveOnly - x must be greater than 0 (BESSELY, BESSELK)
 */
function bessel(name: 'BESSELJ' | 'BESSELY' | 'BESSELI' | 'BESSELK', positiveOnly: boolean) {
	return numeric(name, (x, n) => {
		const order = Math.trunc(n)
		if (order < 0) return err('#NUM!', `Function ${name} parameter 2 value is ${order}. It should be greater than or equal to 0.`)
		if (positiveOnly && x <= 0) return err('#NUM!', `Function ${name} parameter 1 value is ${x}. It should be greater than 0.`)
		return fromFormulajs(formulajs[name](x, order), name)
	})
}

/** The special functions. */
export const specialFunctions: FunctionDefinition[] = [
	define('Engineering', 'ERF(lower_bound, [upper_bound])', 'Returns the integral of the Gauss error function from 0 to a bound, or between two bounds.', errorIntegral('ERF')),
	define('Engineering', 'ERF.PRECISE(lower_bound, [upper_bound])', 'Returns the integral of the Gauss error function from 0 to a bound, or between two bounds.', errorIntegral('ERF.PRECISE')),
	define('Math', 'ERFC(z)', 'Returns the complementary Gauss error function of a value, 1 − ERF(z).', numeric('ERFC', erfc)),
	define('Math', 'ERFC.PRECISE(z)', 'Returns the complementary Gauss error function of a value, 1 − ERF(z).', numeric('ERFC.PRECISE', erfc)),
	define('Statistical', 'GAMMA(number)', 'Returns the Gamma function of a number; 0 and negative integers are #NUM!.', numeric('GAMMA', (value) =>
		Number.isInteger(value) && value <= 0 ? err('#NUM!', `Function GAMMA parameter 1 value is ${value}. It should not be 0 or a negative integer.`) : gamma(value)
	)),
	define('Math', 'GAMMALN(value)', 'Returns the natural logarithm of the Gamma function of a positive number.', logGamma('GAMMALN')),
	define('Math', 'GAMMALN.PRECISE(value)', 'Returns the natural logarithm of the Gamma function of a positive number.', logGamma('GAMMALN.PRECISE')),
	define('Math', 'BETA(a, b)', 'Returns the beta function B(a, b) = Γ(a)Γ(b)/Γ(a+b) (an Oxidian function; Sheets has none).', numeric('BETA', betaFunction)),
	define('Math', 'ZETA(s)', 'Returns the Riemann zeta function of a real number (an Oxidian function; Sheets has none).', numeric('ZETA', (s) =>
		s === 1 ? err('#NUM!', 'Function ZETA has a pole at 1.') : zeta(s)
	)),
	define('Engineering', 'BESSELJ(x, n)', "Returns the Bessel function Jn(x), as Excel's BESSELJ.", bessel('BESSELJ', false)),
	define('Engineering', 'BESSELY(x, n)', "Returns the Bessel function Yn(x) of a positive x, as Excel's BESSELY.", bessel('BESSELY', true)),
	define('Engineering', 'BESSELI(x, n)', "Returns the modified Bessel function In(x), as Excel's BESSELI.", bessel('BESSELI', false)),
	define('Engineering', 'BESSELK(x, n)', "Returns the modified Bessel function Kn(x) of a positive x, as Excel's BESSELK.", bessel('BESSELK', true))
]
