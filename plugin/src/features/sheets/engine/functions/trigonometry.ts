/*
	──────────────────────────────
	    Trigonometry functions
	──────────────────────────────
	Angles in radians, as in Sheets; DEGREES and RADIANS convert. Also the reciprocal and
	hyperbolic functions.

	→ GOTCHA: Sheets' ATAN2 takes x FIRST (`ATAN2(x, y)`), the reverse of JavaScript's
	  `Math.atan2(y, x)`.
	→ GOTCHA: Sheets' ACOT of a negative number is negative (`ACOT(-4)` is -0.2449786631, from
	  Sheets' own help page), although that page's prose says results lie between 0 and π, as
	  Excel's do. The examples are what Sheets calculates, so they win.
*/

import { err } from '../values'
import { numeric } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** `#DIV/0!` for a reciprocal function at 0 (`COT(0)`), as Sheets gives. */
const divideByZero = (name: string) => err('#DIV/0!', `Function ${name} caused a divide by zero error.`)

/** ASIN / ACOS: `#NUM!` outside -1…1. */
const inverse = (name: 'ASIN' | 'ACOS', fn: (value: number) => number) =>
	numeric(name, (value) => (value < -1 || value > 1 ? err('#NUM!', `Function ${name} parameter 1 value is ${value}. Valid values are between -1 and 1 inclusive.`) : fn(value)))

/** The trigonometry functions. */
export const trigonometryFunctions: FunctionDefinition[] = [
	define('Math', 'SIN(angle)', 'Returns the sine of an angle in radians.', numeric('SIN', Math.sin)),
	define('Math', 'COS(angle)', 'Returns the cosine of an angle in radians.', numeric('COS', Math.cos)),
	define('Math', 'TAN(angle)', 'Returns the tangent of an angle in radians.', numeric('TAN', Math.tan)),
	define('Math', 'ASIN(value)', 'Returns the angle in radians whose sine is a value from -1 to 1.', inverse('ASIN', Math.asin)),
	define('Math', 'ACOS(value)', 'Returns the angle in radians whose cosine is a value from -1 to 1.', inverse('ACOS', Math.acos)),
	define('Math', 'ATAN(value)', 'Returns the angle in radians whose tangent is a value.', numeric('ATAN', Math.atan)),
	define('Math', 'ATAN2(x, y)', 'Returns the angle in radians between the x axis and the line from the origin to the point (x, y).', numeric('ATAN2', (x, y) =>
		x === 0 && y === 0 ? err('#DIV/0!', 'Function ATAN2 caused a divide by zero error.') : Math.atan2(y, x)
	)),
	define('Math', 'DEGREES(angle)', 'Converts an angle from radians to degrees.', numeric('DEGREES', (angle) => (angle * 180) / Math.PI)),
	define('Math', 'RADIANS(angle)', 'Converts an angle from degrees to radians.', numeric('RADIANS', (angle) => (angle * Math.PI) / 180)),
	define('Math', 'SEC(angle)', 'Returns the secant of an angle in radians.', numeric('SEC', (angle) => 1 / Math.cos(angle))),
	define('Math', 'CSC(angle)', 'Returns the cosecant of an angle in radians.', numeric('CSC', (angle) => (angle === 0 ? divideByZero('CSC') : 1 / Math.sin(angle)))),
	define('Math', 'COT(angle)', 'Returns the cotangent of an angle in radians.', numeric('COT', (angle) => (angle === 0 ? divideByZero('COT') : 1 / Math.tan(angle)))),
	define('Math', 'ACOT(value)', 'Returns the angle in radians whose cotangent is a value.', numeric('ACOT', (value) => (value === 0 ? Math.PI / 2 : Math.atan(1 / value)))),
	define('Math', 'SINH(value)', 'Returns the hyperbolic sine of a number.', numeric('SINH', Math.sinh)),
	define('Math', 'COSH(value)', 'Returns the hyperbolic cosine of a number.', numeric('COSH', Math.cosh)),
	define('Math', 'TANH(value)', 'Returns the hyperbolic tangent of a number.', numeric('TANH', Math.tanh)),
	define('Math', 'SECH(value)', 'Returns the hyperbolic secant of a number.', numeric('SECH', (value) => 1 / Math.cosh(value))),
	define('Math', 'CSCH(value)', 'Returns the hyperbolic cosecant of a number.', numeric('CSCH', (value) => (value === 0 ? divideByZero('CSCH') : 1 / Math.sinh(value)))),
	define('Math', 'COTH(value)', 'Returns the hyperbolic cotangent of a number.', numeric('COTH', (value) => (value === 0 ? divideByZero('COTH') : 1 / Math.tanh(value)))),
	define('Math', 'ASINH(value)', 'Returns the inverse hyperbolic sine of a number.', numeric('ASINH', Math.asinh)),
	define('Math', 'ACOSH(value)', 'Returns the inverse hyperbolic cosine of a number of at least 1.', numeric('ACOSH', (value) =>
		value < 1 ? err('#NUM!', `Function ACOSH parameter 1 value is ${value}. It should be greater than or equal to 1.`) : Math.acosh(value)
	)),
	define('Math', 'ATANH(value)', 'Returns the inverse hyperbolic tangent of a number between -1 and 1 exclusive.', numeric('ATANH', (value) =>
		value <= -1 || value >= 1 ? err('#NUM!', `Function ATANH parameter 1 value is ${value}. Valid values are between -1 and 1 exclusive.`) : Math.atanh(value)
	)),
	define('Math', 'ACOTH(value)', 'Returns the inverse hyperbolic cotangent of a number outside -1 to 1.', numeric('ACOTH', (value) =>
		value >= -1 && value <= 1 ? err('#NUM!', `Function ACOTH parameter 1 value is ${value}. Valid values are less than -1 or greater than 1.`) : Math.atanh(1 / value)
	))
]
