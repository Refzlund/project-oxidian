import { MathJobError, type EngineMode, type MathHost } from './engines/host'

/*
	What "Measure maths engine" (a development-build command) and `scripts/measure-math.ts` report:
	how long the engine takes to start, a job's round trip, and the heavy examples from the Math
	epic's Stage 2 and 3 tasks. Both run this same code, so a phone's figures compare directly with
	the headless ones.
*/

/** One timed job. */
export interface TimedJob {
	/** What the job computes, as the report names it. */
	label: string
	/** The job's registered name. */
	fn: string
	/** The expression it was given. */
	expression: string
	ms: number
	/** The answer's text, or why there is none. */
	outcome: { ok: true; answer: string } | { ok: false; error: string }
}

/** Everything one measurement found. */
export interface EngineMeasurement {
	/** Where the engine ran; "main-thread" means this platform refused workers. */
	mode: EngineMode
	/** The engine's code size, in bytes of UTF-16 text (its string length). */
	sourceLength: number
	/** From creating the engine until it could take jobs (libraries evaluated). */
	startMs: number | null
	/** The first job, start-up included: what a note's first maths answer waits for. */
	firstRoundTrip: TimedJob
	/** A trivial job on the started engine: the cost of the trip itself. */
	warmRoundTrip: TimedJob
	heavy: TimedJob[]
}

/** The heavy examples: symbolic calculus and algebra in nerdamer, a large determinant in mathjs. */
export const heavyExamples: readonly { label: string; fn: string; expression: string }[] = [
	{ label: 'integral', fn: 'nerdamer.evaluate', expression: 'integrate(x*sin(x), x)' },
	{ label: 'factor', fn: 'nerdamer.evaluate', expression: 'factor(x^2-5*x+6)' },
	{ label: 'cubic roots', fn: 'nerdamer.evaluate', expression: 'solve(x^3-6*x^2+11*x-6, x)' },
	{ label: '200×200 det', fn: 'mathjs.evaluate', expression: 'det(random([200, 200]))' }
]

/**
 * @description Measures a host that has not started yet (a fresh one, so the first trip includes start-up).
 * Runs the jobs one after another.
 * @param host - a fresh `MathHost`; the caller disposes of it
 * @param source - the engine's code the host was given, for its size
 * @param now - a millisecond clock
 * @returns the timings and answers
 * @throws whatever isn't a `MathJobError`: a job's own failure is recorded, not thrown
 */
export async function measureMathEngine(host: MathHost, source: string, now: () => number): Promise<EngineMeasurement> {
	const time = async (label: string, fn: string, expression: string): Promise<TimedJob> => {
		const started = now()
		try {
			const answer = await host.run(fn, [expression])
			return { label, fn, expression, ms: now() - started, outcome: { ok: true, answer: String(answer) } }
		} catch (error) {
			if (!(error instanceof MathJobError)) throw error
			return { label, fn, expression, ms: now() - started, outcome: { ok: false, error: `${error.reason}: ${error.message}` } }
		}
	}

	const firstRoundTrip = await time('first job (start-up included)', 'mathjs.evaluate', '1 + 1')
	const warmRoundTrip = await time('round trip', 'mathjs.evaluate', '1 + 1')
	const heavy: TimedJob[] = []
	for (const example of heavyExamples) heavy.push(await time(example.label, example.fn, example.expression))

	return {
		mode: host.mode,
		sourceLength: source.length,
		startMs: host.lastStart?.readyMs ?? null,
		firstRoundTrip,
		warmRoundTrip,
		heavy
	}
}

/**
 * @description The measurement as plain text, one aligned line per figure, for a modal or a terminal.
 * @param measurement - from `measureMathEngine`
 * @returns the report's lines joined with newlines
 */
export function measurementText(measurement: EngineMeasurement): string {
	const ms = (value: number | null) => (value === null ? '—' : `${value.toFixed(1)} ms`).padStart(10)
	const job = (timed: TimedJob) => {
		const outcome = timed.outcome.ok ? timed.outcome.answer : `FAILED ${timed.outcome.error}`
		const shown = outcome.length > 60 ? `${outcome.slice(0, 57)}…` : outcome
		return `${timed.label.padEnd(30)}${ms(timed.ms)}   ${shown}`
	}

	return [
		`${'engine runs in'.padEnd(30)}${measurement.mode}`,
		`${'engine code'.padEnd(30)}${(measurement.sourceLength / 1024).toFixed(0)} K characters`,
		`${'start-up'.padEnd(30)}${ms(measurement.startMs)}`,
		job(measurement.firstRoundTrip),
		job(measurement.warmRoundTrip),
		...measurement.heavy.map(job)
	].join('\n')
}
