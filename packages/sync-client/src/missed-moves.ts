/*
	Moves nobody saw: made while the program wasn't running, or while the server was out of reach. The disk then shows a file
	missing at one path and a new one at another. Told as a delete and a new file, it would lose its history, count against the
	brake on deletes, and, out of a Private folder, be shared as any new file is.
*/
import { wordsOf } from './known-texts';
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
 * @description The rest, by name alone: a file moved and written to within one look has another size and time. Asked only about
 *   files that went missing and appeared in that same look.
 * @returns the missing files that may be a new one: `places`, the new files of that name; `alone`: neither has another of its name
 */
export function sameNames(gone: readonly TreeRecord[], fresh: readonly Entry[]): { rec: TreeRecord; places: string[]; alone: boolean }[] {
	const places = byName(fresh.map((e) => e.path));
	const missing = byName(gone.map((rec) => rec.path));
	return gone.flatMap((rec) => {
		const found = places.get(nameOf(rec.path));
		return found ? [{ rec, places: found, alone: found.length === 1 && missing.get(nameOf(rec.path))!.length === 1 }] : [];
	});
}

/**
 * @description Which missing files are in another place now, moved with nothing that said so: for each a new file of its size and time, or
 *   else of its name (moved and written to, or by a program that keeps no times). Good enough to count them, not to say which is which.
 * @returns the missing files' paths
 */
export function elsewhere(gone: readonly TreeRecord[], fresh: readonly Entry[]): Set<string> {
	const found = new Set<string>();
	let left = [...fresh];
	for (const like of [({ size, mtime }: TreeRecord | Entry) => `${size} ${mtime}`, ({ path }: TreeRecord | Entry) => nameOf(path)]) {
		const places = new Map<string, Entry[]>();
		for (const e of left) {
			const same = places.get(like(e));
			if (same) same.push(e);
			else places.set(like(e), [e]);
		}
		const taken = new Set<Entry>();
		for (const rec of gone) {
			const place = found.has(rec.path) ? undefined : places.get(like(rec))?.pop();
			if (!place) continue;
			found.add(rec.path);
			taken.add(place);
		}
		left = left.filter((e) => !taken.has(e));
	}
	return found;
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

/**
 * @description Whether one text is the other with changes made to it: at least half of the shorter one's pairs of neighbouring words
 *   are in the other too. Files that only share a name (`README.md`, `index.md`) share words as well, but seldom two in a row.
 * @param common - pairs that don't count, as others have them too; a text that has nothing else is like none
 */
export const alikeTexts = (a: string, b: string, common?: ReadonlySet<string>): boolean => likeness(a, b, common) >= 0.5;

/** How much of the shorter one of two texts is in the other too, from 0 to 1, by the same pairs of words. */
export function likeness(a: string, b: string, common?: ReadonlySet<string>): number {
	const pairs = [neighbours(a), neighbours(b)];
	const [short, long] = (common ? pairs.map((all) => all.filter((pair) => !common.has(pair))) : pairs).sort((x, y) => x.length - y.length);
	return short.length > 0 ? inBoth(short, long) / short.length : 0;
}

/** A text without its dates and times, which two notes of one day have in common, and without a template's places for these. */
export const withoutDates = (text: string): string => text.replace(/\b\d{1,4}([-./])\d{1,2}\1\d{1,4}\b|\b\d{1,2}:\d{2}(:\d{2})?\b|\{\{.*?\}\}|<%.*?%>/g, ' ');

/** Whether so much of what a file held is in it still, by the same pairs of words. */
export function stillHolds(was: string, now: string, share = 0.5): boolean {
	const before = neighbours(was);
	return !was || inBoth(before, neighbours(now)) >= before.length * share;
}

/** A text's words, each with the one after it; its beginning and its end count as words. */
export function neighbours(text: string): string[] {
	const words = ['', ...wordsOf(text), ''];
	return words.slice(1).map((word, i) => `${words[i]} ${word}`);
}

/** How many of these are among the others too, each of those counted once. */
function inBoth(some: readonly string[], others: readonly string[]): number {
	const left = new Map<string, number>();
	for (const pair of others) left.set(pair, (left.get(pair) ?? 0) + 1);
	let shared = 0;
	for (const pair of some) {
		const there = left.get(pair) ?? 0;
		if (!there) continue;
		shared++;
		left.set(pair, there - 1);
	}
	return shared;
}
