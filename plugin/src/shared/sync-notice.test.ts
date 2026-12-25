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
		expect(seen).toEqual([null, 'Offline', null, 'Files missing'])
		expect(listeners.size).toBe(0)
	})

	test('a big download: announced once by its size, not for each change, and after states needing attention', () => {
		const listeners = new Set<() => void>()
		const sync = { state: 'syncing', bigDownload: null as number | null, onChange: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)) }
		const seen: (string | null)[] = []
		watchSync(sync, (n) => seen.push(n ? `${n.label}: ${n.detail}` : null))
		const set = (over: Partial<typeof sync>) => {
			Object.assign(sync, over)
			for (const fn of listeners) fn()
		}
		set({ bigDownload: 5000 })
		// Each second's refresh, and other changes, while the same download runs: nothing new, even its size moving.
		set({})
		set({ bigDownload: 5001 })
		set({ state: 'syncing' })
		// Offline wins while it lasts; the download is announced again after.
		set({ state: 'offline' })
		set({ state: 'syncing' })
		set({ bigDownload: null })
		set({ bigDownload: 300 })
		// Sync turned off: no notice, whatever was last heard.
		set({ state: 'off' })
		expect(seen).toEqual([
			null,
			'Syncing: Syncing: receiving 5,000 files from the server. Oxidian settings show how far it got.',
			'Offline: Offline: changes are kept and sent when back online',
			'Syncing: Syncing: receiving 5,001 files from the server. Oxidian settings show how far it got.',
			null,
			'Syncing: Syncing: receiving 300 files from the server. Oxidian settings show how far it got.',
			null
		])
	})

	test('no sync at all', () => {
		const seen: unknown[] = []
		watchSync(undefined, (n) => seen.push(n))()
		expect(seen).toEqual([])
	})
})
