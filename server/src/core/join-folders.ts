import { LIMITS, type JoinFilesListing, type JoinFolder, type JoinNestedFolder } from '@oxidian/protocol';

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

/**
 * @description The files themselves, for a setup program that offers a mode per file (`?files=1`,
 *   `JoinFilesListing`): the same files the folders are counted from, less any in or under a hidden folder (a part
 *   starting with `.`, or an empty part), as `nestedFolders` leaves those folders out. Ordered part by part, each part
 *   case-insensitively A to Z, so a folder's files come together and a listing doesn't depend on row order.
 * @param files - the files the joiner would get (already filtered by what they may see)
 * @param max - the most files listed (`LIMITS.joinFilesMax`; a test passes a small one)
 * @returns `files`, the first `max` of them, and `filesTruncated: true` only when more were left out
 * @example joinFiles([{ path: 'b.md', size: 1 }, { path: 'A/x.png', size: 5 }, { path: '.obsidian/app.json', size: 2 }])
 *   → { files: [{ path: 'A/x.png', size: 5 }, { path: 'b.md', size: 1 }] }
 */
export function joinFiles(files: readonly { path: string; size: number }[], max: number = LIMITS.joinFilesMax): JoinFilesListing {
	const shown = files
		.map(({ path, size }) => ({ path, size, keys: path.toLowerCase().split('/') }))
		.filter((f) => f.keys.every((part) => part !== '' && !part.startsWith('.')))
		.sort((a, b) => byParts(a.keys, b.keys) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const listing: JoinFilesListing = { files: shown.slice(0, max).map(({ path, size }) => ({ path, size })) };
	if (shown.length > max) listing.filesTruncated = true;
	return listing;
}

/** One folder as `nestedFolders` counts it, before its path is spelled out. */
interface CountedFolder {
	/** Its path's parts in lower case: its identity, as a device's choices match paths in any case. */
	keys: string[];
	/** Its parent's `keys` joined by `/`; '' at the top level. */
	parent: string;
	/** Its own part, in the spelling that sorts first among its files' spellings. */
	name: string;
	/** How many files are below it, at any depth, hidden subfolders' included. */
	files: number;
	/** Their total size in bytes. */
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
 * @returns the folders, parents before their children (`byPath`), at most `LIMITS.joinFoldersMax`. Past that whole
 *   depths go, deepest first (`wholeLevels`): every folder listed has its parent listed, and one whose subfolders
 *   were left out says so (`more: true`).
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

	const { kept, cut } = wholeLevels([...byKey.values()], LIMITS.joinFoldersMax);
	// Sorted by path, a parent comes before its children, so its spelled-out path is known when they need it.
	const pathOf = new Map<string, string>();
	return kept.sort(byPath).map((folder) => {
		const key = folder.keys.join('/');
		const path = folder.parent ? `${pathOf.get(folder.parent)}/${folder.name}` : folder.name;
		pathOf.set(key, path);
		const listed: JoinNestedFolder = { path, name: folder.name, files: folder.files, bytes: folder.bytes };
		if (cut.has(key)) listed.more = true;
		return listed;
	});
}

/**
 * @description Which folders fit in `max`, a whole depth at a time: the top level first (case-insensitively A to Z,
 *   the first `max` of them, as `topFolders`), then each deeper level only if ALL of it still fits. A level cut in
 *   part would show some folders' subfolders and leave their siblings looking empty (a dated vault's
 *   `Daily/YYYY/MM/DD` over ten years showed days for its first year only), so a level that doesn't fit is left out with everything
 *   deeper, and its parents are marked instead.
 * @param folders - every folder counted, at any depth
 * @param max - the most folders an answer may list
 * @returns `kept`, the folders listed (each one's parent among them); `cut`, the keys of listed folders whose
 *   subfolders were left out (`JoinNestedFolder.more`)
 */
function wholeLevels(folders: CountedFolder[], max: number): { kept: CountedFolder[]; cut: Set<string> } {
	const byDepth = new Map<number, CountedFolder[]>();
	for (const folder of folders) {
		const level = byDepth.get(folder.keys.length);
		if (level) level.push(folder);
		else byDepth.set(folder.keys.length, [folder]);
	}

	const kept = (byDepth.get(1) ?? []).sort(byPath).slice(0, max);
	// Every deeper level's parents are listed: a top level cut to `max` leaves no room for any of them, and a
	// deeper level is either listed whole or ends the answer.
	for (let depth = 2; byDepth.has(depth); depth++) {
		const level = byDepth.get(depth)!;
		if (kept.length + level.length > max) return { kept, cut: new Set(level.map((f) => f.parent)) };
		kept.push(...level);
	}
	return { kept, cut: new Set() };
}

/**
 * @description Orders folders part by part, each part case-insensitively A to Z, a parent before its children.
 *   → GOTCHA: not a plain comparison of the joined paths: `/` sorts after ` `, `-` and `.`, so `Notes b` would land
 *   between `Notes` and `Notes/Deep`, splitting a parent from its children.
 */
function byPath(a: CountedFolder, b: CountedFolder): number {
	return byParts(a.keys, b.keys);
}

/** `byPath`'s order for any two paths already split into lower-case parts (0 when the parts are equal). */
function byParts(a: readonly string[], b: readonly string[]): number {
	const shared = Math.min(a.length, b.length);
	for (let i = 0; i < shared; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
	return a.length - b.length;
}
