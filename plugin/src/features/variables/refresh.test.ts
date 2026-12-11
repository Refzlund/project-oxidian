import { describe, expect, test } from 'bun:test'
import { ValuesRefresh, type RefreshTargets } from './refresh'

/*
	The refresh against stand-in targets that log what reached them, and timers the test fires by hand.
*/

function setup(pending: string[] = []) {
	const log: string[] = []
	const targets: RefreshTargets = {
		invalidate: () => void log.push('invalidate'),
		valuesArrived: () => void log.push('values-arrived'),
		redraw: (paths) => void log.push(paths ? `redraw ${[...paths].sort().join(' ')}`.trim() : 'redraw all')
	}
	let time = 0
	const timers = new Map<number, { at: number; callback: () => void }>()
	let next = 1
	const refresh = new ValuesRefresh(targets, () => new Set(pending), {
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
	return { refresh, log, advance, pending }
}

describe('when answers arrive', () => {
	test('only the notes whose last evaluation was waiting for answers are redrawn', () => {
		const { refresh, log, advance } = setup(['Waiting.md', 'Also waiting.md'])
		refresh.pending()
		advance(50)
		expect(log).toEqual(['invalidate', 'values-arrived', 'redraw Also waiting.md Waiting.md'])
	})

	test('with no note waiting, no pane is redrawn, but other views still hear (a sheet view’s #BUSY! cells)', () => {
		const { refresh, log, advance } = setup()
		refresh.pending()
		advance(50)
		expect(log).toEqual(['invalidate', 'values-arrived', 'redraw'])
	})

	test('a spreadsheet’s text arriving redraws every note', () => {
		const { refresh, log, advance } = setup(['Waiting.md'])
		refresh.all()
		advance(50)
		expect(log).toEqual(['invalidate', 'values-arrived', 'redraw all'])
	})

	test('both within the 50 ms: one refresh of every note', () => {
		const { refresh, log, advance } = setup(['Waiting.md'])
		refresh.all()
		refresh.pending()
		advance(50)
		expect(log).toEqual(['invalidate', 'values-arrived', 'redraw all'])
	})
})

describe('the 50 ms', () => {
	test('nothing happens before 50 ms; a burst within them is one refresh', () => {
		const { refresh, log, advance } = setup(['A.md'])
		refresh.pending()
		advance(20)
		refresh.pending()
		advance(29)
		expect(log).toEqual([])
		refresh.pending()
		advance(1)
		expect(log.filter((entry) => entry === 'invalidate')).toHaveLength(1)
		advance(100)
		expect(log.filter((entry) => entry === 'invalidate')).toHaveLength(1)
	})

	test('they count from the first request, so a steady stream still refreshes every 50 ms', () => {
		const { refresh, log, advance } = setup(['A.md'])
		for (let i = 0; i < 10; i++) {
			refresh.pending()
			advance(10)
		}
		expect(log.filter((entry) => entry === 'invalidate')).toHaveLength(2)
	})

	test('a refresh dropped on unload never runs', () => {
		const { refresh, log, advance } = setup(['A.md'])
		refresh.pending()
		refresh.dispose()
		advance(100)
		expect(log).toEqual([])
	})
})

describe('hooks', () => {
	test('`onRefresh` runs before evaluations are dropped, `onRefreshed` after the redraw; both stop when asked', () => {
		const { refresh, log, advance } = setup(['A.md'])
		const stopBefore = refresh.onRefresh((scope) => void log.push(`before ${scope}`))
		refresh.onRefreshed((scope) => void log.push(`after ${scope}`))
		refresh.pending()
		advance(50)
		expect(log).toEqual(['before pending', 'invalidate', 'values-arrived', 'redraw A.md', 'after pending'])

		stopBefore()
		log.length = 0
		refresh.all()
		advance(50)
		expect(log).toEqual(['invalidate', 'values-arrived', 'redraw all', 'after all'])
	})
})
