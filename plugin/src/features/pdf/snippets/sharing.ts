import { olderVersion, type PathSetting } from '@oxidian/protocol'
import { folderPath } from './model'

/*
	──────────────────────────────
	  The snippets folder, private
	──────────────────────────────
	Signatures are kept out of sharing by default: once per snippets-folder value, the folder is marked Private
	(`hidden`) for the person through sync's path settings, the same mark the Sharing view's Private switch makes.
	What was marked is remembered in the plugin's data, per account, so:

	→ KEY: it happens once per folder value. If the person later shares the folder again, it stays shared.
	→ KEY: when the folder setting changes, the mark moves, but the old folder is unmarked only if this set its
	  mark. A mark the person made themselves is never taken away, nor claimed as ours.
	→ NOTE: the vault's root is never marked (it would hide every file the person has).
	→ NOTE: servers before 0.1.23 have no path settings: skipped, said once in the console.
*/

/** What was done for one account: the folder handled last, and whether this set its mark. */
export interface SharingRecord {
	/** The snippets folder as a vault path (`folderPath`); `''` for the vault's root, which is never marked. */
	folder: string
	/** This set the folder's mark, so moving the setting may take it away again. */
	marked: boolean
}

/** Records by account (`accountKey`): plugin data is shared by every person and device in the vault. */
export type SharingRecords = Record<string, SharingRecord>

/** Whether saved plugin data is records (the settings' check when they're loaded). */
export function isSharingRecords(value: unknown): value is SharingRecords {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	return Object.values(value).every((r) => typeof r === 'object' && r !== null && typeof r.folder === 'string' && typeof r.marked === 'boolean')
}

/** The account a record belongs to: path settings are each person's own, on one server's vault. */
export function accountKey(device: { server: string; vault: string; personId: string }): string {
	return `${device.server} ${device.vault} ${device.personId}`
}

/** Whether this folder value was handled already for the account (then the server isn't asked). */
export function handled(record: SharingRecord | undefined, folder: string): boolean {
	return record?.folder === folderPath(folder)
}

/** What to do for a snippets folder: the marks to set and clear, and the record to keep afterwards. */
export interface SharingPlan {
	/** A folder this marked before, to unmark (it's still marked); null for none. */
	unmark: string | null
	/** The folder to mark Private; null when it's the root or already marked. */
	mark: string | null
	record: SharingRecord
}

/**
 * What to do so the snippets folder is Private, once per folder value.
 * @param record - what was done last for this account; undefined the first time
 * @param folder - the snippets folder setting now
 * @param settings - the person's marks on the server now (`pathSettings`)
 * @returns null when this folder value was already handled (`handled`)
 */
export function planSharing(record: SharingRecord | undefined, folder: string, settings: readonly PathSetting[]): SharingPlan | null {
	if (handled(record, folder)) return null
	const want = folderPath(folder)
	// (Folders are matched as the server matches them: ignoring case.)
	const isMarked = (path: string) => settings.some((s) => s.kind === 'folder' && s.level === 'hidden' && folderPath(s.target).toLowerCase() === path.toLowerCase())
	const unmark = record?.marked && record.folder && isMarked(record.folder) ? record.folder : null
	const mark = want && !isMarked(want) ? want : null
	return { unmark, mark, record: { folder: want, marked: !!mark } }
}

/** What keeping the folder private needs from sync, while connected. */
export interface SharingConnection {
	/** The server's release; null until it has said. */
	serverVersion: string | null
	/** Whose marks these are (`accountKey`). */
	account: string
	pathSettings(): Promise<PathSetting[]>
	setPathSetting(kind: 'folder', target: string, level: 'hidden' | null): Promise<unknown>
}

/** What `SnippetsSharing` reads and writes besides sync. */
export interface SharingPorts {
	/** Sync, when it's connected; null otherwise (nothing is done until it is). */
	connection(): SharingConnection | null
	/** The snippets folder setting now. */
	folder(): string
	/** The records saved in the plugin's data. */
	records(): SharingRecords
	/** Saves the records in the plugin's data. */
	remember(records: SharingRecords): void
	/** The marks changed: what shows them (the Sharing feature's labels) looks again. */
	marksChanged(): void
	/** Says something in the console, prefixed by the caller. */
	log(message: string, error?: unknown): void
}

/** The first server release with path settings (the Sharing view's). */
export const pathSettingsServer = '0.1.23'

/**
 * Keeps the snippets folder Private (see the file's notes). `sync()` is safe to call on every sync or settings
 * change: it asks the server only for a folder value not yet handled, and one run at a time.
 */
export class SnippetsSharing {
	#running: Promise<void> | null = null
	#again = false
	#saidOld = false

	constructor(private ports: SharingPorts) {}

	/** Handles the folder now, if it's new for the account; after the run under way, if there is one. */
	sync(): Promise<void> {
		if (this.#running) {
			this.#again = true
			return this.#running
		}
		this.#running = this.#run().finally(() => {
			this.#running = null
			if (!this.#again) return
			this.#again = false
			void this.sync()
		})
		return this.#running
	}

	async #run(): Promise<void> {
		const connection = this.ports.connection()
		if (!connection?.serverVersion) return
		if (olderVersion(connection.serverVersion, pathSettingsServer)) {
			if (!this.#saidOld) this.ports.log(`the snippets folder isn't made Private: Oxidian Server ${connection.serverVersion} has no Private folders (${pathSettingsServer} or later has).`)
			this.#saidOld = true
			return
		}
		const records = this.ports.records()
		const record = records[connection.account] as SharingRecord | undefined
		if (handled(record, this.ports.folder())) return

		try {
			const plan = planSharing(record, this.ports.folder(), await connection.pathSettings())
			if (!plan) return
			if (plan.unmark) await connection.setPathSetting('folder', plan.unmark, null)
			if (plan.mark) await connection.setPathSetting('folder', plan.mark, 'hidden')
			this.ports.remember({ ...this.ports.records(), [connection.account]: plan.record })
			if (plan.unmark || plan.mark) this.ports.marksChanged()
		} catch (error) {
			// Nothing is remembered, so the next sync or settings change tries again.
			this.ports.log('the snippets folder could not be made Private (tried again on the next change)', error)
		}
	}
}
