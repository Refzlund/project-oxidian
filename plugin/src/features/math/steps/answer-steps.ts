/*
	──────────────────────────────
	    The working behind an answer
	──────────────────────────────
	Which job's working an answer gets, and the rules for each job. A calculation is recorded while it is
	worked out (`job-record.ts`); its working is the one of the last job it used that has rules here and whose
	answer is the calculation's answer itself. So `EXPAND(($x + 2)^2) =` gets EXPAND's working, and
	`EXPAND(($x + 2)^2) + 1 =` gets none: its answer isn't EXPAND's.

	→ KEY: to add steps for another job (SOLVE, D), add its rules to `stepRules` under the job's name; the
	  recording, the checking and every place that shows a working need nothing more. A rule set gets the
	  job's arguments exactly as the job was sent them.
	→ KEY: building a working is a feature seam: an error in a rule set is reported (console, tagged
	  Oxidian) and that answer shows no steps; the answer itself is untouched.
*/

import type { RecordedJob } from '../job-record'
import type { SymNode } from '../symbolic/node'
import { valueKey } from '../value-key'
import { multipliedOut, newSteps } from './expand'
import { factorWorking } from './factor'
import { cancelWorking, collectSteps, simplifySteps } from './simplify'
import { checked, type Steps, type Working } from './working'

/**
 * A job's rules: its arguments in, the steps they give out (null or none when they don't apply). A job whose
 * answer may take more than one form gives one candidate per form; the one ending at the answer is shown.
 */
type StepRules = (args: readonly unknown[]) => Steps | readonly Steps[] | null

/** Whether an argument is an expression tree (a job's argument as sent). */
function isTree(value: unknown): value is SymNode {
	return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string'
}

/** The rules for each job that has them, by the job's registered name. */
export const stepRules: Readonly<Record<string, StepRules>> = {
	'nerdamer.expand': ([tree]) => (isTree(tree) ? multipliedOut(newSteps(tree)) : null),
	'nerdamer.factor': ([tree]) => (isTree(tree) ? factorWorking(tree) : null),
	'nerdamer.simplify': ([tree]) => (isTree(tree) ? simplifySteps(tree) : null),
	'nerdamer.cancel': ([tree]) => (isTree(tree) ? cancelWorking(tree) : null),
	'nerdamer.collect': ([tree, name]) => (isTree(tree) && typeof name === 'string' ? collectSteps(tree, name) : null)
}

/**
 * @description One job's working, checked step by step against the job's own answer.
 * @returns the working, or null when the job has no rules, the rules don't reach its answer, or a step
 *   fails its check
 */
export function jobWorking(job: RecordedJob): Working | null {
	const rules = stepRules[job.fn]
	if (!rules) return null
	const key = `${job.fn} ${valueKey(job.args)} ${valueKey(job.answer)}`
	if (built.has(key)) {
		const known = built.get(key)!
		// Used again: it moves to the end, so the least recently used is evicted first.
		built.delete(key)
		built.set(key, known)
		return known
	}
	let working: Working | null = null
	try {
		const found = rules(job.args)
		const candidates = found === null ? [] : Array.isArray(found) ? found : [found as Steps]
		for (const steps of candidates) {
			working = checked(steps.working(), job.answer)
			if (working) break
		}
	} catch (error) {
		// Report and degrade: this answer shows no steps, everything else carries on.
		console.error(`Oxidian: building the steps for ${job.fn} failed.`, error)
	}
	built.set(key, working)
	if (built.size > keptWorkings) built.delete(built.keys().next().value!)
	return working
}

/** How many workings are kept: a note redraws its answers often, and each working is built once. */
const keptWorkings = 128

/** Workings built so far, by job and answer, least recently used first. */
const built = new Map<string, Working | null>()

/**
 * @description The working behind an answer: that of the last recorded job with rules whose answer is the
 * answer's value.
 * @param jobs - the jobs the calculation used, in the order it used them
 * @param value - the calculation's answer
 * @returns the working, or null when no job's working leads to this answer
 */
export function answerWorking(jobs: readonly RecordedJob[], value: unknown): Working | null {
	const key = valueKey(value)
	for (let i = jobs.length - 1; i >= 0; i--) {
		const job = jobs[i]
		if (!stepRules[job.fn] || valueKey(job.answer) !== key) continue
		return jobWorking(job)
	}
	return null
}
