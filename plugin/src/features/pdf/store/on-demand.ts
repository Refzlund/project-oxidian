/*
	──────────────────────────────
	   Notes sync holds on demand
	──────────────────────────────
	Sync's on demand keeps a file as a placeholder on a device: a note another device made arrives as one,
	and a note unused for a while goes back to one. A note's placeholder is its frontmatter alone. Read, it
	looks like a companion note with no annotations. Trashed, it is a real delete on every device. Written
	into, sync merges the write below the note's own text when it comes down, so annotations written into it
	land in a second annotations block that is never read. So whatever reads a PDF's notes asks here first:
	the live store, and the shared reader every tool uses (`companion-files.ts` `readCompanionFiles`).

	→ KEY: set once, when the PDF feature loads (`features/pdf/index.ts`), from the plugin's sync engine; none
	  without sync. Asked through a getter, so sync turned on or off later is followed.
	→ NOTE: sync clears a file unused for its quiet period (7 days by default), even a note whose PDF is open.
	  What opens a PDF or reads its notes for a tool says it uses them (`markUsed`). What only shows them
	  (embeds, previews) doesn't, though a note an embed has sync download is marked used by sync itself.
*/

/** What the PDF feature asks of sync's files on demand (the plugin's sync engine). */
export interface OnDemandFiles {
	/** Whether a path is only a placeholder on this device (nullish when the file is whole here). */
	placeholderOf(path: string): unknown
	/** Downloads a placeholder; resolves false when it couldn't be (offline). */
	downloadNow(path: string): Promise<boolean>
	/**
	 * Sync's id for a path; null when it has no record there: a file new on this device, or one whose move its
	 * queue hasn't recorded yet (its record is still at the old path).
	 */
	fileIdOf?(path: string): string | null
	/** Every path sync has a placeholder on record at (its record follows a move once its queue records it). */
	placeholders?(): string[]
	/** Whether sync syncs a path: false for excluded paths, per-device files, git folders and sync's own files. */
	willSync?(path: string): boolean
	/**
	 * Settles once sync's queue has run every move it was told of so far: a placeholder's record is then at its
	 * new path, but for one renamed to another kind of file, which needs the server.
	 */
	movesRecorded?(): Promise<void>
	/** The file was used here: its quiet period, after which sync turns it back into a placeholder, starts again. */
	markUsed(path: string): Promise<void>
	/** Whether sync is connected to its server now. */
	readonly connected: boolean
	/** Sync's events, as far as the PDF feature hears them: `status` says whether it is connected. */
	readonly events: { on(event: 'status', listener: (status: { connected: boolean }) => void): () => void }
}

/** Where sync's files on demand are asked: none until the feature sets it. */
let onDemand: () => OnDemandFiles | null = () => null

/** Sets where sync's files on demand are asked (the plugin's sync engine, when sync is on; tests' stand-ins). */
export function setOnDemandFiles(get: () => OnDemandFiles | null): void {
	onDemand = get
}

/** Whether a file is only sync's placeholder of itself on this device. */
export function isPlaceholder(path: string): boolean {
	return !!onDemand()?.placeholderOf(path)
}

/** The size of the file a placeholder stands for, in bytes, by sync's record; null when the path isn't one. */
export function placeholderSize(path: string): number | null {
	const held = onDemand()?.placeholderOf(path) as { size?: unknown } | null | undefined
	if (!held) return null
	return typeof held.size === 'number' ? held.size : 0
}

/**
 * Whether sync is on and has no record at a path (`fileIdOf`): a file new on this device, or one moved there whose
 * move sync's queue hasn't recorded yet, which is then a placeholder its record still keeps at the old path.
 */
export function unknownToSync(path: string): boolean {
	const files = onDemand()
	return !!files?.fileIdOf && files.fileIdOf(path) === null
}

/**
 * Whether sync has a placeholder on record at a path with no file now: one moved (or deleted) whose move its queue
 * hasn't recorded yet. Only then can a file sync has no record of (`unknownToSync`) be one of its placeholders;
 * otherwise such a file is one sync doesn't sync (an excluded folder, a git folder) or one new on this device.
 * False without sync, or with one that doesn't list its placeholders.
 *
 * @param exists - whether the vault has a file at a path
 */
export function placeholderMoveUnrecorded(exists: (path: string) => boolean): boolean {
	return !!onDemand()
		?.placeholders?.()
		.some((path) => !exists(path))
}

/** Whether sync syncs a path (`willSync`): false without sync; true with one that can't say. */
export function syncsPath(path: string): boolean {
	const files = onDemand()
	return !!files && (files.willSync?.(path) ?? true)
}

/** Whether sync is on and never sends what is at a path (`willSync`): it stays on this device. */
export const staysHere = (path: string): boolean => onDemand()?.willSync?.(path) === false

/**
 * Waits until sync's queue has recorded the moves it was told of so far (`movesRecorded`), so its record of what is
 * a placeholder follows them; at once without sync.
 */
export async function movesRecorded(): Promise<void> {
	await onDemand()?.movesRecorded?.()
}

/**
 * Makes a file whole on this device: a placeholder is downloaded; anything else is whole already.
 * @returns false when it is a placeholder that couldn't be downloaded (offline)
 */
export async function downloaded(path: string): Promise<boolean> {
	const files = onDemand()
	if (!files?.placeholderOf(path)) return true
	return files.downloadNow(path)
}

/**
 * Asks sync to download a file in its own queue, whether or not it has recorded it as a placeholder yet: one
 * asked while sync is turning the file into a placeholder runs after that, and brings it back.
 * @returns false when it couldn't be downloaded (offline); true when it is whole here after, or without sync
 */
export function downloadQueued(path: string): Promise<boolean> {
	return onDemand()?.downloadNow(path) ?? Promise.resolve(true)
}

/**
 * Tells sync a file is in use here (an open PDF's notes, a tool's read), so the quiet period after which it
 * turns the file back into a placeholder starts again. Nothing without sync. Not waited for: a failure is
 * logged, and costs only that the file may be cleared sooner (it is downloaded again when needed). Sync keeps
 * every mark, made at once with others or while its clean-up runs, so they're told as they come.
 */
export function markUsed(path: string): void {
	const files = onDemand()
	if (!files) return
	files.markUsed(path).catch((error: unknown) => console.error(`[Oxidian] PDFs: sync couldn’t be told ${path} is in use`, error))
}

/**
 * Hears sync connect to its server again: `listener` runs on each change from offline to online, not on every
 * status while connected. Nothing without sync.
 *
 * It hears the sync engine running when it was called: sync turned off and on again makes a new engine, which
 * isn't heard. What waits on a reconnect also offers *Try again*, which asks the engine of the moment.
 * @returns a function that stops it
 */
export function onReconnect(listener: () => void): () => void {
	const files = onDemand()
	if (!files) return () => {}
	let connected = files.connected
	return files.events.on('status', (status) => {
		const back = status.connected && !connected
		connected = status.connected
		if (back) listener()
	})
}
