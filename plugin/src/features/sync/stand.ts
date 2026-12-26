import type { SyncProgress } from '@oxidian/sync-client'

/*
	──────────────────────────────
	   Whether sync runs here at all
	──────────────────────────────
	The status page follows a sync that runs (`describe`). This says first whether there is one: a device that never joined,
	was removed, or whose sync couldn't start sends and gets nothing, and neither it nor the Updates page may read as if
	something were on its way.
*/

const count = (n: number) => n.toLocaleString('en-US')

/** Whether sync runs on this device, and what it waits for. */
export type SyncStand =
	/** It hasn't joined a vault. `note`: why the vault it came with couldn't join by itself, as the person was told. */
	| { kind: 'not-joined'; note: string | null }
	| { kind: 'starting' }
	/**
	 * It may not start before the server has said whether this folder is the one this device joined with (join-file.ts,
	 * `settlePairing`). `problem`: why it hasn't. It is asked again by itself.
	 */
	| { kind: 'waits'; problem: string }
	/** Starting it failed (`problem`), and nothing has started it since. */
	| { kind: 'not-started'; problem: string }
	/** The server takes nothing from this device any more, and gives it nothing: see `OFF`. */
	| { kind: 'off'; code: OffCode }
	/** The server gives no answer now. It is asked again by itself. */
	| { kind: 'unreachable'; problem: string }
	/** The first sync: the vault isn't all here yet. Its count, once known. */
	| { kind: 'first'; done: number; total: number; more: boolean }
	/** Files are missing here, and the person is asked about them. Everything else syncs. */
	| { kind: 'asks' }
	/** Some files couldn't be synced. Everything else is. */
	| { kind: 'incomplete' }
	| { kind: 'on' }

/** Answers of the server after which a device doesn't sync until its person does something. */
type OffCode = 'revoked' | 'outdated-client' | 'unauthorized'

/** What each means, and what there is to do. */
const OFF: Record<OffCode, string> = {
	revoked: 'this device was removed from the vault. Its files stay here. To sync again, press Unpair at the end of Settings → Oxidian → Sync, and join with a new invite link',
	'outdated-client': 'your server needs a newer Oxidian. Update it in Settings → Oxidian → Updates',
	unauthorized:
		"your server doesn't let this device in. Check that its date and time are right. If they are, press Unpair at the end of Settings → Oxidian → Sync, and join with a new invite link"
}

/** @description The server's word that this device doesn't sync until its person does something, or null. */
export function offCode(progress: Pick<SyncProgress, 'connected' | 'refusal'>): OffCode | null {
	const { connected, refusal } = progress
	return !connected && refusal !== undefined && refusal in OFF ? (refusal as OffCode) : null
}

/** @description Why nothing syncs here, and what to do: a sentence, for `offCode`'s answers. */
export const offText = (code: OffCode) => `Not syncing: ${OFF[code]}.`

/**
 * @description Where sync stands on this device.
 * @param joined - it has joined a vault
 * @param note - see `SyncStand`
 * @param waits - see `SyncStand`: why the server hasn't said whether it may start, or null
 * @param starting - sync is starting
 * @param problem - why it couldn't start, until something starts it
 * @param progress - the running engine's, or null when none runs
 */
export function standOf(at: { joined: boolean; note: string | null; waits: string | null; starting: boolean; problem: string | null; progress: SyncProgress | null }): SyncStand {
	const { joined, note, waits, starting, problem, progress } = at
	if (!joined) return { kind: 'not-joined', note }
	if (waits !== null) return { kind: 'waits', problem: waits }
	if (starting) return { kind: 'starting' }
	if (problem !== null) return { kind: 'not-started', problem }
	if (!progress) return { kind: 'starting' }

	const code = offCode(progress)
	if (code) return { kind: 'off', code }
	if (!progress.connected && progress.incomplete.pullFailed !== null) return { kind: 'unreachable', problem: progress.incomplete.pullFailed }
	if (progress.state === 'paused') return { kind: 'asks' }
	if (progress.first) {
		const { done = 0, total = 0, more = false } = progress.pull ?? {}
		return { kind: 'first', done, total, more }
	}
	return { kind: progress.state === 'incomplete' ? 'incomplete' : 'on' }
}

/** @description How far a first sync got, in brackets, or nothing while that isn't known. */
export const firstCount = ({ done, total, more }: { done: number; total: number; more: boolean }) => (total ? ` (${count(done)} of ${count(total)}${more ? '+' : ''} files)` : '')

/** @description Whether sync runs on this device, and what it waits for, in words. */
export function standText(stand: SyncStand): string {
	switch (stand.kind) {
		case 'not-joined':
			return `Off: this device hasn't joined a vault, so nothing is sent from it or comes to it.${stand.note ? ` ${stand.note}` : ''}`
		case 'starting':
			return 'Starting…'
		case 'waits':
			return `Waiting for your server (${stand.problem}). This folder came with a join link, and sync starts here as soon as the server has said whether that link was used. Until then nothing is sent from this device or comes to it. The server is asked again by itself.`
		case 'not-started':
			return `Off: sync couldn't start on this device (${stand.problem}), so nothing is sent from it or comes to it. It tries again when Obsidian next starts.`
		case 'off':
			return offText(stand.code)
		case 'unreachable':
			return `Waiting for your server: ${stand.problem} What changes here is kept, and sent when it answers.`
		case 'first':
			return `On, and still bringing the vault to this device for the first time${firstCount(stand)}. It goes on where it stopped whenever Obsidian is open. What you change here may wait until then.`
		case 'asks':
			return 'On, but files are missing on this device, and sync asks what to do about them: see Settings → Oxidian → Sync.'
		case 'incomplete':
			return "On, but not everything could be synced: see Settings → Oxidian → Sync."
		case 'on':
			return 'On.'
	}
}

/** @description Whether an update of Oxidian that others put in the vault can reach this device through sync, sooner or later, by itself. */
export const bringsUpdates = ({ kind }: SyncStand): boolean => kind !== 'not-joined' && kind !== 'not-started' && kind !== 'off'
