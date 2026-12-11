/*
	──────────────────────────────
	     Financial functions
	──────────────────────────────
	Loan and investment maths. PMT, FV, PV, IRR and RATE call formula.js (MIT), whose results
	match Sheets' (checked in `financial.test.ts`); arguments are read with Sheets' rules first.
*/

import * as formulajs from '@formulajs/formulajs'
import { isCellError, type CellError } from '../../model'
import { err, type Scalar, type Value } from '../values'
import { collectNumbers, failed, finite, numberArg, numeric } from './arguments'
import { define, type FunctionDefinition } from './definition'

const errorCodes = new Set<string>(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A'])

/** A formula.js result as a cell value: its errors become ours (`#NUM!` when unrecognised). */
function fromFormulajs(result: unknown, name: string): Scalar {
	if (result instanceof Error) {
		const code = errorCodes.has(result.message) ? (result.message as CellError['error']) : '#NUM!'
		return err(code, `${name} could not find a result for these arguments.`)
	}
	return typeof result === 'number' ? finite(result, name) : err('#NUM!', `${name} could not find a result for these arguments.`)
}

/** NPV: the net present value of cash flows at the end of each period, at a discount rate. */
function npv(args: Value[]): Value {
	const rate = numberArg(args, 0, 0, 'NPV')
	if (failed(rate)) return rate
	const flows = collectNumbers(args.slice(1), 'NPV')
	if (failed(flows)) return flows
	if (rate === -1) return err('#DIV/0!', 'Function NPV parameter 1 cannot be -1.')
	return flows.reduce((total, flow, i) => total + flow / (1 + rate) ** (i + 1), 0)
}

/** IRR: the rate at which a series of cash flows has a net present value of 0. */
function irr(args: Value[]): Value {
	const flows = collectNumbers([args[0]], 'IRR')
	if (failed(flows)) return flows
	const guess = numberArg(args, 1, 0.1, 'IRR')
	if (isCellError(guess)) return guess
	return fromFormulajs(formulajs.IRR(flows, guess), 'IRR')
}

/** The financial functions. */
export const financialFunctions: FunctionDefinition[] = [
	define('Financial', 'PMT(rate, number_of_periods, present_value, [future_value], [end_or_beginning])', 'Returns the periodic payment of a loan or annuity at a constant rate.', numeric('PMT', (rate, periods, present, future = 0, type = 0) =>
		fromFormulajs(formulajs.PMT(rate, periods, present, future, type), 'PMT')
	)),
	define('Financial', 'FV(rate, number_of_periods, payment_amount, [present_value], [end_or_beginning])', 'Returns the future value of an investment with periodic payments at a constant rate.', numeric('FV', (rate, periods, payment, present = 0, type = 0) =>
		fromFormulajs(formulajs.FV(rate, periods, payment, present, type), 'FV')
	)),
	define('Financial', 'PV(rate, number_of_periods, payment_amount, [future_value], [end_or_beginning])', 'Returns the present value of an investment with periodic payments at a constant rate.', numeric('PV', (rate, periods, payment, future = 0, type = 0) =>
		fromFormulajs(formulajs.PV(rate, periods, payment, future, type), 'PV')
	)),
	define('Financial', 'NPV(discount, cashflow1, [cashflow2, …])', 'Returns the net present value of periodic cash flows at a discount rate.', npv),
	define('Financial', 'IRR(cashflow_amounts, [rate_guess])', 'Returns the internal rate of return of periodic cash flows.', irr),
	define('Financial', 'RATE(number_of_periods, payment_per_period, present_value, [future_value], [end_or_beginning], [rate_guess])', 'Returns the interest rate per period of an annuity.', numeric('RATE', (periods, payment, present, future = 0, type = 0, guess = 0.1) =>
		fromFormulajs(formulajs.RATE(periods, payment, present, future, type, guess), 'RATE')
	))
]
