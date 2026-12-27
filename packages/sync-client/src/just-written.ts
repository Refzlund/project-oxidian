import { textDiff } from '@oxidian/notes';

/*
	──────────────────────────────
	   What was just written
	──────────────────────────────
	Another program saves a file in two steps: it reads the text, and a moment later writes it whole, with its own change. What somebody
	else wrote may have been put into the file in between. It isn't in what the program writes, and compared with the text the file had
	last, it would read as taken out: it went, for everyone.

	So what a program wrote may be a change of an older text, one from before this device's own latest writes. A program that had read them may
	have moved, replaced or answered them, though, and that is what it wants. So:

	→ KEY: an older text counts only with proof: what came since isn't in what was saved, wherever, and what was taken out since is in it. Else it's a
	  change of the last text, as if there were none of this. (Not one word alone: two people write "the" on the same day. Two in a row, or half of
	  all that came, say that it was read. But not two that the older text has somewhere: a program's lines are often alike.)
	→ KEY: proof isn't enough where it can be read either way: the program changed nothing but what came since, or put something else in its place.
	  Then the older text counts only for a moment (`HARDLY_MS`, `PLUGIN_MS`), since a program that saves an old text does so right after reading it.
	→ KEY: a program that saves an older text as it was, to the letter, takes out what came since. One that had only read it has no reason to save it.
	→ KEY: what was put back is in the note, and not in the file until that is written the next time: with what came meanwhile, in one step. So a program that
	  read the file before that had read neither. Told by what came meanwhile, for a program that had read that knew of all of it.
	→ KEY: what was put back once isn't put back again, whoever takes it out: a program that does so at every change would never come to an end.
	→ NOTE: a text that has less than half of the older one is no change of that, but another one. Saved by a program, it takes the place of all there
	  was. Come since, there is nothing that a change of the older one could be put into.
	→ KEY: a record's line (a sheet's cell, a drawing's shape: JSON) is one word, as every one of them has the same names in it: told apart word by word, a
	  program that adds a cell seemed to have read any other. And a sheet's values are made of its cells by whoever saves it: they say nothing.
	→ GOTCHA: a record is what it says, not how it's written: who saves it anew may put its fields in another order. Taken for another one, it made a save that
	  only takes records out (a PDF's marks, on their way to a second note) one with a change of its own, and all of them were put back.
	→ NOTE: only this device's own writes one after the other are gone back over. Something saved by another program in between ends them: that one
	  had read what came before.
*/

/** For so long after this device wrote into a file, another program may still save what it had read before. */
export const JUST_MS = 10_000;
/** And for so long where what it saved may just as well be meant. */
export const HARDLY_MS = 1_000;
/** As `HARDLY_MS`, for a plugin that saves through Obsidian: it reads and saves within some ms, often right after the person has saved the note. */
export const PLUGIN_MS = 100;
/** So many letters are kept of the texts of all files: the latest. */
const LETTERS = 8_000_000;
/** Lines of so many letters are compared word by word, for a computer has other things to do. More than that is another text. */
const COMPARED = 200_000;
/** So much of what was put back is remembered, in all files: the latest. */
const PUT_BACK = 1_000;

/** (A date, a time, an address or a name with a hyphen is one. In many languages letters have signs on them.) */
const WORD = /[\p{L}\p{M}\p{N}]+(?:[-'’.:/_@]+[\p{L}\p{M}\p{N}]+)*/gu;
/** Whether a line is a record: one JSON object. (Such a word is told from any other by how it begins.) */
const isRecord = (line: string) => line.startsWith('{"') && line.trimEnd().endsWith('}');
const wordsOf = (line: string): string[] => (isRecord(line) ? [saidBy(line)] : (line.match(WORD) ?? []));
/** What a record says: its JSON with the fields in one order, whatever order they were written in. */
function saidBy(record: string): string {
	const inOrder = (_: string, value: unknown) =>
		value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;
	try {
		return JSON.stringify(JSON.parse(record), inOrder);
	} catch {
		// RECOVER: it only looks like one. Then it's what stands there.
		return record.trimEnd();
	}
}
/** A sheet's values, as they are in its note. */
const VALUES = '<!-- oxidian-sheet-values -->';
const withoutValues = (text: string) => (text.includes(VALUES) ? text.replace(/<!-- oxidian-sheet-values -->[^]*?<!-- \/oxidian-sheet-values -->/, '') : text);
/** Two in a row, one of which isn't only a number. Or a whole record: nobody writes the very same one by chance. */
const pairsOf = (line: string): string[] => (isRecord(line) ? wordsOf(line) : wordsOf(line).flatMap((word, i, all) => (i && /\p{L}/u.test(all[i - 1] + word) ? [`${all[i - 1]} ${word}`] : [])));
const inWord = (letter: string | undefined) => letter !== undefined && /\S/.test(letter);
/** How many more of each word there are, or fewer. */
type Words = Map<string, number>;

function count(words: Words, word: string, by: number): void {
	const n = (words.get(word) ?? 0) + by;
	if (n) words.set(word, n);
	else words.delete(word);
}

function both(some: Words, others: Words): Words {
	const words = new Map(some);
	for (const [word, n] of others) count(words, word, n);
	return words;
}

const lettersOf = (words: Words) => [...words].reduce((n, [word, m]) => n + Math.abs(m) * word.length, 0);

/** The letters of all its words: of a long text, about as many as it usually is. */
const lettersIn = (text: string) => (text.length > COMPARED / 4 ? text.length * 0.7 : (text.match(WORD) ?? []).reduce((n, word) => n + word.length, 0));

/** What was replaced in a text, and what it has more and fewer words of by that. */
interface Change {
	place: number;
	removed: string;
	inserted: string;
	words: Words;
}

/** What of two texts is different, in whole words and whole records: two that begin alike are two. */
function partsOf(from: string, to: string): string[] {
	const diff = textDiff(from, to);
	if (!diff) return [];
	const more = to.length - from.length;
	let [start, end] = [diff.at, diff.at + diff.remove];
	while (start > 0 && inWord(from[start - 1])) start--;
	while (inWord(from[end])) end++;
	const lineAt = (text: string, at: number) => (at ? text.lastIndexOf('\n', at - 1) + 1 : 0);
	const inRecord = (text: string, at: number) => text.startsWith('{"', lineAt(text, at));
	if (inRecord(from, start) || inRecord(to, start)) start = lineAt(from, start);
	if (inRecord(from, end) || inRecord(to, end + more)) while (end < from.length && from[end] !== '\n') end++;
	return [from.slice(start, end), to.slice(start, end + more)];
}

/**
 * @param wordsIn - the words of a line, or whatever of it is counted
 * @returns null: they're the same, or too much is different to say what (`COMPARED`)
 */
function changeOf(from: string, to: string, wordsIn = wordsOf): Change | null {
	const diff = textDiff(from, to);
	if (!diff) return null;
	const parts = partsOf(withoutValues(from), withoutValues(to));

	// Lines that both have say nothing, and are most of a long text.
	const lines: Words = new Map();
	for (const [i, part] of parts.entries()) for (const line of part.split('\n')) count(lines, line, i ? 1 : -1);
	if (lettersOf(lines) > COMPARED) return null;
	const words: Words = new Map();
	for (const [line, n] of lines) for (const word of wordsIn(line)) count(words, word, n);
	return { place: diff.at, removed: from.slice(diff.at, diff.at + diff.remove), inserted: diff.insert, words };
}

/** What this device wrote into one file, one after the other, up to `text`. */
interface Writes {
	text: string;
	/** Oldest first. `held`: what the file held before one that wrote what was put back as well, which is no part of it (`mended`). */
	changes: (Change & { at: number; held?: string })[];
	/** What a program saved as `now` was put right: what it became but for what nobody had written into the file yet. */
	mended?: { now: string; to: string | null };
}

/** The older text that what a program saved is a change of. */
export interface Older {
	text: string;
	/** What came since came hardly a moment ago. */
	hardly: boolean;
	/** The words that came since. */
	words: string;
}

type Merged = { text: string } | { conflict: true };

/** Merges what a program saved with the last text, from the one it had read. `lastWins`: of a record that both changed the last text's stays, else the program's. */
export type MergeRecords = (from: string, last: string, lastWins: boolean) => string;

/** What this device wrote into files until a moment ago, by the file's id (see the top of this file). */
export class JustWritten {
	/** The one written into last comes last. */
	private readonly files = new Map<string, Writes>();
	private readonly putBack = new Set<string>();

	constructor(private readonly now: () => number) {}

	/** The text of a file was `before`, and this device made it `after`. */
	wrote(fileId: string, before: string | undefined, after: string): void {
		if (before === undefined) return;
		let file = this.files.get(fileId);
		let held: string | undefined;
		if (file?.mended?.now === before) {
			// What was put back is no news any more; what is written with it is.
			held = before;
			const text = file.mended.to ?? after;
			file = { text, changes: [] };
		} else if (file && before !== file.text) {
			// (Many programs empty a file and then fill it: found empty, it may be one that is just saving what it read before that.)
			if (before) file = undefined;
		}
		file ??= { text: before, changes: [] };

		const change = changeOf(file.text, after);
		if (change) file.changes.push({ ...change, at: this.now(), held });
		else if (file.text !== after) file.changes = [];
		file.text = after;
		this.files.delete(fileId);
		this.files.set(fileId, file);
		this.letGo();
	}

	/** What a file held once this device had written into it last, if that was a moment ago. */
	heldBy(fileId: string): string | undefined {
		return this.files.get(fileId)?.text;
	}

	/**
	 * @description The older text that what another program saved is a change of.
	 * @param now - what it saved: what the file holds
	 * @param last - what the file held last, as far as this device knows
	 * @param hardlyMs - for so long what came since came hardly a moment ago
	 * @returns null: it's a change of `last`
	 */
	older(fileId: string, now: string, last: string, hardlyMs = HARDLY_MS): Older | null {
		const file = this.files.get(fileId);
		if (!file || file.text !== last || now === last) return null;
		const since = this.now() - JUST_MS;
		const changes = file.changes.filter(({ at }) => at >= since);
		if (!changes.length) return null;
		const isHardly = (at: number, ms = hardlyMs) => this.now() - at < ms;
		// (Where a file can't be written in one step, it's empty for a moment as this device writes it, and a program may have read that. A file that is
		// empty is waited for before it's read (`whileEmpty`), so it's a little later by now.)
		if (!now) return isHardly(changes.at(-1)!.at, HARDLY_MS * 2) ? { text: '', hardly: true, words: '' } : null;

		// How many more of each word what was saved has than each of the older texts: than the last one first.
		const more = changeOf(last, now)?.words;
		if (!more) return null;
		const came: Words = new Map();
		// Of those that have the proof, the one that the program changed least. (All in letters: what it changed, what came since, what it has of that,
		// and what it lacks of what was taken out since.)
		let [first, least] = [-1, Infinity];
		let [own, fresh, has, lacks] = [lettersOf(more), 0, 0, 0];
		const add = (word: string, by: 1 | -1) => {
			const [c, m] = [came.get(word) ?? 0, more.get(word) ?? 0];
			const n = by * word.length;
			own += Math.abs(m) * n;
			fresh += Math.max(c, 0) * n;
			has += Math.max(Math.min(c, m), 0) * n;
			lacks += Math.max(Math.min(-c, -m), 0) * n;
		};
		for (let i = changes.length - 1; i >= 0; i--) {
			for (const [word, n] of changes[i].words) {
				add(word, -1);
				count(came, word, n);
				count(more, word, n);
				add(word, 1);
			}
			// (What was only taken out has to be there again. Where others came in its place, both may have changed the same words: that's a conflict.)
			const isProof = fresh ? has * 2 < fresh : came.size && !lacks;
			if (isProof && own <= least) [first, least] = [i, own];
		}
		if (first < 0) return null;

		// (What came before the first of them was known.)
		for (const { words } of changes.slice(0, first)) for (const [word, n] of words) [came, more].forEach((all) => count(all, word, -n));
		let text = last;
		for (const { place, removed, inserted } of changes.slice(first).reverse()) text = text.slice(0, place) + removed + text.slice(place + inserted.length);
		if (text === now) return null;
		const hardly = isHardly(changes[first].at);
		const older = (text: string, came: Words, more: Words): Older | null => {
			// (Of records any number may be changed at once, and each of them says by itself which one it is.)
			const isAnother = [came, more].some((words) => lettersOf(new Map([...words].filter(([word, n]) => n < 0 && !isRecord(word)))) * 2 > lettersIn(text));
			if ((!more.size && !hardly) || isAnother || this.hasPairs(text, last, now)) return null;
			const words = [fileId, ...[...came].map(([word, n]) => `${n} ${word}`).sort()].join('\n');
			return this.putBack.has(words) && file.mended?.now !== now ? null : { text, hardly, words };
		};
		// (No file ever held `text` then: what was put back came with what was written, too.)
		const { held } = changes[first];
		const back = held === undefined || held === now ? null : changeOf(held, text);
		return (back && older(held!, both(came, back.words), both(more, back.words))) ?? older(text, came, more);
	}

	/** Whether what was saved has two words in a row that came since the older text, and that this has nowhere. */
	private hasPairs(older: string, last: string, now: string): boolean {
		const its = changeOf(older, now, pairsOf)?.words;
		const shared = [...(changeOf(older, last, pairsOf)?.words ?? [])].filter(([pair, n]) => n > 0 && (its?.get(pair) ?? 0) > 0);
		if (!shared.length) return false;
		const had = new Set(older.split('\n').flatMap(pairsOf));
		return shared.some(([pair]) => !had.has(pair));
	}

	/**
	 * @description Merges what a program saved: from the older text that it's a change of, and else from the last one.
	 * @param saved - `older` as asked (`older`), and `now` and `last` that it was asked with
	 * @param merge - merges `now` from a text with `other`: what somebody else made of the last one. `keepsBoth`: whether what two wrote at one place stays
	 *   as well, or is a conflict. Left out: from the last one, as if there were none of this
	 * @param other - left out: the last one itself
	 */
	merge(fileId: string, { older, now, last }: { older: Older | null; now: string; last: string }, merge: (from: string, other: string, keepsBoth?: boolean) => Merged, other = last): Merged {
		if (!older) return merge(last, other);
		const from = (text: string): Merged => {
			const merged = merge(older.text, text, false);
			return 'text' in merged || !older.hardly ? merged : merge(older.text, text, true);
		};
		const merged = from(other);
		if ('conflict' in merged && !older.hardly) return merge(last, other);

		const alone = other === last ? merged : from(last);
		const file = this.files.get(fileId);
		if (file) file.mended = { now, to: 'text' in alone ? alone.text : null };
		if (older.words) this.putBack.add(older.words);
		if (this.putBack.size > PUT_BACK) this.putBack.delete(this.putBack.values().next().value!);
		return merged;
	}

	/**
	 * @description What a program saved, as if it had read the last text: for a view whose note is made of records (cells, shapes), and that takes in by itself
	 *   what changes in its file.
	 * @param merge - puts what the program changed in `from` into the last text
	 */
	ofLast(fileId: string, saved: { older: Older | null; now: string; last: string }, merge: MergeRecords): string {
		const { older, now } = saved;
		const merged = this.merge(fileId, saved, (from, last) => ({ text: older ? merge(from, last, older.hardly) : now }));
		return 'text' in merged ? merged.text : now;
	}

	/** Lets go of what was written too long ago to matter, and of what is too much. */
	private letGo(): void {
		const since = this.now() - JUST_MS;
		let letters = [...this.files.values()].reduce((n, { text }) => n + text.length, 0);
		for (const [fileId, { text, changes }] of this.files) {
			if (letters <= LETTERS && changes.some(({ at }) => at >= since)) break;
			letters -= text.length;
			this.files.delete(fileId);
		}
	}
}
