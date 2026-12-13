import { LIMITS, type JoinFolder, type JoinNestedFolder } from '@oxidian/protocol';

/**
 * @description The top-level folders of a set of files, for the setup program's "what this device keeps" step:
 *   each folder's file count (at any depth) and total size. Files at the vault's top level aren't in a folder;
 *   hidden folders (`.obsidian`, `.trash`…) are left out, since a device can't choose what it keeps of them.
 *   Folders differing only in letter case are one folder (a device's choices match paths in any case), named
 *   by the spelling that sorts first, so the answer doesn't depend on row order.
 * @param files - the files the joiner would get (already filtered by what they may see)
 * @returns the folders, case-insensitively A to Z, at most `LIMITS.joinFoldersMax` (the first ones)
 * @example topFolders([{ path: 'Notes/a.md', size: 3 }, { path: 'notes/b/c.png', size: 5 }, { path: 'top.md', size: 1 }])
 *   → [{ name: 'Notes', files: 2, bytes: 8 }]
 */
export function topFolders(files: readonly { path: string; size: number }[]): JoinFolder[] {
	const byKey = new Map<string, JoinFolder>();
	for (const { path, size } of files) {
		const slash = path.indexOf('/');
		if (slash <= 0) continue;
		const name = path.slice(0, slash);
		if (name.startsWith('.')) continue;
		const key = name.toLowerCase();
		const folder = byKey.get(key);
		if (!folder) {
			byKey.set(key, { name, files: 1, bytes: size });
			continue;
		}
		folder.files++;
		folder.bytes += size;
		if (name < folder.name) folder.name = name;
	}
	return [...byKey.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.slice(0, LIMITS.joinFoldersMax)
		.map(([, folder]) => folder);
}

/** One folder as `nestedFolders` counts it, before its path is spelled out. */
interface CountedFolder {
	/** Its path's parts in lower case: its identity, as a device's choices match paths in any case. */
	keys: string[];
	/** Its parent's `keys` joined by `/`; '' at the top level. */
	parent: string;
	/** Its own part, in the spelling that sorts first among its files' spellings. */
	name: string;
	files: number;
	bytes: number;
}

/**
 * @description Every folder of a set of files at every depth, for the setup program's folder tree (`?nested=1`):
 *   each folder's full path, its own name, and its file count and total size at any depth below it. The rules are
 *   `topFolders`' applied to each part of a path: a hidden folder (a part starting with `.`) is left out together
 *   with everything under it, at any depth, though its files still count toward the folders above it (keeping
 *   those keeps them, and the top-level entries then match `topFolders` exactly); folders differing only in letter
 *   case are one folder, each part named by the spelling that sorts first, so a child's path always starts with
 *   its parent's.
 * @param files - the files the joiner would get (already filtered by what they may see)
 * @returns the folders, parents before their children (`byPath`), at most `LIMITS.joinFoldersMax`. Past that the
 *   deepest go first, so every folder listed has its parent listed.
 * @example nestedFolders([{ path: 'Notes/a.md', size: 3 }, { path: 'notes/Deep/b.png', size: 5 }, { path: 'Notes/.git/x', size: 1 }])
 *   → [{ path: 'Notes', name: 'Notes', files: 3, bytes: 9 }, { path: 'Notes/Deep', name: 'Deep', files: 1, bytes: 5 }]
 */
export function nestedFolders(files: readonly { path: string; size: number }[]): JoinNestedFolder[] {
	const byKey = new Map<string, CountedFolder>();
	for (const { path, size } of files) {
		const parts = path.split('/');
		// The last part is the file's own name. A hidden part, or an empty one, ends the folders it is counted in.
		let parent = '';
		for (const name of parts.slice(0, -1)) {
			if (!name || name.startsWith('.')) break;
			const key = parent ? `${parent}/${name.toLowerCase()}` : name.toLowerCase();
			const folder = byKey.get(key);
			if (!folder) byKey.set(key, { keys: key.split('/'), parent, name, files: 1, bytes: size });
			else {
				folder.files++;
				folder.bytes += size;
				if (name < folder.name) folder.name = name;
			}
			parent = key;
		}
	}

	const kept = [...byKey.values()].sort((a, b) => a.keys.length - b.keys.length || byPath(a, b)).slice(0, LIMITS.joinFoldersMax);
	// Sorted by path, a parent comes before its children, so its spelled-out path is known when they need it.
	const pathOf = new Map<string, string>();
	return kept.sort(byPath).map((folder) => {
		const path = folder.parent ? `${pathOf.get(folder.parent)}/${folder.name}` : folder.name;
		pathOf.set(folder.keys.join('/'), path);
		return { path, name: folder.name, files: folder.files, bytes: folder.bytes };
	});
}

/**
 * @description Orders folders part by part, each part case-insensitively A to Z, a parent before its children.
 *   → GOTCHA: not a plain comparison of the joined paths: `/` sorts after ` `, `-` and `.`, so `Notes b` would land
 *   between `Notes` and `Notes/Deep`, splitting a parent from its children.
 */
function byPath(a: CountedFolder, b: CountedFolder): number {
	const shared = Math.min(a.keys.length, b.keys.length);
	for (let i = 0; i < shared; i++) if (a.keys[i] !== b.keys[i]) return a.keys[i] < b.keys[i] ? -1 : 1;
	return a.keys.length - b.keys.length;
}
