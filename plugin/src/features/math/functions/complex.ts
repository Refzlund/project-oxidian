/*
	──────────────────────────────
	   Complex numbers: the IM functions
	──────────────────────────────
	Google Sheets' complex-number functions, one function per concept with Sheets' names and meanings
	(Math Q7): COMPLEX, IMSUM, IMSQRT, IMABS… They take what Sheets takes (text such as `"3+4i"`, `"1-j"`,
	a number) and also Oxidian's complex values, so `IMSQRT(-4)` in a note is `2i` and `IMABS(3 + 4i)` is 5.

	→ KEY: a complex answer is Sheets' text in a `=` formula (`=IMSUM("3+4i", "1-i")` is the text `4+3i`,
	  so ISTEXT and `&` behave exactly as in Sheets; decision 2), and a complex value in note maths (`4 + 3i`),
	  where it calculates on. One meaning, two forms: `sheetsForm` is the formula's (`definition.ts`).
	→ KEY: Sheets' own real functions keep Sheets' answers: `SQRT(-4)` and `ABS(3 + 4i)` stay errors.
	→ NOTE: these are Oxidian's own implementations, not formula.js's: formula.js gets IMSQRT(-4) wrong
	  (the negative root), returns IMAGINARY("4i") as text, can't read `1E+21`, and lacks IMTANH, IMCOTH
	  and IMLOG (`formulajs-complex.test.ts` lists each defect).
	→ NOTE: where Sheets' answer is float noise around an exact one (IMSQRT(-4), IMPOWER("i", 2)), these
	  give the exact one: `2i` and `-1`, not `1.2E-16+2i`.
	→ NOTE: the error codes are Excel's, whose IM functions Sheets copies: text that isn't a complex number
	  and an answer that doesn't exist (IMLN(0), IMDIV by 0) are `#NUM!`; TRUE or FALSE is `#VALUE!`.
*/

import { isCellError, type CellError } from '../../sheets/model'
import { finite } from '../../sheets/engine/functions/arguments'
import { define, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { err, isMatrix, isRange, mapScalars, numberToText, toNumber, type Scalar, type Value } from '../../sheets/engine/values'
import { richToNumber } from '../coerce'
import {
	complexAbs,
	complexExp,
	complexLn,
	complexOperate,
	complexSqrt,
	complexTrigonometry,
	finiteAnswer,
	readSheetsComplex,
	sheetsComplexText,
	type ComplexTrigonometry,
	type ImaginaryUnit
} from '../kinds/complex'
import { complex, isRich, type Complex } from '../value'

/** A complex argument: its value, and the unit its text used (null for a number, a blank or a complex value). */
interface ComplexArgument {
	value: Complex
	unit: ImaginaryUnit | null
}

/**
 * A value as an IM function reads it: Sheets' complex text, a number (a blank is 0), or Oxidian's complex
 * value; TRUE and FALSE are `#VALUE!`, other text `#NUM!`.
 * @param fn - the function name, for the message
 * @param position - the 1-based parameter position, for the message
 */
export function complexArgument(value: Scalar, fn: string, position: number): ComplexArgument | CellError {
	if (value === null || value === '') return { value: complex(0, 0), unit: null }
	if (typeof value === 'number') return { value: complex(value, 0), unit: null }
	if (typeof value === 'boolean') return err('#VALUE!', `Function ${fn} parameter ${position} expects a complex number, but ${value ? 'TRUE' : 'FALSE'} is a boolean.`)
	if (typeof value === 'string') {
		return readSheetsComplex(value) ?? err('#NUM!', `Function ${fn} parameter ${position} value '${value}' is not a complex number. Write it as Sheets does, without spaces: 3+4i, 1-i, 2i.`)
	}
	if (isCellError(value)) return value
	if (isRich(value) && value.kind === 'complex') return { value, unit: null }
	const number = isRich(value) ? richToNumber(value, fn, position) : value
	return isCellError(number) ? number : { value: complex(number, 0), unit: null }
}

/**
 * The unit the answer is written with: `j` when the text arguments used `j`, else `i`; `#VALUE!` when they
 * mix the two, as Sheets refuses `IMSUM("1+i", "1+j")`.
 */
function answerUnit(args: readonly ComplexArgument[], fn: string): ImaginaryUnit | CellError {
	const units = new Set(args.map((arg) => arg.unit).filter((unit) => unit !== null))
	if (units.size > 1) return err('#VALUE!', `Function ${fn} can't mix the imaginary units i and j.`)
	return units.has('j') ? 'j' : 'i'
}

/**
 * A complex answer in a dialect's form: Sheets' text in a `=` formula, the value in note maths. An answer past a
 * float's range is `#NUM!` naming the function, never text such as `#NUM!+i`.
 */
function inForm(answer: Complex | CellError, unit: ImaginaryUnit | CellError, sheets: boolean, fn: string): Scalar {
	if (isCellError(answer)) return answer
	if (isCellError(unit)) return unit
	const checked = finiteAnswer(answer, fn)
	if (isCellError(checked)) return checked
	return sheets ? sheetsComplexText(checked, unit, numberToText) : checked
}

/** The upper-case name in a signature (`IMSQRT(complex_number)` → `IMSQRT`). */
const nameOf = (signature: string) => signature.slice(0, signature.indexOf('('))

/**
 * A function of complex arguments answering a complex number, per cell (arrays cell by cell, as Sheets'
 * ARRAYFORMULA): Sheets' text in a `=` formula, a complex value in note maths.
 * @param compute - the answer from the arguments read as complex numbers (`complexArgument`)
 */
function complexValued(signature: string, description: string, compute: (args: Complex[]) => Complex | CellError): FunctionDefinition {
	const name = nameOf(signature)
	const run =
		(sheets: boolean) =>
		(args: Value[]): Value =>
			mapScalars(args, (scalars) => {
				const read: ComplexArgument[] = []
				for (let i = 0; i < scalars.length; i++) {
					const arg = complexArgument(scalars[i], name, i + 1)
					if (isCellError(arg)) return arg
					read.push(arg)
				}
				return inForm(compute(read.map((arg) => arg.value)), answerUnit(read, name), sheets, name)
			})
	return define('Engineering', signature, description, run(false), { sheetsForm: run(true) })
}

/** A function of one complex argument answering a real number (IMABS, IMREAL…), the same in both dialects. */
function realValued(signature: string, description: string, compute: (value: Complex) => number | CellError): FunctionDefinition {
	const name = nameOf(signature)
	return define('Engineering', signature, description, (args) =>
		mapScalars(args, ([value]) => {
			const arg = complexArgument(value, name, 1)
			return isCellError(arg) ? arg : finite(compute(arg.value), name)
		})
	)
}

/**
 * IMSUM and IMPRODUCT: every argument, ranges included (a blank cell in a range is skipped), combined by
 * `step` from `start`.
 */
function complexAggregate(signature: string, description: string, start: Complex, step: (total: Complex, next: Complex) => Complex | CellError): FunctionDefinition {
	const name = nameOf(signature)
	const run =
		(sheets: boolean) =>
		(args: Value[]): Value => {
			const read: ComplexArgument[] = []
			for (let i = 0; i < args.length; i++) {
				const arg = args[i]
				const values = isRange(arg) ? arg.values.flat() : isMatrix(arg) ? arg.flat() : [arg]
				for (const value of values) {
					if (value === null && (isRange(arg) || isMatrix(arg))) continue
					const one = complexArgument(value, name, i + 1)
					if (isCellError(one)) return one
					read.push(one)
				}
			}
			let total: Complex | CellError = start
			for (const arg of read) {
				total = step(total, arg.value)
				if (isCellError(total)) return total
			}
			return inForm(total, answerUnit(read, name), sheets, name)
		}
	return define('Engineering', signature, description, run(false), { sheetsForm: run(true) })
}

/** One of Sheets' trigonometric or hyperbolic IM functions. */
function trigonometric(fn: ComplexTrigonometry, what: string): FunctionDefinition {
	return complexValued(`${fn}(number)`, `Returns the ${what} of a complex number.`, ([value]) => complexTrigonometry(fn, value))
}

/** A complex operator's answer with Excel's error for an answer that doesn't exist (`#NUM!`, not `#DIV/0!`). */
function asNumError(answer: Complex | CellError, fn: string): Complex | CellError {
	return isCellError(answer) && answer.error === '#DIV/0!' ? err('#NUM!', `Function ${fn} has no answer for a zero divisor.`) : answer
}

/** A real argument of an IM function (IMPOWER's exponent, IMLOG's base), coerced as Sheets does. */
function realArgument(value: Complex, fn: string, position: number): number | CellError {
	return value.im === 0 ? value.re : err('#VALUE!', `Function ${fn} parameter ${position} expects a real number.`)
}

/**
 * COMPLEX(real, imaginary, [unit]): Sheets' text in a `=` formula (`3+4i`, `3+4j`), a complex value in note maths.
 */
function complexFunction(sheets: boolean) {
	return (args: Value[]): Value =>
		mapScalars(args, ([real, imaginary, written]) => {
			// Left out or left blank (`COMPLEX(3, 4, )`), the unit is `i`.
			const unit = written ?? 'i'
			const re = toNumber(real, 'COMPLEX', 1)
			if (isCellError(re)) return re
			const im = toNumber(imaginary, 'COMPLEX', 2)
			if (isCellError(im)) return im
			if (isCellError(unit)) return unit
			if (unit !== 'i' && unit !== 'j') return err('#VALUE!', `Function COMPLEX parameter 3 value is '${String(unit)}'. It should be "i" or "j".`)
			return inForm(complex(re, im), unit, sheets, 'COMPLEX')
		})
}

/** The IM functions, under Sheets' names. */
export const complexFunctions: FunctionDefinition[] = [
	define('Engineering', 'COMPLEX(real_part, imaginary_part, [suffix])', 'Creates a complex number from its real and imaginary parts.', complexFunction(false), {
		sheetsForm: complexFunction(true)
	}),
	realValued('IMREAL(complex_number)', 'Returns the real part of a complex number.', (value) => value.re),
	realValued('IMAGINARY(complex_number)', 'Returns the imaginary part of a complex number.', (value) => value.im),
	// → GOTCHA: keep `complexAbs` wrapped in a lambda, never passed bare. The registry imports every function
	//   module, so when a run imports kinds/complex.ts first it is still loading here, and a bare reference
	//   throws "before initialization" (`registry-load-order.test.ts` covers it).
	realValued('IMABS(number)', 'Returns the absolute value (modulus) of a complex number.', (value) => complexAbs(value)),
	realValued('IMARGUMENT(number)', 'Returns the angle of a complex number in radians, between -π and π.', (value) =>
		value.re === 0 && value.im === 0 ? err('#DIV/0!', 'Function IMARGUMENT parameter 1 cannot be zero: zero has no angle.') : Math.atan2(value.im, value.re)
	),
	complexValued('IMCONJUGATE(number)', 'Returns the complex conjugate of a number.', ([value]) => complex(value.re, value.im === 0 ? 0 : -value.im)),
	complexAggregate('IMSUM(value1, [value2, …])', 'Returns the sum of a series of complex numbers.', complex(0, 0), (total, next) => complexOperate('+', total, next)),
	complexAggregate('IMPRODUCT(factor1, [factor2, …])', 'Returns the product of a series of complex numbers.', complex(1, 0), (total, next) => complexOperate('*', total, next)),
	complexValued('IMSUB(first_number, second_number)', 'Returns the difference between two complex numbers.', ([a, b]) => complexOperate('-', a, b)),
	complexValued('IMDIV(dividend, divisor)', 'Returns one complex number divided by another.', ([a, b]) => asNumError(complexOperate('/', a, b), 'IMDIV')),
	complexValued('IMPOWER(complex_base, exponent)', 'Returns a complex number raised to a power.', ([base, power]) => {
		const exponent = realArgument(power, 'IMPOWER', 2)
		return isCellError(exponent) ? exponent : asNumError(complexOperate('^', base, complex(exponent, 0)), 'IMPOWER')
	}),
	complexValued('IMSQRT(complex_number)', 'Returns the square root of a complex number, the one with a non-negative real part.', ([value]) => complexSqrt(value)),
	complexValued('IMEXP(exponent)', 'Returns Euler’s number e raised to a complex power.', ([value]) => complexExp(value)),
	complexValued('IMLN(complex_value)', 'Returns the natural logarithm of a complex number.', ([value]) => complexLn(value)),
	complexValued('IMLOG10(value)', 'Returns the base-10 logarithm of a complex number.', ([value]) => scaledLog(value, Math.LN10, 'IMLOG10')),
	complexValued('IMLOG2(value)', 'Returns the base-2 logarithm of a complex number.', ([value]) => scaledLog(value, Math.LN2, 'IMLOG2')),
	complexValued('IMLOG(value, base)', 'Returns the logarithm of a complex number in a base.', ([value, base]) => {
		const real = realArgument(base, 'IMLOG', 2)
		if (isCellError(real)) return real
		if (real <= 0 || real === 1) return err('#NUM!', `Function IMLOG parameter 2 value is ${real}. It should be positive and not 1.`)
		return scaledLog(value, Math.log(real), 'IMLOG')
	}),
	trigonometric('IMSIN', 'sine'),
	trigonometric('IMCOS', 'cosine'),
	trigonometric('IMTAN', 'tangent'),
	trigonometric('IMSEC', 'secant'),
	trigonometric('IMCSC', 'cosecant'),
	trigonometric('IMCOT', 'cotangent'),
	trigonometric('IMSINH', 'hyperbolic sine'),
	trigonometric('IMCOSH', 'hyperbolic cosine'),
	trigonometric('IMTANH', 'hyperbolic tangent'),
	trigonometric('IMSECH', 'hyperbolic secant'),
	trigonometric('IMCSCH', 'hyperbolic cosecant'),
	trigonometric('IMCOTH', 'hyperbolic cotangent')
]

/** The natural logarithm divided by `lnBase`: a logarithm in another base. */
function scaledLog(value: Complex, lnBase: number, fn: string): Complex | CellError {
	const ln = complexLn(value, fn)
	return isCellError(ln) ? ln : complex(ln.re / lnBase, ln.im / lnBase)
}
