import { matchLines, merge3, splitLines } from '@oxidian/content';
import { frontmatterBlock, readFacts } from '@oxidian/metadata';
import { textHash } from './text-hash';

/*
	──────────────────────────────
	   What merging one file of a lane does
	──────────────────────────────
	Decided here from contents alone (`judge`), so every case is one row in a test; lanes.ts finds the contents, asks, and
	carries it out.

	→ KEY: nothing either side wrote is ever overwritten. A side's version is replaced only when it is, exactly, what the
	  other side started from; two changed notes are joined only when `merge3` keeps every line of both; and whatever can't
	  be told is a conflict, which leaves both files as they are.
*/

/** What a file holds: a live note's text, or the content hash of a file kept whole (a `.md` too, when it's one). */
export type Content = { note: true; text: string } | { note: false; hash: string };

/** What the lane took from the base: its hash (`contentKey`), and a note's text when it was short enough to keep. */
export interface Taken {
	hash: string;
	text: string | null;
}

export interface Sides {
	/** The file's path, for reading a joined note's frontmatter. */
	path: string;
	/** The lane's version; null: the lane deletes the file. */
	lane: Content | null;
	/**
	 * The base's version now; null when there is none. `is`: the very file the lane took (`taken`), another one put in its
	 * place since the taken one went (`replaced`), or one the lane never took, or took while its own file lives on
	 * elsewhere (`other`).
	 */
	base: { content: Content; is: 'taken' | 'replaced' | 'other' } | null;
	taken: Taken | null;
	/** Two changed notes may be joined line by line: not in an exact folder. */
	byLine: boolean;
}

/** What to do with one file, and how to do it when it's ready. */
export type Verdict =
	/** Nothing is left to do: the base holds what the lane does, or the lane changed nothing. */
	| { state: 'same' }
	| { state: 'conflict' }
	/** `move`: a file the base doesn't have; `lane`: the lane's version replaces the base's; `delete`: the base's goes. */
	| { state: 'ready'; write: 'move' | 'lane' | 'delete' }
	/** Both changed it, in different places: `text` holds both. */
	| { state: 'ready'; write: 'text'; text: string };

/**
 * Line edits (a changed line is two) either side may have made for the two to be joined; past it, someone chooses.
 * `matchLines` keeps up to 32 KB per edit, so its own limit of 4,000 could take the 128 MB a vault's process has.
 */
const MAX_LINE_EDITS = 1000;

const SAME: Verdict = { state: 'same' };
const CONFLICT: Verdict = { state: 'conflict' };

/** How a content is written down when it's taken: a note's text by its SHA-256, another file by the hash it has. */
export const contentKey = (c: Content): string => (c.note ? textHash(c.text) : c.hash);

/** Whether a file still holds exactly what was taken. */
export const holds = (c: Content, taken: Taken): boolean => (c.note && taken.text !== null ? c.text === taken.text : contentKey(c) === taken.hash);

const equal = (a: Content, b: Content): boolean => (a.note ? b.note && a.text === b.text : !b.note && a.hash === b.hash);

/**
 * @description One opaque value for what was compared and what merging it would do (`LaneFile.version`).
 * → KEY: the outcome is in it, not only the two contents. A file taken again from a changed base, and then edited back to
 *   what it was, has the same two contents as before, but would now replace the lines it was going to keep.
 * @param base - its content, and where it is: merging writes there
 */
export function versionOf(lane: Content | null, base: { path: string; content: Content } | null, verdict: Verdict): string {
	const outcome = verdict.state === 'ready' ? [verdict.write, verdict.write === 'text' ? textHash(verdict.text) : ''] : [];
	return textHash(JSON.stringify([lane && [lane.note, contentKey(lane)], base && [base.path, base.content.note, contentKey(base.content)], verdict.state, ...outcome]));
}

/** What merging a file would do now. */
export function judge({ path, lane, base, taken, byLine }: Sides): Verdict {
	if (!lane) {
		if (!base) return SAME;
		return taken && base.is === 'taken' && holds(base.content, taken) ? { state: 'ready', write: 'delete' } : CONFLICT;
	}
	if (taken && holds(lane, taken)) return SAME;
	// Deleted there, or moved out of the base, while the lane changed it: bringing it back is someone's to say.
	if (!base) return taken ? CONFLICT : { state: 'ready', write: 'move' };
	if (equal(lane, base.content)) return SAME;
	// A live note can't take a whole file's place, nor the other way round.
	if (!taken || base.is === 'other' || lane.note !== base.content.note) return CONFLICT;
	if (holds(base.content, taken)) return { state: 'ready', write: 'lane' };
	if (base.is !== 'taken' || !byLine || !lane.note || !base.content.note || taken.text === null) return CONFLICT;

	const text = joinNotes(path, taken.text, base.content.text, lane.text);
	if (text === null) return CONFLICT;
	return text === base.content.text ? SAME : { state: 'ready', write: 'text', text };
}

/**
 * @description Two changed versions of a note as one text holding both changes, frontmatter included; null when they
 *   changed the same place, changed too much to compare cheaply, or together make a frontmatter that can't be read (the
 *   same property added by both, say): its access would then be unread, and Obsidian would show none of its properties.
 */
function joinNotes(path: string, taken: string, base: string, lane: string): string | null {
	const from = splitLines(taken);
	if (!matchLines(from, splitLines(base), MAX_LINE_EDITS) || !matchLines(from, splitLines(lane), MAX_LINE_EDITS)) return null;
	const merged = merge3(taken, base, lane);
	if ('conflict' in merged) return null;
	const reads = (text: string) => readFacts(path, frontmatterBlock(text)).ok;
	return !reads(merged.text) && reads(base) && reads(lane) ? null : merged.text;
}
