import { expect, test } from 'bun:test'
import type { SyncProgress } from '@oxidian/sync-client'
import { describe, formatAgo, formatBytes } from './status-text'

const base: SyncProgress = {
	connected: true,
	state: 'idle',
	scan: null,
	log: { position: 10, head: 10 },
	current: null,
	uploaded: { files: 0, bytes: 0 },
	downloaded: { files: 0, bytes: 0 },
	synced: 0,
	lastSynced: null,
	lastError: null,
	incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null },
	conflictCap: null
}
const at = (over: Partial<SyncProgress>) => describe({ ...base, ...over }, 'https://oxidian-sync.me.workers.dev/', 1_000_000)

test('the first upload shows how far it got', () => {
	const s = at({
		state: 'syncing',
		scan: { done: 1234, total: 5000, bytesDone: 1024 ** 3, bytesTotal: 4 * 1024 ** 3 },
		current: 'Pics/cat.png',
		uploaded: { files: 1234, bytes: 52_000_000 }
	})
	expect(s.activity).toBe("Sending this device's new and changed files: 1,234 of 5,000, 1.0 GB of 4.0 GB (25%) · Pics/cat.png")
	expect(s.fraction).toBeCloseTo(0.25)
	expect(s.short).toBe('Syncing: 1,234 of 5,000 files')
	expect(s.transferred).toBe('Sent 1,234 files (50 MB) · received 0 (0 B)')
	expect(s.connection).toBe('Connected to oxidian-sync.me.workers.dev')
})

test('receiving, idle, offline, paused and problems', () => {
	expect(at({ state: 'syncing', log: { position: 10, head: 50 } }).activity).toBe('Receiving changes from the server: 40 left')
	expect(at({ lastSynced: 1_000_000 - 120_000, synced: 1 }).activity).toBe('Up to date (checked 2 minutes ago)')
	expect(at({ synced: 1 }).synced).toBe('1 file on this device in sync with the server')
	const off = at({ connected: false, state: 'offline', lastSynced: 1_000_000 - 3_600_000 })
	expect(off.connection).toContain('Not connected to oxidian-sync.me.workers.dev')
	expect(off.activity).toBe('Offline. Last in sync an hour ago.')
	expect(at({ state: 'paused' }).short).toBe('Sync paused: see Oxidian settings')
	expect(at({ lastError: { message: 'bad-hash', path: 'a.png', at: 1_000_000 } }).problem).toBe('a.png: bad-hash (just now)')
	expect(at({}).problem).toBeNull()
})

test("failures are never shown as synced", () => {
	const s = at({
		state: 'incomplete',
		lastError: { message: 'over limit', path: 'N/a.md', at: 1_000_000 },
		incomplete: { failed: 1, notTried: 29, sample: [{ path: 'N/a.md', message: 'over limit' }], pullFailed: null }
	})
	expect(s.activity).toBe("Sync incomplete: 1 file couldn't be synced, 29 not tried yet. Tried again every minute. First: N/a.md: over limit")
	expect(s.short).toBe("Sync incomplete: 1 file couldn't be synced, 29 not tried yet")
	expect(s.activity).not.toContain('Up to date')
	const pull = at({ state: 'incomplete', incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: 'The server had a problem.' } })
	expect(pull.short).toBe("Sync incomplete: couldn't fetch changes from the server (The server had a problem.)")
})

test('sizes and times', () => {
	expect(formatBytes(512)).toBe('512 B')
	expect(formatBytes(1536)).toBe('1.5 KB')
	expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB')
	expect(formatAgo(0, 30_000)).toBe('30 seconds ago')
	expect(formatAgo(0, 60_000)).toBe('a minute ago')
})
