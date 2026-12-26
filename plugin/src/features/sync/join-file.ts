/*
	──────────────────────────────
	       A ready vault's join file
	──────────────────────────────
	A vault made by the join page, the setup program or the phone app holds `.oxidian/join.json` (`JOIN_FILE`):
	the server, the vault and a one-time code. On its first start the plugin joins with it exactly as an
	`obsidian://oxidian-invite` link would, then deletes it. The decisions and their steps live here, behind small
	ports (`JoinFilePorts`), so they can be tested; `SyncController` only supplies the ports.

	The setup program also writes what the person chose while installing (`JoinChoices`): a new person's name and
	this device's name, so it joins by itself without the join form, and what this device keeps of each folder,
	which is in place before the first sync (`joinChoicesFor`), so a folder left out never comes down.

	→ KEY: it never runs on a device that is already paired, and leaves a file for another vault alone there. One for
	  the very vault the device has joined is the leftover of its own join, and goes; unless its code can still be
	  used: then the pairing may be an earlier folder's (`settlePairing`), and the device joins anew.
	→ GOTCHA: a failed join keeps the file, so the next start (or the form in settings) can try again; only a
	  code the server says is used up or expired is reported as such, and the file stays for the person to see.

	The setup program may also join by itself and download the vault before Obsidian opens. Once it has used the
	code it replaces the join file with `SETUP_PENDING_FILE` until this device's pairing is stored: a plugin that
	finds that file and no pairing can't join (the code is spent), so it tells the person to finish in setup.
*/

import type { App, DataAdapter } from 'obsidian'
import { JOIN_FILE, joinFileChoices, joinTarget, parseSetupPending, seedCodeHash, SETUP_PENDING_FILE, SyncError, type JoinFile, type JoinInfo, type JoinTarget } from '@oxidian/protocol'
import { FOLDER_ID_FILE, folderIdIn, newFolderId, wasGiven, type DeviceInfo, type Ports, type StoredKeys } from '@oxidian/sync-client'
import { loadDevice, type DeviceState } from './device-store'
import { inviteLink, type Invite } from './invite'

/**
 * @description Reads the join file's text. Null when it isn't JSON or its server, vault or code can't be used (the
 *   same checks a join page address gets), so a hand-edited or damaged file never reaches the server. The choices
 *   are read field by field (`joinFileChoices`): a bad one is left out, the rest of the file still joins.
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
	const fields = raw as Record<string, unknown>
	const { server, vault, code, vaultName } = fields
	if (typeof server !== 'string' || typeof vault !== 'string' || typeof code !== 'string') return null
	const target = joinTarget(server, vault, code)
	if (!target) return null
	return { ...target, ...(typeof vaultName === 'string' && vaultName ? { vaultName } : {}), ...joinFileChoices(fields) }
}

/**
 * What a join file is to this device:
 * - 'none': nothing (it has joined a vault, and the file is for another one, or can't be read);
 * - 'this-vault': it's for the vault this device has joined: its own join's leftover, unless the code can still be
 *   used (`settlePairing`);
 * - 'invalid': it can't be read; tell the person, and leave it;
 * - 'check': ask the server whether its code can still be used, then `afterCheck`.
 */
export type JoinFilePlan = 'none' | 'this-vault' | 'invalid' | 'check'

/**
 * @description Decides what a join file means here, from whether this device is paired already.
 * @param paired - this device's server and vault, or null when it hasn't joined any vault yet
 * @param file - the join file as `readJoinFile` read it (null: unreadable)
 */
export function planJoinFile(paired: { server: string; vault: string } | null, file: JoinFile | null): JoinFilePlan {
	if (paired) return file && sameVault(paired, file) ? 'this-vault' : 'none'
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

/** How long the server may take to say whether a code can still be used, before that counts as no answer. */
const ANSWER_MS = 15_000

/** The one call `checkJoinCode` makes; `fetch`, or a stand-in in tests. */
export type InfoFetch = (url: string) => Promise<Response>

/**
 * @description Asks the vault's server about a join code (`GET <server>/join/<vault>/<code>/info`). Reading it never
 *   uses the code up; only the device's POST to `claim` does. Never throws: a network failure is `unknown`, and so is
 *   no answer within `answerMs`.
 */
export async function checkJoinCode(fetcher: InfoFetch, target: Invite, answerMs = ANSWER_MS): Promise<JoinCheck> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const none = new Promise<JoinCheck>((resolve) => {
		timer = setTimeout(() => resolve({ state: 'unknown', reason: 'the server gave no answer' }), answerMs)
	})
	try {
		return await Promise.race([askAboutCode(fetcher, target), none])
	} finally {
		clearTimeout(timer)
	}
}

async function askAboutCode(fetcher: InfoFetch, target: Invite): Promise<JoinCheck> {
	let res: Response
	try {
		res = await fetcher(`${target.server}/join/${encodeURIComponent(target.vault)}/${encodeURIComponent(target.code)}/info`)
	} catch (e) {
		// RECOVER: no answer at all; the caller falls back to the join form, and the file stays for the next start.
		return { state: 'unknown', reason: e instanceof Error ? e.message : String(e) }
	}
	// The server answers every unusable code (used, expired, unknown, or a kind a join page refuses) with 409, and with
	// that nothing else: one that can't look answers 5xx.
	if (res.status === 409) return { state: 'unusable' }
	if (!res.ok) return { state: 'unknown', reason: `the server answered ${res.status}` }
	const info = (await res.json().catch(() => null)) as Partial<JoinInfo> | null
	if (!info || (info.kind !== 'person' && info.kind !== 'device')) return { state: 'unknown', reason: 'the server sent something unexpected' }
	return { state: 'usable', info: info as JoinInfo }
}

/**
 * What a checked join file leads to:
 * - 'join': join now, with no questions: a device code, or a person code whose file carries the new person's
 *   name (`personName`, from the setup program);
 * - 'ask': open the join form, filled in, for the person to finish (`why` says what they're asked for);
 * - 'unusable': tell the person the link no longer works.
 */
export type JoinFileAction =
	| { do: 'join'; by: string; personName?: string }
	| { do: 'ask'; why: 'name' | 'yaos' | 'unknown' }
	| { do: 'unusable' }

/**
 * @description Decides how to join with a checked join file.
 * @param check - what the server said about its code
 * @param yaosEnabled - YAOS is switched on in this vault: two sync tools mustn't run at once, so the person
 *   finishes in settings, where switching from YAOS is explained
 * @param personName - the new person's name from the join file, when the setup program asked it; only a person
 *   code uses it (a device joins as the person its code is for)
 */
export function afterCheck(check: JoinCheck, yaosEnabled: boolean, personName?: string): JoinFileAction {
	if (check.state === 'unusable') return { do: 'unusable' }
	if (check.state === 'unknown') return { do: 'ask', why: 'unknown' }
	if (yaosEnabled) return { do: 'ask', why: 'yaos' }
	// A device of an existing person needs nothing more; a new person, their name, asked unless the file has it.
	if (check.info.kind === 'device') return { do: 'join', by: check.info.by }
	return personName ? { do: 'join', by: check.info.by, personName } : { do: 'ask', why: 'name' }
}

/**
 * @description What the person reads when the join file's code can't be used any more.
 * @param by - who made the link, when known (the server names them only while the code is still usable)
 */
export function unusableJoinMessage(by?: string): string {
	return `This vault's join link has been used or has expired. Ask ${by ? by : 'whoever invited you'} for a new one, and open it on this device.`
}

/** @description What the person reads when this device joined, but syncing couldn't start (`why`). */
export function joinedNotStartedMessage(deviceName: string, why: string, vaultName?: string): string {
	return `Oxidian: this device ("${deviceName}") joined the vault${vaultName ? ` "${vaultName}"` : ''}, but sync couldn't start (${why}). It tries again when Obsidian next starts.`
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
	/** The name a device joining by itself gets when the join file names none. */
	deviceName: () => string
	/**
	 * Joins with an invite link, as the join form does (a new person with `personName`); throws what claiming
	 * throws. The join file's folder choices are its own to read (`joinChoicesFor`), as for a join from the form.
	 */
	join: (link: string, deviceName: string, personName?: string) => Promise<void>
	/** Opens the join form with the link, and any names the join file has, filled in, telling the person what's left. */
	ask: (link: string, message: string, names: Pick<JoinFile, 'personName' | 'deviceName'>) => void
	/** Tells the person something; `sticky` stays until dismissed. */
	notify: (message: string, sticky?: boolean) => void
	/**
	 * Oxidian was switched off since these steps began, or this device unpaired. Looked at after every wait: Oxidian's next instance may be at
	 * work in this folder by then, and nothing may be used up, deleted or started beside it.
	 */
	isOver: () => boolean
}

/** This device's server and vault, or null when it hasn't joined one. */
const pairedVault = (ports: Pick<JoinFilePorts, 'app'>) => loadDevice(ports.app)?.device ?? null

/** What `settlePairing` may do. */
export interface SettlePorts extends JoinFilePorts {
	adapter: Pick<DataAdapter, 'exists' | 'read' | 'write' | 'remove'>
	/** The folder id that this pairing's sync database recorded (sync-client `STORE_FOLDER`), or null. */
	recordedFolder: (pairing: DeviceState) => Promise<string | null>
	/** Forgets this device's pairing. Its database stays as it is. */
	letGo: () => Promise<void>
}

/**
 * What came of it (`settlePairing`):
 * - 'start': whatever pairing this device has now may start;
 * - 'joined': this device has joined anew just now, and its sync was started (what kept it from starting was said);
 * - 'wait': sync may not start yet: `why` nobody knows whose folder this is, or why joining anew failed. To be tried again.
 */
export type Settled = { go: 'start' | 'joined' } | { go: 'wait'; why: string }

/**
 * @description Before a pairing's sync starts: whether the pairing found on this device is this folder's at all.
 *
 *   Obsidian on a phone keeps the pairing and the sync database by the folder's path. A vault set up anew where an
 *   earlier one was deleted therefore finds that one's, and its sync would take every file the new folder doesn't
 *   keep for one that the person deleted, for everybody.
 *
 *   1. The folder has the id that the pairing's database recorded: it is this pairing's. A join file in it is a leftover,
 *      or somebody dropped it there, whoever it is for.
 *   2. A folder with no id gets one, before anything else is done or asked. From then on, however this ends (used code,
 *      lost answer, Obsidian closed in the middle), the pairing's sync takes the folder for another one: it starts over,
 *      which deletes nothing.
 *   3. The server says whether the code can still be used. A code works once, so then the pairing found here never used
 *      it: the folder was set up after it, and this device joins anew with the file, as any new one does. A used or
 *      expired code says nothing, and the pairing goes on.
 *
 * → KEY: never by itself as somebody else, unless an id says that the folder is new: what is in it may be the private
 *   notes of the person who is paired here, and would go to the other one's devices.
 * → KEY: the new pairing takes the old one's place in one step, once the code is used. As long as joining fails, for want
 *   of the network say, this device has the pairing it had, and it's tried again.
 * → NOTE: a code for a new person leaves the pairing alone: joining with it would make this person a second one.
 * @throws what reading the disk or the database throws, and giving the folder an id: nothing is known then, and no sync
 *   may start
 */
export async function settlePairing(ports: SettlePorts, answerMs = ANSWER_MS): Promise<Settled> {
	const { adapter } = ports
	const pairing = loadDevice(ports.app)
	if (!pairing || !(await adapter.exists(JOIN_FILE))) return { go: 'start' }

	const recorded = await ports.recordedFolder(pairing)
	const here = (await adapter.exists(FOLDER_ID_FILE)) ? folderIdIn(await adapter.read(FOLDER_ID_FILE)) : null
	if (here && here === recorded) {
		await tidyJoinFile(ports)
		return { go: 'start' }
	}
	const file = await joinFileHere(adapter)
	if (!file || planJoinFile(pairing.device, file) !== 'this-vault') return { go: 'start' }

	/** Nothing says whether this folder is new. */
	const isUnsure = !recorded && (!here || wasGiven(here))
	if (!here) await adapter.write(FOLDER_ID_FILE, newFolderId(isUnsure))

	const check = await checkJoinCode(ports.fetch, file, answerMs)
	// (Or unpaired by hand, or joined anew, while the server was being asked.)
	if (ports.isOver() || !isPairedAs(ports, pairing)) return { go: 'start' }
	if (check.state === 'unknown') return { go: 'wait', why: check.reason }
	if (check.state === 'usable' && check.info.kind === 'device') {
		if (!isUnsure || check.info.personId === pairing.device.personId) return joinAnew(ports, file, pairing)
		ports.notify(notYoursMessage(check.info.personName), true)
	}
	await tidyJoinFile(ports)
	return { go: 'start' }
}

/** Whether this device's pairing is still that one. */
const isPairedAs = (ports: Pick<JoinFilePorts, 'app'>, { device }: DeviceState) => pairedVault(ports)?.deviceId === device.deviceId

/** The folder's join file as `readJoinFile` reads it; null too when it was taken away just now. @throws when it can't be read */
async function joinFileHere(adapter: Pick<DataAdapter, 'exists' | 'read'>): Promise<JoinFile | null> {
	try {
		return readJoinFile(await adapter.read(JOIN_FILE))
	} catch (e) {
		if (!(await adapter.exists(JOIN_FILE))) return null
		throw e
	}
}

/** Joins with a device code from the join file, in place of the pairing found here (`settlePairing`). */
async function joinAnew(ports: SettlePorts, file: JoinFile, pairing: DeviceState): Promise<Settled> {
	// Two sync tools mustn't run at once: the person finishes in settings, as on any new device (`afterCheck`).
	if (ports.yaosEnabled()) {
		await ports.letGo()
		return { go: 'start' }
	}
	const deviceName = file.deviceName ?? ports.deviceName()
	try {
		await ports.join(inviteLink(file.server, file.vault, file.code), deviceName)
	} catch (e) {
		const why = e instanceof Error ? e.message : String(e)
		if (!isPairedAs(ports, pairing)) {
			console.error('Oxidian: joined with the join file, but sync could not start', e)
			ports.notify(joinedNotStartedMessage(deviceName, why, file.vaultName), true)
			return { go: 'joined' }
		}
		// RECOVER: tried again, from the first step on. (A code that was used up meanwhile, by this very try too, is found out then.)
		console.error('Oxidian: joining with the join file failed', e)
		return { go: 'wait', why }
	}
	ports.notify(joinedMessage(deviceName, file.vaultName))
	return { go: 'joined' }
}

/** @description What the person reads when the join file is for another person than the one this device syncs the vault as, and wasn't used. */
export function notYoursMessage(personName?: string): string {
	const who = personName ?? 'somebody else'
	return `Oxidian: the join link that came with this folder is for ${who}. This device goes on syncing the vault as before, and the link was not used. To join as ${who}, press Unpair at the end of Settings → Oxidian → Sync, then open the link again.`
}

/** @description What the person reads when this device has joined, by itself or as the new person `personName`. */
const joinedMessage = (deviceName: string, vaultName?: string, personName?: string): string =>
	`${personName ? `Welcome, ${personName}! This` : 'Oxidian: this'} device ("${deviceName}") joined the vault${vaultName ? ` "${vaultName}"` : ''}. Sync is starting.`

/** @description How long to wait before the server is asked again, after `tries` times without an answer: 2 s, 4 s and so on, up to a minute. */
export const askAgainMs = (tries: number): number => Math.min(2 ** tries * 1000, 60_000)

/**
 * @description Startup's use of the join file: does nothing on a joined device (`settlePairing` had its say),
 *   nor without one (except report setup's unfinished join, `setupPendingMessage`); otherwise checks the code and
 *   joins by itself, asks, or reports it unusable. The file is
 *   deleted only by a successful join (`ports.join` ends in `tidyJoinFile`); every failure leaves it.
 * @throws what reading the file throws (the caller is a boundary that reports it)
 */
export async function runJoinFile(ports: JoinFilePorts, answerMs = ANSWER_MS): Promise<void> {
	const { adapter } = ports
	if (!(await adapter.exists(JOIN_FILE))) return setupPendingNotice(ports)
	const file = readJoinFile(await adapter.read(JOIN_FILE))
	const plan = planJoinFile(pairedVault(ports), file)
	if (plan === 'none' || plan === 'this-vault') return
	if (plan === 'invalid' || !file) {
		ports.notify(`Oxidian: this vault's join file (${JOIN_FILE}) can't be read, so the vault can't join by itself. Ask for a new join link.`, true)
		return
	}

	const action = afterCheck(await checkJoinCode(ports.fetch, file, answerMs), ports.yaosEnabled(), file.personName)
	// (Or joined by hand while the server was being asked: nothing left to do.)
	if (ports.isOver() || pairedVault(ports)) return
	const link = inviteLink(file.server, file.vault, file.code)
	const names = { personName: file.personName, deviceName: file.deviceName }
	if (action.do === 'unusable') return ports.notify(unusableJoinMessage(), true)
	if (action.do === 'ask') return ports.ask(link, askJoinMessage(action.why, file.vaultName), names)

	const deviceName = file.deviceName ?? ports.deviceName()
	try {
		await ports.join(link, deviceName, action.personName)
	} catch (e) {
		// Used up between the check and the join (by another device, or cancelled): say who to ask.
		if (e instanceof SyncError && e.code === 'invite-used') return ports.notify(unusableJoinMessage(action.by), true)
		const why = e instanceof Error ? e.message : String(e)
		// The code was claimed and the pairing kept, but syncing couldn't start: joining again can't help.
		if (pairedVault(ports)) {
			console.error('Oxidian: joined with the join file, but sync could not start', e)
			return ports.notify(joinedNotStartedMessage(deviceName, why, file.vaultName), true)
		}
		// RECOVER: the form, filled in, lets the person retry; the file stays for the next start too.
		console.error('Oxidian: joining with the join file failed', e)
		return ports.ask(link, `Oxidian couldn't join this vault by itself (${why}). Press Join in Oxidian's settings → Sync to try again.`, names)
	}
	ports.notify(joinedMessage(deviceName, file.vaultName, action.personName))
}

/**
 * @description What the person reads when the setup program used the vault's join code but didn't finish storing
 *   this device's pairing (it stopped, or was closed): running it again finishes, without a new code.
 */
export function setupPendingMessage(vaultName?: string): string {
	return `Oxidian setup didn't finish joining this vault${vaultName ? ` ("${vaultName}")` : ''}: run the setup program again to finish. It won't use up a new invite.`
}

/**
 * @description Startup without a join file: when the setup program's pending marker is there and this device has no
 *   pairing, says so (sticky). Leaves the marker: the setup program deletes it when it finishes.
 * @throws what reading the marker throws (the caller is a boundary that reports it)
 */
async function setupPendingNotice(ports: Pick<JoinFilePorts, 'app' | 'adapter' | 'notify'>): Promise<void> {
	if (pairedVault(ports) || !(await ports.adapter.exists(SETUP_PENDING_FILE))) return
	const pending = parseSetupPending(await ports.adapter.read(SETUP_PENDING_FILE))
	ports.notify(setupPendingMessage(pending?.vaultName), true)
}

/**
 * @description Whether this start is the first of a pairing the plugin didn't make here: the setup program joined
 *   (it stores the pairing before Obsidian opens), so nobody has welcomed the person or told them about their
 *   recovery link yet, as the plugin's own join does.
 * @param newStore - the engine found its store empty at this start (`SyncEngine.newStore`).
 *   → NOTE: a store lost since (IndexedDB cleared) reads the same, and is welcomed again.
 * @param joined - the pairing joined an existing vault (`DeviceState.joined`)
 * @param pairedHere - this plugin made the pairing since Obsidian started (its own join or setup already spoke)
 * @param movedFromShared - the store started from a store it shared with another device: a pairing moving house
 */
export function welcomesSetupPairing(newStore: boolean, joined: boolean | undefined, pairedHere: boolean, movedFromShared: boolean): boolean {
	return newStore && !!joined && !pairedHere && !movedFromShared
}

/** @description The welcome on the first start of a pairing the setup program made (`welcomesSetupPairing`). */
export function setupWelcomeMessage(deviceName: string, personName?: string): string {
	return `${personName ? `Welcome, ${personName}! This` : 'Oxidian: this'} device ("${deviceName}") has joined the vault. Sync is catching up with it now.`
}

/** What `joinWith` may do: read the vault's join file, claim the code, and keep the pairing (then start syncing). */
export interface JoinPorts {
	adapter: Pick<DataAdapter, 'exists' | 'read'>
	/** Claims the code with a new key pair; throws what claiming throws. */
	claim: (invite: Invite, deviceName: string, personName?: string) => Promise<{ device: DeviceInfo; keys: StoredKeys }>
	/**
	 * Saves the pairing and starts syncing with it, keeping `joinedCodeHash` in the pairing's new store before the
	 * engine's first start (sync-client `JOINED_CODE_HASH`).
	 */
	paired: (state: DeviceState, joinedCodeHash: string) => Promise<void>
}

/**
 * @description Joins with an invite: claims its code, then keeps the pairing together with what the join file for
 *   this very code says this device keeps (`joinChoicesFor`), so the engine has the choices from its first start on,
 *   and with the code's hash (`seedCodeHash`), so the engine imports a file list the phone app downloaded the vault
 *   with for this code. Every way of joining with a code (the join file, a join link, the join form) comes here.
 * @param invite - the link's server, vault and code
 * @param deviceName - this device's name
 * @param personName - a new person's name (a person code)
 * @throws what reading the join file or claiming throws: nothing is paired then
 */
export async function joinWith(ports: JoinPorts, invite: Invite, deviceName: string, personName?: string): Promise<void> {
	// Read before the code is used: the join file goes once this device has joined.
	const joinChoices = await joinChoicesFor(ports, invite)
	// Before the claim too, so nothing that can fail stands between using the code and keeping the pairing.
	const joinedCodeHash = await seedCodeHash(invite.code)
	const { device, keys } = await ports.claim(invite, deviceName, personName)
	await ports.paired({ device, keys, deviceName, joined: true, ...(joinChoices ? { joinChoices } : {}) }, joinedCodeHash)
}

/** The join form's first values: a join file's names when it brought any, else empty and this device's own name. */
export function joinFormNames(names: Pick<JoinFile, 'personName' | 'deviceName'>, defaultDeviceName: string): { personName: string; deviceName: string } {
	return { personName: names.personName ?? '', deviceName: names.deviceName ?? defaultDeviceName }
}

/**
 * @description What the join file says this device keeps, for a join with `target`: only when the file is for that
 *   very code (same server, vault and code), whether the join runs by itself or from the form the file opened.
 *   Null without a usable file, for another link, or when it chose nothing.
 * @param target - the link being joined with
 * @returns the choices in the engine's shape (`Ports.joinChoices`)
 * @throws what reading the file throws: the join stops before its code is used, rather than syncing without them
 */
export async function joinChoicesFor(ports: { adapter: Pick<DataAdapter, 'exists' | 'read'> }, target: JoinTarget): Promise<Ports['joinChoices'] | null> {
	if (!(await ports.adapter.exists(JOIN_FILE))) return null
	const file = readJoinFile(await ports.adapter.read(JOIN_FILE))
	if (!file || !sameVault(file, target) || file.code !== target.code) return null
	if (!file.folders?.length && file.quietDays === undefined) return null
	return { folders: file.folders ?? [], ...(file.quietDays === undefined ? {} : { quietDays: file.quietDays }) }
}

/**
 * @description Deletes the join file if it is for the vault that this device has joined: after any join (the form's, or
 *   the join file's own), and where nothing is left to do with it (`settlePairing`). Never throws: one that another program
 *   holds, say, keeps sync from nothing, and the next start tries again.
 */
export async function tidyJoinFile(ports: Pick<JoinFilePorts, 'app' | 'adapter'>): Promise<void> {
	const { adapter } = ports
	try {
		if (!(await adapter.exists(JOIN_FILE))) return
		const file = readJoinFile(await adapter.read(JOIN_FILE))
		if (planJoinFile(pairedVault(ports), file) === 'this-vault') await adapter.remove(JOIN_FILE)
	} catch (e) {
		// REPORT: the next start deletes the leftover file instead.
		console.error('Oxidian: could not delete the join file', e)
	}
}
