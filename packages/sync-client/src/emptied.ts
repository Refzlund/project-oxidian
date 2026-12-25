/*
	──────────────────────────────
	    What was taken away whole
	──────────────────────────────
	All files of a folder missing at once are seldom deletes: another program emptied it, its drive isn't there, a disk
	was cleaned. This says so from what is found of each file a device had. The engine finds that out in one place
	(`foundNow`), and acts on the answer in one (`noticeEmptied`). One rule answers for both of its looks: the whole
	one, and the quick one before anything from elsewhere is written, which ends once a folder can't have been emptied.

	→ KEY: it never goes by files that stay when somebody's own are taken away (`staysBehind`). Without its settings folder
	  Oxidian wouldn't be running, so with those counted a vault never looks emptied.
	→ NOTE: a few files are never a question, and deletes like any: fewer than `FOLDER_MIN` in a folder, or some of a
	  folder that has others left. Only the vault itself has no such limit once nothing of it is left.
*/

/**
 * What became of a file this device had:
 * - 'there': as it was last synced, or the same file elsewhere in the vault;
 * - 'other': its place has something else, changed or made anew here meanwhile: that alone doesn't say that the folder is as it was;
 * - 'gone'.
 */
export type Found = 'there' | 'other' | 'gone';

/** From how many missing files on a folder is asked about. */
const FOLDER_MIN = 5;
/** Of how many missing files one may still be there: a program that had it open kept it from going. */
const ONE_LEFT_OF = 10;
/** So many files of a folder found there, picked from all over it (`spread`), and none missing: it wasn't emptied. */
const ENOUGH_THERE = 10;

const wasEmptied = ({ there, other, gone }: Record<Found, number>) => gone >= FOLDER_MIN && gone > other && gone >= there * ONE_LEFT_OF;

/** Whether a file is there whatever becomes of somebody's own: hidden (settings, plugins, the trash), or made by the system. */
export function staysBehind(path: string): boolean {
	return path.split('/').some((name) => name.startsWith('.')) || /(^|\/)(desktop\.ini|thumbs\.db)$/i.test(path);
}

/** The folders a path lies in, the vault itself (`''`) first. */
export function foldersOf(path: string): string[] {
	const parts = path.split('/').slice(0, -1);
	return ['', ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))];
}

/** The folders that are asked about when all their files are gone, and how many files each has. (And the vault, however few it has.) */
export function foldersThatCount(paths: Iterable<string>): Map<string, number> {
	const files = new Map<string, number>();
	for (const path of paths) for (const folder of foldersOf(path)) files.set(folder, (files.get(folder) ?? 0) + 1);
	return new Map([...files].filter(([folder, n]) => folder === '' || n >= FOLDER_MIN));
}

/**
 * @description Whether a folder may have been emptied, by the files of it that were looked at so far: the others may all be gone.
 * @param files - how many it had
 */
export const mayBeEmptied = (files: number, { there, gone }: Pick<Record<Found, number>, 'there' | 'gone'>): boolean =>
	!there || ((gone > 0 || there < ENOUGH_THERE) && wasEmptied({ there, other: 0, gone: files - there }));

/** The same list in an order whose first few already come from all over it, and from all over any stretch of it. */
export function spread<T>(list: readonly T[]): T[] {
	const common = (a: number, b: number): number => (b ? common(b, a % b) : a);
	// (By the golden ratio, whose steps never bunch up; with no divisor in common, each is met once.)
	let step = Math.max(1, Math.round(list.length * 0.618));
	while (common(step, list.length) > 1) step++;
	return list.map((_, i) => list[(i * step) % list.length]);
}

/**
 * @description Of the files that a program took away: which of those that are still missing it only left out, as it wrote most of the others in their
 *   folders anew.
 * → KEY: said of each folder by itself. What it wrote anew in one says nothing of another one that has nothing back in it: that was emptied.
 * @param back - the places of those that are there again, or somewhere else in the vault
 * @param missing - the places of the others
 */
export function leftOut(back: Iterable<string>, missing: readonly string[]): string[] {
	const count = (paths: Iterable<string>) => {
		const files = new Map<string, number>();
		for (const path of paths) for (const folder of foldersOf(path)) files.set(folder, (files.get(folder) ?? 0) + 1);
		return files;
	};
	const [there, gone] = [count(back), count(missing)];
	const isAnew = (folder: string) => (there.get(folder) ?? 0) > gone.get(folder)! || (folder !== '' && gone.get(folder)! < FOLDER_MIN);
	return missing.filter((path) => foldersOf(path).every(isAnew));
}

/**
 * @description Which files were taken away together.
 * @param found - what became of each file the device had
 * @returns `vault`: nothing is left of the vault; `folders`: those that were emptied; `gone`: the missing files of either
 */
export function takenAway(found: ReadonlyMap<string, Found>): { vault: boolean; folders: Set<string>; gone: Set<string> } {
	const counts = new Map<string, Record<Found, number>>();
	for (const [path, now] of found) {
		for (const folder of foldersOf(path)) {
			const count = counts.get(folder) ?? { there: 0, other: 0, gone: 0 };
			count[now]++;
			counts.set(folder, count);
		}
	}

	const all = counts.get('');
	const vault = !!all && !all.there && all.gone > all.other;
	const emptied = new Set([...counts].flatMap(([folder, count]) => (wasEmptied(count) ? [folder] : [])));
	const gone = [...found].flatMap(([path, now]) => (now === 'gone' && (vault || foldersOf(path).some((folder) => emptied.has(folder))) ? [path] : []));
	return { vault, folders: emptied, gone: new Set(gone) };
}
