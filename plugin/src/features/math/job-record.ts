/*
	──────────────────────────────
	   Which jobs a calculation used
	──────────────────────────────
	While `recordingJobs` runs a calculation, every maths job whose answer it took (`jobValue`) is noted with
	its arguments, so the calculation's step-by-step working can be built afterwards from the same trees
	the job was given (`steps/answer-steps.ts`). Outside a recording nothing is kept.

	→ NOTE: no imports, so the job function and every evaluator can use it without an import cycle.
	→ NOTE: recordings nest: an inner one keeps its own jobs and also passes them to the one around it, so
	  a drawing evaluated inside a note's evaluation is seen by both.
*/

/** A job whose answer a calculation took. */
export interface RecordedJob {
	/** The job's registered name (`nerdamer.expand`). */
	fn: string
	/** Its arguments, as the job was sent them. */
	args: readonly unknown[]
	/** The answer it gave. */
	answer: unknown
}

/** The recordings running now, innermost last. */
const recordings: RecordedJob[][] = []

/**
 * @description Runs `run`, noting each job answer it takes.
 * @returns what `run` returned, and the jobs in the order their answers were taken
 */
export function recordingJobs<T>(run: () => T): { value: T; jobs: RecordedJob[] } {
	const jobs: RecordedJob[] = []
	recordings.push(jobs)
	try {
		return { value: run(), jobs }
	} finally {
		recordings.pop()
	}
}

/** @description Notes a job's answer in every recording running now. Side effect only; a no-op outside one. */
export function noteJobAnswer(job: RecordedJob) {
	for (const jobs of recordings) jobs.push(job)
}
