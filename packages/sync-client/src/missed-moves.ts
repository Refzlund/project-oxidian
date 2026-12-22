/*
	Moves nobody saw: made while the program wasn't running, or while the server was out of reach. The disk then shows a file
	missing at one path and a new one at another. Told as a delete and a new file, it would lose its history, count against the
	brake on deletes, and, out of a Private folder, be shared as any new file is.
*/
import type { Entry } from './ports';
import type { TreeRecord } from './tree';

export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * @description Pairs files missing from the disk with new ones that are the same, by size and time to the millisecond, which a
 *   move keeps and a copy doesn't. Only where there is one possible pairing: several alike (an archive unpacked) are told
 *   apart by their names, and what stays ambiguous isn't paired, as a guess could swap two files.
 * @param gone - the records of files no longer where they were
 * @param fresh - files on the disk that no record knows
 */
export function missedMoves(gone: readonly TreeRecord[], fresh: readonly Entry[]): { rec: TreeRecord; to: string }[] {
	const alike = (rec: TreeRecord, e: Entry) => rec.size === e.size && rec.mtime === e.mtime;
	const out: { rec: TreeRecord; to: string }[] = [];
	// An empty file is like every other empty one, and a placeholder has a pairing of its own.
	let lost = gone.filter((rec) => rec.size > 0 && !rec.placeholder);
	let found = [...fresh];
	for (const fits of [(rec: TreeRecord, e: Entry) => alike(rec, e) && nameOf(rec.path) === nameOf(e.path), alike]) {
		const pairs = lost.flatMap((rec) => {
			const places = found.filter((e) => fits(rec, e));
			return places.length === 1 && lost.filter((other) => fits(other, places[0])).length === 1 ? [{ rec, to: places[0].path }] : [];
		});
		out.push(...pairs);
		lost = lost.filter((rec) => !pairs.some((p) => p.rec === rec));
		found = found.filter((e) => !pairs.some((p) => p.to === e.path));
	}
	return out;
}

/**
 * @description The rest, by name alone: a file moved and written to within one look has another size and time. Nothing else says
 *   it's the same, so it's asked only about files that went missing and appeared in that same look.
 * @returns `pairs`: one missing and one new file of a name; `unsure`: a missing file with several it may be, or sharing the one
 *   there is
 */
export function sameNames(gone: readonly TreeRecord[], fresh: readonly Entry[]): { pairs: { rec: TreeRecord; to: string }[]; unsure: { rec: TreeRecord; places: string[] }[] } {
	const places = byName(fresh.map((e) => e.path));
	const missing = byName(gone.map((rec) => rec.path));
	const out: ReturnType<typeof sameNames> = { pairs: [], unsure: [] };
	for (const rec of gone) {
		const found = places.get(nameOf(rec.path)) ?? [];
		if (found.length === 1 && missing.get(nameOf(rec.path))!.length === 1) out.pairs.push({ rec, to: found[0] });
		else if (found.length) out.unsure.push({ rec, places: found });
	}
	return out;
}

function byName(paths: readonly string[]): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const path of paths) {
		const same = out.get(nameOf(path));
		if (same) same.push(path);
		else out.set(nameOf(path), [path]);
	}
	return out;
}
