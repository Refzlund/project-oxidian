/*
	──────────────────────────────
	   This folder's pairing, for the phone app
	──────────────────────────────
	The plugin keeps `PAIRED_FILE` (packages/protocol) in the vault folder it syncs: which server, vault and person.
	The phone app reads note texts from a vault folder on the same phone only while that file names its own
	pairing (app VaultLink.kt), so it never reads another vault, or this one as someone else, for this one.

	→ KEY: `.oxidian/` never syncs, so the file is this device's own; it says nothing on any other device.
	→ KEY: it also says to the plugin whose folder this is, where the folder's id can't (`namesPairing`, asked by join-file.ts,
	  `settlePairing`): whatever sets a vault up in a new folder writes none.
	→ It is written at every start of sync when it differs, and removed when this device unpairs or is removed.
	→ GOTCHA: a plugin switched off or deleted can't remove it. The app still checks each text it chose not to keep
	  against the folder's file, but an event's text it reads from a folder that stopped syncing may be old.
*/

import { PAIRED_FILE, type PairedFile } from '@oxidian/protocol'
import type { DeviceInfo } from '@oxidian/sync-client'

/** What of Obsidian's file adapter the marker needs. */
export interface PairedFileAdapter {
	exists(path: string): Promise<boolean>
	read(path: string): Promise<string>
	write(path: string, data: string): Promise<void>
	mkdir(path: string): Promise<void>
	remove(path: string): Promise<void>
}

/**
 * @description The marker's text for a pairing: one JSON object, so the app reads exactly these three fields.
 * @example pairedFileText({ server: 'https://s.example', vault: 'family', personId: 'p1', deviceId: 'd1' }) === '{"server":"https://s.example","vault":"family","person":"p1"}\n'
 */
export function pairedFileText(device: DeviceInfo): string {
	const file: PairedFile = { server: device.server, vault: device.vault, person: device.personId }
	return JSON.stringify(file) + '\n'
}

/**
 * @description Writes the marker for this device's pairing, unless it already says exactly that.
 * @throws what the adapter throws (the caller reports it: the phone app then reads this folder's notes from the server)
 */
export async function writePairedFile(adapter: PairedFileAdapter, device: DeviceInfo): Promise<void> {
	const text = pairedFileText(device)
	if ((await adapter.exists(PAIRED_FILE)) && (await adapter.read(PAIRED_FILE)) === text) return
	const folder = PAIRED_FILE.slice(0, PAIRED_FILE.lastIndexOf('/'))
	if (!(await adapter.exists(folder))) await adapter.mkdir(folder)
	await adapter.write(PAIRED_FILE, text)
}

/**
 * @description Whether the folder's marker names the server, the vault and the person of this pairing (true), or others (false).
 * @param pairing - one that this device has, or that a join link would make. No `personId`: a person that nobody was before
 * @returns null where it names nobody: it is missing, or can't be understood
 * @throws what the adapter throws
 */
export async function namesPairing(
	adapter: Pick<PairedFileAdapter, 'exists' | 'read'>,
	pairing: Pick<DeviceInfo, 'server' | 'vault'> & { personId?: string }
): Promise<boolean | null> {
	if (!(await adapter.exists(PAIRED_FILE))) return null
	const text = await adapter.read(PAIRED_FILE)
	let file: Partial<PairedFile> | null
	try {
		file = JSON.parse(text) as Partial<PairedFile> | null
	} catch {
		// RECOVER: half written, or by hand: it says nothing.
		return null
	}
	if (!file?.server || !file.vault || !file.person) return null
	const origin = (server: string) => server.replace(/\/+$/, '')
	return origin(String(file.server)) === origin(pairing.server) && file.vault === pairing.vault && file.person === pairing.personId
}

/** @description Removes the marker, when there is one (this device no longer syncs the folder). */
export async function removePairedFile(adapter: PairedFileAdapter): Promise<void> {
	if (await adapter.exists(PAIRED_FILE)) await adapter.remove(PAIRED_FILE)
}
