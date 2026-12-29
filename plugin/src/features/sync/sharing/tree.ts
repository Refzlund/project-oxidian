/*
	──────────────────────────────
	   The Sharing view's tree
	──────────────────────────────
	Turns the server's `SharingTree` (every file the reader can see, with its sharing) into folders and files with
	a status each, folder summaries, what each toggle may do, and the rows a filter leaves. Pure: the modal's model
	(`model.svelte.ts`) holds the state and does the calls.

	→ Strictest wins (Arthur, 2026-12-11): a file under a Private folder is Private and its toggle is locked;
	  there's no "Shared" below a Private folder.
	→ A folder's mark only ever covers the reader's own files in it. Other people's files there are shown with
	  their owner and their own sharing.
*/

import type { Level, PathSetting, PersonId, SharingEntry, SharingTree, Unreadable } from '@oxidian/protocol'
import type { DeviceMode } from '@oxidian/sync-client'

/** What a row says about who sees it. */
export type Status =
	/** Everyone else can see and edit it (or there's nobody else yet). */
	| 'shared'
	/** Only its owner sees it. */
	| 'private'
	/** A rule makes it hidden or read-only for some people. */
	| 'limited'
	/** Opening up once its 30 quiet seconds pass. */
	| 'becoming'
	/** Kept strict after someone else's change, until its owner shares it as it is now. */
	| 'held'
	/** New, waiting for its device's live edits before anyone else gets it. */
	| 'new'
	/** Someone else's file shared with the reader. */
	| 'theirs'

/** Why one of the reader's files is as strict as it is, for the details panel. */
export type Reason =
	/** `unreadable`: something in it says so, while it can't be read as a whole. */
	| { kind: 'property'; unreadable?: Unreadable }
	/** It can't be read as a whole and says nothing of Private: whoever didn't have it doesn't get it, and a rule may take it from others. */
	| { kind: 'as-it-was'; why: Unreadable }
	| { kind: 'file' }
	| { kind: 'folder'; folder: string }
	| { kind: 'rule'; id: string }

export interface FileNode {
	kind: 'file'
	/** Where the reader sees it. */
	path: string
	name: string
	fileId: string
	owner: PersonId
	mine: boolean
	/** In the settings folder: shared setup, never marked Private (the server refuses it). */
	config: boolean
	/** What the reader may do with it. */
	level: Level
	status: Status
	/** When it opens up, for `becoming` (the reader's clock). */
	opensAt: number | null
	reasons: Reason[]
	entry: SharingEntry
}

export interface FolderNode {
	kind: 'folder'
	/** '' for the vault itself. */
	path: string
	name: string
	children: TreeNode[]
	/** The reader marked this folder Private. */
	marked: boolean
	/** The nearest folder above it that the reader marked Private, or null. */
	markedAbove: string | null
	/** The settings folder or a folder in it: no switch. */
	config: boolean
	counts: FolderCounts
	summary: 'private' | 'shared' | 'mixed' | 'theirs' | 'empty'
}

export interface FolderCounts {
	/** The reader's own files in it (any depth) that only they see. */
	private: number
	/** The reader's own files in it that someone else gets. */
	shared: number
	/** Other people's files in it, per owner. */
	others: Map<PersonId, number>
}

export type TreeNode = FileNode | FolderNode

/** Private, and not to be switched on its own row. */
export type LockedToggle =
	/** Private because of a folder above it. */
	| { state: 'on'; locked: true; unreadable?: undefined; folder: string }
	/** Private as something in it says so, while it can't be read: only putting that right changes it. */
	| { state: 'on'; locked: true; unreadable: Unreadable }

/** What a toggle on a row can do. */
export type Toggle =
	/** Private now, can be switched to Shared. `removesProperty`: that removes the note's `Private` property. */
	| { state: 'on'; locked: false; removesProperty: boolean }
	| LockedToggle
	| { state: 'off'; locked: false }
	/** Someone else's file: no toggle. */
	| { state: 'none' }

/**
 * Builds the tree from the server's answer.
 *
 * @param tree - The server's `SharingTree`.
 * @param me - The reader's person id.
 * @param skew - The reader's clock minus the server's, to turn `loosenAt` into the reader's time.
 */
export function buildTree(tree: SharingTree, me: PersonId, skew = 0, configDir = '.obsidian'): FolderNode {
	const marks = folderMarks(tree.settings)
	const root = folder('', '', marks)
	// By lower-case path: `Journal` and `journal` are one folder on Windows and macOS, as the server treats them.
	const byPath = new Map<string, FolderNode>([['', root]])
	const folderOf = (path: string): FolderNode => {
		const hit = byPath.get(path.toLowerCase())
		if (hit) return hit
		const slash = path.lastIndexOf('/')
		const parent = folderOf(slash < 0 ? '' : path.slice(0, slash))
		const node = folder(path, path.slice(slash + 1), marks)
		parent.children.push(node)
		byPath.set(path.toLowerCase(), node)
		return node
	}
	for (const entry of tree.entries) {
		const slash = entry.path.lastIndexOf('/')
		folderOf(slash < 0 ? '' : entry.path.slice(0, slash)).children.push(fileNode(entry, me, skew))
	}
	// Folders the reader marked that hold none of their files now (emptied, or not made yet): still listed, so
	// the mark can be seen and cleared.
	for (const s of tree.settings) if (s.kind === 'folder' && !byPath.has(s.target.toLowerCase())) folderOf(s.target)
	markConfig(root, configDir.toLowerCase())
	summarise(root)
	sortTree(root)
	return root
}

/** Marks everything in the settings folder (`.obsidian`), which no switch may touch. */
function markConfig(node: FolderNode, config: string): void {
	for (const child of node.children) {
		const path = child.path.toLowerCase()
		child.config = path === config || path.startsWith(config + '/')
		if (child.kind === 'folder') markConfig(child, config)
	}
}

/** The reader's folder marks, by lower-case path → the path as marked. */
function folderMarks(settings: PathSetting[]): Map<string, string> {
	return new Map(settings.filter((s) => s.kind === 'folder').map((s) => [s.target.toLowerCase(), s.target]))
}

function folder(path: string, name: string, marks: Map<string, string>): FolderNode {
	let markedAbove: string | null = null
	const parts = path ? path.split('/') : []
	for (let i = parts.length - 1; i > 0 && !markedAbove; i--) markedAbove = marks.get(parts.slice(0, i).join('/').toLowerCase()) ?? null
	return {
		kind: 'folder',
		config: false,
		path,
		name,
		children: [],
		marked: !!path && marks.has(path.toLowerCase()),
		markedAbove,
		counts: { private: 0, shared: 0, others: new Map() },
		summary: 'empty'
	}
}

function fileNode(entry: SharingEntry, me: PersonId, skew: number): FileNode {
	const mine = entry.owner === me && !!entry.mine
	const slash = entry.path.lastIndexOf('/')
	const { status, opensAt } = mine ? ownStatus(entry, skew) : { status: 'theirs' as const, opensAt: null }
	return {
		kind: 'file',
		config: false,
		path: entry.path,
		name: entry.path.slice(slash + 1),
		fileId: entry.fileId,
		owner: entry.owner,
		mine,
		level: entry.level,
		status,
		opensAt,
		reasons: mine ? reasonsOf(entry) : [],
		entry
	}
}

/** One of the reader's own files: who else gets it now, and what's about to change. */
function ownStatus(entry: SharingEntry, skew: number): { status: Status; opensAt: number | null } {
	const mine = entry.mine!
	// (Its device is waited for no more: it's for its owner to share.)
	if (mine.unclear) return { status: 'held', opensAt: null }
	if (mine.waiting) return { status: 'new', opensAt: null }
	const covered = mine.property || mine.settings.length > 0 || !!mine.unreadable
	// What an AI made and its person then marked Private is Private, whatever else it waits for.
	if (mine.agentMade && covered && mine.access.every((a) => a.level === 'hidden' && !a.pending)) return { status: 'private', opensAt: null }
	// (Also while nobody else is here yet: it's held from whoever is invited later.)
	if (mine.agentMade || mine.unshown || mine.access.some((a) => a.held)) return { status: 'held', opensAt: null }
	const pending = mine.access.filter((a) => a.pending && a.loosenAt !== null)
	if (pending.length) return { status: 'becoming', opensAt: Math.min(...pending.map((a) => a.loosenAt!)) + skew }
	// Nobody else is in the vault yet: it says what whoever is invited will find, so a mark or the property counts already.
	if (!mine.access.length) return { status: covered ? 'private' : 'shared', opensAt: null }
	if (mine.access.every((a) => a.level === 'hidden')) return { status: 'private', opensAt: null }
	if (mine.access.every((a) => a.level === 'edit')) return { status: 'shared', opensAt: null }
	return { status: 'limited', opensAt: null }
}

function reasonsOf(entry: SharingEntry): Reason[] {
	const mine = entry.mine!
	const reasons: Reason[] = []
	if (mine.property) reasons.push({ kind: 'property', ...(mine.unreadable ? { unreadable: mine.unreadable } : {}) })
	else if (mine.unreadable) reasons.push({ kind: 'as-it-was', why: mine.unreadable })
	for (const s of mine.settings) reasons.push(s.kind === 'file' ? { kind: 'file' } : { kind: 'folder', folder: s.target })
	for (const id of mine.rules) reasons.push({ kind: 'rule', id })
	return reasons
}

/** Fills in every folder's counts and summary, bottom up. */
function summarise(node: FolderNode): void {
	for (const child of node.children) {
		if (child.kind === 'folder') {
			summarise(child)
			node.counts.private += child.counts.private
			node.counts.shared += child.counts.shared
			for (const [who, n] of child.counts.others) node.counts.others.set(who, (node.counts.others.get(who) ?? 0) + n)
		} else if (!child.mine) node.counts.others.set(child.owner, (node.counts.others.get(child.owner) ?? 0) + 1)
		else if (child.status === 'private') node.counts.private++
		else node.counts.shared++
	}
	const { private: hidden, shared, others } = node.counts
	const theirs = [...others.values()].reduce((a, b) => a + b, 0)
	node.summary =
		hidden + shared + theirs === 0 ? 'empty'
		: hidden + shared === 0 ? 'theirs'
		: theirs === 0 && shared === 0 ? 'private'
		: theirs === 0 && hidden === 0 ? 'shared'
		: 'mixed'
}

/** Folders first, then by name, as Obsidian's file explorer sorts them. */
function sortTree(node: FolderNode): void {
	node.children.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.kind === 'folder' ? -1 : 1))
	for (const child of node.children) if (child.kind === 'folder') sortTree(child)
}

/** What a row's toggle shows and may do. */
export function toggleOf(node: TreeNode): Toggle {
	if (node.config) return { state: 'none' }
	if (node.kind === 'folder') {
		if (node.markedAbove) return { state: 'on', locked: true, folder: node.markedAbove }
		if (node.marked) return { state: 'on', locked: false, removesProperty: false }
		// A folder with only other people's files: marking it would change nothing of the reader's.
		if (node.summary === 'theirs') return { state: 'none' }
		return { state: 'off', locked: false }
	}
	if (!node.mine) return { state: 'none' }
	const folder = node.reasons.find((r): r is Extract<Reason, { kind: 'folder' }> => r.kind === 'folder')
	if (folder) return { state: 'on', locked: true, folder: folder.folder }
	const unreadable = unreadableBy(node)
	if (unreadable) return { state: 'on', locked: true, unreadable }
	const own = node.reasons.some((r) => r.kind === 'file')
	const property = node.reasons.some((r) => r.kind === 'property')
	if (own || property) return { state: 'on', locked: false, removesProperty: property }
	return { state: 'off', locked: false }
}

/** By what a note is Private that says so and can't be read as a whole; null: it's no such note. */
export const unreadableBy = (node: TreeNode): Unreadable | null => (node.kind === 'file' && node.reasons.find((r) => r.kind === 'property')?.unreadable) || null

/** Why a note stays as closed as it was that can't be read as a whole; null: it's no such note. */
export const staysAsItWas = (node: TreeNode): Unreadable | null => (node.kind === 'file' && node.reasons.find((r) => r.kind === 'as-it-was')?.why) || null

/** One change a toggle makes. */
export type ToggleOp =
	| { op: 'mark'; kind: 'file' | 'folder'; target: string; level: 'hidden' | null }
	/** Removes `Private` from the note's properties. */
	| { op: 'unproperty'; path: string }

/**
 * What switching a row's toggle does: whether it makes the row Private, and the changes, in order. Null when it
 * can't be switched (someone else's file, or locked: by a Private folder above it, or by properties that can't be read).
 */
export function toggleOps(node: TreeNode): { makePrivate: boolean; ops: ToggleOp[] } | null {
	const toggle = toggleOf(node)
	if (toggle.state === 'none' || toggle.locked) return null
	const makePrivate = toggle.state === 'off'
	if (node.kind === 'folder') return { makePrivate, ops: [{ op: 'mark', kind: 'folder', target: node.path, level: makePrivate ? 'hidden' : null }] }
	if (makePrivate) return { makePrivate, ops: [{ op: 'mark', kind: 'file', target: node.fileId, level: 'hidden' }] }
	const ops: ToggleOp[] = []
	if (node.reasons.some((r) => r.kind === 'file')) ops.push({ op: 'mark', kind: 'file', target: node.fileId, level: null })
	if (toggle.state === 'on' && toggle.removesProperty) ops.push({ op: 'unproperty', path: node.path })
	return { makePrivate, ops }
}

/**
 * Whether no other person gets one of the reader's files, or any of theirs in a folder: not now, and not once a wait is over.
 * → NOTE: persons only. The server's answer says nothing here of the reader's own agents, nor of who is invited later.
 */
export function isClosed(node: TreeNode): boolean {
	const files = node.kind === 'file' ? [node] : filesIn(node).filter((f) => f.mine)
	// (An empty folder has nothing but its mark to go by.)
	if (!files.length) return toggleOf(node).state === 'on'
	return files.every((f) => (f.entry.mine?.access ?? []).every((a) => a.level === 'hidden' && !a.pending))
}

/** Whether a row has a mark, its own or a folder's above it, while others get files of it still. */
export const isMarkedOpen = (node: TreeNode): boolean => toggleOf(node).state === 'on' && !isClosed(node)

/** The mark once more, for a row that has it while others get files of it still. Null for any other. */
export function markAgain(node: TreeNode): ReturnType<typeof toggleOps> {
	const toggle = toggleOf(node)
	if (toggle.state !== 'on' || toggle.locked || !isMarkedOpen(node)) return null
	const [kind, target] = node.kind === 'folder' ? (['folder', node.path] as const) : (['file', node.fileId] as const)
	return { makePrivate: true, ops: [{ op: 'mark', kind, target, level: 'hidden' }] }
}

// ── Filtering and rows ──

/** How a file is shared, as the filter sorts it: the reader's own Private or Shared files, or someone else's. */
export const SHARING_KINDS = ['private', 'shared', 'theirs'] as const
export type SharingKind = (typeof SHARING_KINDS)[number]

/**
 * What the list shows. Checked options within one group widen it (Private or Shared); the groups narrow each other
 * (Private, and On demand). An empty group doesn't filter.
 */
export interface Filter {
	/** Matches a file's or folder's name or path, any letter case. */
	query: string
	/** How files are shared. */
	sharing: SharingKind[]
	/** What this device keeps of them. */
	device: DeviceMode[]
}

export const NO_FILTER: Filter = { query: '', sharing: [], device: [] }

export const isFiltered = (f: Filter) => !!f.query.trim() || f.sharing.length > 0 || f.device.length > 0

/** How one file is shared, for the filter. */
export const sharingKindOf = (file: FileNode): SharingKind => (!file.mine ? 'theirs' : file.status === 'private' ? 'private' : 'shared')

/** A row on screen: a node and how deep it sits. */
export interface Row {
	node: TreeNode
	depth: number
}

/**
 * The rows to show: expanded folders' contents, or with a filter, every match and the folders leading to it
 * (opened, so matches are never hidden in a closed folder).
 */
export function visibleRows(root: FolderNode, expanded: ReadonlySet<string>, filter: Filter, modeOf: (path: string) => DeviceMode = () => 'keep'): Row[] {
	const rows: Row[] = []
	const filtered = isFiltered(filter)
	const query = filter.query.trim().toLowerCase()
	const keep = filtered ? kept(root, filter, query, modeOf) : null
	const walk = (node: FolderNode, depth: number) => {
		for (const child of node.children) {
			if (keep && !keep.has(child)) continue
			rows.push({ node: child, depth })
			if (child.kind === 'folder' && (filtered || expanded.has(child.path))) walk(child, depth + 1)
		}
	}
	walk(root, 0)
	return rows
}

/** The nodes a filter keeps: matching files and folders, everything inside a matching folder, and their folders. */
function kept(root: FolderNode, filter: Filter, query: string, modeOf: (path: string) => DeviceMode): Set<TreeNode> {
	const keep = new Set<TreeNode>()
	const visit = (node: FolderNode, matchedAbove: boolean): boolean => {
		let any = false
		const nameHere = matchedAbove || (!!query && !!node.path && node.name.toLowerCase().includes(query))
		for (const child of node.children) {
			const hit = child.kind === 'folder' ? visit(child, nameHere) : fileMatches(child, filter, query, nameHere, modeOf)
			if (hit) {
				keep.add(child)
				any = true
			}
		}
		// A marked folder with nothing in it still answers a search for its name (no other filter can say anything of it).
		if (!any && nameHere && node.children.length === 0 && !filter.sharing.length && !filter.device.length) any = true
		return any
	}
	visit(root, false)
	return keep
}

function fileMatches(file: FileNode, filter: Filter, query: string, nameAbove: boolean, modeOf: (path: string) => DeviceMode): boolean {
	if (query && !nameAbove && !file.path.toLowerCase().includes(query)) return false
	if (filter.sharing.length && !filter.sharing.includes(sharingKindOf(file))) return false
	if (filter.device.length && !filter.device.includes(modeOf(file.path))) return false
	return true
}

/** Every folder on the way to a path ('' excluded), for opening the tree at a file or folder. */
export function foldersTo(path: string): string[] {
	const parts = path.split('/')
	return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
}

/** Every file in a folder, any depth. */
export function filesIn(node: FolderNode): FileNode[] {
	return node.children.flatMap((c) => (c.kind === 'file' ? [c] : filesIn(c)))
}

/** Finds a node by path (any letter case). */
export function findNode(root: FolderNode, path: string): TreeNode | null {
	if (!path) return root
	const key = path.toLowerCase()
	const walk = (node: FolderNode): TreeNode | null => {
		for (const child of node.children) {
			if (child.path.toLowerCase() === key) return child
			if (child.kind === 'folder' && key.startsWith(child.path.toLowerCase() + '/')) return walk(child)
		}
		return null
	}
	return walk(root)
}
