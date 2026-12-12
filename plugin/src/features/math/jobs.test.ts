import { describe, expect, test } from 'bun:test'
import { MathJobError } from './engines/host'
import { estimatedBytes, jobKey, jobWatch, MathJobs, notePending, watching, type JobAnswer, type JobRunner } from './jobs'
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
function setup(options: { maxEntries?: number; maxResultBytes?: number; maxTotalBytes?: number; maxWorking?: number } = {}) {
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
	/** The keys each change named, in order. */
	const changed: string[][] = []
	jobs.onChange((keys) => {
		changes++
		changed.push([...keys].sort())
	})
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
	return { jobs, runs, advance, settled, changes: () => changes, changed }
}

const pendingKey = (answer: JobAnswer) => ('job' in answer ? answer.job.key : null)

describe('a job key', () => {
	test('is the job and the canonical text of its arguments, bigints included', () => {
		expect(jobKey('mathjs.evaluate', ['2+2'])).toBe('mathjs.evaluate["2+2"]')
		expect(jobKey('f', [1n, 'a'])).not.toBe(jobKey('f', [1, 'a']))
		expect(jobKey('f', [1, 2])).not.toBe(jobKey('g', [1, 2]))
	})

	test('tells apart what JSON merges: NaN, ±Infinity and null; -0 and 0; a bigint and the text of its digits', () => {
		const keys = [NaN, Infinity, -Infinity, null, -0, 0, 3n, '3n', '3', 3].map((value) => jobKey('f', [value]))
		expect(new Set(keys).size).toBe(keys.length)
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

describe('settling counts as use', () => {
	test('an answer that arrived after a long run is kept over one used since it was asked for', async () => {
		const { jobs, runs, settled } = setup({ maxEntries: 2 })
		jobs.result('slow', [])
		jobs.result('quick', [])
		runs[1].resolve('q')
		await settled()
		jobs.result('quick', [])
		runs[0].resolve('s')
		await settled()
		// A third answer evicts one: the one used least recently, which is "quick", not "slow" (just arrived).
		jobs.result('third', [])
		expect(jobs.result('slow', [])).toEqual({ state: 'done', value: 's' })
		expect(runs).toHaveLength(3)
	})
})

describe('what changed', () => {
	test('listeners hear the key that settled, stopped being quiet or was tried again', async () => {
		const { jobs, runs, settled, advance, changed } = setup()
		const key = pendingKey(jobs.result('a', [1]))!
		advance(150)
		runs[0].reject(new MathJobError('timeout', 'x'))
		await settled()
		jobs.retry(key)
		expect(changed).toEqual([[key], [key], [key]])
	})
})

describe('a crash and Try again', () => {
	test('an engine that crashed while running the job gives up (it may work again), not a cached failure', async () => {
		const { jobs, runs, settled } = setup()
		const key = pendingKey(jobs.result('a', []))!
		runs[0].reject(new MathJobError('crashed', 'The maths engine stopped while running a: out of memory'))
		await settled()
		expect(jobs.result('a', [])).toMatchObject({ state: 'gave-up', message: expect.stringContaining('out of memory') })
		expect(jobs.retry(key)).toBe(true)
		expect(runs).toHaveLength(2)
	})

	test('Try again on an answer that gave up and was evicted since posts it at the next ask, with double its time', async () => {
		const { jobs, runs, settled } = setup({ maxEntries: 1 })
		const key = pendingKey(jobs.result('a', []))!
		runs[0].reject(new MathJobError('timeout', 'x'))
		await settled()
		jobs.result('b', [])
		runs[1].resolve(1)
		await settled()
		expect(jobs.size).toBe(1)
		expect(jobs.retry(key)).toBe(true)
		expect(jobs.result('a', [])).toMatchObject({ state: 'working', job: { state: 'working' } })
		expect(jobs.result('a', [])).not.toMatchObject({ job: { quiet: true } })
		expect(runs[2].timeLimitMs).toBe(20_000)
	})

	test('"Try again maths that gave up" tries every one again', async () => {
		const { jobs, runs, settled } = setup()
		jobs.result('a', [])
		jobs.result('b', [])
		jobs.result('c', [])
		runs[0].reject(new MathJobError('timeout', 'x'))
		runs[1].reject(new MathJobError('timeout', 'x'))
		runs[2].resolve(3)
		await settled()
		expect(jobs.retryAll()).toBe(2)
		expect(runs.slice(3).map((run) => run.fn)).toEqual(['a', 'b'])
	})
})

describe('watching an evaluation', () => {
	test('records the pending answers it asked for, and pending values it read, in every watch running', async () => {
		const { jobs, runs, settled } = setup()
		const outer = jobWatch()
		const inner = jobWatch()
		watching(outer, () => {
			jobs.result('a', [])
			watching(inner, () => notePending({ key: 'read', state: 'working' }, 'Working on the answer…'))
		})
		expect([...outer.waiting].sort()).toEqual(['a[]', 'read'])
		expect([...inner.waiting]).toEqual(['read'])
		expect(outer.first?.job.key).toBe('a[]')

		runs[0].resolve(1)
		await settled()
		const after = jobWatch()
		watching(after, () => jobs.result('a', []))
		expect(after.waiting.size).toBe(0)
	})

	test('posts at most its budget of new jobs; the rest wait, and listeners hear them when a job settles', async () => {
		const { jobs, runs, settled, changed } = setup()
		const watch = jobWatch(2)
		const answers = watching(watch, () => ['a', 'b', 'c'].map((fn) => jobs.result(fn, [])))
		expect(runs.map((run) => run.fn)).toEqual(['a', 'b'])
		expect(answers[2]).toMatchObject({ state: 'working', job: { key: 'c[]' } })
		expect([...watch.waiting].sort()).toEqual(['a[]', 'b[]', 'c[]'])
		runs[0].resolve(1)
		await settled()
		expect(changed.at(-1)).toEqual(['a[]', 'c[]'])
		// Asked again (a new run of the evaluation), it is posted now.
		watching(jobWatch(2), () => jobs.result('c', []))
		expect(runs.map((run) => run.fn)).toEqual(['a', 'b', 'c'])
	})

	test('no more than `maxWorking` jobs run or wait in the engine at once', async () => {
		const { jobs, runs, settled } = setup({ maxWorking: 2 })
		for (const fn of ['a', 'b', 'c']) jobs.result(fn, [])
		expect(runs).toHaveLength(2)
		runs[0].resolve(1)
		await settled()
		jobs.result('c', [])
		expect(runs).toHaveLength(3)
	})

	test('an evaluation needing more answers at once than the cache can keep still finishes', async () => {
		// The probe: 12 answers, asked one per run (it stops at the first pending, as a plot does), from a cache
		// keeping 8, so 4 per evaluation. Without the limit it would evict its own answers for ever.
		const { jobs, runs, settled } = setup({ maxEntries: 8 })
		let rounds = 0
		let outcome: JobAnswer[] = []
		for (; rounds < 100; rounds++) {
			const watch = jobWatch()
			outcome = watching(watch, () => {
				const answers: JobAnswer[] = []
				for (let i = 0; i < 12; i++) {
					if (watch.first) break
					answers.push(jobs.result('point', [i]))
				}
				return answers
			})
			if (!watch.first) break
			// Each run posts one job: answer it.
			const latest = runs[rounds]
			latest.resolve(Number(latest.args[0]) * 10)
			await settled()
		}
		expect(rounds).toBeLessThan(10)
		expect(outcome.slice(0, 4)).toEqual([0, 10, 20, 30].map((value) => ({ state: 'done', value })))
		expect(outcome.slice(4).every((answer) => answer.state === 'failed')).toBe(true)
		expect(runs).toHaveLength(4)
	})

	test('an evaluation needing larger answers at once than the size budget keeps still finishes', async () => {
		// The probe: 20 answers of about 900 bytes, all asked in every run (as COUNT over them does), from a cache
		// keeping 10 kB. Counting only entries, it evicted its own answers for ever (466 jobs in 50 runs).
		const { jobs, runs, settled } = setup({ maxTotalBytes: 10_000 })
		const answered = new Set<number>()
		let rounds = 0
		let watch = jobWatch()
		for (; rounds < 50; rounds++) {
			watch = jobWatch()
			watching(watch, () => {
				for (let i = 0; i < 20; i++) jobs.result('big', [i])
			})
			if (!watch.first) break
			// Every job posted and not yet answered: answer it now.
			for (const [index, run] of runs.entries()) {
				if (answered.has(index)) continue
				answered.add(index)
				run.resolve('x'.repeat(440))
			}
			await settled()
		}
		expect(rounds).toBeLessThan(6)
		expect(runs.length).toBeLessThan(30)
	})

	test('the shipped limits: an evaluation posts 16 new jobs at most, 64 jobs run at once, 16 MB is kept', () => {
		// (The defaults, unset here on purpose: a change to any is a change to what ships.)
		const { jobs, runs } = setup()
		expect(jobs.watchBytes).toBe(8_000_000)
		expect(jobs.watchCapacity).toBe(256)
		const first = jobWatch()
		watching(first, () => {
			for (let i = 0; i < 20; i++) jobs.result('one', [i])
		})
		expect(runs).toHaveLength(16)
		for (let watch = 0; watch < 5; watch++) {
			watching(jobWatch(), () => {
				for (let i = 0; i < 16; i++) jobs.result(`more${watch}`, [i])
			})
		}
		expect(runs).toHaveLength(64)
	})

	test('a miss held back is quiet at first, as a posted job is, and listeners hear when it stops being', () => {
		const { jobs, runs, advance, changed } = setup({ maxWorking: 1 })
		jobs.result('a', [])
		advance(100)
		expect(jobs.result('b', [])).toMatchObject({ state: 'working', job: { key: 'b[]', quiet: true } })
		expect(runs).toHaveLength(1)
		// a stops being quiet at 150 ms (listeners hear b with it, as every held-back miss); b, held back at
		// 100 ms, is still quiet then, and stops being at 250 ms, which listeners hear on its own.
		advance(50)
		expect(jobs.result('b', [])).toMatchObject({ job: { quiet: true } })
		changed.length = 0
		advance(100)
		expect(changed).toEqual([['b[]']])
		expect(jobs.result('b', [])).not.toMatchObject({ job: { quiet: true } })
	})
})

describe('Try again and the engine\'s limit', () => {
	test('a miss held back past the quiet period shows "working…" at once when it is posted at last', async () => {
		const { jobs, runs, advance, settled } = setup({ maxWorking: 1 })
		jobs.result('a', [])
		jobs.result('b', [])
		advance(150)
		runs[0].resolve(1)
		await settled()
		// Asked again (as the evaluation is, hearing it): posted now, and not quiet for another 150 ms.
		expect(jobs.result('b', [])).toMatchObject({ state: 'working', job: { key: 'b[]' } })
		expect(runs).toHaveLength(2)
		expect(jobs.result('b', [])).not.toMatchObject({ job: { quiet: true } })
	})

	test('Try again on more answers than may run at once posts them as places free up', async () => {
		const { jobs, runs, settled } = setup({ maxWorking: 2 })
		for (const fn of ['a', 'b']) jobs.result(fn, [])
		runs[0].reject(new MathJobError('timeout', 'x'))
		runs[1].reject(new MathJobError('timeout', 'x'))
		await settled()
		jobs.result('c', [])
		expect(runs).toHaveLength(3)

		expect(jobs.retryAll()).toBe(2)
		// One place was free: a; b waits, showing "working…" all the same.
		expect(runs.map((run) => run.fn)).toEqual(['a', 'b', 'c', 'a'])
		expect(jobs.result('b', [])).toMatchObject({ state: 'working' })
		expect(jobs.result('b', [])).not.toMatchObject({ job: { quiet: true } })
		runs[2].resolve(3)
		await settled()
		expect(runs.map((run) => run.fn)).toEqual(['a', 'b', 'c', 'a', 'b'])
		expect(runs[4].timeLimitMs).toBe(20_000)
	})

	test('"Try again maths that gave up" also tries those evicted since, which may still show', async () => {
		const { jobs, runs, settled, changed } = setup({ maxEntries: 1 })
		const key = pendingKey(jobs.result('a', []))!
		runs[0].reject(new MathJobError('timeout', 'x'))
		await settled()
		jobs.result('b', [])
		runs[1].resolve(1)
		await settled()
		expect(jobs.retryAll()).toBe(1)
		expect(changed.at(-1)).toContain(key)
		jobs.result('a', [])
		expect(runs[2].timeLimitMs).toBe(20_000)
	})
})
