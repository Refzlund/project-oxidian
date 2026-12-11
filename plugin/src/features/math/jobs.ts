import { revive } from './value'
import { valueKey } from './value-key'

/*
	──────────────────────────────
	         The job cache
	──────────────────────────────
	Answers to maths jobs (library calls the host runs off the typing path, `engines/host.ts`), kept
	so that a note's evaluation, which is synchronous, can use them. A job is keyed by its name plus
	the canonical text of its evaluated arguments (`jobKey`), so the key captures the expression and
	everything it read.

	- A cached answer returns at once. A new key posts the job and returns a pending answer; when the
	  job settles, `onChange` listeners hear of it, and the evaluation that asked runs again and finds
	  the answer here (`variables/refresh.ts`).
	- States: `working` (posted), `done`, `gave-up` (the host's time limit passed, or the engine didn't
	  start), `failed` (the job threw: its error is the answer).

	→ KEY: every settled answer stays until evicted, `gave-up` included: an answer that gave up stays
	  given up until its inputs change (a new key) or the user asks to try again (`retry`, with
	  double the time).
	→ KEY: the cache is a least-recently-used list of about 512 answers within a size budget. An
	  entry still working is never evicted, and an answer that just arrived counts as just used: it
	  must be here when the evaluation that asked for it runs again.
	→ GOTCHA: an answer too large to keep can't simply be dropped: the evaluation that asked would
	  miss again and post the job again, for ever. It is kept as a small `failed` answer instead.
	→ NOTE: for its first `quietMs` a pending answer is `quiet` (shows nothing), so a job that
	  answers quickly never flashes "working…"; listeners hear when it stops being quiet.
*/

/** Where a job is in its life. */
export type JobState = 'working' | 'done' | 'gave-up' | 'failed'

/** A job whose answer hasn't arrived, as a pending value carries it (a note result's `job`, a `#BUSY!` cell's). */
export interface JobRef {
	/** The job's cache key (`jobKey`); `MathJobs.retry` takes it. */
	key: string
	/** Still running, or given up at the time limit. */
	state: 'working' | 'gave-up'
	/** Running for less than the quiet period: nothing is shown for it yet. */
	quiet?: boolean
}

/** What the cache answers for a job: its value, why it failed, or that the answer is pending. */
export type JobAnswer =
	| { state: 'done'; value: unknown }
	| { state: 'failed'; error: string }
	| { state: 'working' | 'gave-up'; job: JobRef; message: string }

/** What runs jobs: the maths host (`MathHost`), or a stand-in in tests. */
export interface JobRunner {
	/** Runs `fn` with `args` within `timeLimitMs`; rejects with a `MathJobError` (its `reason`) or settles with the answer. */
	run(fn: string, args: unknown[], timeLimitMs?: number): Promise<unknown>
}

/** Timers for the quiet period; the host's platform has them. */
export interface JobTimers {
	/** Calls `callback` once after `ms`; returns a handle for `clearTimer`. */
	setTimer(callback: () => void, ms: number): unknown
	/** Cancels a timer that hasn't fired. */
	clearTimer(handle: unknown): void
}

/** The cache's limits. Only `timeLimitMs` is required; the rest have the design's defaults. */
export interface JobCacheOptions {
	/** A job's first time limit, the host's own; "Try again" doubles a job's limit each time. */
	timeLimitMs: number
	/** How many answers are kept. */
	maxEntries?: number
	/** An answer estimated larger than this (in bytes, `estimatedBytes`) is not kept. */
	maxResultBytes?: number
	/** All answers together are kept within this estimate. */
	maxTotalBytes?: number
	/** How long a pending answer shows nothing before it shows "working…". */
	quietMs?: number
}

/** One key's job and answer. */
interface Entry {
	fn: string
	/** Kept while the job may run again (working, given up); dropped once it is done or failed. */
	args: unknown[]
	state: JobState
	/** The answer, once done. */
	value?: unknown
	/** Why it failed or gave up. */
	reason?: string
	/** The time limit its latest run had. */
	limitMs: number
	quiet: boolean
	/** The timer ending the quiet period, while one runs. */
	revealTimer: unknown
	/** The estimated size of what it holds. */
	bytes: number
	/** Counts the job's runs, so a run "Try again" superseded can't settle it. */
	run: number
}

/** The failure reasons `MathHost` gives (`MathJobError.reason`); duck-typed so this module needs no host import. */
type FailureReason = 'failed' | 'timeout' | 'unavailable' | 'stopped'

/** How long a pending answer stays quiet. */
export const quietPeriodMs = 150

/**
 * @description A job's cache key: its name and the canonical text of its arguments (`valueKey`, which
 * writes an exact value's bigints).
 * @param fn - the job's registered name, such as `mathjs.evaluate`
 * @param args - its evaluated arguments, plain data or rich values
 * @example jobKey('mathjs.evaluate', ['2+2']) // 'mathjs.evaluate["2+2"]'
 */
export function jobKey(fn: string, args: readonly unknown[]): string {
	return `${fn}${valueKey(args)}`
}

/**
 * @description An estimate of the memory a value holds, in bytes, counting no further than `limit`
 * (a huge answer is measured only until it is known to be too large).
 * @param value - an answer as a job returned it (plain data, maybe rich values)
 * @param limit - where counting may stop
 * @returns the estimate, or a figure past `limit` once it is past it
 */
export function estimatedBytes(value: unknown, limit = Infinity): number {
	let total = 0
	const stack: unknown[] = [value]
	while (stack.length && total <= limit) {
		const item = stack.pop()
		if (typeof item === 'string') total += 16 + item.length * 2
		else if (typeof item === 'bigint') total += 16 + item.toString(16).length / 2
		else if (typeof item === 'object' && item !== null) {
			const parts = Array.isArray(item) ? item : Object.values(item)
			total += 16 + parts.length * (Array.isArray(item) ? 8 : 16)
			// (One at a time: spreading a million parts into `push` overflows the call stack.)
			if (total <= limit) for (const part of parts) stack.push(part)
		} else total += 8
	}
	return total
}

/** The cache of maths jobs' answers; see the section above. */
export class MathJobs {
	readonly #runner: JobRunner
	readonly #timers: JobTimers
	readonly #timeLimitMs: number
	readonly #maxEntries: number
	readonly #maxResultBytes: number
	readonly #maxTotalBytes: number
	readonly #quietMs: number
	/** In order of use, least recent first. */
	readonly #entries = new Map<string, Entry>()
	readonly #listeners = new Set<() => void>()
	#totalBytes = 0
	#disposed = false

	/**
	 * @param runner - runs the jobs (the maths host)
	 * @param timers - for the quiet period (the host's platform)
	 * @param options - the limits; see `JobCacheOptions`
	 */
	constructor(runner: JobRunner, timers: JobTimers, options: JobCacheOptions) {
		this.#runner = runner
		this.#timers = timers
		this.#timeLimitMs = options.timeLimitMs
		this.#maxEntries = options.maxEntries ?? 512
		this.#maxResultBytes = options.maxResultBytes ?? 1_000_000
		this.#maxTotalBytes = options.maxTotalBytes ?? 16_000_000
		this.#quietMs = options.quietMs ?? quietPeriodMs
	}

	/** How many answers are kept, working ones included. */
	get size(): number {
		return this.#entries.size
	}

	/**
	 * @description A job's answer: from the cache at once, or pending after posting the job. Side
	 * effects: a new key posts the job to the runner and may evict the least recently used answers.
	 * @param fn - the job's registered name
	 * @param args - its evaluated arguments; plain data or rich values (they are structured-cloned)
	 * @returns the answer, or a pending one carrying the job's key and state
	 */
	result(fn: string, args: unknown[]): JobAnswer {
		if (this.#disposed) return { state: 'failed', error: 'The maths engine has stopped.' }
		const key = jobKey(fn, args)
		const cached = this.#entries.get(key)
		if (cached) {
			// Used now, so kept longest.
			this.#entries.delete(key)
			this.#entries.set(key, cached)
			return answerOf(key, cached)
		}

		const entry: Entry = { fn, args, state: 'working', limitMs: this.#timeLimitMs, quiet: true, revealTimer: null, bytes: 0, run: 0 }
		this.#entries.set(key, entry)
		this.#post(key, entry)
		this.#evict()
		return answerOf(key, entry)
	}

	/**
	 * @description "Try again" for an answer that gave up: runs its job again with double the time it
	 * had. Side effects: posts the job and tells listeners (the answer now shows "working…").
	 * @param key - the job's key, from a pending value's `JobRef`
	 * @returns whether there was a given-up answer to try again
	 */
	retry(key: string): boolean {
		const entry = this.#entries.get(key)
		if (!entry || entry.state !== 'gave-up' || this.#disposed) return false
		entry.limitMs *= 2
		entry.reason = undefined
		// Asked for by a click: "working…" shows at once, with no quiet period.
		this.#post(key, entry, false)
		this.#notify()
		return true
	}

	/**
	 * @description Calls `listener` whenever an answer changes: a job settled (done, failed or gave up),
	 * or a pending answer stopped being quiet.
	 * @returns a function that stops the calls
	 */
	onChange(listener: () => void): () => void {
		this.#listeners.add(listener)
		return () => void this.#listeners.delete(listener)
	}

	/** Forgets every answer and stops telling listeners; jobs still running settle unheard. */
	dispose() {
		this.#disposed = true
		for (const entry of this.#entries.values()) this.#endQuiet(entry)
		this.#entries.clear()
		this.#listeners.clear()
		this.#totalBytes = 0
	}

	/** Sends an entry's job to the runner, and settles the entry with its answer. */
	#post(key: string, entry: Entry, quiet = true) {
		entry.state = 'working'
		entry.quiet = quiet
		const run = ++entry.run
		if (quiet) {
			entry.revealTimer = this.#timers.setTimer(() => {
				entry.revealTimer = null
				if (entry.state !== 'working' || !entry.quiet) return
				entry.quiet = false
				this.#notify()
			}, this.#quietMs)
		}
		this.#runner.run(entry.fn, entry.args, entry.limitMs).then(
			(value) => this.#settle(key, entry, run, { state: 'done', value: revive(value) }),
			(error: unknown) => this.#settle(key, entry, run, failure(error, entry.limitMs))
		)
	}

	/** Stores a run's outcome, unless the entry has since gone or run again. */
	#settle(key: string, entry: Entry, run: number, outcome: Outcome) {
		if (this.#disposed || entry.run !== run || this.#entries.get(key) !== entry) return
		this.#endQuiet(entry)
		// The plugin is unloading: nothing will ask again, so the answer isn't worth keeping.
		if (outcome.state === 'stopped') {
			this.#entries.delete(key)
			this.#totalBytes -= entry.bytes
			return
		}

		const bytes = outcome.state === 'done' ? estimatedBytes(outcome.value, this.#maxResultBytes) : 0
		if (outcome.state === 'done' && bytes > this.#maxResultBytes) {
			this.#store(entry, { state: 'failed', reason: `The answer is too large to keep (over ${Math.round(this.#maxResultBytes / 1000)} kB).` })
		} else if (outcome.state === 'done') this.#store(entry, { state: 'done', value: outcome.value, bytes })
		else this.#store(entry, { state: outcome.state, reason: outcome.reason })

		// Settling counts as use, and this answer is spared: the evaluation that asked hasn't read it yet.
		// (A job that ran long was used long ago, so it would otherwise be the first to go.)
		this.#entries.delete(key)
		this.#entries.set(key, entry)
		this.#evict(entry)
		this.#notify()
	}

	/** Puts a settled answer into an entry, keeping the size total right. */
	#store(entry: Entry, answer: { state: 'done' | 'failed' | 'gave-up'; value?: unknown; reason?: string; bytes?: number }) {
		this.#totalBytes -= entry.bytes
		entry.state = answer.state
		entry.value = answer.value
		entry.reason = answer.reason
		entry.bytes = (answer.bytes ?? 0) + (answer.reason?.length ?? 0) * 2
		// Only a given-up job may run again; the others never need their arguments.
		if (answer.state !== 'gave-up') entry.args = []
		this.#totalBytes += entry.bytes
	}

	/** Drops the least recently used settled answers until within the limits, sparing `spare`. */
	#evict(spare?: Entry) {
		for (const [key, entry] of this.#entries) {
			if (this.#entries.size <= this.#maxEntries && this.#totalBytes <= this.#maxTotalBytes) return
			if (entry.state === 'working' || entry === spare) continue
			this.#entries.delete(key)
			this.#totalBytes -= entry.bytes
		}
	}

	#endQuiet(entry: Entry) {
		if (entry.revealTimer !== null) this.#timers.clearTimer(entry.revealTimer)
		entry.revealTimer = null
	}

	#notify() {
		for (const listener of [...this.#listeners]) listener()
	}
}

/** How a run ended, before it is stored. */
type Outcome = { state: 'done'; value: unknown } | { state: 'failed' | 'gave-up'; reason: string } | { state: 'stopped' }

/**
 * A rejected run as an outcome: past the time limit, or an engine that didn't start, gives up (and
 * may be tried again); a job that threw has failed; a stopped host ends the entry.
 */
function failure(error: unknown, limitMs: number): Outcome {
	const reason = (error as { reason?: FailureReason } | null)?.reason
	const message = error instanceof Error ? error.message : String(error)
	if (reason === 'stopped') return { state: 'stopped' }
	if (reason === 'timeout') return { state: 'gave-up', reason: `Gave up after ${limitMs / 1000} s.` }
	if (reason === 'unavailable') return { state: 'gave-up', reason: message }
	return { state: 'failed', reason: message }
}

/** An entry as the answer `result` returns. */
function answerOf(key: string, entry: Entry): JobAnswer {
	switch (entry.state) {
		case 'done':
			return { state: 'done', value: entry.value }
		case 'failed':
			return { state: 'failed', error: entry.reason ?? 'The calculation failed.' }
		case 'gave-up':
			return { state: 'gave-up', job: { key, state: 'gave-up' }, message: entry.reason ?? 'Gave up.' }
		case 'working':
			return { state: 'working', job: entry.quiet ? { key, state: 'working', quiet: true } : { key, state: 'working' }, message: 'Working on the answer…' }
	}
}

/*
	──────────────────────────────
	      The plugin's job cache
	──────────────────────────────
	Formula functions reach the cache from deep inside an evaluation (`job-function.ts`), where no
	plugin is in reach, so the plugin installs its one cache here (`math/index.ts`).
*/

let installed: MathJobs | null = null

/**
 * @description Makes `jobs` the cache formula functions use. Side effects: replaces any installed cache.
 * @returns a function that uninstalls it (and only it)
 */
export function installMathJobs(jobs: MathJobs): () => void {
	installed = jobs
	return () => {
		if (installed === jobs) installed = null
	}
}

/** The installed job cache, or null when none is (tests, or before the plugin loaded). */
export function mathJobs(): MathJobs | null {
	return installed
}
