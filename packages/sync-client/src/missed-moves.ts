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
 */
export function alikeTexts(a: string, b: string): boolean {
	const [short, long] = [neighbours(a), neighbours(b)].sort((x, y) => x.length - y.length);
	const left = new Map<string, number>();
	for (const pair of long) left.set(pair, (left.get(pair) ?? 0) + 1);

	let shared = 0;
	for (const pair of short) {
		const there = left.get(pair) ?? 0;
		if (!there) continue;
		shared++;
		left.set(pair, there - 1);
	}
	return shared * 2 >= short.length;
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{N}]+/gu) ?? [];

/** Each word with the one after it. */
const pairsOf = (words: readonly string[]): string[] => words.slice(1).map((word, i) => `${words[i]} ${word}`);

/** A text's words, each with the one after it; its beginning and its end count as words. */
const neighbours = (text: string): string[] => pairsOf(['', ...wordsOf(text), '']);

/** A text, ready to be compared with others (`likeness`). */
export class Words {
	/** Its pairs of neighbouring words, and how often it has each. */
	readonly whole: ReadonlyMap<string, number>;
	readonly size: number;
	/** The same of what it says itself: without properties, unless it holds nothing else. */
	readonly said: ReadonlyMap<string, number>;
	readonly saidSize: number;
	/** How many letters and digits it says. */
	readonly letters: number;
	private readonly words: readonly string[];
	private readonly runsOf = new Map<number, ReadonlySet<string>>();

	constructor(text: string) {
		const whole = neighbours(text);
		const body = wordsOf(text.replace(/^---\r?\n[\s\S]*?\n---[ \t]*(\r?\n|$)/, ''));
		this.words = body.length ? body : wordsOf(text);
		const said = pairsOf(this.words);
		[this.whole, this.size, this.said, this.saidSize] = [counted(whole), whole.length, counted(said), said.length];
		this.letters = this.words.reduce((n, word) => n + word.length, 0);
	}

	/** How many words in a row are compared: `RUN`, or all of a shorter text; null: too little to tell anything by. */
	get run(): number | null {
		const n = Math.min(RUN, this.words.length);
		return n && this.letters >= 4 ? n : null;
	}

	/** Every run of `n` words in it. */
	runs(n: number): ReadonlySet<string> {
		let runs = this.runsOf.get(n);
		if (!runs) this.runsOf.set(n, (runs = new Set(this.words.slice(0, Math.max(0, this.words.length - n + 1)).map((_, i) => this.words.slice(i, i + n).join(' ')))));
		return runs;
	}
}

/** So many of a text's words in a row seldom stand in another by chance. */
const RUN = 8;
/** The words in a row that are a real part of any text, however long it is. */
const STRETCH = 20;
/** The fewest words of a text that says which file it is. */
const TELLING = 4;

function counted(pairs: readonly string[]): ReadonlyMap<string, number> {
	const out = new Map<string, number>();
	for (const pair of pairs) out.set(pair, (out.get(pair) ?? 0) + 1);
	return out;
}

function shared(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
	const [few, many] = a.size <= b.size ? [a, b] : [b, a];
	let n = 0;
	for (const [pair, times] of few) n += Math.min(times, many.get(pair) ?? 0);
	return n;
}

/**
 * @description What a new file's text has to do with one that went missing.
 * @returns how much they have in common, from 0.5 to 1, when at least half of the longer one is: the same text with an edit, as Git
 *   judges a rename; `part`: not that, or both are very short, but it may hold some of the missing one (a run of its words, or a good share of all of
 *   them); null: neither
 */
export function likeness(missing: Words, now: Words): number | 'part' | null {
	const same = shared(missing.whole, now.whole) / Math.max(missing.size, now.size);
	// (Two texts of a word or two are the same by chance.)
	if (same >= 0.5 && missing.letters >= 4) return Math.min(missing.size, now.size) > TELLING ? same : 'part';

	return holdsPartOf(missing, now) ? 'part' : null;
}

/**
 * @description Whether a text holds a real part of a missing one: a good share of its words, or a stretch of them in a row that is
 *   longer than what two files of a kind have in common anyway (a heading, a few imports).
 * @param known - a text it's an edit of: what that one had already doesn't count
 */
export function holdsPartOf(missing: Words, now: Words, known?: Words): boolean {
	const n = missing.run;
	if (n === null) return false;

	let pairs = 0;
	for (const [pair, times] of missing.said) if (!known?.said.has(pair)) pairs += Math.min(times, now.said.get(pair) ?? 0);
	if (pairs && (pairs * 2 >= missing.saidSize || (pairs * 4 >= missing.saidSize && now.saidSize <= missing.saidSize * 4))) return true;

	const [runs, there] = [missing.runs(n), now.runs(n)];
	let found = 0;
	for (const run of runs) if (there.has(run) && !known?.runs(n).has(run)) found++;
	return found > 0 && (found * 8 >= runs.size || found >= STRETCH - n);
}
