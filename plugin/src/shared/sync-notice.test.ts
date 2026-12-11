import { describe, expect, test } from 'bun:test'
import { watchSync } from './sync-notice'

describe('sync notice', () => {
	test('only for offline, paused and incomplete, and only on change', () => {
		const listeners = new Set<() => void>()
		const sync = { state: 'off', onChange: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)) }
		const seen: (string | null)[] = []
		const stop = watchSync(sync, (n) => seen.push(n?.label ?? null))
		const set = (s: string) => {
			sync.state = s
			for (const fn of listeners) fn()
		}
		set('syncing')
		set('offline')
		set('offline')
		set('idle')
		set('paused')
		stop()
		set('offline')
		expect(seen).toEqual([null, 'Offline', null, 'Sync paused'])
		expect(listeners.size).toBe(0)
	})

	test('no sync at all', () => {
		const seen: unknown[] = []
		watchSync(undefined, (n) => seen.push(n))()
		expect(seen).toEqual([])
	})
})
