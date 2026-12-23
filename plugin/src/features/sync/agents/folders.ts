/*
	──────────────────────────────
	  Choosing an access's folders
	──────────────────────────────
	The folder list in the form: which folders there are, what chats may do in each, and what a choice changes. Pure, so
	every rule is tested without the form.

	→ KEY: what a folder's row says is worked out by `agentFolderLevel`, the same function the server decides with, so
	  the form can't promise something else than the server does.
	→ KEY: "Propose changes" is the plugin's word for two rights the server has always had: a folder read, and its `Lanes`
	  folder edited (`lanesFolder`). What is kept and sent are those two; the word is read back from them each time, so an
	  entry made by hand or by an older plugin shows it too, and one that is only half of it shows what it is.
	→ A choice that changes nothing (the same as what the folder has from above) isn't kept, so the list sent is as short as
	  it can be.
*/

import { agentFolderLevel } from '@oxidian/access'
import { agentPathProblem, hiddenFromAgents } from '@oxidian/paths'
import { LIMITS, lanesFolder, type AgentFolder, type Level } from '@oxidian/protocol'

/** What a person chooses for a folder. `propose`: chats read it and work in lanes, which the person merges. */
export type FolderChoice = Level | 'propose'

/** One row of the folder list. */
export interface FolderRow {
	/** Inside the vault; '' is the whole vault. */
	path: string
	/** Its own name, or "The whole vault". */
	name: string
	depth: number
	/** Has folders below it. */
	parent: boolean
	/** What chats may do here, as things are chosen now. */
	choice: FolderChoice
	/** The folder this comes from: itself when chosen here, null when nothing covers it. */
	from: string | null
	/**
	 * The folder above proposes changes, which covers this one: a lane there changes files here too. "Read only" would change
	 * nothing, so it can't be chosen.
	 */
	proposedAbove: boolean
	/** Chosen, but not in the vault now (renamed, deleted, or made when a chat first writes there). */
	missing: boolean
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const parentOf = (path: string): string | null => (path === '' ? null : path.slice(0, Math.max(0, path.lastIndexOf('/'))))

/** Every folder above a path, the vault itself first; not the path. */
export function above(path: string): string[] {
	const out: string[] = []
	for (let at = parentOf(path); at !== null; at = parentOf(at)) out.unshift(at)
	return out
}

/** The nearest chosen folder that covers a path (itself included), or null. */
function coveredBy(path: string, chosen: readonly AgentFolder[]): AgentFolder | null {
	for (const at of [...above(path), path].reverse()) {
		const hit = chosen.find((f) => same(f.path, at))
		if (hit) return hit
	}
	return null
}

// ── "Propose changes", read from the rights it stands for ──

/** Whether chats read this very folder and may edit its `Lanes` folder. */
const proposes = (path: string, chosen: readonly AgentFolder[]) =>
	chosen.some((f) => f.level === 'edit' && same(f.path, lanesFolder(path))) && agentFolderLevel(path, chosen) === 'read'

/** The folder whose lanes this chosen one holds, as the second half of its "Propose changes", or null. */
function baseOf(f: AgentFolder, chosen: readonly AgentFolder[]): string | null {
	const base = parentOf(f.path)
	return base !== null && f.level === 'edit' && same(f.path, lanesFolder(base)) && proposes(base, chosen) ? base : null
}

/** The nearest folder whose "Propose changes" covers a path, everything between the two being read; or null. */
function proposedBy(path: string, chosen: readonly AgentFolder[]): string | null {
	for (const at of [...above(path), path].reverse()) {
		if (agentFolderLevel(at, chosen) !== 'read') return null
		if (proposes(at, chosen)) return at
	}
	return null
}

/** What chats may do in a folder, in the form's words. */
export function choiceAt(path: string, chosen: readonly AgentFolder[]): FolderChoice {
	return proposedBy(path, chosen) === null ? agentFolderLevel(path, chosen) : 'propose'
}

/** What is chosen, one entry a folder: the two rights of "Propose changes" as that one choice. */
export function chosenFolders(chosen: readonly AgentFolder[]): { path: string; choice: FolderChoice }[] {
	const out = new Map<string, { path: string; choice: FolderChoice }>()
	for (const f of chosen) {
		const base = baseOf(f, chosen)
		if (base !== null) out.set(base.toLowerCase(), { path: base, choice: 'propose' })
		else if (!out.has(f.path.toLowerCase())) out.set(f.path.toLowerCase(), { path: f.path, choice: f.level })
	}
	return [...out.values()]
}

/**
 * @description The folders of the list, sorted as a tree: the vault's own, those already chosen that aren't there, and
 *   every folder above each. Folders no agent ever sees (`.obsidian`, `.trash`) are left out, and so is a `Lanes` folder
 *   that is only there as part of its folder's "Propose changes" until the first lane makes it.
 */
export function allFolders(inVault: readonly string[], chosen: readonly AgentFolder[]): string[] {
	const byKey = new Map<string, string>([['', '']])
	const add = (path: string) => {
		for (const at of [...above(path), path]) if (!byKey.has(at.toLowerCase())) byKey.set(at.toLowerCase(), at)
	}
	for (const path of inVault) if (path && path !== '/' && !hiddenFromAgents(path)) add(path)
	for (const f of chosen) add(baseOf(f, chosen) ?? f.path)
	// (Compared part by part: as whole paths, "Site plan" would sort between "Site" and "Site/Docs".)
	const parts = [...byKey.values()].map((path) => ({ path, parts: path === '' ? [] : path.split('/') }))
	return parts.sort((a, b) => compareParts(a.parts, b.parts)).map((p) => p.path)
}

function compareParts(a: readonly string[], b: readonly string[]): number {
	for (let i = 0; i < a.length && i < b.length; i++) {
		const order = a[i].localeCompare(b[i], undefined, { numeric: true, sensitivity: 'base' })
		if (order) return order
	}
	return a.length - b.length
}

/**
 * @description The rows to show: folders whose parents are open; while searching, every folder whose name matches and
 *   what is above it.
 * @param folders - `allFolders`
 * @param open - the open folders' paths
 */
export function folderRows(folders: readonly string[], inVault: readonly string[], chosen: readonly AgentFolder[], open: ReadonlySet<string>, query = ''): FolderRow[] {
	const here = new Set(inVault.map((p) => p.toLowerCase()))
	const parents = new Set(folders.map(parentOf))
	const wanted = query.trim().toLowerCase()
	const shown = new Set<string>()
	for (const path of folders) {
		const up = above(path)
		if (wanted === '') {
			if (up.every((p) => p === '' || open.has(p))) shown.add(path)
		} else if (nameOf(path).toLowerCase().includes(wanted)) for (const p of [...up, path]) shown.add(p)
	}
	return folders
		.filter((path) => shown.has(path))
		.map((path) => ({
			path,
			name: nameOf(path),
			depth: path === '' ? 0 : path.split('/').length,
			parent: path !== '' && parents.has(path),
			choice: choiceAt(path, chosen),
			from: proposedBy(path, chosen) ?? coveredBy(path, chosen)?.path ?? null,
			proposedAbove: path !== '' && proposedBy(parentOf(path)!, chosen) !== null,
			missing: path !== '' && !here.has(path.toLowerCase())
		}))
}

/** What a key does in the folder list: moves to a row, opens or closes a folder, or goes to the row's choice. */
export type TreeMove = { go: string } | { toggle: string } | { choose: string } | null

/**
 * @description What a key does on a row, as in every tree: up and down through the rows, Home and End to the first and
 *   last, right opens a folder and then goes into it, left closes it and then goes to the folder above. Enter and Space go
 *   to what is chosen there.
 * @param rows - the rows on screen, in order
 * @param open - whether a folder is open
 * @param fixed - everything is shown whatever is open (a search), so there is nothing to open or close
 * @returns null for any other key, or where there's nowhere to go
 */
export function treeKey(key: string, rows: readonly FolderRow[], at: string, open: (path: string) => boolean, fixed = false): TreeMove {
	const i = rows.findIndex((r) => r.path === at)
	const row = rows[i]
	if (!row) return null
	const go = (to: FolderRow | undefined): TreeMove => (to && to !== row ? { go: to.path } : null)
	const shut = row.parent && !fixed && !open(row.path)
	switch (key) {
		case 'ArrowDown':
			return go(rows[i + 1])
		case 'ArrowUp':
			return go(rows[i - 1])
		case 'Home':
			return go(rows[0])
		case 'End':
			return go(rows[rows.length - 1])
		case 'ArrowRight':
			if (shut) return { toggle: row.path }
			return rows[i + 1]?.depth > row.depth ? go(rows[i + 1]) : null
		case 'ArrowLeft':
			if (row.parent && !fixed && !shut) return { toggle: row.path }
			return go(rows.slice(0, i).reverse().find((r) => r.depth < row.depth))
		case 'Enter':
		case ' ':
			return { choose: row.path }
		default:
			return null
	}
}

const nameOf = (path: string) => (path === '' ? 'The whole vault' : path.slice(path.lastIndexOf('/') + 1))

/**
 * @description Chooses what chats may do in a folder and everything below it. Choices below it stay (they are nearer),
 *   unless they now say the same as what they'd have anyway; the `Lanes` folder of "Propose changes" goes with that choice.
 * @returns the new choices, sorted by path
 */
export function choose(chosen: readonly AgentFolder[], path: string, choice: FolderChoice): AgentFolder[] {
	const lanes = lanesFolder(path)
	const pair = choice === 'propose' || proposes(path, chosen)
	const rest = chosen.filter((f) => !same(f.path, path) && !(pair && same(f.path, lanes)))
	if (choice !== 'propose') return tidy([...rest, { path, level: choice }])
	// The folder above proposes already: nothing of its own is needed, and its lanes go where that folder's do.
	if (choiceAt(path, tidy(rest)) === 'propose') return tidy(rest)
	return tidy([...rest, { path, level: 'read' }, { path: lanes, level: 'edit' }])
}

/** Leaves out every choice that changes nothing, from the top down. */
export function tidy(chosen: readonly AgentFolder[]): AgentFolder[] {
	const out: AgentFolder[] = []
	for (const f of [...chosen].sort((a, b) => a.path.length - b.path.length)) {
		if (agentFolderLevel(f.path, out) !== f.level) out.push(f)
	}
	return out.sort((a, b) => compareParts(a.path.split('/'), b.path.split('/')))
}

/** The longest path the server takes (`VaultPathSchema`); a folder's `Lanes` counts with it. */
const PATH_MAX = 1024

/**
 * @description Why the choices can't be saved as they are, in a sentence, or null.
 * → KEY: everything the server would refuse as `bad-request` is said here first. That answer is then only ever an older
 *   server's, to an access without an end (`refusesNoEnd`).
 */
export function foldersProblem(chosen: readonly AgentFolder[]): string | null {
	if (!chosen.some((f) => f.level !== 'hidden')) return 'Choose at least one folder that may be read or edited.'
	if (chosen.length > LIMITS.agentFoldersMax) return `That's more than ${LIMITS.agentFoldersMax} folders. Choose the folder above some of them instead.`
	if (chosen.some((f) => f.path.length > PATH_MAX)) return 'The path of one of these folders is too long. Choose a folder above it instead.'
	return null
}

/**
 * @description A folder typed by hand, for one that isn't in the vault yet.
 * @returns its path as the vault writes it, or why it can't be one
 */
export function typedFolder(text: string): { path: string } | { problem: string } {
	const path = text
		.trim()
		.replace(/\\/g, '/')
		.split('/')
		.map((part) => part.trim())
		.filter(Boolean)
		.join('/')
	if (!path) return { problem: 'Type the name of a folder.' }
	const problem = agentPathProblem(path)
	if (problem === 'hidden') return { problem: 'A folder whose name starts with a dot is never given to an agent.' }
	if (problem) return { problem: "Some computers can't hold a folder with that name. Pick another." }
	return { path }
}
