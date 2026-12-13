import { olderVersion, type FileBuilds } from '@oxidian/protocol'
import { SvelteMap } from 'svelte/reactivity'

/*
	The build gate: a device writes comments into a file only when every device that syncs it keeps them
	(Docs/Comments (design).md → Rolling it out, release 2). The server counts the devices behind
	(`GET files/<id>/builds`, 0.1.32+); without sync there is nobody to wait for.

	→ GOTCHA: an unknown answer (never asked, or the server unreachable before the first answer) REFUSES, with
	  its own message: writing then could put comments into a file an older device drops when it merges. A
	  known answer is kept through later failures.
	→ GOTCHA: a file sync will sync but hasn't registered yet (made moments ago, or offline) has no server id to
	  ask about. It REFUSES too, until sync registers it: its other devices aren't known yet either.
	→ KEY: a file that doesn't exist yet but will be made beside another (a PDF's companion note, made by its first
	  annotation or comment) is asked about through that file (`standIn`): the devices that sync the PDF are
	  usually those that will sync its note (not when sync leaves the PDF's own path out). Otherwise it would wait
	  for sync to register a note that only the refused write would make, for good.
	→ GOTCHA: a file sync keeps on demand that is still only its placeholder here (opened offline: only a notice
	  says so) REFUSES as well, in every host: its view shows the placeholder (a drawing or sheet note: an empty
	  one), and what is written there merges below the real text when it comes down, in a second section or block.
*/

/**
 * The first release whose devices keep comments (release 1). Every earlier build counts as behind. `gate.test.ts`
 * fails while it isn't newer than the last release without comments, or once `manifest.json` is bumped to a
 * release older than it (that release's own devices would then count as behind).
 */
export const COMMENTS_MIN_BUILD = '0.2.0'

/** How long a server answer is trusted before the next check asks again. */
const FRESH_MS = 5 * 60 * 1000

/**
 * @description The gate's message for the server's count, or null when nothing holds writing back.
 * @example gateReason({ devices: 4, behind: 2 }) // 'Waiting for 2 devices to update'
 */
export function gateReason(builds: FileBuilds | null): string | null {
	if (!builds || builds.behind <= 0) return null
	return `Waiting for ${builds.behind} ${builds.behind === 1 ? 'device' : 'devices'} to update`
}

/**
 * @description Why comments can't be written into a file whose drawing or sheet block isn't closed: saving the
 *   block rewrites the note up to its end, so the comments section after it would be lost
 *   (`writeDrawingNote`, the sheet's writer). A host's `cannotWrite` returns it.
 * @param what - the block's kind, as the message names it
 */
export function unclosedBlockReason(what: 'drawing' | 'sheet'): string {
	return `This ${what}'s block isn't closed (its closing \`\`\` is missing), so comments can't be saved in this note.`
}

/** Why comments can't be written into a note that ends inside an unclosed code block (`endsInsideCodeFence`). */
export const unclosedFenceReason = "This note ends inside a code block that isn't closed, so comments can't be saved in it."

/** What the gate asks sync. */
export interface BuildsSource {
	/** Whether the file is synced (has a file id on a server). */
	synced(path: string): boolean
	/**
	 * Whether sync will sync the file but hasn't registered it yet. Not synced and not pending (no sync, or a
	 * path sync leaves out): nobody else has it.
	 */
	pending?(path: string): boolean
	/** Whether the file is only sync's placeholder on this device (on demand, not downloaded). */
	placeholder?(path: string): boolean
	/** The server's count for the file; rejects when the server can't be reached. */
	builds(path: string): Promise<FileBuilds>
	/** Whether the sync server is known to be too old to count devices' builds (`BUILDS_SERVER`). */
	tooOld?(): boolean
}

/** What `syncBuilds` asks of the sync engine (`SyncEngine`). */
export interface GateEngine {
	/** The server's id for a file sync has registered, or null. */
	fileIdOf(path: string): string | null
	/** Whether sync sends the path to the server at all, by sync's own rule (`SyncEngine.willSync`). */
	willSync(path: string): boolean
	/** Non-null when the file is only sync's placeholder on this device (`SyncEngine.placeholderOf`). */
	placeholderOf(path: string): unknown
	/** The sync server's version, once connected (`SyncEngine.serverVersion`); null before. */
	serverVersion?: string | null
	api: { fileBuilds(fileId: string, minBuild: string): Promise<FileBuilds> }
}

/**
 * @description The gate's questions, answered by the sync engine of the moment (none while sync is off).
 *   "Will sync register it?" is the engine's own answer, never a copy of its rule: a copy that missed the git
 *   repositories and per-device files sync leaves out once kept notes there waiting for good.
 * @param engine - the running engine, or null
 * @param standIn - for a path with no file yet: the file whose devices will sync it once it's made (a PDF for
 *   its companion note, `companionStandIn`), asked about instead; null to ask about the path itself. Required, so
 *   the app's gate can't lose it unseen (it is what lets a first comment on a PDF through).
 */
export function syncBuilds(engine: () => GateEngine | null, standIn: (path: string) => string | null): BuildsSource {
	const asked = (path: string) => standIn(path) ?? path
	return {
		synced: (path) => !!engine()?.fileIdOf(asked(path)),
		// A file sync will send but hasn't registered yet (made moments ago, or offline) waits for it.
		pending: (path) => {
			const running = engine()
			return !!running && !running.fileIdOf(asked(path)) && running.willSync(asked(path))
		},
		placeholder: (path) => !!engine()?.placeholderOf(asked(path)),
		tooOld: () => {
			const version = engine()?.serverVersion
			return !!version && olderVersion(version, BUILDS_SERVER)
		},
		builds: async (path) => {
			const running = engine()
			const fileId = running?.fileIdOf(asked(path))
			if (!running || !fileId) return { devices: 0, behind: 0 }
			return running.api.fileBuilds(fileId, COMMENTS_MIN_BUILD)
		}
	}
}

/** The first sync server that counts devices' builds (`GET files/<id>/builds`). */
export const BUILDS_SERVER = '0.1.32'

/** The sync server is older than `BUILDS_SERVER`, so it can't say whether every device can keep comments. */
export const OLD_SERVER = `Your sync server needs an update (to ${BUILDS_SERVER} or later) before comments can be added to synced files`

/** Before the first answer for a synced file. */
const UNCHECKED = 'Checking that every device can keep comments…'
/** The server couldn't be asked, and never answered for this file. */
const UNREACHABLE = "Can't reach the sync server to check that every device can keep comments"
/** Sync hasn't registered the file yet. */
export const UNREGISTERED = 'Waiting for sync to register this file'
/** The file is only sync's placeholder here (kept on demand, not downloaded yet). */
export const NOT_DOWNLOADED = 'Waiting for this file to download'

/** How often a file sync hasn't registered is looked at again, and for how many looks (5 minutes). */
const PENDING_RETRY_MS = 2000
const PENDING_LOOKS = 150

/** The gate for each file: reactive, so a card shows the reason as soon as it's known. */
export class BuildGate {
	#source: BuildsSource | null
	#now: () => number
	/** Per path: the last reason (null: may write) and when the server last answered (null: it never has). */
	#known = new SvelteMap<string, { reason: string | null; at: number | null }>()
	#asking = new Map<string, Promise<void>>()
	/** Per path waiting for sync to register it: how many looks are left. Read by `reason`, so a change re-renders. */
	#waiting = new SvelteMap<string, number>()
	#timers = new Map<string, ReturnType<typeof setTimeout>>()

	#retryMs: number

	/**
	 * @param source - sync's answers; null without sync (never waits)
	 * @param now - the clock, in ms
	 * @param retryMs - how often a file waiting for sync to register it is looked at again
	 */
	constructor(source: BuildsSource | null, now: () => number = Date.now, retryMs = PENDING_RETRY_MS) {
		this.#source = source
		this.#now = now
		this.#retryMs = retryMs
	}

	/** Why comments can't be written into `path` now, or null. Reactive. */
	reason(path: string): string | null {
		const source = this.#source
		if (!source) return null
		void this.#waiting.get(path)
		if (source.placeholder?.(path)) return NOT_DOWNLOADED
		if (!source.synced(path)) return source.pending?.(path) ? UNREGISTERED : null
		if (source.tooOld?.()) return OLD_SERVER
		const known = this.#known.get(path)
		return known ? known.reason : UNCHECKED
	}

	/**
	 * Asks the server again unless its answer is fresh; one question per file at a time. A file sync hasn't
	 * registered yet, or still only its placeholder here, is looked at again every few seconds, and asked about
	 * once it is registered and downloaded.
	 */
	check(path: string): Promise<void> {
		const source = this.#source
		if (source && (source.placeholder?.(path) || (!source.synced(path) && source.pending?.(path)))) {
			// (Looks used up on an earlier wait start again: someone is asking now.)
			if (!this.#timers.has(path)) this.#waiting.delete(path)
			this.#lookAgain(path)
			return Promise.resolve()
		}
		if (!source?.synced(path)) return Promise.resolve()
		// An old server has no answer to give: `reason` names it, and asking would only fail.
		if (source.tooOld?.()) return Promise.resolve()
		const known = this.#known.get(path)
		if (known?.at != null && this.#now() - known.at < FRESH_MS) return Promise.resolve()

		const asking = this.#asking.get(path)
		if (asking) return asking
		const question = source
			.builds(path)
			.then(
				(builds) => void this.#known.set(path, { reason: gateReason(builds), at: this.#now() }),
				(error: unknown) => {
					// RECOVER: a known answer stays; without one, writing stays refused with its own message.
					console.warn(`Oxidian comments: could not ask the server which devices sync ${path}`, error)
					if (!this.#known.get(path)) this.#known.set(path, { reason: UNREACHABLE, at: null })
				}
			)
			.finally(() => this.#asking.delete(path))
		this.#asking.set(path, question)
		return question
	}

	/** Stops looking at files waiting for sync to register them (the plugin unloading). */
	dispose(): void {
		for (const timer of this.#timers.values()) clearTimeout(timer)
		this.#timers.clear()
	}

	/** Looks at a file waiting for sync again soon, while looks are left; once synced and downloaded, asks the server. */
	#lookAgain(path: string): void {
		if (this.#timers.has(path)) return
		const left = this.#waiting.get(path) ?? PENDING_LOOKS
		if (left <= 0) return
		this.#timers.set(
			path,
			setTimeout(() => {
				this.#timers.delete(path)
				this.#waiting.set(path, left - 1)
				if (this.#source?.placeholder?.(path)) this.#lookAgain(path)
				else if (this.#source?.synced(path)) {
					this.#waiting.delete(path)
					void this.check(path)
				} else if (this.#source?.pending?.(path)) this.#lookAgain(path)
				else this.#waiting.delete(path)
			}, this.#retryMs)
		)
	}
}
