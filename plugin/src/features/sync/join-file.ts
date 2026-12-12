/*
	──────────────────────────────
	       A ready vault's join file
	──────────────────────────────
	A vault made by the join page, the setup program or the phone app holds `.oxidian/join.json` (`JOIN_FILE`):
	the server, the vault and a one-time code. On its first start the plugin joins with it exactly as an
	`obsidian://oxidian-invite` link would, then deletes it. The decisions and their steps live here, behind small
	ports (`JoinFilePorts`), so they can be tested; `SyncController` only supplies the ports.

	→ KEY: it never runs on a device that is already paired. A paired device only tidies a join file left over
	  from its own join (same server and vault), and leaves any other one alone.
	→ GOTCHA: a failed join keeps the file, so the next start (or the form in settings) can try again; only a
	  code the server says is used up or expired is reported as such, and the file stays for the person to see.
*/

import type { App, DataAdapter } from 'obsidian'
import { JOIN_FILE, joinTarget, SyncError, type JoinFile, type JoinInfo } from '@oxidian/protocol'
import { loadDevice } from './device-store'
import { inviteLink, type Invite } from './invite'

/**
 * @description Reads the join file's text. Null when it isn't JSON or its server, vault or code can't be used (the
 *   same checks a join page address gets), so a hand-edited or damaged file never reaches the server.
 */
export function readJoinFile(text: string): JoinFile | null {
	let raw: unknown
	try {
		raw = JSON.parse(text)
	} catch {
		// RECOVER: not JSON reads as "no usable join file"; the caller says so to the person.
		return null
	}
	if (!raw || typeof raw !== 'object') return null
	const { server, vault, code, vaultName } = raw as Record<string, unknown>
	if (typeof server !== 'string' || typeof vault !== 'string' || typeof code !== 'string') return null
	const target = joinTarget(server, vault, code)
	if (!target) return null
	return typeof vaultName === 'string' && vaultName ? { ...target, vaultName } : target
}

/**
 * What to do about a join file found at startup:
 * - 'none': nothing (this device is already paired, and the file isn't its own leftover);
 * - 'remove': delete it, it's the leftover of this device's own join;
 * - 'invalid': it can't be read; tell the person, and leave it;
 * - 'check': ask the server whether its code can still be used, then `afterCheck`.
 */
export type JoinFilePlan = 'none' | 'remove' | 'invalid' | 'check'

/**
 * @description Decides what a join file found at startup leads to, from whether this device is paired already.
 * @param paired - this device's server and vault, or null when it hasn't joined any vault yet
 * @param file - the join file as `readJoinFile` read it (null: unreadable)
 */
export function planJoinFile(paired: { server: string; vault: string } | null, file: JoinFile | null): JoinFilePlan {
	if (paired) return file && sameVault(paired, file) ? 'remove' : 'none'
	return file ? 'check' : 'invalid'
}

const sameVault = (a: { server: string; vault: string }, b: { server: string; vault: string }) =>
	a.server.replace(/\/+$/, '') === b.server.replace(/\/+$/, '') && a.vault === b.vault

/** What the server said about a join code, without using it up. */
export type JoinCheck =
	/** It can be used: who it's for and who made it. */
	| { state: 'usable'; info: JoinInfo }
	/** Used, expired, cancelled, or not a code a join page takes. */
	| { state: 'unusable' }
	/** No answer the plugin understands (offline, or an older server): nothing is known. */
	| { state: 'unknown'; reason: string }

/** The one call `checkJoinCode` makes; `fetch`, or a stand-in in tests. */
export type InfoFetch = (url: string) => Promise<Response>

/**
 * @description Asks the vault's server about a join code (`GET <server>/join/<vault>/<code>/info`). Reading it never
 *   uses the code up; only the device's POST to `claim` does. Never throws: a network failure is `unknown`.
 */
export async function checkJoinCode(fetcher: InfoFetch, target: Invite): Promise<JoinCheck> {
	let res: Response
	try {
		res = await fetcher(`${target.server}/join/${encodeURIComponent(target.vault)}/${encodeURIComponent(target.code)}/info`)
	} catch (e) {
		// RECOVER: no answer at all; the caller falls back to the join form, and the file stays for the next start.
		return { state: 'unknown', reason: e instanceof Error ? e.message : String(e) }
	}
	// The server answers every unusable code (used, expired, unknown, or a kind a join page refuses) with 409.
	if (res.status === 409) return { state: 'unusable' }
	if (!res.ok) return { state: 'unknown', reason: `the server answered ${res.status}` }
	const info = (await res.json().catch(() => null)) as Partial<JoinInfo> | null
	if (!info || (info.kind !== 'person' && info.kind !== 'device')) return { state: 'unknown', reason: 'the server sent something unexpected' }
	return { state: 'usable', info: info as JoinInfo }
}

/**
 * What a checked join file leads to:
 * - 'join': join now, with this device's default name and no questions (a device code);
 * - 'ask': open the join form, filled in, for the person to finish (`why` says what they're asked for);
 * - 'unusable': tell the person the link no longer works.
 */
export type JoinFileAction = { do: 'join'; by: string } | { do: 'ask'; why: 'name' | 'yaos' | 'unknown' } | { do: 'unusable' }

/**
 * @description Decides how to join with a checked join file.
 * @param check - what the server said about its code
 * @param yaosEnabled - YAOS is switched on in this vault: two sync tools mustn't run at once, so the person
 *   finishes in settings, where switching from YAOS is explained
 */
export function afterCheck(check: JoinCheck, yaosEnabled: boolean): JoinFileAction {
	if (check.state === 'unusable') return { do: 'unusable' }
	if (check.state === 'unknown') return { do: 'ask', why: 'unknown' }
	if (yaosEnabled) return { do: 'ask', why: 'yaos' }
	// A new person types their own name; a device of an existing person needs nothing more.
	return check.info.kind === 'device' ? { do: 'join', by: check.info.by } : { do: 'ask', why: 'name' }
}

/**
 * @description What the person reads when the join file's code can't be used any more.
 * @param by - who made the link, when known (the server names them only while the code is still usable)
 */
export function unusableJoinMessage(by?: string): string {
	return `This vault's join link has been used or has expired. Ask ${by ? by : 'whoever invited you'} for a new one, and open it on this device.`
}

/**
 * @description What the person reads when the join form opens from a join file.
 * @param why - from `afterCheck`
 */
export function askJoinMessage(why: 'name' | 'yaos' | 'unknown', vaultName?: string): string {
	const vault = vaultName ? ` "${vaultName}"` : ''
	if (why === 'name') return `Welcome! To join the vault${vault}, type your name in Oxidian's settings → Sync, and press Join.`
	if (why === 'yaos') return `This vault is ready to join${vault}, but YAOS is switched on. See Oxidian's settings → Sync to switch from YAOS, then press Join.`
	return `Oxidian couldn't reach this vault's server to join${vault}. Check the connection, then press Join in Oxidian's settings → Sync (it also tries again when Obsidian next starts).`
}

/** What the join file's steps may do: the plugin's own pieces in Obsidian, stand-ins in tests. */
export interface JoinFilePorts {
	/**
	 * Where this device's pairing is kept. Read at every decision (never passed in as a value), so a device that
	 * joined meanwhile, by hand or by this file, is always seen as joined.
	 */
	app: Pick<App, 'loadLocalStorage'>
	/** The vault's own files (the join file lives in `.oxidian/`, outside Obsidian's file list). */
	adapter: Pick<DataAdapter, 'exists' | 'read' | 'remove'>
	/** Asks the server about the code (`checkJoinCode`). */
	fetch: InfoFetch
	yaosEnabled: () => boolean
	/** The name a device joining by itself gets. */
	deviceName: () => string
	/** Joins with an invite link, as the join form does; throws what claiming throws. */
	join: (link: string, deviceName: string) => Promise<void>
	/** Opens the join form with the link filled in, telling the person what's left. */
	ask: (link: string, message: string) => void
	/** Tells the person something; `sticky` stays until dismissed. */
	notify: (message: string, sticky?: boolean) => void
}

/** This device's server and vault, or null when it hasn't joined one. */
const pairedVault = (ports: Pick<JoinFilePorts, 'app'>) => loadDevice(ports.app)?.device ?? null

/**
 * @description Startup's use of the join file: does nothing without one or on a joined device (except delete its
 *   own leftover), otherwise checks the code and joins by itself, asks, or reports it unusable. The file is
 *   deleted only by a successful join (`ports.join` ends in `tidyJoinFile`); every failure leaves it.
 * @throws what reading or deleting the file throws (the caller is a boundary that reports it)
 */
export async function runJoinFile(ports: JoinFilePorts): Promise<void> {
	const { adapter } = ports
	if (!(await adapter.exists(JOIN_FILE))) return
	const file = readJoinFile(await adapter.read(JOIN_FILE))
	const plan = planJoinFile(pairedVault(ports), file)
	if (plan === 'none') return
	if (plan === 'remove') return adapter.remove(JOIN_FILE)
	if (plan === 'invalid' || !file) {
		ports.notify(`Oxidian: this vault's join file (${JOIN_FILE}) can't be read, so the vault can't join by itself. Ask for a new join link.`, true)
		return
	}

	const action = afterCheck(await checkJoinCode(ports.fetch, file), ports.yaosEnabled())
	// Joined by hand while the server was being asked: nothing left to do.
	if (pairedVault(ports)) return
	const link = inviteLink(file.server, file.vault, file.code)
	if (action.do === 'unusable') return ports.notify(unusableJoinMessage(), true)
	if (action.do === 'ask') return ports.ask(link, askJoinMessage(action.why, file.vaultName))

	const deviceName = ports.deviceName()
	try {
		await ports.join(link, deviceName)
	} catch (e) {
		// Used up between the check and the join (by another device, or cancelled): say who to ask.
		if (e instanceof SyncError && e.code === 'invite-used') return ports.notify(unusableJoinMessage(action.by), true)
		// RECOVER: the form, filled in, lets the person retry; the file stays for the next start too.
		console.error('Oxidian: joining with the join file failed', e)
		const why = e instanceof Error ? e.message : String(e)
		return ports.ask(link, `Oxidian couldn't join this vault by itself (${why}). Press Join in Oxidian's settings → Sync to try again.`)
	}
	ports.notify(`Oxidian: this device ("${deviceName}") joined the vault${file.vaultName ? ` "${file.vaultName}"` : ''}. Sync is starting.`)
}

/**
 * @description After any join (the form's, or the join file's own): deletes the join file if it was for the vault
 *   this device has just joined. Never throws: the join itself worked, and the next start deletes a leftover.
 */
export async function tidyJoinFile(ports: Pick<JoinFilePorts, 'app' | 'adapter'>): Promise<void> {
	const { adapter } = ports
	try {
		if (!(await adapter.exists(JOIN_FILE))) return
		const file = readJoinFile(await adapter.read(JOIN_FILE))
		if (planJoinFile(pairedVault(ports), file) === 'remove') await adapter.remove(JOIN_FILE)
	} catch (e) {
		// RECOVER: the join itself worked; the next start deletes the leftover file instead.
		console.error('Oxidian: could not delete the join file after joining', e)
	}
}
