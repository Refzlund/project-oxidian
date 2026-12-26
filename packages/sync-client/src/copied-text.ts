import { wordsOf } from './known-texts';
import { neighbours, withoutDates } from './missed-moves';

/*
	──────────────────────────────
	   Whether a text is a copy
	──────────────────────────────
	Of two texts, whether one was made from the other, by what they say alone: for the files that a program makes (`MayBe`).

	→ KEY: a text is its parts, each once: its pairs of neighbouring words, and each row of numbers as a whole. What two rows of small numbers have in
	  common, number by number, any two have.
	→ KEY: what other files say too tells nothing of one of them. That is taken out first, and only what is left has to be enough (`PARTS_LEAST`).
*/

/** So many parts have to be left of the shorter one, for half of them to say that it's a copy. */
const PARTS_LEAST = 8;
/** A row of numbers with fewer than this goes along with the next ones, and one with more than that is taken apart: both say more like that. */
const ROW_LEAST = 3;
const ROW_MOST = 12;
const ROW_PIECE = 6;
/** What so many files have in common that are unlike each other otherwise is what they were made from. No more of them than that are looked for. */
const MADE_FROM_LEAST = 3;
const MADE_FROM_MOST = 6;
/** So much of each of them has to be its own, for two files to be unlike each other: versions of one file aren't. */
const OWN_SHARE = 0.2;
/** A few words are looked for in a file that is at most so many times as long, or they'd be found in any long one. */
const FEW_IN = 4;

/** Two texts are held against each other by so many parts first, from all over the shorter one: a copy has half of them, and other texts a few. */
const GLANCE = 24;
const GLANCE_LEAST = 4;
/** With none of the first of these, it's no copy. */
const GLANCE_FIRST = 12;

/** What a text says. */
export interface Said {
	/** Without its dates and times. */
	text: string;
	parts: ReadonlySet<string>;
	/** The same in a row, for a glance (`mayBeCopy`). */
	list: readonly string[];
}

export function saidBy(text: string): Said {
	const parts = new Set<string>();
	const others: string[] = [];
	let rows: string[][] = [];
	const close = () => {
		for (const row of partsOfRows(rows)) parts.add(row);
		rows = [];
	};
	for (const line of text.split('\n')) {
		if (!/\d/.test(line) || /\p{L}/u.test(line)) {
			close();
			others.push(line);
		}
		// (A date alone is what the days of any two files are.)
		else if (/\d/.test(withoutDates(line))) rows.push(wordsOf(line));
	}
	close();
	const said = withoutDates(others.join('\n'));
	if (/[\p{L}\p{N}]/u.test(said)) for (const pair of neighbours(said)) parts.add(pair);
	return { text: withoutDates(text), parts, list: [...parts] };
}

/** What rows of numbers that follow each other say, each for itself. One counts for as many parts as it has numbers, as words do. */
function partsOfRows(rows: readonly (readonly string[])[]): string[] {
	const said = (row: readonly string[], count = row.length) => ((whole) => Array.from({ length: count }, (_, i) => `#${i} ${whole}`))(row.join(' '));
	return rows.flatMap((row, i) => {
		const whole = [...row];
		for (let next = i + 1; whole.length < ROW_LEAST && next < rows.length; next++) whole.push(...rows[next]);
		if (whole.length <= ROW_MOST) return said(whole, row.length);
		return Array.from({ length: Math.ceil(whole.length / ROW_PIECE) }, (_, n) => said(whole.slice(n * ROW_PIECE, (n + 1) * ROW_PIECE))).flat();
	});
}

/** How many of some parts another text has too. */
export function sharedBy(parts: ReadonlySet<string>, other: ReadonlySet<string>): number {
	let shared = 0;
	for (const part of parts) if (other.has(part)) shared++;
	return shared;
}

/** Whether one of two texts may be made from the other (`isCopy`), by some of their parts: of hundreds of files, for each new one. */
export function mayBeCopy(was: Said, is: Said): boolean {
	const [short, long] = was.list.length < is.list.length ? [was, is] : [is, was];
	const step = short.list.length / GLANCE;
	if (step < 2) return isCopy(was, is);
	let shared = 0;
	for (let i = 0; i < GLANCE; i++) {
		// (In an order that goes through the whole of it from the beginning.)
		if (long.parts.has(short.list[Math.floor(((i * 7) % GLANCE) * step)]) && ++shared === GLANCE_LEAST) return isCopy(was, is);
		if (!shared && i + 1 === GLANCE_FIRST) return false;
	}
	return false;
}

/**
 * @description Whether one of two texts was made from the other: half of the shorter one or more is in the longer one too. One of a few words is a copy only
 *   where the whole of it is in the other one, in one piece.
 * @param is - the new one
 * @param common - what other files say too
 */
export function isCopy(was: Said, is: Said, common: ReadonlySet<string> = new Set()): boolean {
	const left = (parts: ReadonlySet<string>) => (common.size ? new Set([...parts].filter((part) => !common.has(part))) : parts);
	const [short, long] = [left(was.parts), left(is.parts)].sort((a, b) => a.size - b.size);
	if (short.size >= PARTS_LEAST) return sharedBy(short, long) * 2 >= short.size;
	return areFewIn(was, is, common);
}

/** Whether the shorter one of two texts is a few words, no fewer than three, that are in the longer one as they are. */
function areFewIn(was: Said, is: Said, common: ReadonlySet<string>): boolean {
	const isNewShort = is.parts.size < was.parts.size;
	const [short, long] = isNewShort ? [is, was] : [was, is];
	if (short.parts.size >= PARTS_LEAST || (isNewShort && long.parts.size > PARTS_LEAST * FEW_IN)) return false;
	// (Its first and its last word have another neighbour there.)
	const inner = [...short.parts].filter((part) => !part.startsWith(' ') && !part.endsWith(' '));
	if (!inner.length || inner.every((part) => common.has(part)) || inner.some((part) => !part.startsWith('#') && !long.parts.has(part))) return false;
	const words = wordsOf(short.text);
	return words.length >= 3 && ` ${wordsOf(long.text).join(' ')} `.includes(` ${words.join(' ')} `);
}

/**
 * @description What a text has in common with several others that are unlike each other otherwise: what all of them were made from, a template say, in whatever
 *   language and wherever that lies.
 * → KEY: versions and copies of one file are like each other, so what they have in common isn't taken for that.
 */
export function madeFrom(is: Said, others: readonly Said[]): Set<string> {
	const unlike: ReadonlySet<string>[] = [];
	// (Those that say the most first: one that was hardly filled in has nothing of its own.)
	for (const { parts } of others.length < MADE_FROM_LEAST ? [] : [...others].sort((a, b) => b.list.length - a.list.length)) {
		if (sharedBy(is.parts, parts) < PARTS_LEAST || !unlike.every((other) => areUnlike(other, parts))) continue;
		unlike.push(parts);
		if (unlike.length === MADE_FROM_MOST) break;
	}
	if (unlike.length < MADE_FROM_LEAST) return new Set();
	return new Set([...is.parts].filter((part) => unlike.filter((parts) => parts.has(part)).length >= MADE_FROM_LEAST));
}

function areUnlike(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	const shared = sharedBy(a, b);
	return [a, b].every(({ size }) => size - shared >= Math.max(PARTS_LEAST, size * OWN_SHARE));
}
