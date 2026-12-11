import { describe, expect, test } from 'bun:test'
import type { JobRequest, WorkerMessage } from '../worker/protocol'
import { MathHost, MathJobError, type EngineThread, type HostPlatform } from './host'

/** A thread the test drives by hand: it records what the host sends and answers when told to. */
class FakeThread implements EngineThread {
	posted: JobRequest[] = []
	terminated = false
	onmessage: ((event: { data: WorkerMessage }) => void) | null = null
	onerror: ((event: { message?: string }) => void) | null = null

	constructor(readonly kind: 'worker' | 'main-thread') {}

	postMessage(message: JobRequest) {
		this.posted.push(message)
	}
	terminate() {
		this.terminated = true
	}
	ready() {
		this.onmessage?.({ data: { type: 'ready' } })
	}
	/** Answers the latest job. */
	answer(value: unknown) {
		const { id } = this.posted.at(-1) as JobRequest
		this.onmessage?.({ data: { type: 'result', id, ok: true, value } })
	}
	/** Fails the latest job, as a job that threw. */
	fail(error: string) {
		const { id } = this.posted.at(-1) as JobRequest
		this.onmessage?.({ data: { type: 'result', id, ok: false, error } })
	}
	crash(message: string) {
		this.onerror?.({ message })
	}
}

/** A platform with a hand-advanced clock; `workers: false` is a platform with no Web Workers. */
function fakePlatform({ workers = true } = {}) {
	let time = 0
	let nextHandle = 1
	const timers = new Map<number, { at: number; callback: () => void }>()
	const threads: FakeThread[] = []

	const platform: HostPlatform = {
		startWorker() {
			if (!workers) return null
			const thread = new FakeThread('worker')
			threads.push(thread)
			return thread
		},
		startMainThread() {
			const thread = new FakeThread('main-thread')
			threads.push(thread)
			return thread
		},
		setTimer(callback, ms) {
			const handle = nextHandle++
			timers.set(handle, { at: time + ms, callback })
			return handle
		},
		clearTimer(handle) {
			timers.delete(handle as number)
		},
		now: () => time
	}

	/** Moves the clock on, firing due timers in order. */
	const advance = (ms: number) => {
		const until = time + ms
		for (;;) {
			const due = [...timers].filter(([, timer]) => timer.at <= until).sort(([, a], [, b]) => a.at - b.at)[0]
			if (!due) break
			timers.delete(due[0])
			time = due[1].at
			due[1].callback()
		}
		time = until
	}

	return { platform, threads, advance, pendingTimers: () => timers.size }
}

const limits = { timeLimitMs: 10_000, idleMs: 120_000 }

/** Settles a promise into a value the test can inspect without awaiting forever. */
function track(promise: Promise<unknown>) {
	const state: { value?: unknown; error?: MathJobError; settled: boolean } = { settled: false }
	promise.then(
		(value) => Object.assign(state, { value, settled: true }),
		(error) => Object.assign(state, { error, settled: true })
	)
	return state
}

/** Lets promise callbacks run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('MathHost', () => {
	test('starts no engine until the first job, then sends it once the engine is ready', async () => {
		const { platform, threads, advance } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		expect(threads).toHaveLength(0)

		const call = track(host.run('mathjs.evaluate', ['1 + 1']))
		expect(threads).toHaveLength(1)
		expect(threads[0].posted).toHaveLength(0)

		advance(40)
		threads[0].ready()
		expect(threads[0].posted).toEqual([{ id: 1, fn: 'mathjs.evaluate', args: ['1 + 1'] }])
		expect(host.lastStart).toEqual({ mode: 'worker', readyMs: 40 })

		threads[0].answer('2')
		await flush()
		expect(call).toEqual({ value: '2', settled: true })
	})

	test('a job that throws rejects with its message; the engine carries on', async () => {
		const { platform, threads } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		const failing = track(host.run('nerdamer.evaluate', ['((']))
		threads[0].ready()
		threads[0].fail('Unexpected end of input')
		await flush()
		expect(failing.error).toBeInstanceOf(MathJobError)
		expect(failing.error?.reason).toBe('failed')
		expect(failing.error?.message).toBe('Unexpected end of input')

		const next = track(host.run('mathjs.evaluate', ['2']))
		threads[0].answer('2')
		await flush()
		expect(next.value).toBe('2')
		expect(threads).toHaveLength(1)
		expect(threads[0].terminated).toBe(false)
	})

	test('sends one job at a time, in order', async () => {
		const { platform, threads } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		const first = track(host.run('a'))
		const second = track(host.run('b'))
		threads[0].ready()
		expect(threads[0].posted.map((job) => job.fn)).toEqual(['a'])

		threads[0].answer(1)
		expect(threads[0].posted.map((job) => job.fn)).toEqual(['a', 'b'])
		threads[0].answer(2)
		await flush()
		expect([first.value, second.value]).toEqual([1, 2])
	})

	test('a job past its time limit is rejected, the engine terminated, and the next job gets a fresh one', async () => {
		const { platform, threads, advance } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		const slow = track(host.run('nerdamer.evaluate', ['integrate(…)']))
		const queued = track(host.run('mathjs.evaluate', ['1']))
		threads[0].ready()

		advance(9_999)
		await flush()
		expect(slow.settled).toBe(false)
		advance(1)
		await flush()
		expect(slow.error?.reason).toBe('timeout')
		expect(slow.error?.message).toBe('Gave up on nerdamer.evaluate after 10 s.')
		expect(threads[0].terminated).toBe(true)

		// The job waiting behind it wasn't lost with the old engine.
		expect(threads).toHaveLength(2)
		threads[1].ready()
		expect(threads[1].posted.map((job) => job.fn)).toEqual(['mathjs.evaluate'])
		threads[1].answer('1')
		await flush()
		expect(queued.value).toBe('1')
	})

	test("a job's own longer limit (Try again) is honoured", async () => {
		const { platform, threads, advance } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		const call = track(host.run('nerdamer.evaluate', ['x'], 20_000))
		threads[0].ready()
		advance(15_000)
		threads[0].answer('x')
		await flush()
		expect(call.value).toBe('x')
	})

	test('an answer from a terminated engine is ignored', async () => {
		const { platform, threads, advance } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		const slow = track(host.run('slow'))
		threads[0].ready()
		advance(10_000)
		const next = track(host.run('next'))
		threads[1].ready()

		// The old thread answers late (as a main-thread job would); it must not settle the new call.
		threads[0].onmessage?.({ data: { type: 'result', id: 2, ok: true, value: 'stale' } })
		await flush()
		expect(slow.error?.reason).toBe('timeout')
		expect(next.settled).toBe(false)
	})

	test('terminates the engine after 2 minutes idle, and starts it again for the next job', async () => {
		const { platform, threads, advance } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		track(host.run('a'))
		threads[0].ready()
		threads[0].answer(1)

		advance(119_999)
		expect(threads[0].terminated).toBe(false)
		advance(1)
		expect(threads[0].terminated).toBe(true)

		const later = track(host.run('b'))
		expect(threads).toHaveLength(2)
		threads[1].ready()
		threads[1].answer(2)
		await flush()
		expect(later.value).toBe(2)
	})

	test('a new job cancels the idle countdown', () => {
		const { platform, threads, advance } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		track(host.run('a'))
		threads[0].ready()
		threads[0].answer(1)
		advance(100_000)
		track(host.run('b'))
		threads[0].answer(2)
		// 200 s after the first answer, but only 100 s after the second.
		advance(100_000)
		expect(threads[0].terminated).toBe(false)
		expect(threads).toHaveLength(1)
	})

	test('a crash while running fails that job and restarts the engine for the next', async () => {
		const { platform, threads } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		const crashed = track(host.run('a'))
		const queued = track(host.run('b'))
		threads[0].ready()
		threads[0].crash('out of memory')
		await flush()
		expect(crashed.error?.reason).toBe('failed')
		expect(crashed.error?.message).toBe('The maths engine stopped while running a: out of memory')
		expect(threads[0].terminated).toBe(true)

		expect(threads[1].kind).toBe('worker')
		threads[1].ready()
		threads[1].answer('b')
		await flush()
		expect(queued.value).toBe('b')
	})

	test('dispose rejects every unanswered job and terminates the engine', async () => {
		const { platform, threads, pendingTimers } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		const running = track(host.run('a'))
		const queued = track(host.run('b'))
		threads[0].ready()
		host.dispose()
		await flush()
		expect(running.error?.reason).toBe('stopped')
		expect(queued.error?.reason).toBe('stopped')
		expect(threads[0].terminated).toBe(true)
		expect(pendingTimers()).toBe(0)

		const after = track(host.run('c'))
		await flush()
		expect(after.error?.reason).toBe('stopped')
	})
})

describe('MathHost falls back to the main thread', () => {
	test('where the platform has no Web Workers', async () => {
		const { platform, threads } = fakePlatform({ workers: false })
		const host = new MathHost('source', platform, limits)
		const call = track(host.run('mathjs.evaluate', ['1']))
		expect(threads.map((thread) => thread.kind)).toEqual(['main-thread'])
		expect(host.mode).toBe('main-thread')

		threads[0].ready()
		threads[0].answer('1')
		await flush()
		expect(call.value).toBe('1')
		expect(host.lastStart?.mode).toBe('main-thread')
	})

	test('when the worker fails before it is ready, and stays there for later starts', async () => {
		const { platform, threads, advance } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		const call = track(host.run('mathjs.evaluate', ['1']))
		threads[0].crash('Refused to create a worker from blob:')
		expect(threads[0].terminated).toBe(true)
		expect(threads[1].kind).toBe('main-thread')

		threads[1].ready()
		expect(threads[1].posted.map((job) => job.fn)).toEqual(['mathjs.evaluate'])
		threads[1].answer('1')
		await flush()
		expect(call.value).toBe('1')

		advance(120_000)
		track(host.run('again'))
		expect(threads[2].kind).toBe('main-thread')
	})

	test('when the worker never says it is ready', () => {
		const { platform, threads, advance } = fakePlatform()
		const host = new MathHost('source', platform, limits)
		track(host.run('a'))
		advance(10_000)
		expect(threads[0].terminated).toBe(true)
		expect(threads[1].kind).toBe('main-thread')
	})

	test('and reports the engine unavailable when the main thread cannot start it either', async () => {
		const { platform, threads } = fakePlatform({ workers: false })
		const host = new MathHost('source', platform, limits)
		const call = track(host.run('a'))
		threads[0].crash('EvalError: unsafe-eval is not allowed')
		await flush()
		expect(call.error?.reason).toBe('unavailable')
		expect(call.error?.message).toBe("The maths engine can't start here: EvalError: unsafe-eval is not allowed")
	})
})
