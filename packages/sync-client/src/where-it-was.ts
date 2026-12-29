import { foldPath } from '@oxidian/paths';
import { foldersOf, spread, staysBehind } from './emptied';

/** A file this device knows, as the vault has it. */
export interface KnownThere {
	/** Its path in the vault. */
	path: string;
	/** It isn't at its place, as far as is known, for whatever reason. */
	missing: boolean;
}

/** What is at a known file's place: that file just as it was, something else (or it was written in), or nothing. */
export type AtItsPlace = 'same' | 'other' | 'nothing';

/** So many files of each folder are looked at. Of a larger one that is a sample. */
const LOOK_MOST = 2000;
/** So many in all: of many folders in one question fewer of each, but never fewer than this. */
const LOOK_AT_ALL = 20_000;
const LOOK_LEAST = 20;

/** A folder and those above it, but for the vault itself. */
const around = (folder: string): string[] => foldersOf(`${foldPath(folder)}/`).slice(1);

/** So many files of each folder are looked at, of so many folders with those above them. */
const mostOfEach = (folders: number): number => Math.min(LOOK_MOST, Math.max(LOOK_LEAST, Math.floor(LOOK_AT_ALL / Math.max(1, folders))));

/** Whether so few folders are asked about that each is looked at as closely as it can be: none has fewer of its files looked at for the others' sake. */
export const looksAtEachFully = (folders: readonly string[]): boolean => mostOfEach(new Set(folders.flatMap(around)).size) === LOOK_MOST;

/**
 * @description Which folders are certainly still where the vault has them, looked at on the disk now: of each of them, and of every folder above it, no
 *   known file is missing, and one is just as it was. The server's word about such a folder is about the one that is here.
 * → KEY: looked at now, never by what the last look at everything found: another program may have moved a folder since.
 * → KEY: one missing file is enough for no, whatever became of it. Weighed by how many, or by why, each answer held for most cases and not for all.
 * → NOTE: what is hidden, or the system's, says nothing: moves are told without it (moved-unseen.ts).
 * @param files - the known files that this device keeps
 * @param look - what is at a file's place now
 * @returns whether a folder is among them. One in which nothing is known is where the ones above it are
 */
export async function foldersInPlace<F extends KnownThere>(folders: Iterable<string>, files: Iterable<F>, look: (file: F) => Promise<AtItsPlace>): Promise<(folder: string) => boolean> {
	const inThem = new Map([...folders].flatMap(around).map((folder) => [folder, { here: [] as F[], isMissing: false }]));
	for (const file of files) {
		if (staysBehind(file.path)) continue;
		for (const folder of foldersOf(foldPath(file.path))) {
			const its = inThem.get(folder);
			if (file.missing && its) its.isMissing = true;
			else its?.here.push(file);
		}
	}

	const seen = new Map<F, Promise<AtItsPlace>>();
	const lookAt = (file: F) => {
		if (!seen.has(file)) seen.set(file, look(file));
		return seen.get(file)!;
	};
	const most = mostOfEach(inThem.size);
	const inPlace = new Set<string>();
	for (const [folder, { here, isMissing }] of inThem) {
		if (isMissing) continue;
		const all = await Promise.all((here.length > most ? someOf(here, most) : here).map(lookAt));
		if (!here.length || (all.includes('same') && !all.includes('nothing'))) inPlace.add(folder);
	}
	return (folder) => around(folder).every((its) => inPlace.has(its));
}

/** Some of many files: from either end by name, and from all over. */
function someOf<F extends KnownThere>(files: readonly F[], most: number): F[] {
	const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : 1));
	const end = Math.floor(most / 4);
	return [...sorted.slice(0, end), ...sorted.slice(-end), ...spread(sorted.slice(end, -end)).slice(0, most - 2 * end)];
}
