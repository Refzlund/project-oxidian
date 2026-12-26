/*
	──────────────────────────────
	       A ready vault's join file
	──────────────────────────────
	A vault made by the join page, the setup program or the phone app holds `.oxidian/join.json` (`JOIN_FILE`):
	the server, the vault and a one-time code. On its first start the plugin joins with it exactly as an
	`obsidian://oxidian-invite` link would. The decisions and their steps live here, behind small ports
	(`JoinFilePorts`), so they can be tested; `SyncController` only supplies the ports.

	The setup program also writes what the person chose while installing (`JoinChoices`): a new person's name and
	this device's name, so it joins by itself without the join form, and what this device keeps of each folder,
	which is in place before the first sync (`joinChoicesFor`), so a folder left out never comes down.

	→ KEY: ONE rule decides about a device that has a pairing already: that pairing's sync starts only in a folder that is its own
	  for sure (`settlePairing`). Obsidian on a phone keeps the pairing by the folder's path, so it may be an earlier folder's,
	  and an earlier person's. Two people's files never come together in one folder because Oxidian chose so by itself: what
	  one of them keeps private would go to the other's devices as the other's own.
	→ KEY: the folder's own id is the proof. So it has one before this device joins with a code, and the new pairing's database
	  records it before the pairing is kept: from then on, whatever pairing is found here is the folder's, or isn't.
	→ KEY: the file stays until the server has let this device in, and some minutes more (`JoinKeys`): Obsidian writes a new
	  pairing to the disk with a delay, and the file is what the device joins with again when that was lost.
	→ GOTCHA: a failed join keeps the file, so the next start (or the form in settings) can try again; only a
	  code the server says is used up or expired is reported as such, and the file stays for the person to see.

	The setup program may also join by itself and download the vault before Obsidian opens. Once it has used the
	code it replaces the join file with `SETUP_PENDING_FILE` until this device's pairing is stored: a plugin that
	finds that file and no pairing can't join (the code is spent), so it tells the person to finish in setup.
*/

import type { App, DataAdapter } from 'obsidian'
import {
	JOIN_FILE,
	joinFileChoices,
	joinTarget,
	parseSetupPending,
	parseSetupSeed,
	seedCodeHash,
	SETUP_PENDING_FILE,
	SETUP_SEED_FILE,
	SyncError,
	type JoinFile,
	type JoinInfo,
	type JoinTarget
} from '@oxidian/protocol'
import { FOLDER_ID_FILE, folderIdIn, newFolderId, wasGiven, type FolderChange, type Ports, type StoredKeys } from '@oxidian/sync-client'
import { loadDevice, personOf, type DeviceState } from './device-store'
import { inviteLink, type Invite } from './invite'
import { namesPairing, writePairedFile } from './paired-file'
import { elsewhereText, INSTEAD } from './stand'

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
	| { do: 'join'; by?: string; personName?: string }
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
 * @param onPhone - the phone app may have put the vault here: it makes the new link itself
 */
export function unusableJoinMessage(by?: string, onPhone = false): string {
	const ask = `sk ${by ? by : 'whoever invited you'} for a new one, and open it on this device.`
	return `This vault's join link has been used or has expired. ${onPhone ? `If the Oxidian phone app installed this vault, install it there again. Otherwise a${ask}` : `A${ask}`}`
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

/**
 * @description What the person reads when the join form opens for a folder that was last synced as somebody else, or in another vault
 *   (`PAIRED_FILE`): what is in it would go to `person`, for whom the link is.
 */
export const anothersFolderMessage = (person: string): string =>
	`Oxidian doesn't join by itself here: this vault's join link is for ${person}, and this folder was last synced as somebody else, or in another vault. If you join, everything in it syncs as ${person}'s from then on. If that is what you want, press Join in Oxidian's settings → Sync. If not, ${INSTEAD}.`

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
	/** This is a phone or tablet, where the phone app may have put the vault. */
	onPhone: boolean
	/**
	 * The public key with which this device asked to join with that code in this folder before; null: it didn't. The server may have
	 * let it in, and the answer or the pairing got lost (`JoinKeys`).
	 */
	triedWith: (code: string) => Promise<string | null>
	/**
	 * Oxidian was switched off since these steps began, or this device unpaired. Looked at after every wait: Oxidian's next instance may be at
	 * work in this folder by then, and nothing may be used up, deleted or started beside it.
	 */
	isOver: () => boolean
}

/** This device's server and vault, or null when it hasn't joined one. */
const pairedVault = (ports: Pick<JoinFilePorts, 'app'>) => loadDevice(ports.app)?.device ?? null

/*
	──────────────────────────────
	       Whose folder this is
	──────────────────────────────
	Looked at before a pairing that was there already starts to sync. What can be known: the folder's own id
	(`FOLDER_ID_FILE`), the id that the pairing's database recorded, what an install left in the folder, and whom the folder
	itself was last synced as (`PAIRED_FILE`).
*/

/** What a pairing's sync database says of the folder it is for. */
export interface KnownFolder {
	/** The folder's id (sync-client `STORE_FOLDER`); null: it recorded none, as plugins from before folder ids, and the setup program. */
	id: string | null
	/** `seedCodeHash` of the code it was joined with, where that is known. */
	joinedCode: string | null
}

/** What `settlePairing` may do. */
export interface SettlePorts extends JoinFilePorts {
	adapter: FolderAdapter & Pick<DataAdapter, 'remove' | 'stat'>
	/** What this pairing's sync database says. */
	known: (pairing: DeviceState) => Promise<KnownFolder>
	/** Forgets this device's pairing. Its database stays as it is. */
	letGo: () => void
}

/** Nobody but the person can say whose this folder is, so nothing syncs until they do. */
export interface Whose {
	kind: 'whose'
	/**
	 * What came with the folder: a link that can be used, for `person`, and where it is for another vault, that one's name; a
	 * link that can't be used any more; or none at all, and the folder is another one than this device synced.
	 */
	link: { is: 'usable'; person: string; vault: string | null } | { is: 'dead' } | { is: 'none' }
	/** As whom this device syncs the vault; null: it isn't known here. */
	you: string | null
}

/** Somebody else is still putting a vault in this folder: the phone app, or the Windows setup program. */
export interface Installing {
	kind: 'installing'
	by: 'app' | 'setup'
	/** It hasn't gone on for a good while (`GIVEN_UP_MS`): the person may say that the folder is this device's all the same. */
	givenUp: boolean
	/** See `Whose`. */
	you: string | null
}

/** How long an install may write nothing of its own before it counts as given up. (It writes a line for each file, and one may be large.) */
const GIVEN_UP_MS = 60 * 60_000

/**
 * What came of it (`settlePairing`):
 * - 'start': the pairing this device has now may start, in the folder that has the id `folder` (null: none); or it has none (any more), and joins
 *   with the file as any new one;
 * - 'wait': only the server can say more, and `why` it didn't. To be asked again;
 * - 'hold': nothing starts. To be looked at again, as an install may end meanwhile.
 */
export type Settled = { go: 'start'; folder?: string | null } | { go: 'wait'; why: string } | { go: 'hold'; at: Whose | Installing }

/**
 * @description Before a pairing's sync starts: whether the pairing found on this device is this folder's.
 *
 *   Obsidian on a phone keeps the pairing and the sync database by the folder's path. A vault set up where an earlier one
 *   was deleted finds that one's, which may be another person's. Its sync would send what is in the folder as that person's,
 *   and take what isn't for deleted.
 *
 *   - The folder has the id that the pairing's database recorded: it's the pairing's own.
 *   - It has an id, and the database recorded another one: it's a new folder (unless it names this pairing, `PAIRED_FILE`). The pairing is let go of, and this device joins
 *     with the file as one that never joined, whoever the file is for. The pairing never comes back.
 *   - One of the two has no id: nothing says whether it's new. This device joins anew only with a code that can be used, for
 *     the very person and vault it is paired with. Otherwise the person is asked.
 *   - Without a join file, an install may be under way. If none is, the folder itself may say whom it was last synced as
 *     (`PAIRED_FILE`, which no new folder has): with this very pairing's person and vault, it starts. The phone may have cleared the
 *     database, or somebody deleted the id. The engine starts over in the folder then, which deletes nothing. If it doesn't say
 *     so, the person is asked.
 *
 * → KEY: let go of before the code is used, never after: whatever ends this in between, the old pairing's sync finds the
 *   folder no more its own than before.
 * → GOTCHA: one case starts without proof: the database recorded no folder, and the folder has no id and holds nothing of an
 *   install. That is how plugins up to 0.2.0 left every vault, and how the Windows setup program leaves a new one. The engine
 *   then judges by the files (`folderVerdict`), and gives the folder its id.
 * @throws what reading the disk or the database throws, or giving the folder an id: nothing is known then, and no sync may start
 */
export async function settlePairing(ports: SettlePorts, answerMs = ANSWER_MS): Promise<Settled> {
	const { adapter } = ports
	const pairing = loadDevice(ports.app)
	if (!pairing) return { go: 'start' }
	const here = await folderIdHere(adapter)
	const known = await ports.known(pairing)
	if (here && here === known.id) return { go: 'start', folder: here }

	const found = await joinFileHere(adapter)
	if (!found) return withoutJoinFile(ports, pairing, known, here)
	// (An id that Oxidian gave the folder, for want of any, doesn't say that it's new. Nor does any in a folder that says it was synced as this very
	// pairing: a vault was put on top of what was there, and that may still be in it.)
	const isNew = !!here && !!known.id && !wasGiven(here) && (await namesPairing(adapter, pairing.device)) !== true
	const link = isNew ? null : await whoseLink(ports, pairing, found.file, answerMs)

	if (ports.isOver()) return { go: 'start' }
	// Unpaired by hand while the server was being asked, or joined anew, by an Oxidian that was just reloaded: from the start.
	if (!isPairedAs(ports, pairing)) return settlePairing(ports, answerMs)
	if (link?.is === 'unknown') return { go: 'wait', why: link.why }
	if (link && link.is !== 'ours') return { go: 'hold', at: { kind: 'whose', link, you: personOf(pairing) } }
	ports.letGo()
	return { go: 'start' }
}

/** What of Obsidian's file adapter the folder's id needs. */
type FolderAdapter = Pick<DataAdapter, 'exists' | 'read' | 'write' | 'mkdir'>

/** @description The folder's own id, or null when it has none that can be used. @throws what reading it throws */
export async function folderIdHere(adapter: Pick<DataAdapter, 'exists' | 'read'>): Promise<string | null> {
	return (await adapter.exists(FOLDER_ID_FILE)) ? folderIdIn(await adapter.read(FOLDER_ID_FILE)) : null
}

/**
 * @description The folder's own id, for a pairing that is about to be made in it, or to start. One that has none is given one, which
 *   says so (sync-client `newFolderId`).
 * @throws what reading or writing it throws
 */
export async function ownFolderId(adapter: FolderAdapter): Promise<string> {
	return (await folderIdHere(adapter)) ?? renewFolderId(adapter)
}

/**
 * @description Gives the folder another id than it has: no pairing that was used in it before finds it to be its own.
 * @returns the id
 * @throws what writing it throws
 */
export async function renewFolderId(adapter: FolderAdapter): Promise<string> {
	const id = newFolderId(true)
	const folder = FOLDER_ID_FILE.slice(0, FOLDER_ID_FILE.lastIndexOf('/'))
	if (!(await adapter.exists(folder))) await adapter.mkdir(folder)
	await adapter.write(FOLDER_ID_FILE, id)
	return id
}

/** `settlePairing` in a folder that isn't known for the pairing's, and has no join file. */
async function withoutJoinFile({ adapter }: SettlePorts, pairing: DeviceState, known: KnownFolder, here: string | null): Promise<Settled> {
	const you = personOf(pairing)
	const by = await installUnderWay(adapter, pairing, known)
	if (by) return { go: 'hold', at: { kind: 'installing', by, givenUp: await isGivenUp(adapter), you } }
	const isNamed = await namesPairing(adapter, pairing.device)
	if (isNamed) {
		// It had an id for as long as it has said so: without one, more than that may be gone from it. Given another, sync starts over.
		return { go: 'start', folder: await ownFolderId(adapter) }
	}
	if (isNamed === null && !here && !known.id) return { go: 'start', folder: null }
	return { go: 'hold', at: { kind: 'whose', link: { is: 'none' }, you } }
}

/** Whether the install under way in the folder has written nothing of its own for so long that nobody waits for it any more. */
async function isGivenUp(adapter: Pick<DataAdapter, 'stat'>): Promise<boolean> {
	const written = await Promise.all([SETUP_PENDING_FILE, SETUP_SEED_FILE].map(async (path) => (await adapter.stat(path))?.mtime ?? 0))
	const last = Math.max(...written)
	// (0: they are gone just now.)
	return last > 0 && Date.now() - last >= GIVEN_UP_MS
}

/**
 * Whether an install of a vault that this pairing had no part in is under way in the folder: the setup program's marker, or a
 * list of the files that were downloaded (`SETUP_SEED_FILE`). An install by the phone app ends with the join file, so there is
 * none yet. One that can't be read counts too: it may be just being written.
 */
async function installUnderWay(adapter: Pick<DataAdapter, 'exists' | 'read'>, { device }: DeviceState, { joinedCode }: KnownFolder): Promise<Installing['by'] | null> {
	if (await adapter.exists(SETUP_PENDING_FILE)) {
		if (parseSetupPending(await adapter.read(SETUP_PENDING_FILE))?.deviceId !== device.deviceId) return 'setup'
	}
	if (await adapter.exists(SETUP_SEED_FILE)) {
		const header = parseSetupSeed(await adapter.read(SETUP_SEED_FILE))?.header
		const isOurs = header?.v === 1 ? header.deviceId === device.deviceId : !!header && header.code === joinedCode
		if (!isOurs) return header?.v === 1 ? 'setup' : 'app'
	}
	return null
}

/** What a join file's link is to a pairing: this very person's (`ours`: this device may join anew with it by itself), or what the person is asked about. */
type LinkIs = { is: 'ours' } | { is: 'unknown'; why: string } | Exclude<Whose['link'], { is: 'none' }>

/** Asks the server of the join file (null: it can't be read) whose link that is. */
async function whoseLink(ports: JoinFilePorts, { device }: DeviceState, file: JoinFile | null, answerMs: number): Promise<LinkIs> {
	if (!file) return { is: 'dead' }
	const check = await checkJoinCode(ports.fetch, file, answerMs)
	if (check.state === 'unknown') return { is: 'unknown', why: check.reason }
	// (Used, perhaps, by this very device in this very folder, whose new pairing got lost: that join had its right to it then.)
	if (check.state === 'unusable') return (await ports.triedWith(file.code)) ? { is: 'ours' } : { is: 'dead' }

	const { info } = check
	const isHere = sameVault(device, file)
	if (isHere && info.kind === 'device' && info.personId === device.personId) return { is: 'ours' }
	return { is: 'usable', person: personFor(info, file), vault: isHere ? null : (file.vaultName ?? info.vaultName) }
}

/** For whom a join file's link is, in words. */
const personFor = (info: JoinInfo, file: JoinFile): string => (info.kind === 'person' ? (file.personName ?? 'somebody new') : (info.personName ?? 'somebody else'))

/** Whether this device's pairing is still that one. */
const isPairedAs = (ports: Pick<JoinFilePorts, 'app'>, { device }: DeviceState) => pairedVault(ports)?.deviceId === device.deviceId

/**
 * The folder's join file: `file` as `readJoinFile` reads it (null: it can't be understood). Null when there is none, also when it was
 * taken away just now. @throws when it can't be read
 */
async function joinFileHere(adapter: Pick<DataAdapter, 'exists' | 'read'>): Promise<{ file: JoinFile | null } | null> {
	if (!(await adapter.exists(JOIN_FILE))) return null
	try {
		return { file: readJoinFile(await adapter.read(JOIN_FILE)) }
	} catch (e) {
		if (!(await adapter.exists(JOIN_FILE))) return null
		throw e
	}
}

/**
 * @description The person says that the folder is the one this device synced (`Whose`, `Installing`): its sync may start here. The folder gets an
 *   id first, when it has none. The database doesn't know it, so sync starts over in the folder, which deletes nothing,
 *   whatever is missing in it.
 * @returns the folder's id
 * @throws what giving the folder an id throws
 */
export async function goOnHere({ adapter }: Pick<SettlePorts, 'adapter'>): Promise<string> {
	const folder = await ownFolderId(adapter)
	await dropJoinFile(adapter)
	return folder
}

/** How long nothing in a folder may change before it gets an id again (`markAgain`). */
const QUIET_MS = 2_500

/** What `markAgain` needs to know of the folder. */
export interface Unmarked {
	/** The folder as it is now (`SyncEngine.idless`). */
	look: () => Promise<{ is: Exclude<FolderChange, 'other'>; paths: string[] }>
	/** Whether it may get an id now. */
	mayMark: () => boolean
	quietMs?: number
}

/**
 * @description The folder that sync ran in until just now has lost its id, and is what it was otherwise, or was emptied (sync-client
 *   `FolderChange`, 'bare'). It gets another one, and says again whom it is synced as: `settlePairing` starts the pairing then, and sync starts
 *   over in the folder, which deletes nothing. Not where anything has come into it since that says that somebody sets a vault up there: whose
 *   that is, `settlePairing` finds out.
 * → KEY: only once nothing in it changes any more, however long that takes. A folder that is being deleted loses its files one by one, and the id
 *   may be the first of them. With another one by then, each that goes after it would be a file deleted in a vault that is all right, and go
 *   for everyone.
 * → KEY: the id first. With `PAIRED_FILE` alone, a folder that gets somebody else's id a moment later would pass for this pairing's.
 * @throws what listing, reading or writing the folder throws
 */
export async function markAgain(ports: SettlePorts, { look, mayMark, quietMs = QUIET_MS }: Unmarked): Promise<void> {
	const { adapter } = ports
	const pairing = loadDevice(ports.app)
	if (!pairing) return
	const known = await ports.known(pairing)
	const isTaken = async () => (await adapter.exists(JOIN_FILE)) || !!(await installUnderWay(adapter, pairing, known))

	for (let before: string | null = null; ; ) {
		if (ports.isOver() || (await isTaken()) || (await folderIdHere(adapter))) return
		// (While it may not, nothing is known of what goes on there: from the start, then.)
		const at = mayMark() ? await look() : null
		if (at?.is === 'unlike') return
		const now = at && at.paths.sort().join('\n')
		if (now !== null && now === before && mayMark()) break
		before = now
		await new Promise((resolve) => setTimeout(resolve, quietMs))
	}

	if (ports.isOver() || (await isTaken()) || (await folderIdHere(adapter))) return
	const id = await renewFolderId(adapter)
	// (Somebody may have come just then.)
	if ((await isTaken()) || (await folderIdHere(adapter)) !== id) return
	await writePairedFile(adapter, pairing.device)
}

/**
 * @description The server has taken this device out of the vault, and it is paired in the folder that is its own. A join file
 *   there may let it in again.
 * @returns 'join': with it, by itself, as the person it was (once its pairing is let go of); 'wait': the server couldn't say; 'stay':
 *   there is nothing it may do. For somebody else's link the person is told what to do with that.
 */
export async function afterRemoval(ports: SettlePorts, answerMs = ANSWER_MS): Promise<'join' | 'wait' | 'stay'> {
	const pairing = loadDevice(ports.app)
	const found = await joinFileHere(ports.adapter)
	if (!pairing || !found) return 'stay'
	// (The very link that this device joined with: it doesn't let it in twice.)
	if (found.file && (await ports.triedWith(found.file.code)) === pairing.keys.publicKey) return 'stay'
	const link = await whoseLink(ports, pairing, found.file, answerMs)
	if (ports.isOver() || !isPairedAs(ports, pairing)) return 'stay'
	if (link.is === 'usable') ports.notify(`Oxidian: ${elsewhereText(link)}`, true)
	return link.is === 'ours' ? 'join' : link.is === 'unknown' ? 'wait' : 'stay'
}

/** @description What the person reads when this device has joined, by itself or as the new person `personName`. */
const joinedMessage = (deviceName: string, vaultName?: string, personName?: string): string =>
	`${personName ? `Welcome, ${personName}! This` : 'Oxidian: this'} device ("${deviceName}") joined the vault${vaultName ? ` "${vaultName}"` : ''}. Sync is starting.`

/** @description How long to wait before the server is asked again, after `tries` times without an answer: 2 s, 4 s and so on, up to a minute. */
export const askAgainMs = (tries: number): number => Math.min(2 ** tries * 1000, 60_000)

/**
 * What became of the join file: 'dead': its link leads nowhere, and only another file helps; 'none': there is none to use; 'done': it was
 * used, or the person was asked.
 */
export type JoinFileEnd = 'dead' | 'none' | 'done'

/**
 * @description Startup's use of the join file: does nothing on a joined device (`settlePairing` had its say),
 *   nor without one (except report setup's unfinished join, `setupPendingMessage`); otherwise checks the code and
 *   joins by itself, asks, or reports it unusable. The file stays, also once this device has joined (`dropJoinFile`).
 * → KEY: a used code may have been used by this very device, whose answer was lost: it asks again with the keys it had, and
 *   the server gives the same device the same answer.
 * @throws what reading the file throws (the caller is a boundary that reports it)
 */
export async function runJoinFile(ports: JoinFilePorts, answerMs = ANSWER_MS): Promise<JoinFileEnd> {
	const { adapter } = ports
	if (pairedVault(ports)) return 'none'
	if (!(await adapter.exists(JOIN_FILE))) {
		await setupPendingNotice(ports)
		return 'none'
	}
	const file = readJoinFile(await adapter.read(JOIN_FILE))
	const isDead = (message: string): JoinFileEnd => {
		ports.notify(message, true)
		return 'dead'
	}
	if (!file) return isDead(`Oxidian: this vault's join file (${JOIN_FILE}) can't be read, so the vault can't join by itself. Ask for a new join link.`)

	const check = await checkJoinCode(ports.fetch, file, answerMs)
	const isTried = check.state === 'unusable' && (await ports.triedWith(file.code)) !== null
	// → KEY: also without a pairing (Obsidian was installed again, say) the folder may say whose it was. Joined by itself as anybody else, what
	//   that person keeps private would go to the other's devices. (A code that this device used itself had its right to the folder then.)
	const info = check.state === 'usable' ? check.info : null
	const isAnothers = !!info && (await namesPairing(adapter, { server: file.server, vault: file.vault, personId: info.personId })) === false
	const action = isTried ? joinAgain(ports.yaosEnabled(), file.personName) : afterCheck(check, ports.yaosEnabled(), file.personName)
	// (Or joined by hand while the server was being asked: nothing left to do.)
	if (ports.isOver() || pairedVault(ports)) return 'done'
	const link = inviteLink(file.server, file.vault, file.code)
	const isAsked = (message: string): JoinFileEnd => {
		ports.ask(link, message, { personName: file.personName, deviceName: file.deviceName })
		return 'done'
	}
	if (action.do === 'unusable') return isDead(unusableJoinMessage(undefined, ports.onPhone))
	if (isAnothers) return isAsked(anothersFolderMessage(personFor(info!, file)))
	if (action.do === 'ask') return isAsked(askJoinMessage(action.why, file.vaultName))

	const deviceName = file.deviceName ?? ports.deviceName()
	try {
		await ports.join(link, deviceName, action.personName)
	} catch (e) {
		// (The next Oxidian, at work here by now, finds out by itself.)
		if (ports.isOver()) {
			console.error('Oxidian: joining with the join file failed as Oxidian was switched off', e)
			return 'done'
		}
		// Used up between the check and the join (by another device, or cancelled): say who to ask.
		if (e instanceof SyncError && e.code === 'invite-used') return isDead(unusableJoinMessage(action.by, ports.onPhone))
		const why = e instanceof Error ? e.message : String(e)
		// The code was claimed and the pairing kept, but syncing couldn't start: joining again can't help.
		if (pairedVault(ports)) {
			console.error('Oxidian: joined with the join file, but sync could not start', e)
			ports.notify(joinedNotStartedMessage(deviceName, why, file.vaultName), true)
			return 'done'
		}
		// RECOVER: the form, filled in, lets the person retry; the file stays for the next start too.
		console.error('Oxidian: joining with the join file failed', e)
		return isAsked(`Oxidian couldn't join this vault by itself (${why}). Press Join in Oxidian's settings → Sync to try again.`)
	}
	if (!ports.isOver()) ports.notify(joinedMessage(deviceName, file.vaultName, action.personName))
	return 'done'
}

/** What a used code leads to that this device may have used itself (`runJoinFile`): the same join again, which needs no more names. */
const joinAgain = (yaosEnabled: boolean, personName?: string): JoinFileAction => (yaosEnabled ? { do: 'ask', why: 'yaos' } : { do: 'join', personName })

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
	/** Claims the code with keys of its own (the same ones each time in this folder, `JoinKeys`); throws what claiming throws. */
	claim: (invite: Invite, deviceName: string, personName?: string) => Promise<{ device: DeviceState['device']; keys: StoredKeys }>
	/**
	 * Saves the pairing and starts syncing with it. Before that, its new store records the folder's id, and
	 * `joinedCodeHash` for the engine's first start (sync-client `JOINED_CODE_HASH`).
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
	// Read before the code is used: one that can't be read stops the join.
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
 * @description Deletes the join file, whoever it is for: this folder's pairing needs it no more. Never throws: one that another program
 *   holds, say, keeps sync from nothing, and the next start tries again.
 */
export async function dropJoinFile(adapter: Pick<DataAdapter, 'exists' | 'remove'>): Promise<void> {
	try {
		if (await adapter.exists(JOIN_FILE)) await adapter.remove(JOIN_FILE)
	} catch (e) {
		// REPORT: the next start deletes the leftover file instead.
		console.error('Oxidian: could not delete the join file', e)
	}
}
