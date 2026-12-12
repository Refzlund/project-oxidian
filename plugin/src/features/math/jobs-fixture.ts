/*
	──────────────────────────────
	   A maths engine for tests (tests only)
	──────────────────────────────
	The real host (`engines/host.ts`) and job cache (`jobs.ts`), installed as the plugin installs them,
	over a worker the test answers by hand and a clock it moves on by hand. `MATHJS.EVALUATE` is added
	to the formula library, so a note, a cell or a drawing can run a job.
*/

import type { JobRequest, WorkerMessage } from './worker/protocol'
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
