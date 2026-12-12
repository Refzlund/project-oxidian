import { define, type FunctionDefinition } from '../sheets/engine/functions/definition'
import { functionDefinitions } from '../sheets/engine/functions/registry'
import { err, toScalar, toText, type Matrix, type Scalar, type Value } from '../sheets/engine/values'
import { busyError, isCellError } from '../sheets/model'
import { noteJobAnswer } from './job-record'
import { mathJobs } from './jobs'
import { isRich } from './value'

/*
	──────────────────────────────
	   Formula functions that run as jobs
	──────────────────────────────
	Where a formula function (in a cell, a note's maths or a drawing) hands its work to a maths job
	and takes the answer from the job cache (`jobs.ts`): the answer when it is known, else `#BUSY!`
	with the job, which every view shows as "working…" until the answer arrives.

	→ NOTE: no public function runs a job yet; the symbolic functions of later tasks will, through
	  `jobValue`. `MATHJS.EVALUATE` exists for development builds and the tests (`installFunction`).
*/

/**
 * @description A job's answer as a formula value: from the installed job cache, or `#BUSY!` while it is
 * worked out. Side effects: a job not asked for before is posted to the maths engine.
 * @param fn - the job's registered name (`engines/jobs/`), such as `mathjs.evaluate`
 * @param args - its arguments as plain data or rich values
 * @returns the answer (a value or a matrix of them), `#VALUE!` with the job's error, `#BUSY!` with the
 *   job while pending, or `#N/A` when no maths engine is running
 */
export function jobValue(fn: string, args: unknown[]): Value {
	const jobs = mathJobs()
	if (!jobs) return err('#N/A', 'The maths engine isn’t running.')
	const answer = jobs.result(fn, args)
	if (answer.state === 'done') {
		noteJobAnswer({ fn, args, answer: answer.value })
		return formulaValue(answer.value)
	}
	if (answer.state === 'failed') return err('#VALUE!', answer.error)
	return busyError(answer.job, answer.message)
}

/** A job's answer as the engine holds it: a scalar, a matrix of scalars (rows of equal length), anything else as its text. */
function formulaValue(value: unknown): Value {
	if (Array.isArray(value) && value.length > 0 && value.every((row) => Array.isArray(row) && row.length === value[0].length && row.length > 0)) {
		return (value as unknown[][]).map((row) => row.map(scalarValue)) as Matrix
	}
	return scalarValue(value)
}

/**
 * One plain value or rich value as a scalar; an error a job answered with (a calculus job's `#NUM!` for a
 * series that diverges) as that error; anything else as its JSON text.
 */
function scalarValue(value: unknown): Scalar {
	if (value === null || value === undefined) return null
	if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value
	if (isRich(value)) return value
	if (isCellError(value)) return err(value.error, value.message)
	return JSON.stringify(value) ?? ''
}

/**
 * `MATHJS.EVALUATE(expression)`: mathjs's text for an expression, worked out by the maths engine
 * (`mathjs.evaluate`). For development builds and tests only: it shows the path every job-backed
 * function takes.
 */
export const mathjsEvaluate: FunctionDefinition = define(
	'Math',
	'MATHJS.EVALUATE(expression)',
	'Development only: evaluates mathjs syntax in the maths engine and returns its text.',
	([expression]) => {
		const text = toText(toScalar(expression))
		return isCellError(text) ? text : jobValue('mathjs.evaluate', [text])
	}
)

/**
 * @description Adds a function to the formula library for as long as it is installed (development
 * builds' and tests' functions; the shipped library is `functions/registry.ts`).
 * @returns a function that removes it again
 * @throws Error when a function of that name already exists
 */
export function installFunction(definition: FunctionDefinition): () => void {
	// The registry is a Map built once at load; it is typed read-only so shipped code can't add to it.
	const library = functionDefinitions as Map<string, FunctionDefinition>
	if (library.has(definition.name)) throw new Error(`Spreadsheet function ${definition.name} is defined twice.`)
	library.set(definition.name, definition)
	return () => {
		if (library.get(definition.name) === definition) library.delete(definition.name)
	}
}
