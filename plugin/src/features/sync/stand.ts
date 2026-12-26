import type { SyncProgress } from '@oxidian/sync-client'
import type { Installing, Whose } from './join-file'

/*
	──────────────────────────────
	   Whether sync runs here at all
	──────────────────────────────
	The status page follows a sync that runs (`describe`). This says first whether there is one: a device that never joined,
	was removed, or whose sync couldn't start sends and gets nothing, and neither it nor the Updates page may read as if
	something were on its way.
*/

const count = (n: number) => n.toLocaleString('en-US')

/** Whether the person may say that this folder is the one this device syncs (`SyncController.goOn`), and has the button for it. */
export const mayGoOn = (stand: SyncStand): stand is Whose | (Installing & { givenUp: true }) => stand.kind === 'whose' || (stand.kind === 'installing' && stand.givenUp)

/** Whether sync runs on this device, and what it waits for. */
export type SyncStand =
	/** It hasn't joined a vault. `note`: why the vault it came with couldn't join by itself, as the person was told. */
	| { kind: 'not-joined'; note: string | null }
	| { kind: 'starting' }
	/**
	 * It may not start before the server has said whose join link lies in this folder (join-file.ts, `settlePairing`). `problem`:
	 * why it hasn't. It is asked again by itself.
	 */
	| { kind: 'waits'; problem: string }
	/** It may not start, as this folder isn't known to be the one this device synced: the person is asked. */
	| Whose
	/** A vault is still being put in this folder. It is looked at again by itself. (Given up, it asks the person too.) */
	| Installing
	/** Starting it failed (`problem`), and nothing has started it since. `isTriedAgain`: it is tried again by itself. */
	| { kind: 'not-started'; problem: string; isTriedAgain?: true }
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

/** Why a pairing's sync may not start yet. */
export type Held = Extract<SyncStand, { kind: 'waits' | 'whose' | 'installing' }>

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
 * @param held - why it may not start yet (`settlePairing`), or null
 * @param starting - sync is starting
 * @param problem - why it couldn't start, until something starts it
 * @param isTriedAgain - that is tried again by itself
 * @param progress - the running engine's, or null when none runs
 */
export function standOf(at: { joined: boolean; note: string | null; held: Held | null; starting: boolean; problem: string | null; isTriedAgain?: boolean; progress: SyncProgress | null }): SyncStand {
	const { joined, note, held, starting, problem, progress } = at
	if (!joined) return { kind: 'not-joined', note }
	if (held) return held
	if (starting) return { kind: 'starting' }
	if (problem !== null) return { kind: 'not-started', problem, ...(at.isTriedAgain ? { isTriedAgain: true } : {}) }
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

/** What to do with a join link that isn't for the folder it lies in. (Whoever installed the vault with the phone app never saw the link.) */
export const INSTEAD = 'use the link in a new, empty folder, or, if the Oxidian phone app installed this vault, install it there again, in a new folder'

/** @description For whom a join link is that this device doesn't use by itself, and what to do with it: a sentence and a half, for after "Oxidian:". */
export const elsewhereText = ({ person, vault }: { person: string; vault: string | null }): string =>
	`the join link in this folder is for ${person}${vault ? `, in the vault "${vault}"` : ''}. To join with it, ${INSTEAD}.`

/** @description When a start that failed is tried again, for after "It tries again". */
export const triedAgain = (byItself = false): string => (byItself ? 'by itself' : 'when Obsidian next starts')

/** @description What the button reads that lets this device's sync start in a folder that isn't known to be its own. */
export const goOnLabel = ({ you }: Pick<Whose, 'you'>): string => (you ? `Go on as ${you}` : 'Go on as before')

/** What the button is for that lets sync start here, and what comes of it. */
const goOnText = (at: Pick<Whose, 'you'>): string => `press "${goOnLabel(at)}": everything in it then syncs as ${at.you ? `${at.you}'s` : "that of this device's person"}`

/** @description What is known of an install that isn't through, and what there is to do. */
function installingText({ by, givenUp, you }: Installing): string {
	const [who, finish] = by === 'app' ? ['the Oxidian phone app', 'Finish that there.'] : ["Oxidian's setup program", 'Let it finish, or run it again.']
	if (!givenUp) return `Not syncing yet: ${who} is still installing a vault in this folder. ${finish} It is looked at again by itself.`
	return `Not syncing: ${who} began to install a vault in this folder and hasn't gone on for more than an hour. ${finish} Or, if this is the folder that this device has been syncing${you ? ` as ${you}` : ''}, ${goOnText({ you })}.`
}

/** @description Why sync asks whose this folder is, and what each answer does. */
function whoseText({ link, you }: Whose): string {
	const as = you ? ` as ${you}` : ''
	const button = goOnText({ you })
	switch (link.is) {
		case 'usable':
			return `Not syncing: this folder has a join link for ${link.person}${link.vault ? ` in the vault "${link.vault}"` : ''}, while this device syncs ${link.vault ? 'another vault' : 'the vault'}${as}. To join as ${link.person}, ${INSTEAD}. To go on${as} here, ${button}.`
		case 'dead':
			return `Not syncing: this folder came with a join link that has been used or has expired, so there's no telling whose folder it is. If it's the one that this device has been syncing${as}, ${button}. If it was set up anew, or for somebody else, ask for a new link and use it in a new, empty folder. If the Oxidian phone app installed it, install the vault there again.`
		case 'none':
			return `Not syncing: this isn't the folder that this device has been syncing${as}, or it has lost what told so. If what is in it is yours, a copy that you moved here, say, ${button}. If somebody else's vault is being put here, wait until that is done.`
	}
}

/** @description How far a first sync got, in brackets, or nothing while that isn't known. */
export const firstCount = ({ done, total, more }: { done: number; total: number; more: boolean }) => (total ? ` (${count(done)} of ${count(total)}${more ? '+' : ''} files)` : '')

/** @description What a notice says of why sync doesn't start here, and what there is to do. */
export function heldNotice(stand: Held): string {
	const text = standText(stand)
	const todo = mayGoOn(stand) ? ' The button is in Settings → Oxidian → Sync.' : stand.kind === 'waits' ? ' Check that this device is online.' : ''
	return `Oxidian is ${text[0].toLowerCase()}${text.slice(1)}${todo}`
}

/** @description Whether sync runs on this device, and what it waits for, in words. */
export function standText(stand: SyncStand): string {
	switch (stand.kind) {
		case 'not-joined':
			return `Off: this device hasn't joined a vault, so nothing is sent from it or comes to it.${stand.note ? ` ${stand.note}` : ''}`
		case 'starting':
			return 'Starting…'
		case 'waits':
			return `Waiting for your server (${stand.problem}). This folder came with a join link, and only your server can say whether it's for this device. Until then nothing is sent from this device or comes to it. It asks again by itself. If that server is gone for good, press Unpair at the end of Settings → Oxidian → Sync.`
		case 'whose':
			return whoseText(stand)
		case 'installing':
			return installingText(stand)
		case 'not-started':
			return `Off: sync couldn't start on this device (${stand.problem}), so nothing is sent from it or comes to it. It tries again ${triedAgain(stand.isTriedAgain)}.`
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
export const bringsUpdates = (stand: SyncStand): boolean => !mayGoOn(stand) && stand.kind !== 'not-joined' && stand.kind !== 'not-started' && stand.kind !== 'off'
