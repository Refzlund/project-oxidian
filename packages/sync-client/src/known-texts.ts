/*
	──────────────────────────────
	   Texts to know again
	──────────────────────────────
	Whether a text is one of many with an edit, or holds a part of one, asked of all of them at once: by which words follow which.

	→ KEY: a text is looked up by the pairs and runs of words it has. One that has nothing of a new text costs that next to nothing,
	  so many of them beside many new ones are done about as fast as they are read. (Compared two and two, 600 by 600 took a minute.)
*/

/** So many of a text's words in a row seldom stand in another by chance. */
const RUN = 8;
/** The words in a row that are a real part of any text, however long it is. */
const STRETCH = 20;
/** The fewest words of a text that says which file it is. */
const TELLING = 4;

/** A text's words, in small letters. A letter of a script written without spaces is a word. */
export const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{N}]+/gu) ?? [];

/** The words of what a text says itself: without properties, unless it holds nothing else. */
const saidIn = (text: string): string[] => {
	const body = wordsOf(text.replace(/^---\r?\n[\s\S]*?\n---[ \t]*(\r?\n|$)/, ''));
	return body.length ? body : wordsOf(text);
};

/** Each word with the one after it, as one number. (A word nobody knows, -1, makes no pair.) */
function pairsOf(words: readonly number[]): Map<number, number> {
	const out = new Map<number, number>();
	for (let i = 1; i < words.length; i++) {
		if (words[i - 1] < 0 || words[i] < 0) continue;
		const pair = words[i - 1] * 2 ** 26 + words[i];
		out.set(pair, (out.get(pair) ?? 0) + 1);
	}
	return out;
}

/** Every run of `n` words, as one number: two hashes of it in one, so that two runs seldom share theirs. */
function runsOf(words: readonly number[], n: number): Set<number> {
	const out = new Set<number>();
	for (let i = 0; i + n <= words.length; i++) {
		let [a, b, whole] = [0, 0, true];
		for (let j = i; j < i + n; j++) {
			whole &&= words[j] >= 0;
			a = Math.imul(a ^ words[j], 0x9e3779b1);
			b = Math.imul(b + words[j] + 1, 0x85ebca6b) ^ (b >>> 13);
		}
		if (whole) out.add((a >>> 0) * 2 ** 20 + (b >>> 12));
	}
	return out;
}

function push(to: Map<number, number[]>, key: number, ...what: number[]): void {
	const there = to.get(key);
	if (there) there.push(...what);
	else to.set(key, what);
}

interface Known {
	key: string;
	/** How many pairs of words it has, its beginning and its end counted as words, and how many in what it says itself. */
	pairs: number;
	said: number;
	/** How many words in a row are looked for: `RUN`, or all of a shorter text; 0: it has too little to tell anything by. */
	run: number;
	/** How many different runs of that length it has. */
	runs: number;
	letters: number;
}

/** See the top of this file. */
export class KnownTexts {
	private readonly ids = new Map<string, number>();
	/** Null: let go of. */
	private readonly known: (Known | null)[] = [];
	private readonly places = new Map<string, number>();
	/** For each pair of words three numbers for each text that has it: which text, how often, and how often in what it says itself. */
	private readonly pairs = new Map<number, number[]>();
	/** For each length of runs, and each run, the texts that have it. */
	private readonly runs = new Map<number, Map<number, number[]>>();

	/** How many are let go of and still take up room: until the others are added to a new one of these. */
	get dropped(): number {
		return this.known.length - this.places.size;
	}

	/** Adds a text, in place of the one with that key. */
	add(key: string, text: string): void {
		this.drop(key);
		const which = this.known.length;
		const id = (word: string) => {
			let n = this.ids.get(word);
			if (n === undefined) this.ids.set(word, (n = this.ids.size));
			return n;
		};
		const all = ['', ...wordsOf(text), ''].map(id);
		const own = saidIn(text);
		const said = own.map(id);
		const letters = own.reduce((n, word) => n + word.length, 0);
		const run = letters >= 4 ? Math.min(RUN, said.length) : 0;

		const inSaid = pairsOf(said);
		for (const [pair, times] of pairsOf(all)) push(this.pairs, pair, which, times, inSaid.get(pair) ?? 0);
		const runs = run ? runsOf(said, run) : new Set<number>();
		if (run && !this.runs.has(run)) this.runs.set(run, new Map());
		for (const each of runs) push(this.runs.get(run)!, each, which);

		this.known.push({ key, pairs: all.length - 1, said: Math.max(0, said.length - 1), run, runs: runs.size, letters });
		this.places.set(key, which);
	}

	drop(key: string): void {
		const which = this.places.get(key);
		if (which === undefined) return;
		this.known[which] = null;
		this.places.delete(key);
	}

	/**
	 * @description What a text has to do with each of these.
	 * @param before - a text it's an edit of, if one is known: then only a part that this one hadn't already counts
	 * @returns by key, how much they have in common, from 0.5 to 1, when at least half of the longer one is: the same text with an edit,
	 *   as Git judges a rename. `part`: not that, or both are very short, but it may hold some of the known one: a good share of its
	 *   words, or a stretch of them in a row that is longer than what two files of a kind have in common anyway (a heading, a few
	 *   imports). Those it has nothing to do with aren't in it.
	 */
	like(text: string, before?: string): Map<string, number | 'part'> {
		const idsOf = (words: readonly string[]) => words.map((word) => this.ids.get(word) ?? -1);
		const [all, said] = [idsOf(['', ...wordsOf(text), '']), idsOf(saidIn(text))];
		const hadSaid = before === undefined ? null : idsOf(saidIn(before));
		const [inAll, inSaid, inFound] = [0, 0, 0].map(() => new Uint32Array(this.known.length));

		const [saidPairs, hadPairs] = [pairsOf(said), hadSaid && pairsOf(hadSaid)];
		for (const [pair, times] of pairsOf(all)) {
			const have = this.pairs.get(pair);
			if (!have) continue;
			const timesSaid = hadPairs?.has(pair) ? 0 : (saidPairs.get(pair) ?? 0);
			for (let i = 0; i < have.length; i += 3) {
				inAll[have[i]] += Math.min(times, have[i + 1]);
				inSaid[have[i]] += Math.min(timesSaid, have[i + 2]);
			}
		}
		for (const [n, runs] of this.runs) {
			const hadRuns = hadSaid && runsOf(hadSaid, n);
			for (const run of runsOf(said, n)) if (!hadRuns?.has(run)) for (const which of runs.get(run) ?? []) inFound[which]++;
		}

		const out = new Map<string, number | 'part'>();
		this.known.forEach((known, i) => {
			if (!known || !(inAll[i] || inFound[i])) return;
			const same = inAll[i] / Math.max(known.pairs, all.length - 1);
			// (Two texts of a word or two are the same by chance.)
			if (!hadSaid && same >= 0.5 && known.letters >= 4) out.set(known.key, Math.min(known.pairs, all.length - 1) > TELLING ? same : 'part');
			else if (known.run && holdsPart(known, inSaid[i], inFound[i], Math.max(0, said.length - 1))) out.set(known.key, 'part');
		});
		return out;
	}
}

/**
 * Whether a text holds a real part of a known one.
 * @param pairs - how many pairs of words of what that one says stand in it
 * @param runs - how many of its runs do
 * @param size - how many pairs the text has itself
 */
function holdsPart(known: Known, pairs: number, runs: number, size: number): boolean {
	if (pairs && (pairs * 2 >= known.said || (pairs * 4 >= known.said && size <= known.said * 4))) return true;
	return runs > 0 && (runs * 8 >= known.runs || runs >= STRETCH - known.run);
}
