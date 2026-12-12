import { revive } from './value'

/*
	──────────────────────────────
	         The job cache
	──────────────────────────────
	Answers to maths jobs (library calls the host runs off the typing path, `engines/host.ts`), kept
	so that a note's evaluation, which is synchronous, can use them. A job is keyed by its name plus
	the canonical text of its evaluated arguments (`jobKey`), so the key captures the expression and
	everything it read.

	- A cached answer returns at once. A new key posts the job and returns a pending answer; when the
	  job settles, `onChange` listeners hear its key, and the evaluations waiting for it run again and
	  find the answer here (`variables/refresh.ts`).
	- States: `working` (posted), `done`, `gave-up` (the time limit passed, the engine didn't start or
	  crashed while running it), `failed` (the job threw: its error is the answer).
	- An evaluation runs inside a `JobWatch` (`watching`): every pending answer it asks for, and every
	  pending value it reads (`notePending`), is recorded there, so the evaluation is pending whatever its
	  functions did with the value (COUNT skips an error, MATCH looks past one).

	→ KEY: every settled answer stays until evicted, `gave-up` included: an answer that gave up stays
	  given up until its inputs change (a new key) or the user asks to try again (`retry`, with
	  double the time).
	→ KEY: the cache is a least-recently-used list of 512 answers within a size budget (16 MB). An entry
	  still working is never evicted, and an answer that just arrived counts as just used, so it is here
	  when the evaluation waiting for it runs again; the rest can go. That alone doesn't let an evaluation
	  finish: one needing more answers at once than the cache keeps evicts its own answers for ever. So a
	  watch may ask for at most half the cache, by count (`watchCapacity`) and by size (`watchBytes`: the
	  sizes of the answers it asked add up, an evicted answer counting the size it had). A miss past
	  either is answered "too many" (failed, not kept). Alone, such an evaluation finishes: what it keeps
	  fits in the cache, and each run either learns a size it didn't know or asks for nothing new.
	→ NOTE: two such evaluations at once fit together; more at once can still evict each other's answers
	  for a while (an edge: several views each needing hundreds of answers).
	→ KEY: a watch posts at most `budget` new jobs, and at most `maxWorking` jobs run at once; a miss past
	  either is held back (pending, not posted) and its evaluation is asked again when a job settles. Try
	  again waits for a free place the same way (`#queued`). So a view sampling hundreds of points, or
	  Try again on every answer that gave up, never floods the engine.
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
	/** Still running (or waiting its turn), or given up. */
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
	/** How many jobs may run or wait in the engine at once. */
	maxWorking?: number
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
type FailureReason = 'failed' | 'crashed' | 'timeout' | 'unavailable' | 'stopped'

/** How long a pending answer stays quiet. */
export const quietPeriodMs = 150

/** What a pending answer says on hover while its job runs or waits. */
export const workingMessage = 'Working on the answer…'

/*
	──────────────────────────────
	          Keys
	──────────────────────────────
*/

/**
 * @description A job's cache key: its name and the canonical text of its arguments. Unlike plain JSON,
 * it tells apart what JSON merges: NaN, ±Infinity and null, -0 and 0, a bigint and text of its digits.
 * @param fn - the job's registered name, such as `mathjs.evaluate`
 * @param args - its evaluated arguments, plain data or rich values
 * @example jobKey('mathjs.evaluate', ['2+2']) // 'mathjs.evaluate["2+2"]'
 */
export function jobKey(fn: string, args: readonly unknown[]): string {
	return `${fn}${JSON.stringify(args, canonicalPart)}`
}

/** `JSON.stringify`'s replacer for `jobKey`: tags the numbers JSON can't write, and bigints. */
function canonicalPart(_key: string, part: unknown): unknown {
	if (typeof part === 'bigint') return { $bigint: part.toString() }
	if (typeof part === 'number' && (!Number.isFinite(part) || Object.is(part, -0))) return { $number: Object.is(part, -0) ? '-0' : String(part) }
	return part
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

/*
	──────────────────────────────
	        Watching an evaluation
	──────────────────────────────
	What one evaluation (a note's, a cell's, a plot's figure) waits for, and what it may still ask.
	Watches nest: a pending answer is recorded in every watch running, so a note's watch sees what a
	formula inside it waited for.
*/

/** What an evaluation waited for, and what it asked of the cache. */
export interface JobWatch {
	/** Keys of the jobs it is waiting for: answers it asked that are pending, and pending values it read. */
	readonly waiting: Set<string>
	/** The first pending job it met, with its words, for showing in its place. */
	first: { job: JobRef; message: string } | null
	/** Every key it asked the cache for, answered or not (`watchCapacity`). */
	readonly asked: Set<string>
	/** The estimated size of the answers it asked for, as far as known (`watchBytes`): each key counted once. */
	bytes: number
	/** How many new jobs it posted. */
	posted: number
	/** How many new jobs it may post; a miss past that waits for the next run. */
	readonly budget: number
}

/** How many new jobs one evaluation posts at most, by default. */
export const defaultJobBudget = 16

/**
 * @description A new, empty watch.
 * @param budget - how many new jobs the evaluation may post
 */
export function jobWatch(budget = defaultJobBudget): JobWatch {
	return { waiting: new Set(), first: null, asked: new Set(), bytes: 0, posted: 0, budget }
}

/** The watches running, outermost first. */
const running: JobWatch[] = []

/**
 * @description Runs `evaluate` with `watch` recording what it asks and reads (nested inside any watch
 * already running). The same watch may be used for several runs: a plot's figure is one watch over all
 * its samples.
 * @returns what `evaluate` returns
 */
export function watching<T>(watch: JobWatch, evaluate: () => T): T {
	running.push(watch)
	try {
		return evaluate()
	} finally {
		running.pop()
	}
}

/**
 * @description Records, in every watch running, that the evaluation met a pending job: asked for its
 * answer, or read a value still being worked out (a `#BUSY!` cell, a pending note result).
 * @param message - the pending value's own words
 */
export function notePending(job: JobRef, message: string) {
	for (const watch of running) {
		watch.waiting.add(job.key)
		watch.first ??= { job, message }
	}
}

/*
	──────────────────────────────
	          The cache
	──────────────────────────────
*/

/** The cache of maths jobs' answers; see the sections above. */
export class MathJobs {
	readonly #runner: JobRunner
	readonly #timers: JobTimers
	readonly #timeLimitMs: number
	readonly #maxEntries: number
	readonly #maxResultBytes: number
	readonly #maxTotalBytes: number
	readonly #quietMs: number
	readonly #maxWorking: number
	/** In order of use, least recent first. */
	readonly #entries = new Map<string, Entry>()
	readonly #listeners = new Set<(keys: ReadonlySet<string>) => void>()
	/** Misses held back (budget, or too many jobs at once) since listeners last heard: asked again then. */
	readonly #heldBack = new Set<string>()
	/**
	 * Misses held back, by key, since first held: quiet for the quiet period, as a posted job is, then
	 * "working…" (the timer tells listeners). Forgotten once posted; the oldest past the cache's size.
	 */
	readonly #held = new Map<string, { quiet: boolean; timer: unknown }>()
	/** Entries Try again set working that wait for a free place in the engine (`maxWorking`), oldest first. */
	readonly #queued = new Set<string>()
	/** Given-up answers evicted, with the time limit they had, so Try again on one still shown works. */
	readonly #evictedLimits = new Map<string, number>()
	/** Answers evicted, with the size they had: a watch asking one again counts it (`watchBytes`). */
	readonly #evictedBytes = new Map<string, number>()
	/** Time limits Try again asked for, for keys no longer kept: the next ask posts with it. */
	readonly #retryLimits = new Map<string, number>()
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
		this.#maxWorking = options.maxWorking ?? 64
	}

	/** How many answers are kept, working ones included. */
	get size(): number {
		return this.#entries.size
	}

	/** How many distinct answers one watch may ask for: half the cache, so two such evaluations can't evict each other's. */
	get watchCapacity(): number {
		return Math.floor(this.#maxEntries / 2)
	}

	/** How large the answers one watch asks for may be together: half the size budget, for the same reason. */
	get watchBytes(): number {
		return Math.floor(this.#maxTotalBytes / 2)
	}

	/**
	 * @description A job's answer: from the cache at once, or pending. Side effects: records a pending
	 * answer in the running watches (`notePending`); a new key posts the job to the runner, unless the
	 * watch's budget or the engine's queue is full (then it is held back), and may evict the least
	 * recently used answers.
	 * @param fn - the job's registered name
	 * @param args - its evaluated arguments; plain data or rich values (they are structured-cloned)
	 * @returns the answer, a pending one carrying the job's key and state, or `failed` when the watch asked
	 *   for more answers than it can be kept
	 */
	result(fn: string, args: unknown[]): JobAnswer {
		if (this.#disposed) return { state: 'failed', error: 'The maths engine has stopped.' }
		const key = jobKey(fn, args)
		const cached = this.#entries.get(key)
		// Each watch counts a key once, with the size its answer has (or had, before it was evicted).
		const bytes = cached && cached.state !== 'working' ? cached.bytes : (this.#evictedBytes.get(key) ?? 0)
		for (const watch of running) {
			if (watch.asked.has(key)) continue
			watch.asked.add(key)
			watch.bytes += bytes
		}

		if (cached) {
			// Used now, so kept longest.
			this.#entries.delete(key)
			this.#entries.set(key, cached)
			return this.#answered(answerOf(key, cached))
		}

		if (running.some((watch) => watch.asked.size > this.watchCapacity)) {
			return { state: 'failed', error: `This needs more answers at once than can be kept (over ${this.watchCapacity}).` }
		}
		if (running.some((watch) => watch.bytes > this.watchBytes)) {
			return { state: 'failed', error: `This needs larger answers at once than can be kept (over ${Math.round(this.watchBytes / 1000)} kB).` }
		}
		if (running.some((watch) => watch.posted >= watch.budget) || this.#workingCount() >= this.#maxWorking) {
			this.#heldBack.add(key)
			return this.#answered({ state: 'working', job: this.#heldJob(key), message: workingMessage })
		}

		// Held back for longer than the quiet period: it has shown "working…" already, and keeps showing it.
		const shown = this.#held.get(key)?.quiet === false
		this.#forgetHeld(key)
		const retryLimit = this.#retryLimits.get(key)
		this.#retryLimits.delete(key)
		this.#evictedLimits.delete(key)
		const entry: Entry = { fn, args, state: 'working', limitMs: retryLimit ?? this.#timeLimitMs, quiet: true, revealTimer: null, bytes: 0, run: 0 }
		this.#entries.set(key, entry)
		for (const watch of running) watch.posted++
		// (Asked for by Try again: "working…" shows at once.)
		this.#post(key, entry, retryLimit === undefined && !shown)
		this.#evict()
		return this.#answered(answerOf(key, entry))
	}

	/**
	 * @description "Try again" for an answer that gave up: runs its job again with double the time it
	 * had. Side effects: posts the job (or queues it until fewer than `maxWorking` jobs run), or, when the
	 * answer is no longer kept, has the next ask post it; tells listeners (the answer now shows "working…").
	 * @param key - the job's key, from a pending value's `JobRef`
	 * @returns whether there was a given-up answer to try again
	 */
	retry(key: string): boolean {
		if (this.#disposed) return false
		const entry = this.#entries.get(key)
		if (entry?.state === 'gave-up') {
			entry.limitMs *= 2
			entry.reason = undefined
			if (this.#workingCount() < this.#maxWorking) this.#post(key, entry, false)
			else {
				entry.state = 'working'
				entry.quiet = false
				this.#queued.add(key)
			}
		} else if (!entry && this.#evictedLimits.has(key)) {
			this.#retryLimits.set(key, (this.#evictedLimits.get(key) as number) * 2)
			this.#evictedLimits.delete(key)
		} else return false
		this.#notify(new Set([key]))
		return true
	}

	/**
	 * @description "Try again" for every answer that gave up (the command of that name), evicted ones
	 * included: one may still show "gave up" somewhere, and showing it asks for it again.
	 * @returns how many were tried again
	 */
	retryAll(): number {
		const gaveUp = [...this.#entries].filter(([, entry]) => entry.state === 'gave-up').map(([key]) => key)
		return [...gaveUp, ...this.#evictedLimits.keys()].filter((key) => this.retry(key)).length
	}

	/**
	 * @description Calls `listener` with the keys whose answers changed: a job settled (done, failed or
	 * gave up), stopped being quiet, or was tried again, plus every miss held back since (asked again now).
	 * @returns a function that stops the calls
	 */
	onChange(listener: (keys: ReadonlySet<string>) => void): () => void {
		this.#listeners.add(listener)
		return () => void this.#listeners.delete(listener)
	}

	/** Forgets every answer and stops telling listeners; jobs still running settle unheard. */
	dispose() {
		this.#disposed = true
		for (const entry of this.#entries.values()) this.#endQuiet(entry)
		for (const key of [...this.#held.keys()]) this.#forgetHeld(key)
		this.#queued.clear()
		this.#entries.clear()
		this.#listeners.clear()
		this.#totalBytes = 0
	}

	/** An answer about to be returned: a pending one is recorded in the running watches. */
	#answered(answer: JobAnswer): JobAnswer {
		if ('job' in answer) notePending(answer.job, answer.message)
		return answer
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
				this.#notify(new Set([key]))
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
		this.#postQueued()
		this.#notify(new Set([key]))
	}

	/** Posts the jobs Try again queued, oldest first, while fewer than `maxWorking` run. */
	#postQueued() {
		for (const key of [...this.#queued]) {
			if (this.#workingCount() >= this.#maxWorking) return
			this.#queued.delete(key)
			const entry = this.#entries.get(key)
			if (entry?.state === 'working') this.#post(key, entry, false)
		}
	}

	/**
	 * A held-back miss as a pending answer's job: quiet for the quiet period from when it was first held
	 * back, as a posted job is, then not (the timer tells listeners, so "working…" shows).
	 */
	#heldJob(key: string): JobRef {
		let held = this.#held.get(key)
		if (!held) {
			const fresh = { quiet: true, timer: null as unknown }
			fresh.timer = this.#timers.setTimer(() => {
				fresh.timer = null
				fresh.quiet = false
				if (this.#held.get(key) === fresh) this.#notify(new Set([key]))
			}, this.#quietMs)
			this.#held.set(key, (held = fresh))
			if (this.#held.size > this.#maxEntries) this.#forgetHeld(this.#held.keys().next().value as string)
		}
		return held.quiet ? { key, state: 'working', quiet: true } : { key, state: 'working' }
	}

	/** Stops tracking a held-back miss (it was posted, or is the oldest past the limit). */
	#forgetHeld(key: string) {
		const held = this.#held.get(key)
		if (!held) return
		if (held.timer !== null) this.#timers.clearTimer(held.timer)
		this.#held.delete(key)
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
			remember(this.#evictedBytes, key, entry.bytes, this.#maxEntries)
			if (entry.state === 'gave-up') remember(this.#evictedLimits, key, entry.limitMs, this.#maxEntries)
		}
	}

	/** How many jobs run (or wait in the engine) now: working entries, less those Try again queued. */
	#workingCount(): number {
		let count = 0
		for (const entry of this.#entries.values()) if (entry.state === 'working') count++
		return count - this.#queued.size
	}

	#endQuiet(entry: Entry) {
		if (entry.revealTimer !== null) this.#timers.clearTimer(entry.revealTimer)
		entry.revealTimer = null
	}

	/** Tells listeners `keys` changed, with every miss held back since they last heard (asked again now). */
	#notify(keys: Set<string>) {
		for (const key of this.#heldBack) keys.add(key)
		this.#heldBack.clear()
		for (const listener of [...this.#listeners]) listener(keys)
	}
}

/** Remembers `value` for an evicted key, the oldest forgotten past `limit` (the cache's size). */
function remember(map: Map<string, number>, key: string, value: number, limit: number) {
	map.delete(key)
	map.set(key, value)
	if (map.size > limit) map.delete(map.keys().next().value as string)
}

/** How a run ended, before it is stored. */
type Outcome = { state: 'done'; value: unknown } | { state: 'failed' | 'gave-up'; reason: string } | { state: 'stopped' }

/**
 * A rejected run as an outcome: past the time limit, an engine that didn't start or crashed gives up
 * (and may be tried again); a job that threw has failed; a stopped host ends the entry.
 */
function failure(error: unknown, limitMs: number): Outcome {
	const reason = (error as { reason?: FailureReason } | null)?.reason
	const message = error instanceof Error ? error.message : String(error)
	if (reason === 'stopped') return { state: 'stopped' }
	if (reason === 'timeout') return { state: 'gave-up', reason: `Gave up after ${limitMs / 1000} s.` }
	if (reason === 'unavailable' || reason === 'crashed') return { state: 'gave-up', reason: message }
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
			return { state: 'working', job: entry.quiet ? { key, state: 'working', quiet: true } : { key, state: 'working' }, message: workingMessage }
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
