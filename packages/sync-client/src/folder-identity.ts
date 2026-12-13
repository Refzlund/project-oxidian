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
	records the id of the folder its list describes. A store whose list is of another folder is not used: its
	folder state is forgotten and the pairing starts over, filling the folder from the server.

	→ KEY: devices from before folder ids have a list but no recorded id. Their folder is adopted (the id written,
	  nothing forgotten) only when it plausibly is the listed one: at least half of the listed files are there. A
	  folder holding none of them is someone else's (or emptied), and starts over.
*/

/** The folder's own id: a line of text, never synced (`.oxidian/` is this device's alone). */
export const FOLDER_ID_FILE = '.oxidian/folder-id';

/** A folder id as written: `randomId`'s alphabet, long enough not to repeat. */
export const FOLDER_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * What to do with a store for this folder:
 * - 'ours': its list (if any) is this folder's; record the folder's id;
 * - 'adopt': a store from before folder ids, whose list matches this folder: record the id, keep everything;
 * - 'other-folder': its list is of a folder with another id (or this folder has lost its id): start over;
 * - 'not-here': a store from before folder ids whose files are mostly missing here: start over.
 */
export type FolderVerdict = 'ours' | 'adopt' | 'other-folder' | 'not-here';

/**
 * @description Decides whether a store's file list belongs to this folder.
 * @param tracked - how many files the store's list holds
 * @param known - the folder id the store recorded, or null (a store from before folder ids, or a new one)
 * @param here - this folder's id, or null when it has none yet
 * @param present - counts how many of the listed files this folder holds (asked only when `known` is null: it
 *   lists the whole folder)
 */
export async function folderVerdict(tracked: number, known: string | null, here: string | null, present: () => Promise<number>): Promise<FolderVerdict> {
	if (tracked === 0) return 'ours';
	if (known) return known === here ? 'ours' : 'other-folder';
	const found = await present();
	return found > 0 && found * 2 >= tracked ? 'adopt' : 'not-here';
}
