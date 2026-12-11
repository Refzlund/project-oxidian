import { describe, expect, test } from 'bun:test'
import { ValuesRefresh, type RefreshTargets } from './refresh'

/*
	The refresh against stand-in targets that log what reached them, and timers the test fires by hand.
	`waiting` stands for the service's record of which notes wait for which jobs.
*/

function setup(waiting: Record<string, string[]> = {}) {
	const log: string[] = []
	const list = (paths: ReadonlySet<string> | null) => (paths ? [...paths].sort().join(' ') : 'all')
	const targets: RefreshTargets = {
		invalidate: (paths) => void log.push(`invalidate ${list(paths)}`.trim()),
		valuesArrived: (answers) => void log.push(answers ? `answers ${[...answers.keys].sort().join(' ')}` : 'values-arrived'),
		redraw: (paths) => void log.push(`redraw ${list(paths)}`.trim())
	}
	const takeWaiting = (keys: ReadonlySet<string>) => new Set(Object.entries(waiting).filter(([, jobs]) => jobs.some((job) => keys.has(job))).map(([path]) => path))
	let time = 0
	const timers = new Map<number, { at: number; callback: () => void }>()
	let next = 1
	const refresh = new ValuesRefresh(targets, takeWaiting, {
		setTimer(callback, ms) {
			timers.set(next, { at: time + ms, callback })
			return next++
		},
		clearTimer: (handle) => void timers.delete(handle as number)
	})
	const advance = (ms: number) => {
		time += ms
		for (const [handle, timer] of [...timers]) {
			if (timer.at > time) continue
			timers.delete(handle)
			timer.callback()
		}
	}
	return { refresh, log, advance }
}

const keys = (...list: string[]) => new Set(list)

describe('when answers arrive', () => {
	test('only the notes waiting for those jobs are invalidated and redrawn; other views hear which answers', () => {
		const { refresh, log, advance } = setup({ 'Waiting.md': ['a'], 'Also waiting.md': ['b', 'a'], 'Other.md': ['c'] })
		refresh.pending(keys('a'))
		advance(50)
		expect(log).toEqual(['invalidate Also waiting.md Waiting.md', 'answers a', 'redraw Also waiting.md Waiting.md'])
	})

	test('with no note waiting, no evaluation is dropped and no pane redrawn, but other views still hear (a sheet view’s #BUSY! cells)', () => {
		const { refresh, log, advance } = setup({ 'Other.md': ['c'] })
		refresh.pending(keys('a'))
		advance(50)
		expect(log).toEqual(['invalidate', 'answers a', 'redraw'])
	})

	test('a spreadsheet’s text arriving refreshes every note', () => {
		const { refresh, log, advance } = setup({ 'Waiting.md': ['a'] })
		refresh.all()
		advance(50)
		expect(log).toEqual(['invalidate all', 'values-arrived', 'redraw all'])
	})

	test('both within the 50 ms: one refresh of every note', () => {
		const { refresh, log, advance } = setup({ 'Waiting.md': ['a'] })
		refresh.all()
		refresh.pending(keys('a'))
		advance(50)
		expect(log).toEqual(['invalidate all', 'values-arrived', 'redraw all'])
	})

	test('answers within the 50 ms are gathered into one refresh', () => {
		const { refresh, log, advance } = setup({ 'A.md': ['a'], 'B.md': ['b'] })
		refresh.pending(keys('a'))
		refresh.pending(keys('b'))
		advance(50)
		expect(log).toEqual(['invalidate A.md B.md', 'answers a b', 'redraw A.md B.md'])
	})
})

describe('the 50 ms', () => {
	test('nothing happens before 50 ms; a burst within them is one refresh', () => {
		const { refresh, log, advance } = setup({ 'A.md': ['a'] })
		refresh.pending(keys('a'))
		advance(20)
		refresh.pending(keys('a'))
		advance(29)
		expect(log).toEqual([])
		refresh.pending(keys('a'))
		advance(1)
		expect(log.filter((entry) => entry.startsWith('invalidate'))).toHaveLength(1)
		advance(100)
		expect(log.filter((entry) => entry.startsWith('invalidate'))).toHaveLength(1)
	})

	test('they count from the first request, so a steady stream still refreshes every 50 ms', () => {
		const { refresh, log, advance } = setup({ 'A.md': ['a'] })
		for (let i = 0; i < 10; i++) {
			refresh.pending(keys('a'))
			advance(10)
		}
		expect(log.filter((entry) => entry.startsWith('invalidate'))).toHaveLength(2)
	})

	test('a refresh dropped on unload never runs', () => {
		const { refresh, log, advance } = setup({ 'A.md': ['a'] })
		refresh.pending(keys('a'))
		refresh.dispose()
		advance(100)
		expect(log).toEqual([])
	})
})

describe('hooks', () => {
	test('`onRefresh` runs before evaluations are dropped, `onRefreshed` after the redraw with the notes reached; both stop when asked', () => {
		const { refresh, log, advance } = setup({ 'A.md': ['a'] })
		const stopBefore = refresh.onRefresh((scope) => void log.push(`before ${scope.all ? 'all' : [...scope.keys].join(' ')}`))
		refresh.onRefreshed((_scope, paths) => void log.push(`after ${paths ? [...paths].join(' ') : 'all'}`))
		refresh.pending(keys('a'))
		advance(50)
		expect(log).toEqual(['before a', 'invalidate A.md', 'answers a', 'redraw A.md', 'after A.md'])

		stopBefore()
		log.length = 0
		refresh.all()
		advance(50)
		expect(log).toEqual(['invalidate all', 'values-arrived', 'redraw all', 'after all'])
	})
})
