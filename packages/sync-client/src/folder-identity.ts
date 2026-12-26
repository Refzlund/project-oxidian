/*
	──────────────────────────────
	    Which folder a store is
	──────────────────────────────
	The engine's store remembers the vault as a folder last had it: its file list ("tree"). A missing file is read
	as a deletion only against that list, so the list must belong to THIS folder. A vault folder deleted and made
	again (the setup program unpacks a ready vault where the old one was; Obsidian keeps the same vault id for the
	same path, and with it the same pairing and store) would otherwise have every file read as deleted, on the
	server and on every device.

	So each folder gets an id of its own in `FOLDER_ID_FILE` (under `.oxidian/`, which never syncs), and the store
	records the id of the folder its list describes. A store whose list is of another folder starts over: it keeps
	only the files the disk proves (same path, same content as recorded, placeholders included) and this device's
	own choices, forgets the rest without deleting anything, and fills the folder from the server.

	→ KEY: when the folder has no id to go by (it is from before folder ids, or its `FOLDER_ID_FILE` was lost), it is
	  adopted (the id written, nothing forgotten) only when it plausibly is the listed one: at least half of the listed
	  files outside the config folder are there. Below half, it starts over. The config folder doesn't count: a ready
	  vault brings Oxidian's own files back with it.
	→ KEY: a folder that has an id which the store never recorded is another one, however many of the files are there. The
	  phone app writes one into each folder it sets up, and what it finds at that path may be the store of a plugin from
	  before folder ids: half of the files were enough then to have the others deleted for everyone.
	→ GOTCHA: which of the two gets a new id first decides what a start cut short in between leaves (`SyncEngine.checkFolder`).
	  A list that is kept: the store, or the next start takes the folder for another one. A list that is started over: the
	  folder, before the first record goes. Without an id there, the next start would judge by what is left of the list, which
	  is ever more of what the folder has: it was adopted then, and the rest deleted for everyone.
*/

import { randomId } from '@oxidian/protocol';

/** The folder's own id: a line of text, never synced (`.oxidian/` is this device's alone). */
export const FOLDER_ID_FILE = '.oxidian/folder-id';

/** A folder id as written: `randomId`'s alphabet, long enough not to repeat. */
const FOLDER_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Store key: the id of the folder whose file list the store holds. */
export const STORE_FOLDER = 'store-folder';

/** @description The id in the text of a folder's `FOLDER_ID_FILE`, or null when it isn't a usable one. */
export function folderIdIn(text: string): string | null {
	const id = text.trim();
	return FOLDER_ID.test(id) ? id : null;
}

/** How an id begins that a folder was given because it had none, and the store didn't know of one either: see `newFolderId`. */
const GIVEN = 'given-';

/**
 * @description An id for a folder that has none.
 * @param given - nothing says whether the folder is new: neither it nor the store found with it had an id. The id says so
 *   from then on (`wasGiven`), as having one would otherwise mean that the folder is another one than the store's
 */
export const newFolderId = (given = false): string => (given ? GIVEN : '') + randomId(16);

/** @description Whether an id is one that says nothing of whether its folder is new (`newFolderId`). */
export const wasGiven = (id: string): boolean => id.startsWith(GIVEN);

/**
 * What to do with a store for this folder:
 * - 'ours': its list (if any) is this folder's; record the folder's id;
 * - 'adopt': no folder id to go by, but its list matches this folder: record the id, keep everything;
 * - 'other-folder': this folder has an id, and the list is of one with another id, or none: start over;
 * - 'not-here': no folder id to go by, and below half of its files are here: start over.
 */
export type FolderVerdict = 'ours' | 'adopt' | 'other-folder' | 'not-here';

/**
 * @description How many listed files a folder holds, counting only files outside the config folder (a ready vault
 *   brings Oxidian's own back with it), unless the list has nothing else. Paths match in any letter case.
 * @param tracked - the store's listed paths
 * @param onDisk - every path in the folder
 * @param configDir - the vault's config folder (`.obsidian`)
 */
export function presence(tracked: readonly string[], onDisk: readonly string[], configDir: string): { found: number; of: number } {
	const here = new Set(onDisk.map((p) => p.toLowerCase()));
	const config = configDir.toLowerCase() + '/';
	const outside = tracked.filter((p) => !p.toLowerCase().startsWith(config));
	const listed = outside.length ? outside : tracked;
	return { found: listed.filter((p) => here.has(p.toLowerCase())).length, of: listed.length };
}

/**
 * @description Decides whether a store's file list belongs to this folder.
 * @param tracked - how many files the store's list holds
 * @param known - the folder id the store recorded, or null (a store from before folder ids, or a new one)
 * @param here - this folder's id, or null when it has none (new, or lost)
 * @param present - how many of the listed files (`of`, outside the config folder) this folder holds (`found`);
 *   asked only when the folder has no id, since it lists the whole folder
 */
export async function folderVerdict(
	tracked: number,
	known: string | null,
	here: string | null,
	present: () => Promise<{ found: number; of: number }>
): Promise<FolderVerdict> {
	if (tracked === 0) return 'ours';
	if (here) return known === here ? 'ours' : 'other-folder';
	const { found, of } = await present();
	return found > 0 && found * 2 >= of ? 'adopt' : 'not-here';
}
