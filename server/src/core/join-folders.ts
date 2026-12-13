import { LIMITS, type JoinFolder } from '@oxidian/protocol';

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
