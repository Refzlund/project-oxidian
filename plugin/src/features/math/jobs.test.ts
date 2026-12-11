import { describe, expect, test } from 'bun:test'
import { MathJobError } from './engines/host'
import { estimatedBytes, jobKey, MathJobs, type JobAnswer, type JobRunner } from './jobs'
import { isRich } from './value'

/*
	The job cache against a runner the test answers by hand, and a clock it moves on by hand.
*/

/** One `run` call the test hasn't answered yet. */
interface Run {
	fn: string
	args: unknown[]
	timeLimitMs: number | undefined
	resolve(value: unknown): void
	reject(error: unknown): void
}

/** A runner recording each run, plus timers the test fires with `advance`. */
function setup(options: { maxEntries?: number; maxResultBytes?: number; maxTotalBytes?: number } = {}) {
	const runs: Run[] = []
	const runner: JobRunner = {
		run: (fn, args, timeLimitMs) => new Promise((resolve, reject) => runs.push({ fn, args, timeLimitMs, resolve, reject }))
	}
	let time = 0
	let nextHandle = 1
	const timers = new Map<number, { at: number; callback: () => void }>()
	const jobs = new MathJobs(
		runner,
		{
			setTimer(callback, ms) {
				const handle = nextHandle++
				timers.set(handle, { at: time + ms, callback })
				return handle
			},
			clearTimer: (handle) => void timers.delete(handle as number)
		},
		{ timeLimitMs: 10_000, ...options }
	)
	let changes = 0
	jobs.onChange(() => changes++)
	/** Moves the clock on, firing due timers. */
	const advance = (ms: number) => {
		time += ms
		for (const [handle, timer] of [...timers]) {
			if (timer.at > time) continue
			timers.delete(handle)
			timer.callback()
		}
	}
	/** Lets a settled run's promise reach the cache. */
	const settled = () => Bun.sleep(0)
	return { jobs, runs, advance, settled, changes: () => changes }
}

const pendingKey = (answer: JobAnswer) => ('job' in answer ? answer.job.key : null)

describe('a job key', () => {
	test('is the job and the canonical text of its arguments, bigints included', () => {
		expect(jobKey('mathjs.evaluate', ['2+2'])).toBe('mathjs.evaluate["2+2"]')
		expect(jobKey('f', [1n, 'a'])).not.toBe(jobKey('f', [1, 'a']))
		expect(jobKey('f', [1, 2])).not.toBe(jobKey('g', [1, 2]))
	})
})

describe('a miss and a hit', () => {
	test('a new job is posted and answers pending, quiet at first; asking again posts nothing', () => {
		const { jobs, runs } = setup()
		const first = jobs.result('mathjs.evaluate', ['2+2'])
		expect(first).toEqual({ state: 'working', job: { key: 'mathjs.evaluate["2+2"]', state: 'working', quiet: true }, message: expect.any(String) })
		expect(runs.map((run) => [run.fn, run.args, run.timeLimitMs])).toEqual([['mathjs.evaluate', ['2+2'], 10_000]])
		jobs.result('mathjs.evaluate', ['2+2'])
		expect(runs).toHaveLength(1)
	})

	test('once answered, the answer comes back at once, and listeners heard of it', async () => {
		const { jobs, runs, settled, changes } = setup()
		jobs.result('mathjs.evaluate', ['2+2'])
		runs[0].resolve('4')
		await settled()
		expect(changes()).toBe(1)
		expect(jobs.result('mathjs.evaluate', ['2+2'])).toEqual({ state: 'done', value: '4' })
		expect(runs).toHaveLength(1)
	})

	test('a rich value that crossed the worker is marked again', async () => {
		const { jobs, runs, settled } = setup()
		jobs.result('exact.third', [])
		runs[0].resolve(structuredClone({ kind: 'exact', num: 1n, den: 3n }))
		await settled()
		const answer = jobs.result('exact.third', [])
		expect(answer.state === 'done' && isRich(answer.value)).toBe(true)
	})

	test('after the quiet period it shows "working…", and listeners hear that; a fast answer never does', async () => {
		const { jobs, runs, advance, settled, changes } = setup()
		jobs.result('slow', [])
		advance(149)
		expect(changes()).toBe(0)
		advance(1)
		expect(changes()).toBe(1)
		expect(jobs.result('slow', [])).toMatchObject({ state: 'working', job: { state: 'working' } })
		expect(jobs.result('slow', [])).not.toMatchObject({ job: { quiet: true } })

		jobs.result('fast', [])
		runs[1].resolve(1)
		await settled()
		advance(500)
		expect(changes()).toBe(2)
	})
})

describe('eviction', () => {
	test('the least recently used answer goes first; a hit makes an answer recent', async () => {
		const { jobs, runs, settled } = setup({ maxEntries: 2 })
		jobs.result('a', [])
		jobs.result('b', [])
		runs[0].resolve(1)
		runs[1].resolve(2)
		await settled()
		jobs.result('a', [])
		jobs.result('c', [])
		runs[2].resolve(3)
		await settled()
		expect(jobs.result('a', [])).toEqual({ state: 'done', value: 1 })
		expect(jobs.result('c', [])).toEqual({ state: 'done', value: 3 })
		expect(runs).toHaveLength(3)
		// b was evicted: asking again posts it again.
		expect(jobs.result('b', []).state).toBe('working')
		expect(runs).toHaveLength(4)
	})

	test('a job still working is never evicted, so its answer is there when the note asks again', async () => {
		const { jobs, runs, settled } = setup({ maxEntries: 1 })
		jobs.result('a', [])
		jobs.result('b', [])
		expect(jobs.size).toBe(2)
		runs[0].resolve(1)
		await settled()
		expect(jobs.result('a', [])).toEqual({ state: 'done', value: 1 })
	})

	test('answers are kept within a size budget', async () => {
		const { jobs, runs, settled } = setup({ maxTotalBytes: 3000 })
		jobs.result('a', [])
		jobs.result('b', [])
		runs[0].resolve('x'.repeat(1000))
		runs[1].resolve('y'.repeat(1000))
		await settled()
		expect(jobs.size).toBe(1)
		expect(jobs.result('b', []).state).toBe('done')
	})

	test('an answer too large to keep is kept as a small failure, not dropped (which would post it for ever)', async () => {
		const { jobs, runs, settled } = setup({ maxResultBytes: 1000 })
		jobs.result('big', [])
		runs[0].resolve('z'.repeat(5000))
		await settled()
		expect(jobs.result('big', [])).toEqual({ state: 'failed', error: expect.stringContaining('too large') })
		expect(runs).toHaveLength(1)
	})

	test('a size estimate stops counting past its limit', () => {
		expect(estimatedBytes('ab')).toBe(20)
		expect(estimatedBytes([[1, 2]])).toBe(16 + 8 + 16 + 16 + 8 + 8)
		// Past the limit on the list alone: its million texts are never counted (nor spread onto the call stack).
		expect(estimatedBytes(Array.from({ length: 1e6 }, () => 'long text'), 1000)).toBe(16 + 8e6)
	})
})

describe('failing and giving up', () => {
	test('a job that threw has failed, with its error, and is not run again', async () => {
		const { jobs, runs, settled } = setup()
		jobs.result('bad', ['x'])
		runs[0].reject(new MathJobError('failed', 'Undefined symbol x'))
		await settled()
		expect(jobs.result('bad', ['x'])).toEqual({ state: 'failed', error: 'Undefined symbol x' })
		expect(runs).toHaveLength(1)
	})

	test('past the time limit it gave up, and stays given up until its inputs change', async () => {
		const { jobs, runs, settled } = setup()
		jobs.result('integral', [1])
		runs[0].reject(new MathJobError('timeout', 'Gave up on integral after 10 s.'))
		await settled()
		const answer = jobs.result('integral', [1])
		expect(answer).toEqual({ state: 'gave-up', job: { key: 'integral[1]', state: 'gave-up' }, message: 'Gave up after 10 s.' })
		expect(runs).toHaveLength(1)
		// New inputs: a new job.
		expect(jobs.result('integral', [2]).state).toBe('working')
		expect(runs).toHaveLength(2)
	})

	test('an engine that did not start gives up too, so it can be tried again', async () => {
		const { jobs, runs, settled } = setup()
		jobs.result('a', [])
		runs[0].reject(new MathJobError('unavailable', 'The maths engine isn’t available: the worker did not start.'))
		await settled()
		expect(jobs.result('a', [])).toMatchObject({ state: 'gave-up', message: expect.stringContaining('did not start') })
	})

	test('Try again runs it with double the time, shows "working…" at once, and can give up again', async () => {
		const { jobs, runs, settled, changes } = setup()
		const key = pendingKey(jobs.result('integral', [1]))!
		runs[0].reject(new MathJobError('timeout', 'x'))
		await settled()
		const before = changes()

		expect(jobs.retry(key)).toBe(true)
		expect(changes()).toBe(before + 1)
		expect(runs[1].timeLimitMs).toBe(20_000)
		expect(jobs.result('integral', [1])).toEqual({ state: 'working', job: { key, state: 'working' }, message: expect.any(String) })

		runs[1].reject(new MathJobError('timeout', 'x'))
		await settled()
		expect(jobs.result('integral', [1])).toMatchObject({ state: 'gave-up', message: 'Gave up after 20 s.' })
		jobs.retry(key)
		expect(runs[2].timeLimitMs).toBe(40_000)
		runs[2].resolve('done at last')
		await settled()
		expect(jobs.result('integral', [1])).toEqual({ state: 'done', value: 'done at last' })
	})

	test('Try again does nothing for an answer that did not give up', async () => {
		const { jobs, runs, settled } = setup()
		const key = pendingKey(jobs.result('a', []))!
		expect(jobs.retry(key)).toBe(false)
		runs[0].resolve(1)
		await settled()
		expect(jobs.retry(key)).toBe(false)
		expect(jobs.retry('no such key')).toBe(false)
		expect(runs).toHaveLength(1)
	})

	test('a stopped host ends the job quietly; asking again later posts it again', async () => {
		const { jobs, runs, settled, changes } = setup()
		jobs.result('a', [])
		runs[0].reject(new MathJobError('stopped', 'The maths engine has stopped.'))
		await settled()
		expect(changes()).toBe(0)
		expect(jobs.size).toBe(0)
	})

	test('after dispose nothing is posted or heard', async () => {
		const { jobs, runs, settled, changes } = setup()
		jobs.result('a', [])
		jobs.dispose()
		runs[0].resolve(1)
		await settled()
		expect(changes()).toBe(0)
		expect(jobs.result('a', [])).toEqual({ state: 'failed', error: expect.any(String) })
		expect(runs).toHaveLength(1)
	})
})
