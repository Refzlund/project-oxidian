/*
	──────────────────────────────
	  Private folders in the vault
	──────────────────────────────
	Around the Sharing view, in the vault itself: someone else's file inside one of the reader's Private folders
	is easy to take for a private one and write in. So such a file
	  - carries its owner and "Shared" in Obsidian's file explorer and in Notebook Navigator (one generated
	    stylesheet keyed on the rows' `data-path`, so re-rendered rows keep it without touching their DOM);
	  - shows a banner when it's open;
	  - is announced once when it first appears there ("Basia added 2 files to Journal …").
	Moving the reader's own file out of a Private folder, or someone else's file into one, says what happens.

	The facts come from the server (`sharingTree`), fetched only while the reader has a folder marked Private.

	→ Pure parts (`theirsInPrivate`, `moveWarning`, `newArrivals`, `ownerCss`) are tested in `guards.test.ts`.
	→ Sync's own renames (another device's move arriving) warn nobody: `vault-fs.ts` names them in `syncRenames`.
*/

import type { PathSetting, PersonId, SharingTree } from '@oxidian/protocol'
import { moveInWarning, moveOutWarning } from './wording'

/** Someone else's file inside one of the reader's Private folders. */
export interface TheirsInPrivate {
	/** The file's id: what "seen" remembers, so a file that moves isn't news again. */
	fileId: string
	path: string
	owner: PersonId
	/** The reader's Private folder it sits in (the nearest). */
	folder: string
}

/** The reader's Private folder a path sits in (the nearest), or null. */
export function privateFolderOf(path: string, settings: readonly PathSetting[]): string | null {
	const lower = path.toLowerCase()
	let best: string | null = null
	for (const s of settings) {
		if (s.kind !== 'folder' || !lower.startsWith(s.target.toLowerCase() + '/')) continue
		if (!best || s.target.length > best.length) best = s.target
	}
	return best
}

/** Other people's files inside the reader's Private folders. */
export function theirsInPrivate(tree: SharingTree, me: PersonId): TheirsInPrivate[] {
	const out: TheirsInPrivate[] = []
	for (const e of tree.entries) {
		if (e.owner === me) continue
		const folder = privateFolderOf(e.path, tree.settings)
		if (folder) out.push({ fileId: e.fileId, path: e.path, owner: e.owner, folder })
	}
	return out
}

/**
 * Files new to a Private folder since `seen` (file ids), grouped per owner and folder for one notice each. `seen` null:
 * the first look on this device, which announces nothing (it would be old news).
 */
export function newArrivals(now: readonly TheirsInPrivate[], seen: ReadonlySet<string> | null): { owner: PersonId; folder: string; count: number }[] {
	if (!seen) return []
	const groups = new Map<string, { owner: PersonId; folder: string; count: number }>()
	for (const t of now) {
		if (seen.has(t.fileId)) continue
		const key = `${t.owner}\u0000${t.folder}`
		const g = groups.get(key) ?? { owner: t.owner, folder: t.folder, count: 0 }
		g.count++
		groups.set(key, g)
	}
	return [...groups.values()]
}

/**
 * What to say about a move the reader made, or null. `owner`: whose file it is (null: not known, so not someone
 * else's that the reader can see). `renamedFolders`: folder renames made at the same time (a Private folder's
 * mark moves along, so its files never leave it).
 */
export function moveWarning(
	from: string,
	to: string,
	owner: PersonId | null,
	me: PersonId,
	settings: readonly PathSetting[],
	ownerName: (id: PersonId) => string,
	renamedFolders: ReadonlyMap<string, string> = new Map()
): string | null {
	const before = privateFolderOf(from, settings)
	const after = privateFolderOf(to, settings) ?? movedWith(from, to, before, renamedFolders)
	const name = to.slice(to.lastIndexOf('/') + 1)
	const mine = owner === null || owner === me
	if (mine && before && !after) return moveOutWarning(name, before)
	if (!mine && after && !before) return moveInWarning(name, ownerName(owner!), after)
	return null
}

/** The Private folder a file is still in when its folder was renamed with it (the mark moved too). */
function movedWith(from: string, to: string, before: string | null, renamed: ReadonlyMap<string, string>): string | null {
	if (!before) return null
	for (const [old, now] of renamed) {
		if (before.toLowerCase() !== old.toLowerCase() && !before.toLowerCase().startsWith(old.toLowerCase() + '/')) continue
		if (from.toLowerCase().startsWith(old.toLowerCase() + '/') && to === now + from.slice(old.length)) return now + before.slice(old.length)
	}
	return null
}

/** The stylesheet that labels these files in Obsidian's file explorer and in Notebook Navigator. */
export function ownerCss(files: readonly TheirsInPrivate[], label: (t: TheirsInPrivate) => string): string {
	return files
		.map((t) => {
			const sel = `[data-path="${cssString(t.path)}"]`
			const content = `"${cssString(label(t))}"`
			return `.nav-file-title${sel}::after, .nn-file${sel} .nn-file-name::after { content: ${content}; margin-left: 6px; font-size: var(--font-ui-smaller); color: var(--color-blue); white-space: nowrap; }`
		})
		.join('\n')
}

/**
 * A value inside a double-quoted CSS string. Anything but plain letters, digits and a few safe marks becomes a hex
 * escape: names and paths come from other people, and a stray quote, backslash or line break (\r, \f too) could
 * otherwise end the string and add rules of their own.
 */
export const cssString = (s: string) => s.replace(/[^A-Za-z0-9 _.,\/-]/gu, (c) => `\\${c.codePointAt(0)!.toString(16)} `)

