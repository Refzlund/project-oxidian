/*
	──────────────────────────────
	      A cell's steps on hover
	──────────────────────────────
	What a spreadsheet cell shows on hover for a formula with a working (`=EXPAND(($x + 2)^2)`): the same
	lines a note's answer shows (`print.ts` `workingLines`).
*/

import type { RecordedJob } from '../job-record'
import { answerWorking } from './answer-steps'
import { workingLines } from './print'

/**
 * @description A cell's working as hover text.
 * @param jobs - the jobs its formula used when last calculated (`Workbook.jobs`)
 * @param value - the value it shows
 * @returns the lines joined, or null when it has no working
 */
export function cellSteps(jobs: readonly RecordedJob[], value: unknown): string | null {
	if (jobs.length === 0) return null
	const working = answerWorking(jobs, value)
	return working && workingLines(working).join('\n')
}
