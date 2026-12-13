import type { App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import type { PageNumber } from '../core/types'

/*
	──────────────────────────────
	   Links still owed a page change
	──────────────────────────────
	A page change can't follow the links in a note sync keeps on demand without downloading it, and it
	downloads only so many (`links.ts`). What it leaves is recorded here, on this device: the notes, and
	every page change since that they haven't followed, in the order the changes were made. *Download and
	check them* (the notice, the command, the offer at start-up) applies them in that order.

	→ KEY: ONE log of changes across every PDF, not one per PDF. Merge and split move links from one PDF to
	  another, so a note's links must take an earlier change to `A.pdf` before a later change to the
	  `B.pdf` they moved into. A note owes every change from the first it skipped on, and every later page
	  change skips it and adds itself (`withChange`), so the order is kept whatever PDF a change was to.
	→ KEY: in local storage, not the plugin's data: `data.json` syncs (`features/sync/device-store.ts`), and
	  which notes are only placeholders is this device's fact. Two devices holding one list would both apply
	  it, and move each link twice.
	→ NOTE: paths follow renames and deletes while Oxidian runs. A note renamed while it wasn't running is
	  found at neither path, and its entry is dropped with the deleted ones (`withoutGone`).
*/

/** One page change some notes haven't followed yet. */
export interface PendingChange {
	/** Its place in the order the changes were made: higher is later. */
	id: number
	/** The PDF whose pages changed (vault path, followed through renames). */
	pdf: string
	/** For each old page, its new page, or null when it was deleted. */
	remap: (PageNumber | null)[]
	/** Merge and split: for each old page, the vault path of the file it went to (followed through renames). */
	newFiles?: (string | null)[]
	/** Where links to the whole PDF go when the PDF itself went away. */
	wholeFile?: string
}

/** What this device still owes notes kept on demand. */
export interface PendingChecks {
	/** Changes still owed by some note, oldest first. */
	changes: PendingChange[]
	/** Note (or canvas) path → id of the first change it hasn't followed; it owes every later one too. */
	notes: Record<string, number>
	/** The id the next change gets. */
	next: number
}

/** Nothing owed. */
export const noPending = (): PendingChecks => ({ changes: [], notes: {}, next: 1 })

/** The paths owed some change, sorted. */
export const pendingPaths = (state: PendingChecks): string[] => Object.keys(state.notes).sort()

/** The changes a path still owes, oldest first; none when it owes nothing. */
export function owedChanges(state: PendingChecks, path: string): PendingChange[] {
	const first = state.notes[path]
	return first === undefined ? [] : state.changes.filter((change) => change.id >= first)
}

/** Drops the changes no note owes any more. */
function pruned(state: PendingChecks): PendingChecks {
	const firsts = Object.values(state.notes)
	const oldest = firsts.length ? Math.min(...firsts) : Infinity
	return { ...state, changes: state.changes.filter((change) => change.id >= oldest) }
}

/**
 * Records a page change that some notes didn't follow. Every note already owed something owes it too, and
 * `left` (the notes this change couldn't follow) owe it from now on, unless they owed an earlier one already.
 * Nothing is recorded when nothing is owed afterwards.
 */
export function withChange(state: PendingChecks, change: Omit<PendingChange, 'id'>, left: readonly string[]): PendingChecks {
	if (!left.length && !Object.keys(state.notes).length) return state
	const id = state.next
	const notes = { ...state.notes }
	for (const path of left) notes[path] ??= id
	return { changes: [...state.changes, { ...change, id }], notes, next: id + 1 }
}

/**
 * These paths followed every change they owed up to and including `through` (an id), or are gone. Each owes
 * nothing more, or, when a later change was recorded meanwhile (a page tool ran during a check), that one on.
 */
export function settled(state: PendingChecks, paths: Iterable<string>, through = Infinity): PendingChecks {
	const notes = { ...state.notes }
	const later = state.changes.find((change) => change.id > through)
	let any = false
	for (const path of paths) {
		const first = notes[path]
		if (first === undefined || first > through) continue
		if (later) notes[path] = later.id
		else delete notes[path]
		any = true
	}
	return any ? pruned({ ...state, notes }) : state
}

/** Moves a path, or a folder's paths, from `from` to `to`: the notes owed, the PDFs and the files changes moved pages into. */
export function renamedIn(state: PendingChecks, from: string, to: string): PendingChecks {
	const moved = (path: string) => (path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path)
	let any = false
	const follow = (path: string) => {
		const next = moved(path)
		if (next !== path) any = true
		return next
	}
	const notes = Object.fromEntries(Object.entries(state.notes).map(([path, first]) => [follow(path), first]))
	const changes = state.changes.map((change) => ({
		...change,
		pdf: follow(change.pdf),
		...(change.newFiles ? { newFiles: change.newFiles.map((path) => (path ? follow(path) : path)) } : {}),
		...(change.wholeFile !== undefined ? { wholeFile: follow(change.wholeFile) } : {})
	}))
	return any ? { ...state, notes, changes } : state
}

/** A deleted file, or folder: its notes owe nothing any more. */
export function deletedFrom(state: PendingChecks, path: string): PendingChecks {
	return settled(
		state,
		Object.keys(state.notes).filter((note) => note === path || note.startsWith(`${path}/`))
	)
}

/** Drops the entries of notes no longer in the vault. */
export function withoutGone(state: PendingChecks, exists: (path: string) => boolean): PendingChecks {
	return settled(
		state,
		Object.keys(state.notes).filter((path) => !exists(path))
	)
}

/** Reads what local storage held, keeping only well-formed entries (an older or hand-edited value reads as less, never as a crash). */
export function readPendingChecks(raw: unknown): PendingChecks {
	if (!raw || typeof raw !== 'object') return noPending()
	const value = raw as Partial<Record<keyof PendingChecks, unknown>>
	const isPage = (page: unknown) => page === null || (typeof page === 'number' && Number.isInteger(page) && page > 0)
	const isPath = (path: unknown) => path === null || typeof path === 'string'
	const changes = (Array.isArray(value.changes) ? value.changes : []).filter(
		(change): change is PendingChange =>
			!!change &&
			typeof change === 'object' &&
			Number.isInteger(change.id) &&
			typeof change.pdf === 'string' &&
			Array.isArray(change.remap) &&
			change.remap.every(isPage) &&
			(change.newFiles === undefined || (Array.isArray(change.newFiles) && change.newFiles.every(isPath))) &&
			(change.wholeFile === undefined || typeof change.wholeFile === 'string')
	)
	const notes: Record<string, number> = {}
	if (value.notes && typeof value.notes === 'object') for (const [path, first] of Object.entries(value.notes)) if (Number.isInteger(first)) notes[path] = first as number
	const next = Math.max(Number.isInteger(value.next) ? (value.next as number) : 1, ...changes.map((change) => change.id + 1))
	return pruned({ changes: [...changes].sort((a, b) => a.id - b.id), notes, next })
}

/** Where this device keeps them (Obsidian's local storage, per vault). */
const storageKey = 'oxidian-pdf-pending-link-checks'

/** What this device owes now. */
export const loadPending = (app: App): PendingChecks => readPendingChecks(app.loadLocalStorage(storageKey))

/**
 * Changes what this device owes, and stores it when it changed.
 *
 * @returns the state after
 */
export function updatePending(app: App, change: (state: PendingChecks) => PendingChecks): PendingChecks {
	const before = loadPending(app)
	const after = change(before)
	if (after !== before) app.saveLocalStorage(storageKey, Object.keys(after.notes).length ? after : null)
	return after
}

/**
 * Keeps the owed checks with their files, offers them again at start-up, and adds the command *Check notes
 * kept on demand*. The check itself (and what it loads) arrives through `import()`.
 */
export function registerPendingChecks(plugin: OxidianPlugin): void {
	const { app } = plugin
	plugin.registerEvent(app.vault.on('rename', (file, old) => void updatePending(app, (state) => renamedIn(state, old, file.path))))
	plugin.registerEvent(app.vault.on('delete', (file) => void updatePending(app, (state) => deletedFrom(state, file.path))))
	const check = () => void import('./pending-check-ui').then((ui) => ui.startPendingCheck(app))
	plugin.addCommand({ id: 'pdf-check-kept-on-demand', name: 'PDF tools: Check notes kept on demand', icon: 'lucide-file-search', callback: check })
	app.workspace.onLayoutReady(() => {
		const owed = pendingPaths(updatePending(app, (state) => withoutGone(state, (path) => !!app.vault.getAbstractFileByPath(path))))
		if (!owed.length) return
		void import('./pending-check-ui').then((ui) => ui.offerPendingCheck(app, owed.length))
	})
}
