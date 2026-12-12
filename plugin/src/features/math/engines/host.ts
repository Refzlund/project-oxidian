import type { JobRequest, WorkerMessage } from '../worker/protocol'

/*
	──────────────────────────────
	      The maths engine host
	──────────────────────────────
	Runs library calls ("jobs", see `engines/jobs/`) off the typing path. The engine's code is one
	script's text (`virtual:math-worker`), started on the first call:
	- in a Web Worker from a Blob URL, where the platform allows it;
	- otherwise on the main thread, run while it is idle (`main-thread-worker.ts`). The same code, so
	  every job answers the same either way; only the time limit behaves differently (see below).

	→ KEY: one job at a time. The engine is single-threaded anyway, and sending one at a time means a
	  job's time limit counts only its own running time, and a restart loses only that one job.
	→ KEY: a worker job past its time limit is rejected ("timeout") and the worker terminated; the next
	  job starts a fresh one. After `idleMs` with nothing to do the worker is terminated too (phones
	  need the memory); the next call starts it again.
	→ KEY: the main thread takes over only when a worker is REFUSED: the platform has none, its
	  constructor throws, or it reports an error before it is ready. That lasts for the host's life,
	  and the reason is logged. A worker that is merely SLOW to start fails the jobs waiting for it
	  ("unavailable") and the next job tries a worker again, so heavy work isn't moved onto the main
	  thread for a hiccup.
	→ GOTCHA: on the main thread nothing interrupts a job. A synchronous job (every library call) hands
	  its answer back before the time-limit timer can fire, so its answer is accepted however long it
	  took, and typing froze meanwhile. Jobs that may run long need their own input-size guards there.
	→ NOTE: on the main thread the engine is kept once started, never stopped when idle: starting it
	  again would block typing for its whole start-up (about a quarter of a second on a desktop).
*/

/** A started engine: a Web Worker, or the main-thread stand-in with the same interface. */
export interface EngineThread {
	/** Sends one job. Throws `DataCloneError` (a DOMException) when the job's arguments can't be cloned. */
	postMessage(message: JobRequest): void
	/** Stops the thread for good; it sends nothing afterwards. */
	terminate(): void
	/** Set by the host: called with each message the engine sends. */
	onmessage: ((event: { data: WorkerMessage }) => void) | null
	/** Set by the host: called when the engine's code throws outside a job, or can't be started. */
	onerror: ((event: { message?: string }) => void) | null
}

/** Where the engine runs. */
export type EngineMode = 'worker' | 'main-thread'

/** What the host needs from its surroundings; the browser's is `browser-platform.ts`, tests pass fakes. */
export interface HostPlatform {
	/**
	 * Starts `source` in a Web Worker, or answers null where this platform has no workers or Blob URLs.
	 * Throws a DOMException when the platform refuses this worker (a content security policy, say).
	 */
	startWorker(source: string): EngineThread | null
	/** Starts `source` on the main thread (the fallback). */
	startMainThread(source: string): EngineThread
	/** Calls `callback` once after `ms`; returns a handle for `clearTimer`. */
	setTimer(callback: () => void, ms: number): unknown
	/** Cancels a `setTimer` call that hasn't fired. */
	clearTimer(handle: unknown): void
	/** Milliseconds, for measuring start-up. */
	now(): number
	/** Says something a developer looking into slow or missing maths needs to know (the console, in Obsidian). */
	warn(message: string): void
}

/** The host's time limits, in milliseconds. */
export interface HostLimits {
	/** How long one job may run, and how long the engine may take to start, before the host gives up. */
	timeLimitMs: number
	/** How long a worker may sit with no jobs before it is terminated. */
	idleMs: number
}

/**
 * Why a job has no answer:
 * - `failed`: the job threw, or its arguments couldn't be sent (the same job would fail again);
 * - `crashed`: the engine stopped while running it (running it again may work);
 * - `timeout`: it ran past its time limit;
 * - `unavailable`: the engine didn't start (for now, or, when the main thread can't run it either, for good);
 * - `stopped`: the host was disposed (the plugin unloaded).
 */
export type MathJobFailure = 'failed' | 'crashed' | 'timeout' | 'unavailable' | 'stopped'

/** The rejection of a `MathHost.run` call. */
export class MathJobError extends Error {
	/** Why the job has no answer. */
	readonly reason: MathJobFailure

	/**
	 * @param reason - why the job has no answer
	 * @param message - the reason in words, for whoever shows it
	 * @param options - the underlying error, when there is one
	 */
	constructor(reason: MathJobFailure, message: string, options?: ErrorOptions) {
		super(message, options)
		this.name = 'MathJobError'
		this.reason = reason
	}
}

/** How the engine last started: where, and how long it took from creation until it could take jobs. */
export interface EngineStart {
	mode: EngineMode
	readyMs: number
}

/** A `run` call waiting for, or getting, its answer. */
interface Call {
	request: JobRequest
	/** This call's own limit; a caller's "Try again" may pass a longer one. */
	timeLimitMs: number
	resolve(value: unknown): void
	reject(error: MathJobError): void
}

/** Sends maths jobs to the engine, one at a time, and settles each caller's promise. See the section above. */
export class MathHost {
	readonly #source: string
	readonly #platform: HostPlatform
	readonly #limits: HostLimits
	#thread: EngineThread | null = null
	#ready = false
	#startedAt = 0
	/** Set once a worker was refused: from then on the main thread runs the engine. */
	#workerRefused = false
	/** Set once the main thread couldn't run the engine either: every later job fails at once with this. */
	#unavailable: string | null = null
	#queue: Call[] = []
	#running: Call | null = null
	/** The running job's time limit, or the start-up limit while the thread starts. */
	#limitTimer: unknown = null
	#idleTimer: unknown = null
	#nextId = 1
	#disposed = false
	#lastStart: EngineStart | null = null

	/**
	 * @param source - the engine's whole code as script text (`virtual:math-worker`)
	 * @param platform - workers, timers, the clock and the console
	 * @param limits - the time limits; see `HostLimits`
	 */
	constructor(source: string, platform: HostPlatform, limits: HostLimits) {
		this.#source = source
		this.#platform = platform
		this.#limits = limits
	}

	/** Where the engine runs now, or will when next started. */
	get mode(): EngineMode {
		return this.#workerRefused ? 'main-thread' : 'worker'
	}

	/** The latest start-up of the engine, or null before the first one finishes. */
	get lastStart(): EngineStart | null {
		return this.#lastStart
	}

	/**
	 * @description Runs a job, starting the engine first when it isn't running.
	 * @param fn - the job's registered name, e.g. `mathjs.evaluate`
	 * @param args - its arguments; plain data only (they are structured-cloned)
	 * @param timeLimitMs - how long it may run; the host's own limit by default
	 * @returns the job's answer
	 * @throws MathJobError (as a rejection) with the reason the job has no answer
	 */
	run(fn: string, args: unknown[] = [], timeLimitMs = this.#limits.timeLimitMs): Promise<unknown> {
		if (this.#disposed) return Promise.reject(new MathJobError('stopped', 'The maths engine has stopped.'))
		if (this.#unavailable !== null) return Promise.reject(this.#unavailableError(this.#unavailable))
		return new Promise((resolve, reject) => {
			this.#queue.push({ request: { id: this.#nextId++, fn, args }, timeLimitMs, resolve, reject })
			this.#cancelIdle()
			this.#pump()
		})
	}

	/** Terminates the engine and rejects every job not yet answered ("stopped"). Later calls are rejected at once. */
	dispose() {
		this.#disposed = true
		const unanswered = [...(this.#running ? [this.#running] : []), ...this.#queue]
		this.#running = null
		this.#queue = []
		this.#stopThread()
		for (const call of unanswered) call.reject(new MathJobError('stopped', 'The maths engine has stopped.'))
	}

	/** Sends the next job when the engine is free, starting the engine first when there is none. */
	#pump() {
		if (this.#running || this.#queue.length === 0) return
		if (!this.#thread) return this.#startThread()
		if (!this.#ready) return

		const call = this.#queue.shift() as Call
		this.#running = call
		this.#limitTimer = this.#platform.setTimer(() => this.#timedOut(call), call.timeLimitMs)
		try {
			this.#thread.postMessage(call.request)
		} catch (error) {
			// Arguments structured clone refuses (a function, a class instance). Without this the job would
			// hold the engine until its time limit, and then a healthy worker would be terminated for it.
			if (!(error instanceof DOMException && error.name === 'DataCloneError')) throw error
			this.#clearLimit()
			this.#running = null
			call.reject(new MathJobError('failed', `The arguments of ${call.request.fn} can't be sent to the maths engine: ${error.message}`, { cause: error }))
			this.#next()
		}
	}

	/** Starts the engine: a worker unless one was refused, else the main-thread fallback. */
	#startThread() {
		const worker = this.#workerRefused ? null : this.#startWorker()
		const thread = worker ?? this.#platform.startMainThread(this.#source)

		this.#thread = thread
		this.#ready = false
		this.#startedAt = this.#platform.now()
		// A terminated thread's late messages must not settle calls sent to its successor.
		thread.onmessage = ({ data }) => {
			if (thread === this.#thread) this.#received(data)
		}
		thread.onerror = (event) => this.#threadFailed(event.message || 'an error with no message')
		this.#limitTimer = this.#platform.setTimer(() => this.#startTimedOut(), this.#limits.timeLimitMs)
	}

	/** A worker, or null (and the main thread from now on) when this platform refuses one. */
	#startWorker(): EngineThread | null {
		let worker: EngineThread | null
		try {
			worker = this.#platform.startWorker(this.#source)
		} catch (error) {
			// The documented refusals of `new Worker` (SecurityError, NetworkError, SyntaxError) are DOMExceptions.
			if (!(error instanceof DOMException)) throw error
			this.#fallBack(`the Worker constructor refused it (${error.name}: ${error.message})`)
			return null
		}
		if (!worker) this.#fallBack('this platform has no Web Workers or Blob URLs')
		return worker
	}

	/** Moves the engine to the main thread for the host's life, and says why. */
	#fallBack(reason: string) {
		this.#workerRefused = true
		this.#platform.warn(`Oxidian: maths runs on the main thread from now on, as the worker can't start: ${reason}`)
	}

	/** Handles one message from the current engine. */
	#received(message: WorkerMessage) {
		if (message.type === 'ready') {
			this.#clearLimit()
			this.#ready = true
			this.#lastStart = { mode: this.mode, readyMs: this.#platform.now() - this.#startedAt }
			return this.#pump()
		}

		// Only the running job has been sent to this thread, so the reply is its.
		const call = this.#running as Call
		this.#clearLimit()
		this.#running = null
		if (message.ok) call.resolve(message.value)
		else call.reject(new MathJobError('failed', message.error))
		this.#next()
	}

	/** The engine reported an error: a refusal while starting, or a crash while running. See the section above. */
	#threadFailed(reason: string) {
		const starting = !this.#ready
		const running = this.#running
		this.#running = null
		this.#stopThread()

		if (starting && !this.#workerRefused) {
			this.#fallBack(reason)
			return this.#pump()
		}
		if (starting) {
			this.#unavailable = reason
			this.#platform.warn(`Oxidian: maths is unavailable, as the main thread can't run the engine either: ${reason}`)
			for (const call of this.#queue.splice(0)) call.reject(this.#unavailableError(reason))
			return
		}
		running?.reject(new MathJobError('crashed', `The maths engine stopped while running ${running.request.fn}: ${reason}`))
		this.#next()
	}

	/** The engine didn't say it was ready in time: fail the waiting jobs; the next job tries again. */
	#startTimedOut() {
		this.#limitTimer = null
		const where = this.mode === 'worker' ? 'worker' : 'engine on the main thread'
		const reason = `the maths ${where} did not start within ${this.#limits.timeLimitMs / 1000} s`
		this.#stopThread()
		this.#platform.warn(`Oxidian: ${reason}; the next maths job tries again.`)
		for (const call of this.#queue.splice(0)) call.reject(new MathJobError('unavailable', `The maths engine isn't available: ${reason}.`))
	}

	/** The running job passed its time limit: give up on it and terminate the engine with it. */
	#timedOut(call: Call) {
		this.#limitTimer = null
		this.#running = null
		this.#stopThread()
		call.reject(new MathJobError('timeout', `Gave up on ${call.request.fn} after ${call.timeLimitMs / 1000} s.`))
		this.#next()
	}

	/** After a job settles: the next one, or (for a worker) the idle countdown when there's none. */
	#next() {
		if (this.#queue.length) return this.#pump()
		if (this.#thread && this.mode === 'worker') {
			this.#idleTimer = this.#platform.setTimer(() => this.#stopThread(), this.#limits.idleMs)
		}
	}

	/** The rejection for a job when the main thread can't run the engine. */
	#unavailableError(reason: string): MathJobError {
		return new MathJobError('unavailable', `The maths engine can't start here: ${reason}`)
	}

	/** Terminates the engine (if any) and cancels its timers. */
	#stopThread() {
		this.#clearLimit()
		this.#cancelIdle()
		this.#thread?.terminate()
		this.#thread = null
		this.#ready = false
	}

	/** These two cancel the time limit and the idle countdown; either may already have fired. */
	#clearLimit() {
		if (this.#limitTimer !== null) this.#platform.clearTimer(this.#limitTimer)
		this.#limitTimer = null
	}

	#cancelIdle() {
		if (this.#idleTimer !== null) this.#platform.clearTimer(this.#idleTimer)
		this.#idleTimer = null
	}
}
