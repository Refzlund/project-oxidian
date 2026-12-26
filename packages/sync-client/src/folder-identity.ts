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

	→ KEY: when neither the folder nor the store has an id (both are from before folder ids), the folder is adopted (an
	  id written, nothing forgotten) only when it plausibly is the listed one: at least half of the listed files outside
	  the config folder are there. Below half, it starts over. The config folder doesn't count: a ready vault brings
	  Oxidian's own files back with it.
	→ KEY: a folder that lost the id which the store recorded isn't adopted, however many of the files are there. That id
	  is a file of this very folder, and nothing of Oxidian's ever deletes it: with it gone, other files may be gone the
	  same way (a copy that broke off, a restore that left some out), and each would be deleted for everyone. Starting
	  over costs little there: what the disk proves is kept, and what was deleted while Oxidian didn't run comes back.
	→ NOTE: an id says which folder it is, not how old what is in it is. An older copy of the folder that is put back with its `.oxidian/` has
	  the right one, and what it lacks is missing like any other file: it is deleted for everyone, or asked about.
	→ KEY: a folder that has an id which the store never recorded is another one, however many of the files are there. The
	  phone app writes one into each folder it sets up, and what it finds at that path may be the store of a plugin from
	  before folder ids: half of the files were enough then to have the others deleted for everyone.
	→ KEY: a folder can be deleted, and another one put at its path, while sync runs. So the running engine goes on comparing the two ids
	  (`SyncEngine.ownFolder`). It never decides what to do about a difference: whoever runs it does (`Ports.folderChanged`).
	→ GOTCHA: a new id goes into the folder first, before the first record goes, and into the store last (`SyncEngine.checkFolder`).
	  A start may be cut short in between. Without an id in the folder, the next one would judge by what is left of the list,
	  which is ever more of what the folder has: it was adopted then, and the rest deleted for everyone. With it, the next one
	  starts over too, also where the list was to be adopted: all of it that is proven stays.
*/

import { randomId } from '@oxidian/protocol';
import type { VaultFs } from './ports';

/** The folder's own id: a line of text, never synced (`.oxidian/` is this device's alone). */
export const FOLDER_ID_FILE = '.oxidian/folder-id';

/** A folder id as written: `randomId`'s alphabet, long enough not to repeat. */
const FOLDER_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Store key: the id of the folder whose file list the store holds. */
export const STORE_FOLDER = 'store-folder';

/** Store key: the device this store is (a store is one device's; see `StoreOfAnotherDevice`). */
export const STORE_DEVICE = 'store-device';

/** @description The id in the text of a folder's `FOLDER_ID_FILE`, or null when it isn't a usable one. */
export function folderIdIn(text: string): string | null {
	const id = text.trim();
	return FOLDER_ID.test(id) ? id : null;
}

/** How an id begins that a folder was given because it had none, before a pairing found with it may sync there: see `newFolderId`. */
const GIVEN = 'given-';

/**
 * @description An id for a folder that has none.
 * @param given - the folder is given it so that a store found with it starts over there. Whether the folder is new isn't
 *   known, and the id says so from then on (`wasGiven`): having one would otherwise mean that it is
 */
export const newFolderId = (given = false): string => (given ? GIVEN : '') + randomId(16);

/** @description Whether an id is one that says nothing of whether its folder is new (`newFolderId`). */
export const wasGiven = (id: string): boolean => id.startsWith(GIVEN);

/**
 * What to do with a store for this folder:
 * - 'ours': its list (if any) is this folder's; record the folder's id;
 * - 'adopt': neither has an id, but the list matches this folder: record one, keep everything;
 * - 'other-folder': only one of the two has an id, or they differ: start over;
 * - 'not-here': neither has an id, and below half of the listed files are here: start over.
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
 * What became of the folder that sync runs in, once its id isn't there any more:
 * - 'other': it has another one: another folder was put here;
 * - 'bare': it has none, and what is in it is what this device had there, or nothing is. Somebody took the id away, or emptied the folder;
 * - 'unlike': it has none, and holds something else.
 */
export type FolderChange = 'other' | 'bare' | 'unlike';

/**
 * @description What a folder is that lost its id while sync ran in it: at least half of what is in it outside the config folder has to be listed.
 *   Nothing at all is there in one that was emptied. (Obsidian, still open, soon writes settings of its own into it.)
 *   → KEY: emptied, it doesn't hold Oxidian's code: only one that is just being set up has that and no file yet.
 * @param tracked - the store's listed paths
 * @param onDisk - every path in the folder
 * @param configDir - the vault's config folder
 * @param ownCode - the folder of Oxidian's own code
 */
export function changeOf(tracked: readonly string[], onDisk: readonly string[], configDir: string, ownCode: string): Exclude<FolderChange, 'other'> {
	const outside = onDisk.filter((path) => !path.toLowerCase().startsWith(configDir.toLowerCase() + '/'));
	if (!outside.length) return onDisk.some((path) => path.startsWith(ownCode + '/')) ? 'unlike' : 'bare';
	const listed = new Set(tracked.map((path) => path.toLowerCase()));
	return outside.filter((path) => listed.has(path.toLowerCase())).length * 2 >= outside.length ? 'bare' : 'unlike';
}

/**
 * @description The vault's files, where each change of them first makes sure that the folder is still the right one. What comes over the network
 *   takes its time: it's asked again once that is all here.
 * @param own - throws where it isn't
 */
export function changedOnlyIn(fs: VaultFs, own: () => Promise<void>): VaultFs {
	const whole = async function* (pieces: AsyncIterable<Uint8Array>) {
		yield* pieces;
		await own();
	};
	const changes: Partial<VaultFs> = {
		write: async (path, pieces, where) => (await own(), fs.write(path, whole(pieces), where)),
		writeText: async (path, text) => (await own(), fs.writeText(path, text)),
		replaceText: async (path, expected, text) => (await own(), fs.replaceText(path, expected, text)),
		rename: async (from, to) => (await own(), fs.rename(from, to)),
		remove: async (path, trash) => (await own(), fs.remove(path, trash)),
		...(fs.removeEmptyFolders ? { removeEmptyFolders: async (path: string) => (await own(), fs.removeEmptyFolders!(path)) } : {})
	};
	return new Proxy(fs, {
		get(target, name) {
			if (Object.hasOwn(changes, name)) return changes[name as keyof VaultFs];
			const value: unknown = Reflect.get(target, name, target);
			return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
		}
	});
}

/**
 * @description Decides whether a store's file list belongs to this folder.
 * @param tracked - how many files the store's list holds
 * @param known - the folder id the store recorded, or null (a store from before folder ids, or a new one)
 * @param here - this folder's id, or null when it has none (new, or lost)
 * @param present - how many of the listed files (`of`, outside the config folder) this folder holds (`found`);
 *   asked only when neither has an id, since it lists the whole folder
 */
export async function folderVerdict(
	tracked: number,
	known: string | null,
	here: string | null,
	present: () => Promise<{ found: number; of: number }>
): Promise<FolderVerdict> {
	if (tracked === 0) return 'ours';
	if (here || known) return known === here ? 'ours' : 'other-folder';
	const { found, of } = await present();
	return found > 0 && found * 2 >= of ? 'adopt' : 'not-here';
}
