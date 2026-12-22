/*
	──────────────────────────────
	  Choosing an agent's folders
	──────────────────────────────
	The folder list in the agent form: which folders there are, what the agent may do in each, and what a choice
	changes. Pure, so every rule is tested without the form.

	→ KEY: what a folder's row says is worked out by `agentFolderLevel`, the same function the server decides with, so
	  the form can't promise something else than the server does.
	→ A choice that changes nothing (the same as what the folder has from above) isn't kept, so the list the agent gets
	  is as short as it can be.
*/

import { agentFolderLevel } from '@oxidian/access'
import { agentPathProblem, hiddenFromAgents } from '@oxidian/paths'
import { LIMITS, type AgentFolder, type Level } from '@oxidian/protocol'

/** One row of the folder list. */
export interface FolderRow {
	/** Inside the vault; '' is the whole vault. */
	path: string
	/** Its own name, or "The whole vault". */
	name: string
	depth: number
	/** Has folders below it. */
	parent: boolean
	/** What the agent may do here, as things are chosen now. */
	level: Level
	/** The folder this comes from: itself when chosen here, null when nothing covers it. */
	from: string | null
	/** Chosen for the agent, but not in the vault now (renamed, deleted, or made when the agent first writes there). */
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

/**
 * @description The folders of the list, sorted as a tree: the vault's own, those already chosen that aren't there, and
 *   every folder above each. Folders no agent ever sees (`.obsidian`, `.trash`) are left out.
 */
export function allFolders(inVault: readonly string[], chosen: readonly AgentFolder[]): string[] {
	const byKey = new Map<string, string>([['', '']])
	const add = (path: string) => {
		for (const at of [...above(path), path]) if (!byKey.has(at.toLowerCase())) byKey.set(at.toLowerCase(), at)
	}
	for (const path of inVault) if (path && path !== '/' && !hiddenFromAgents(path)) add(path)
	for (const f of chosen) add(f.path)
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
			level: agentFolderLevel(path, chosen),
			from: coveredBy(path, chosen)?.path ?? null,
			missing: path !== '' && !here.has(path.toLowerCase())
		}))
}

const nameOf = (path: string) => (path === '' ? 'The whole vault' : path.slice(path.lastIndexOf('/') + 1))

/**
 * @description Chooses what the agent may do in a folder and everything below it. Choices below it stay (they are
 *   nearer), unless they now say the same as what they'd have anyway.
 * @returns the new choices, sorted by path
 */
export function chooseLevel(chosen: readonly AgentFolder[], path: string, level: Level): AgentFolder[] {
	return tidy([...chosen.filter((f) => !same(f.path, path)), { path, level }])
}

/** Leaves out every choice that changes nothing, from the top down. */
export function tidy(chosen: readonly AgentFolder[]): AgentFolder[] {
	const out: AgentFolder[] = []
	for (const f of [...chosen].sort((a, b) => a.path.length - b.path.length)) {
		if (agentFolderLevel(f.path, out) !== f.level) out.push(f)
	}
	return out.sort((a, b) => compareParts(a.path.split('/'), b.path.split('/')))
}

/** Why the choices can't be saved as they are, in a sentence, or null. */
export function foldersProblem(chosen: readonly AgentFolder[]): string | null {
	if (!chosen.some((f) => f.level !== 'hidden')) return 'Choose at least one folder the agent may read or edit.'
	if (chosen.length > LIMITS.agentFoldersMax) return `That's more than ${LIMITS.agentFoldersMax} folders. Choose the folder above some of them instead.`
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
	if (problem === 'hidden') return { problem: 'Agents never see folders whose name starts with a dot.' }
	if (problem) return { problem: "Some computers can't hold a folder with that name. Pick another." }
	return { path }
}
