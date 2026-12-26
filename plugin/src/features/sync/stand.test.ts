import { expect, test } from 'bun:test'
import type { SyncProgress } from '@oxidian/sync-client'
import { bringsUpdates, goOnLabel, heldNotice, mayGoOn, standOf, standText, type Held, type SyncStand } from './stand'
import type { Installing, Whose } from './join-file'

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
const at = (over: Partial<Parameters<typeof standOf>[0]>) => standOf({ joined: true, note: null, held: null, starting: false, problem: null, progress: running, ...over })
const runs = (over: Partial<SyncProgress>) => at({ progress: { ...running, ...over } })
const whose = (link: Whose['link'], you: string | null = 'Arthur') => at({ held: { kind: 'whose', link, you }, progress: null })
const installing = (by: Installing['by'], givenUp = false): Installing => ({ kind: 'installing', by, givenUp, you: 'Arthur' })
const refused = (refusal: SyncProgress['refusal'], pullFailed: string) => runs({ connected: false, state: 'offline', refusal, incomplete: { ...running.incomplete, pullFailed } })

test('each way sync can stand on a device is told apart, and nothing reads as if it ran where it does not', () => {
	const stands: [SyncStand, SyncStand['kind'], boolean, RegExp][] = [
		[at({ joined: false, progress: null }), 'not-joined', false, /^Off: this device hasn't joined a vault, so nothing is sent from it or comes to it\.$/],
		[at({ joined: false, progress: null, note: "This vault's join link has been used or has expired." }), 'not-joined', false, /nothing is sent .*This vault's join link has been used or has expired\.$/],
		[at({ starting: true }), 'starting', true, /^Starting…$/],
		[at({ held: { kind: 'waits', problem: 'Failed to fetch' }, progress: null }), 'waits', true, /^Waiting for your server \(Failed to fetch\)\. This folder came with a join link.*Until then nothing is sent from this device or comes to it\. It asks again by itself\. If that server is gone for good, press Unpair at the end of Settings → Oxidian → Sync\.$/],
		[at({ joined: false, held: { kind: 'waits', problem: 'Failed to fetch' }, progress: null }), 'not-joined', false, /^Off/],
		// (Whatever else is the matter: until it's known whose the folder is, nothing else is.)
		[at({ held: installing('app'), problem: 'x', starting: true }), 'installing', true, /^Not syncing yet: the Oxidian phone app is still installing a vault in this folder\..* It is looked at again by itself\.$/],
		[at({ held: installing('setup'), progress: null }), 'installing', true, /^Not syncing yet: Oxidian's setup program is still installing .* Let it finish, or run it again\./],
		// (Nobody knows any more whether it ever goes on.)
		[at({ held: installing('app', true), progress: null }), 'installing', false, /^Not syncing: the Oxidian phone app began to install .* more than an hour\. Finish that there\. Or, if this is the folder that this device has been syncing as Arthur, press "Go on as Arthur": everything in it then syncs as Arthur's\.$/],
		[whose({ is: 'usable', person: 'Basia', vault: null }), 'whose', false, /^Not syncing: this folder has a join link for Basia, while this device syncs the vault as Arthur\. To join as Basia, use the link in a new, empty folder, or, if the Oxidian phone app installed this vault, install it there again, in a new folder\. To go on as Arthur here, press "Go on as Arthur"/],
		[whose({ is: 'usable', person: 'Basia', vault: 'Work' }), 'whose', false, /a join link for Basia in the vault "Work", while this device syncs another vault as Arthur/],
		[whose({ is: 'dead' }), 'whose', false, /^Not syncing: .*used or has expired.*press "Go on as Arthur".*ask for a new link and use it in a new, empty folder\. If the Oxidian phone app installed it, install the vault there again\.$/],
		[whose({ is: 'none' }), 'whose', false, /^Not syncing: this isn't the folder that this device has been syncing as Arthur/],
		[at({ problem: 'no database', progress: null }), 'not-started', false, /^Off: sync couldn't start on this device \(no database\).*It tries again when Obsidian next starts\.$/],
		[at({ problem: 'EBUSY', isTriedAgain: true, progress: null }), 'not-started', false, /\(EBUSY\).*It tries again by itself\.$/],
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

test('where it asks whose the folder is, the words name the button as it reads, and never send anybody to join in this folder', () => {
	for (const you of ['Arthur', null])
		for (const link of [{ is: 'usable', person: 'Basia', vault: null }, { is: 'usable', person: 'Basia', vault: 'Work' }, { is: 'dead' }, { is: 'none' }, null] as const) {
			const at: Held = link ? { kind: 'whose', link, you } : { ...installing('setup', true), you }
			if (!mayGoOn(at)) throw new Error('there is a button')
			for (const words of [standText(at), heldNotice(at)]) {
				expect(words).toContain(`press "${goOnLabel(at)}"`)
				expect(words).not.toMatch(/null|undefined|unpair/i)
			}
			expect(heldNotice(at)).toMatch(/^Oxidian is not syncing: .* The button is in Settings → Oxidian → Sync\.$/)
		}
	expect([goOnLabel({ you: 'Arthur' }), goOnLabel({ you: null })]).toEqual(['Go on as Arthur', 'Go on as before'])
	// The others say what to do with no button.
	expect(heldNotice({ kind: 'waits', problem: 'Failed to fetch' })).toMatch(/^Oxidian is waiting for your server \(Failed to fetch\)\..* Check that this device is online\.$/)
	expect(heldNotice(installing('app'))).toMatch(/^Oxidian is not syncing yet: the Oxidian phone app is still installing .* Finish that there\. It is looked at again by itself\.$/)
})
