import { expect, test } from 'bun:test'
import type { SyncProgress } from '@oxidian/sync-client'
import { BIG_DOWNLOAD, bigDownload, describe, formatAgo, formatBytes, LOTS } from './status-text'

const base: SyncProgress = {
	connected: true,
	state: 'idle',
	scan: null,
	pull: null,
	log: { position: 10, head: 10 },
	current: null,
	file: null,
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

test('a download with its total known says how far it got, by count', () => {
	const s = at({
		state: 'syncing',
		pull: { done: 1234, total: 5000, bytesDone: 1024 ** 3, bytesTotal: 4 * 1024 ** 3, more: false },
		current: 'Pics/cat.png'
	})
	expect(s.activity).toBe('Receiving new and changed files from the server: 1,234 of 5,000, 1.0 GB of 4.0 GB (24%) · Pics/cat.png')
	// By count, as the words say: notes come with no size, so the bytes are only part of the work.
	expect(s.fraction).toBeCloseTo(1234 / 5000)
	expect(s.short).toBe('Syncing: 1,234 of 5,000 files')
	expect(s.beside).toBe(s.short)
	// Notes only: no sizes to give.
	const notes = at({ state: 'syncing', pull: { done: 3, total: 40, bytesDone: 0, bytesTotal: 0, more: false } })
	expect(notes.activity).toBe('Receiving new and changed files from the server: 3 of 40 (7%)')
})

test('a download whose total is still growing says so, and has no bar', () => {
	const s = at({ state: 'syncing', log: { position: 10, head: 900 }, pull: { done: 480, total: 500, bytesDone: 2048, bytesTotal: 4096, more: true } })
	expect(s.activity).toBe('Receiving new and changed files from the server: 480 of 500, 2.0 KB of 4.0 KB, and more to come')
	expect(s.fraction).toBeNull()
	expect(s.short).toBe('Syncing: 480 of 500+ files')
	expect(s.beside).toBe('Syncing: 480 of 500+ files')
})

test('words beside the status bar icon only while there is a lot to do', () => {
	const pull = (total: number, bytesTotal = 0) => at({ state: 'syncing', pull: { done: 1, total, bytesDone: 0, bytesTotal, more: false } }).beside
	const scan = (total: number, bytesTotal = 0) => at({ state: 'syncing', scan: { done: 1, total, bytesDone: 0, bytesTotal } }).beside
	expect(LOTS.files).toBe(20)
	expect(pull(LOTS.files - 1)).toBeNull()
	expect(pull(LOTS.files)).toBe('Syncing: 1 of 20 files')
	expect(scan(LOTS.files - 1)).toBeNull()
	expect(scan(LOTS.files)).toBe('Syncing: 1 of 20 files')
	// A few large files are a lot too.
	expect(pull(2, LOTS.bytes - 1)).toBeNull()
	expect(pull(2, LOTS.bytes)).toBe('Syncing: 1 of 2 files')
	expect(scan(2, LOTS.bytes)).toBe('Syncing: 1 of 2 files')
	// Nothing counted: the icon alone.
	for (const over of [{}, { state: 'syncing' as const }, { state: 'syncing' as const, log: { position: 10, head: 5000 } }, { state: 'offline' as const, connected: false }])
		expect(at(over).beside).toBeNull()
})

test('offline, the state is said rather than a count, and no download is announced', () => {
	const s = at({ connected: false, state: 'offline', lastSynced: 1_000_000 - 3_600_000, pull: { done: 10, total: 300, bytesDone: 0, bytesTotal: 0, more: false } })
	expect(s.activity).toBe('Offline. Last in sync an hour ago.')
	expect(s.short).toBe('Offline: changes are kept and sent when back online')
	expect(s.beside).toBeNull()
	expect(s.fraction).toBeNull()
	expect(bigDownload({ ...base, connected: false, state: 'offline', pull: { done: 10, total: 300, bytesDone: 0, bytesTotal: 0, more: false } })).toBeNull()
})

test('a big download is announced by its size, only while its total is known', () => {
	const p = (total: number, more = false) => ({ ...base, state: 'syncing' as const, pull: { done: 7, total, bytesDone: 0, bytesTotal: 0, more } })
	expect(bigDownload(p(BIG_DOWNLOAD))).toBe(BIG_DOWNLOAD)
	expect(bigDownload(p(BIG_DOWNLOAD - 1))).toBeNull()
	expect(bigDownload(p(5000, true))).toBeNull()
	expect(bigDownload(base)).toBeNull()
	// The same whatever the count done, so it changes only when a download starts or ends.
	expect(bigDownload({ ...p(5000), pull: { ...p(5000).pull, done: 4999 } })).toBe(5000)
})

test('receiving, idle, offline, paused and problems', () => {
	expect(at({ state: 'syncing', log: { position: 10, head: 50 } }).activity).toBe('Receiving changes from the server: 40 left')
	expect(at({ lastSynced: 1_000_000 - 120_000, synced: 1 }).activity).toBe('Up to date (checked 2 minutes ago)')
	expect(at({ synced: 1 }).synced).toBe('1 file on this device in sync with the server')
	const off = at({ connected: false, state: 'offline', lastSynced: 1_000_000 - 3_600_000 })
	expect(off.connection).toContain('Not connected to oxidian-sync.me.workers.dev')
	expect(off.activity).toBe('Offline. Last in sync an hour ago.')
	expect(at({ state: 'paused' }).short).toBe('Files are missing here: see Oxidian settings')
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
	expect(s.beside).toBeNull()
	const look = at({ state: 'incomplete', incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null, lookFailed: 'EACCES: Drive' } })
	expect(look.activity).toBe("Sync incomplete: couldn't look through all of this device's files (EACCES: Drive). Tried again every minute.")
	const pull = at({ state: 'incomplete', incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: 'The server had a problem.' } })
	expect(pull.short).toBe("Sync incomplete: couldn't fetch changes from the server (The server had a problem.)")
})

test("files that haven't come down are never shown as up to date", () => {
	const said = (toCome: number | null) => at({ state: 'incomplete', incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null, toCome } })
	expect(said(20).activity).toBe("Sync incomplete: 20 files haven't come down yet. Tried again every minute.")
	expect(said(1).short).toBe("Sync incomplete: 1 file hasn't come down yet")
	expect(said(null).activity).toBe('Sync incomplete: some files may still have to come down. Tried again every minute.')
})

test('files that wait for the person are said beside the icon too, apart from those that failed', () => {
	const waiting = (paths: string[], failed: number) => at({ state: 'incomplete', conflictCap: { kind: 'file', paths }, incomplete: { failed, asks: paths.length, notTried: 0, sample: [], pullFailed: null } })
	const one = waiting(['a.json'], 1)
	expect(one.short).toBe("Sync incomplete: 1 file waits for you, as it keeps clashing (Conflict copies, in Oxidian's settings)")
	expect(one.beside).toBe('1 file waits for you')
	const more = waiting(['a.json', 'b.json'], 3)
	expect(more.short).toBe("Sync incomplete: 2 files wait for you, as they keep clashing (Conflict copies, in Oxidian's settings), 1 other file couldn't be synced")
	expect(more.beside).toBe('2 files wait for you')
	// Also while something else syncs, but not over the count of a long sync.
	const incomplete = { failed: 1, asks: 1, notTried: 0, sample: [], pullFailed: null }
	expect(at({ state: 'syncing', incomplete }).beside).toBe('1 file waits for you')
	expect(at({ state: 'syncing', incomplete, scan: { total: 5000, done: 1, bytesTotal: 0, bytesDone: 0 } }).beside).toBe('Syncing: 1 of 5,000 files')
})

test("a part of the vault that can't be looked at is named: with synced files in it that is no sync, without it's only said", () => {
	const drive = { path: 'Drive', why: "it isn't there", files: 37 }
	const s = at({ state: 'incomplete', unseen: [{ path: 'System', why: 'EPERM', files: 0 }, drive] })
	expect(s.activity).toBe(`Sync incomplete: can't look at "Drive" (it isn't there), so nothing in there is sent or deleted. Tried again every minute.`)
	const idle = at({ lastSynced: 1_000_000, unseen: [{ path: 'System', why: 'EPERM', files: 0 }] })
	expect([idle.activity, idle.short]).toEqual([`Up to date (checked just now), but for what this device can't look at: "System" (EPERM)`, 'Synced'])
	const five = at({ state: 'incomplete', unseen: Array.from({ length: 5 }, (_, i) => ({ path: `P${i}`, why: 'no', files: 1 })) })
	expect(five.short).toBe(`Sync incomplete: can't look at "P0" (no), "P1" (no), "P2" (no), 2 more, so nothing in there is sent or deleted`)
})

test('sizes and times', () => {
	expect(formatBytes(512)).toBe('512 B')
	expect(formatBytes(1536)).toBe('1.5 KB')
	expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB')
	expect(formatAgo(0, 30_000)).toBe('30 seconds ago')
	expect(formatAgo(0, 60_000)).toBe('a minute ago')
})

test('missing files that were asked to come back: said as that, with how many are left', () => {
	const s = at({ state: 'syncing', comingBack: true, pull: { done: 12, total: 40, bytesDone: 0, bytesTotal: 0, more: false } })
	expect([s.activity, s.fraction]).toEqual(['Bringing your files back from the server: 12 of 40 (30%), 28 left', 0.3])
	expect(at({ state: 'syncing', comingBack: true }).activity).toBe('Bringing your files back from the server…')
	expect(at({ state: 'paused', missing: { files: 1200, folder: 'Work/Old' } }).activity).toBe(
		'1,200 files from the folder "Work/Old" are gone from this device. Bring them back, or delete them for everyone. Until you choose, none of them is deleted on the server. Everything else keeps syncing.'
	)
	expect(at({ state: 'paused', missing: { files: 1, folder: 'Work' } }).activity).toBe(
		'1 file from the folder "Work" is gone from this device. Bring it back, or delete it for everyone. Until you choose, it isn\'t deleted on the server. Everything else keeps syncing.'
	)
})

test("a device the server lets in no more isn't said to retry: it says that nothing syncs, and what to do", () => {
	const none = { failed: 0, notTried: 0, sample: [], pullFailed: 'x' }
	const removed = at({ connected: false, state: 'offline', refusal: 'revoked', incomplete: none, lastSynced: 1 })
	expect(removed.connection).toBe('Not connected to oxidian-sync.me.workers.dev.')
	expect(removed.activity).toStartWith('Not syncing: this device was removed from the vault. Its files stay here.')
	expect(removed.short).toBe('Not syncing: this device was removed from the vault')
	// Also while it asks about missing files: no answer to that goes anywhere.
	expect(at({ connected: false, state: 'paused', refusal: 'revoked', incomplete: none }).activity).toBe(removed.activity)

	const clock = at({ connected: false, state: 'offline', refusal: 'unauthorized', incomplete: none })
	expect(clock.activity).toContain('date and time')
	expect(clock.short).toBe('Not syncing: see Oxidian settings')
	// Out of reach only: it does retry.
	const away = at({ connected: false, state: 'offline', refusal: 'network', incomplete: none })
	expect([away.connection, away.activity]).toEqual(['Not connected to oxidian-sync.me.workers.dev. Retrying; changes are kept on this device until then.', 'Offline. Not synced yet.'])
	const full = at({ connected: false, state: 'offline', refusal: 'rate-limited', incomplete: { ...none, pullFailed: 'The server is over its request limit.' } })
	expect(full.activity).toBe('Offline. Not synced yet. The server is over its request limit.')
})
