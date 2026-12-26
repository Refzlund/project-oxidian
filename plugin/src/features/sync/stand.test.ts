import { expect, test } from 'bun:test'
import type { SyncProgress } from '@oxidian/sync-client'
import { bringsUpdates, standOf, standText, type SyncStand } from './stand'

const running: SyncProgress = {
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
const at = (over: Partial<Parameters<typeof standOf>[0]>) => standOf({ joined: true, note: null, waits: null, starting: false, problem: null, progress: running, ...over })
const runs = (over: Partial<SyncProgress>) => at({ progress: { ...running, ...over } })
const refused = (refusal: SyncProgress['refusal'], pullFailed: string) => runs({ connected: false, state: 'offline', refusal, incomplete: { ...running.incomplete, pullFailed } })

test('each way sync can stand on a device is told apart, and nothing reads as if it ran where it does not', () => {
	const stands: [SyncStand, SyncStand['kind'], boolean, RegExp][] = [
		[at({ joined: false, progress: null }), 'not-joined', false, /^Off: this device hasn't joined a vault, so nothing is sent from it or comes to it\.$/],
		[at({ joined: false, progress: null, note: "This vault's join link has been used or has expired." }), 'not-joined', false, /nothing is sent .*This vault's join link has been used or has expired\.$/],
		[at({ starting: true }), 'starting', true, /^Starting…$/],
		[at({ waits: 'Failed to fetch', progress: null }), 'waits', true, /^Waiting for your server \(Failed to fetch\)\. This folder came with a join link.*Until then nothing is sent from this device or comes to it\. The server is asked again by itself\.$/],
		[at({ joined: false, waits: 'Failed to fetch', progress: null }), 'not-joined', false, /^Off/],
		[at({ problem: 'no database', progress: null }), 'not-started', false, /^Off: sync couldn't start on this device \(no database\)/],
		[refused('revoked', 'x'), 'off', false, /^Not syncing: this device was removed from the vault\..*join with a new invite link\.$/],
		[refused('outdated-client', 'x'), 'off', false, /^Not syncing: your server needs a newer Oxidian/],
		[refused('unauthorized', 'x'), 'off', false, /^Not syncing: .*date and time/],
		[refused('network', "Couldn't reach the server."), 'unreachable', true, /^Waiting for your server: Couldn't reach the server\./],
		[runs({ first: true, state: 'syncing', pull: { done: 312, total: 5400, bytesDone: 0, bytesTotal: 0, more: false } }), 'first', true, /for the first time \(312 of 5,400 files\)\. It goes on where it stopped/],
		[runs({ first: true, state: 'syncing' }), 'first', true, /for the first time\. It goes on/],
		[runs({ state: 'paused' }), 'asks', true, /^On, but files are missing on this device/],
		[runs({ state: 'incomplete' }), 'incomplete', true, /^On, but not everything could be synced/],
		[runs({ state: 'syncing' }), 'on', true, /^On\.$/]
	]
	for (const [stand, kind, brings, words] of stands) {
		expect([stand.kind, bringsUpdates(stand)]).toEqual([kind, brings])
		expect(standText(stand)).toMatch(words)
	}
})

test("a socket that is down while the log is still read is no server out of reach, and what the server refused before it answered again is over", () => {
	expect(runs({ connected: false, state: 'offline' }).kind).toBe('on')
	expect(runs({ refusal: 'revoked' }).kind).toBe('on')
})
