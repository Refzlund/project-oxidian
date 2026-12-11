/*
	──────────────────────────────
	    Trigonometry functions
	──────────────────────────────
	Angles in radians, as in Sheets; DEGREES and RADIANS convert.

	→ GOTCHA: Sheets' ATAN2 takes x FIRST (`ATAN2(x, y)`), the reverse of JavaScript's
	  `Math.atan2(y, x)`.
*/

import { err } from '../values'
import { numeric } from './arguments'
import { define, type FunctionDefinition } from './definition'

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
	define('Math', 'RADIANS(angle)', 'Converts an angle from degrees to radians.', numeric('RADIANS', (angle) => (angle * Math.PI) / 180))
]
