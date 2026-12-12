/*
	──────────────────────────────
	   A maths engine for tests (tests only)
	──────────────────────────────
	The real host (`engines/host.ts`) and job cache (`jobs.ts`), installed as the plugin installs them,
	over a worker the test answers by hand and a clock it moves on by hand. `MATHJS.EVALUATE` is added
	to the formula library, so a note, a cell or a drawing can run a job.

	`inProcessEngine` is the other way round: the real jobs answer, on the test's thread, a turn later.

	→ GOTCHA: this file is not a test file, so it may not import the worker's code or a job file by value
	  (`libraries.test.ts`); the test hands `inProcessEngine` the serving step, which it may import.
*/

import type { JobRequest, JobScope, WorkerMessage } from './worker/protocol'
import { MathHost, type EngineThread, type HostPlatform } from './engines/host'
import { installFunction, mathjsEvaluate } from './job-function'
import { installMathJobs, MathJobs } from './jobs'

/** A worker the test drives: it records the jobs it is sent and answers when told. */
class HandWorker implements EngineThread {
	posted: JobRequest[] = []
	onmessage: ((event: { data: WorkerMessage }) => void) | null = null
	onerror: ((event: { message?: string }) => void) | null = null
	ready = false

	postMessage(message: JobRequest) {
		this.posted.push(structuredClone(message))
	}
	terminate() {}
	send(data: WorkerMessage) {
		this.onmessage?.({ data })
	}
}

/**
 * @description Installs a maths engine answered by hand; `dispose` removes it again (call it in `afterEach`/`afterAll`).
 * @param timeLimitMs - the host's time limit: past it, an answer gives up
 */
export function mathJobsFixture(timeLimitMs = 10_000) {
	let time = 0
	let nextHandle = 1
	const timers = new Map<number, { at: number; callback: () => void }>()
	const workers: HandWorker[] = []
	const platform: HostPlatform = {
		startWorker() {
			const worker = new HandWorker()
			workers.push(worker)
			return worker
		},
		startMainThread: () => {
			throw new Error('The test engine always has a worker.')
		},
		setTimer(callback, ms) {
			timers.set(nextHandle, { at: time + ms, callback })
			return nextHandle++
		},
		clearTimer: (handle) => void timers.delete(handle as number),
		now: () => time,
		warn: () => {}
	}
	const host = new MathHost('', platform, { timeLimitMs, idleMs: 60 * 60 * 1000 })
	const jobs = new MathJobs(host, platform, { timeLimitMs })
	const removals = [installMathJobs(jobs), installFunction(mathjsEvaluate)]

	/** The worker running now, told it is ready (so the host sends it the waiting job). */
	const worker = () => {
		const current = workers.at(-1)
		if (!current) throw new Error('No maths job was asked for.')
		if (!current.ready) {
			current.ready = true
			current.send({ type: 'ready' })
		}
		return current
	}

	return {
		jobs,
		/** Moves the clock on, firing due timers in order (the quiet period, the time limit). */
		advance(ms: number) {
			const until = time + ms
			for (;;) {
				const due = [...timers].filter(([, timer]) => timer.at <= until).sort(([, a], [, b]) => a.at - b.at)[0]
				if (!due) break
				timers.delete(due[0])
				time = due[1].at
				due[1].callback()
			}
			time = until
		},
		/** Every job the engine was sent, in order, as `fn(args)` text. */
		sent: () => workers.flatMap((w) => w.posted.map((request) => `${request.fn}(${request.args.map((a) => JSON.stringify(a)).join(', ')})`)),
		/** Starts the engine, so the job asked for is running (and its time limit counting). */
		start() {
			worker()
		},
		/** Answers the job running now with `value`, and waits for the answer to reach the cache. */
		async answer(value: unknown) {
			const current = worker()
			const request = current.posted.at(-1)
			if (!request) throw new Error('The engine is running no job.')
			current.send({ type: 'result', id: request.id, ok: true, value })
			await Bun.sleep(0)
		},
		dispose() {
			for (const remove of removals) remove()
			jobs.dispose()
			host.dispose()
		}
	}
}

/** A worker that runs real jobs on this thread, a turn later, its messages cloned as a real worker's are. */
class InProcessWorker implements EngineThread {
	onmessage: ((event: { data: WorkerMessage }) => void) | null = null
	onerror: ((event: { message?: string }) => void) | null = null
	readonly #scope: JobScope = {
		onmessage: null,
		postMessage: (message) => {
			const data = structuredClone(message)
			setTimeout(() => this.onmessage?.({ data }))
		}
	}

	constructor(serveOn: (scope: JobScope) => void) {
		serveOn(this.#scope)
	}

	postMessage(request: JobRequest) {
		const data = structuredClone(request)
		setTimeout(() => void this.#scope.onmessage?.({ data }))
	}

	terminate() {
		this.#scope.onmessage = null
	}
}

/**
 * @description Installs a maths engine whose answers come from the real jobs (`engines/jobs/*`), run on the
 * test's thread behind a structured clone, so an answer arrives later exactly as in Obsidian. Call
 * `dispose` in `afterAll`.
 * @param serveOn - starts the jobs answering on the scope it is given, e.g.
 *   `(scope) => serve(scope, jobTable([nerdamerJobs]))`
 */
export function inProcessEngine(serveOn: (scope: JobScope) => void): { dispose(): void } {
	const platform: HostPlatform = {
		startWorker: () => new InProcessWorker(serveOn),
		startMainThread: () => {
			throw new Error('The test engine always has a worker.')
		},
		setTimer: (callback, ms) => setTimeout(callback, ms),
		clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
		now: () => performance.now(),
		warn: () => {}
	}
	const host = new MathHost('', platform, { timeLimitMs: 30_000, idleMs: 60 * 60 * 1000 })
	const jobs = new MathJobs(host, platform, { timeLimitMs: 30_000 })
	const uninstall = installMathJobs(jobs)
	return {
		dispose() {
			uninstall()
			jobs.dispose()
			host.dispose()
		}
	}
}
