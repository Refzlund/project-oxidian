import { createFactsReader, frontmatterBlock, isPrivate, joinShows, SHOWS_ANY, stamp, START, storedFacts, viewFacts, type ParserState, type StoredFacts } from '@oxidian/metadata';
import { docFrom, fileOfKey, layoutText, segmentKey, singleLayout, textOf, Y, type Layout } from '@oxidian/notes';
import { fromBase64, LIMITS, SyncError, type FileFacts, type NoteHas } from '@oxidian/protocol';
import { factsOf, type NoteFacts, type NoteHost } from './notes';
import type { Sql } from './sql';

const SIZES = { target: LIMITS.segmentTarget, splitAt: LIMITS.segmentSplitAt, hardCap: LIMITS.segmentHardCap };

interface SegFacts {
	key: string;
	start: ParserState;
	end: ParserState;
	facts: StoredFacts;
	/** What read it (`READ_BY`); none: a server from before that was kept. */
	by?: number;
}

/**
 * Kept with a segment's facts (`by`), and raised when a reader finds more in one than the one before (1: `shows`, metadata's shows.ts; 2:
 * `inText`), or goes on from more (its end state). A note with a segment that another read is read whole.
 */
const READ_BY = 2;

/**
 * A note's segments: the layout (which segment documents, in order), and its facts read segment by segment with
 * the parser's exact state carried across each boundary, so `#secret` after a code block opened in the previous
 * segment reads as if the note were read whole. Only the segments an edit touches are loaded; the following ones
 * are read again only while their start state changes.
 */
export class NoteSegments {
	constructor(
		private readonly sql: Sql,
		private readonly notes: NoteHost,
		/** The server's clock, for when a segment was replaced (`retired`). */
		private readonly now: () => number = Date.now,
		/** Who may read a note now, by person id: a replaced segment is shown to them only (`retiredState`). */
		private readonly readersOf: (fileId: string) => string[] = () => []
	) {}

	layout(fileId: string): Layout {
		const row = this.sql.all<{ layout: number; keys: string }>('SELECT layout, keys FROM note_layouts WHERE file_id = ?', fileId)[0];
		return row ? { layout: row.layout, keys: JSON.parse(row.keys) as string[] } : singleLayout(fileId);
	}

	segmented(fileId: string): boolean {
		return this.layout(fileId).keys[0] !== fileId;
	}

	/** A new note: one update (a small note, keyed by its file id) or one per segment, in order. */
	create(fileId: string, updates: Uint8Array[], path: string): NoteFacts {
		if (updates.length === 1) return this.notes.create(fileId, updates[0], path);
		const keys = updates.map((_, i) => segmentKey(fileId, i + 1));
		updates.forEach((u, i) => {
			const text = this.notes.createSegment(keys[i], u);
			if (text.length > LIMITS.segmentHardCap) throw new SyncError('too-large');
		});
		this.sql.run('INSERT INTO note_layouts (file_id, layout, keys, next) VALUES (?, 1, ?, ?)', fileId, JSON.stringify(keys), keys.length + 1);
		return this.readFrom(fileId, path, 0, true);
	}

	/**
	 * The whole note's text, for widgets and subscriptions: a small note's text sent, and any note's fingerprint
	 * (`textHash`) or links read by a lenient filter.
	 */
	text(fileId: string): string {
		return this.layout(fileId)
			.keys.map((k) => this.notes.text(k))
			.join('');
	}

	/**
	 * @description The whole note's text when it is at most `max` characters long, reading segments only until it
	 *   knows: a long note stored in segments costs about `max` characters of loading (plus one segment), not the
	 *   whole note. A note stored as one segment is read whole (a note made by one update, `NoteSegments.create`,
	 *   isn't split however long it is).
	 * @param fileId - a live note
	 * @param max - the longest text wanted, in UTF-16 code units
	 * @returns the text, or null when it is longer than `max`
	 */
	textUpTo(fileId: string, max: number): string | null {
		const texts: string[] = [];
		let length = 0;
		for (const key of this.layout(fileId).keys) {
			const text = this.notes.text(key);
			length += text.length;
			if (length > max) return null;
			texts.push(text);
		}
		return texts.join('');
	}

	/**
	 * @description A note's layout with each segment's whole state (`NoteHost.whole`), when that is `max` bytes at most; else
	 *   null, known after no more segments than it takes, as `textUpTo` has it.
	 * @param fileId - a live note
	 */
	wholeUpTo(fileId: string, max: number): { layout: number; segments: { key: string; update: Uint8Array; sv: Uint8Array }[]; bytes: number } | null {
		const { layout, keys } = this.layout(fileId);
		const segments = [];
		let bytes = 0;
		for (const key of keys) {
			const state = this.notes.whole(key);
			bytes += state.update.length + state.sv.length;
			if (bytes > max) return null;
			segments.push({ key, ...state });
		}
		return { layout, segments, bytes };
	}

	/** The whole note's text as it would be with these updates in it, none of which is kept. One that can't be read is left out. */
	textWith(fileId: string, parts: readonly (readonly [string, Uint8Array])[]): string {
		return this.layout(fileId)
			.keys.map((key) => {
				const own = parts.filter(([of]) => of === key);
				if (!own.length) return this.notes.text(key);
				const doc = docFrom(this.notes.state(key, Y.encodeStateVector(new Y.Doc())).update);
				for (const [, update] of own) {
					try {
						Y.applyUpdate(doc, update);
					} catch {
						// RECOVER: what can't be read says nothing.
					}
				}
				const text = textOf(doc).toString();
				doc.destroy();
				return text;
			})
			.join('');
	}

	/** Whether the segment holds everything `update` says (`NoteHost.has`). Refused, as an edit is, once it isn't in the layout. */
	has(key: string, update: Uint8Array): boolean {
		if (!this.layout(fileOfKey(key)).keys.includes(key)) throw new SyncError('old-epoch');
		return this.notes.has(key, update);
	}

	/** Whether the note has text that a device with this of it hasn't got (`NoteHost.textBeyond`). Of a segment the device doesn't name, all of it. */
	textBeyond(fileId: string, has: NoteHas): boolean {
		return this.layout(fileId).keys.some((key) => (has[key] === undefined ? this.notes.text(key) !== '' : this.notes.textBeyond(key, fromBase64(has[key]))));
	}

	/**
	 * One live edit to one segment. Refused when the segment isn't in the note's current layout (the device then
	 * fetches the new one), or when it would push the segment past `max`. Returns the note's facts when its
	 * text changed (null: unchanged), or null when the update changed nothing at all.
	 */
	/**
	 * `before` and `after`: the segment's text before and after this update. `update`: what it changed, to be passed on.
	 * `whole`: refused when it builds on what the server doesn't have (`NoteHost.apply`). `max`: with more than the hard cap, the
	 * segment may be over that now, and has to be split at once (`splitIfNear`), in the same transaction.
	 */
	apply(key: string, update: Uint8Array, path: string, wasPrivate: boolean, whole: boolean, max: number): { facts: NoteFacts | null; before: string; after: string; update: Uint8Array } | null {
		const fileId = fileOfKey(key);
		const layout = this.layout(fileId);
		const at = layout.keys.indexOf(key);
		if (at < 0) throw new SyncError('old-epoch');
		const check = (text: string) => {
			if (text.length > max) throw new SyncError('too-large');
		};
		if (layout.keys.length === 1 && key === fileId) {
			const r = this.notes.apply(key, update, path, wasPrivate, { whole, check });
			return r && { facts: r.facts, before: r.before, after: r.after, update: r.update };
		}
		const r = this.notes.apply(key, update, path, wasPrivate, { facts: false, whole, check });
		if (!r) return null;
		return { facts: r.textChanged ? this.readFrom(fileId, path, at, wasPrivate) : null, before: r.before, after: r.after, update: r.update };
	}

	/**
	 * A layout change: \`replace\` (adjacent keys of layout \`base\`) becomes new segments made from \`updates\`. Refused
	 * when the layout moved on, when any replaced segment changed since the proposer saw it (its state vector), or
	 * when the new segments don't hold exactly the same text: nobody's keystrokes are cut out.
	 */
	propose(fileId: string, base: number, replace: string[], svs: Uint8Array[], updates: Uint8Array[], path: string, wasPrivate: boolean): { layout: Layout; facts: NoteFacts } {
		const current = this.layout(fileId);
		if (current.layout !== base) throw new SyncError('conflict');
		const at = current.keys.indexOf(replace[0]);
		if (at < 0 || replace.length !== svs.length || replace.some((k, i) => current.keys[at + i] !== k) || !updates.length) throw new SyncError('bad-request');
		let oldText = '';
		replace.forEach((k, i) => {
			if (!sameVector(this.notes.stateVector(k), svs[i])) throw new SyncError('conflict');
			oldText += this.notes.text(k);
		});
		const docs = updates.map((u) => {
			try {
				return docFrom(u);
			} catch {
				throw new SyncError('bad-request');
			}
		});
		const newText = docs.map((d) => textOf(d).toString()).join('');
		docs.forEach((d) => d.destroy());
		if (newText !== oldText) throw new SyncError('bad-request');
		return this.replaceSegments(fileId, current, at, replace.length, updates, path, wasPrivate);
	}

	/**
	 * The server's own split, near the cap: from its own current text, which can't be out of date, so people
	 * typing nonstop in one growing segment never hit the cap. One that is over it (`apply`) becomes as many as a new
	 * note of that text would be made of.
	 */
	splitIfNear(key: string, path: string, wasPrivate: boolean): { layout: Layout; facts: NoteFacts } | null {
		const text = this.notes.text(key);
		if (text.length <= (LIMITS.segmentHardCap * 3) / 4) return null;
		const fileId = fileOfKey(key);
		const current = this.layout(fileId);
		const at = current.keys.indexOf(key);
		if (text.length > LIMITS.segmentHardCap) {
			const pieces = layoutText(text, SIZES, at === 0);
			if (!pieces) throw new SyncError('too-large');
			return this.replaceSegments(fileId, current, at, 1, pieces.map(freshUpdate), path, wasPrivate);
		}
		const cut = splitPoint(text, at === 0);
		if (cut <= 0 || cut >= text.length) return null;
		return this.replaceSegments(fileId, current, at, 1, [freshUpdate(text.slice(0, cut)), freshUpdate(text.slice(cut))], path, wasPrivate);
	}

	/** The whole note's text replaced by new segments (laid out at the usual sizes), a new layout. */
	rewrite(fileId: string, text: string, path: string, wasPrivate: boolean): { layout: Layout; facts: NoteFacts } {
		const pieces = text.length > SIZES.splitAt ? layoutText(text, SIZES) : [text];
		if (!pieces) throw new SyncError('too-large');
		const current = this.layout(fileId);
		return this.replaceSegments(fileId, current, 0, current.keys.length, pieces.map(freshUpdate), path, wasPrivate);
	}

	private replaceSegments(fileId: string, current: Layout, at: number, count: number, updates: Uint8Array[], path: string, wasPrivate: boolean) {
		const row = this.sql.all<{ next: number }>('SELECT next FROM note_layouts WHERE file_id = ?', fileId)[0];
		let next = row?.next ?? 1;
		const fresh = updates.map(() => segmentKey(fileId, next++));
		updates.forEach((u, i) => {
			if (this.notes.createSegment(fresh[i], u).length > LIMITS.segmentHardCap) throw new SyncError('too-large');
		});
		const keys = [...current.keys.slice(0, at), ...fresh, ...current.keys.slice(at + count)];
		const layout = { layout: current.layout + 1, keys };
		this.sql.run(
			`INSERT INTO note_layouts (file_id, layout, keys, next) VALUES (?, ?, ?, ?)
			 ON CONFLICT (file_id) DO UPDATE SET layout = excluded.layout, keys = excluded.keys, next = excluded.next`,
			fileId,
			layout.layout,
			JSON.stringify(keys),
			next
		);
		// The replaced segments leave the layout but keep their stored state, read-only, for devices that still have
		// edits to them the server never got (`retiredState`), with who could read them now.
		const readers = JSON.stringify(this.readersOf(fileId));
		for (const k of current.keys.slice(at, at + count)) {
			this.notes.forget(k);
			this.sql.run('INSERT OR REPLACE INTO retired_segments (seg_key, file_id, retired, readers) VALUES (?, ?, ?, ?)', k, fileId, this.now(), readers);
			this.sql.run('DELETE FROM seg_facts WHERE seg_key = ?', k);
		}
		return { layout, facts: keys.length === 1 && keys[0] === fileId ? factsOf(path, this.notes.text(fileId), wasPrivate) : this.readFrom(fileId, path, at, wasPrivate) };
	}

	/**
	 * @description Reads a note's facts again from its stored text, every segment (none of the facts kept from an
	 *   earlier read trusted), as after the reader changed (facts-reread.ts). Keeps the segments' new facts; the
	 *   text is only read.
	 * @param fileId - a live note
	 * @param path - its path, which its facts name
	 * @returns its facts, and its length in characters (what reading it cost)
	 */
	reread(fileId: string, path: string): { facts: NoteFacts; chars: number } {
		if (!this.segmented(fileId)) {
			const text = this.notes.text(fileId);
			return { facts: factsOf(path, text, false), chars: text.length };
		}
		const read = { chars: 0 };
		return { facts: this.readFrom(fileId, path, 0, false, read), chars: read.chars };
	}

	/**
	 * @description What the server last had of a segment a layout change replaced, as `NoteHost.state` answers for a
	 *   live one: what a device with `stateVector` is missing of it, and its state vector. Read-only: nothing is ever
	 *   applied to a replaced segment. Not kept in memory after.
	 * → KEY: shown only to someone who could read the note when the segment was replaced, as a note's earlier versions
	 *   are only its owner's: someone it was shared with later would otherwise read text removed before they could.
	 * @param key - a segment key no longer in its note's layout
	 * @param stateVector - the asking device's state vector of its copy of that segment (empty: the whole state)
	 * @param person - who asks
	 * @throws SyncError `not-found` when the key was never replaced here, its copy was collected (`collectRetired`), or
	 *   `person` couldn't read the note when it was replaced
	 */
	retiredState(key: string, stateVector: Uint8Array, person: string): { update: Uint8Array; sv: Uint8Array } {
		const row = this.sql.all<{ readers: string }>('SELECT readers FROM retired_segments WHERE seg_key = ?', key)[0];
		if (!row || !(JSON.parse(row.readers) as string[]).includes(person)) throw new SyncError('not-found');
		try {
			return this.notes.state(key, stateVector);
		} finally {
			this.notes.forget(key);
		}
	}

	/**
	 * @description Deletes the stored state of every segment replaced before `before` (an epoch-millisecond time):
	 *   a device whose unsent edits to one are older than that keeps them as a conflict copy instead of merged.
	 */
	collectRetired(before: number): void {
		for (const { seg_key } of this.sql.all<{ seg_key: string }>('SELECT seg_key FROM retired_segments WHERE retired < ?', before)) {
			this.notes.remove(seg_key);
			this.sql.run('DELETE FROM retired_segments WHERE seg_key = ?', seg_key);
		}
	}

	/** Forgets every loaded segment of a note (deleted, or hidden from everyone loaded). */
	forget(fileId: string): void {
		for (const k of this.layout(fileId).keys) this.notes.forget(k);
	}

	/**
	 * Reads segment facts from segment \`from\` on, each starting from the end state of the one before, and stops
	 * once a segment's start state is what it was (the rest can't have changed), unless \`whole\` is given, or another
	 * reader read one of them (`READ_BY`): then every segment is read, and \`whole.chars\` counts the characters read.
	 * Returns the note's facts.
	 */
	private readFrom(fileId: string, path: string, from: number, wasPrivate: boolean, whole?: { chars: number }): NoteFacts {
		const keys = this.layout(fileId).keys;
		const stored = new Map(
			this.sql
				.all<{ seg_key: string; start_state: string; end_state: string; facts: string }>('SELECT * FROM seg_facts WHERE file_id = ?', fileId)
				.map((r) => {
					const { by, ...facts } = JSON.parse(r.facts) as StoredFacts & Pick<SegFacts, 'by'>;
					return [r.seg_key, { key: r.seg_key, start: JSON.parse(r.start_state), end: JSON.parse(r.end_state), facts, by } as SegFacts];
				})
		);
		if (!whole && [...stored.values()].some(({ by }) => by !== READ_BY)) return this.readFrom(fileId, path, 0, wasPrivate, { chars: 0 });
		let start: ParserState = from === 0 ? START : (stored.get(keys[from - 1])?.end ?? START);
		for (let i = from; i < keys.length; i++) {
			const before = stored.get(keys[i]);
			if (!whole && i > from && before && JSON.stringify(before.start) === JSON.stringify(start)) break;
			const reader = createFactsReader(path, start);
			const text = this.notes.text(keys[i]);
			if (whole) whole.chars += text.length;
			reader.push(text);
			const { facts, endState } = reader.end(i === keys.length - 1);
			const seg: SegFacts = { key: keys[i], start, end: endState, facts: storedFacts(facts), by: READ_BY };
			stored.set(keys[i], seg);
			this.sql.run(
				`INSERT INTO seg_facts (seg_key, file_id, start_state, end_state, facts) VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT (seg_key) DO UPDATE SET start_state = excluded.start_state, end_state = excluded.end_state, facts = excluded.facts`,
				keys[i],
				fileId,
				JSON.stringify(start),
				JSON.stringify(endState),
				JSON.stringify({ ...seg.facts, by: seg.by })
			);
			start = endState;
		}
		return combine(keys.map((k) => stored.get(k)), wasPrivate);
	}
}

/**
 * Properties from the segment where the frontmatter closed; tags, links and embeds from all; unknown if any segment
 * is (failing closed). A frontmatter that gives no properties keeps the note's facts beside its error, as one read
 * whole would (`storedFacts`), and stamped as it would be; one Obsidian's reader throws on carries that to every
 * segment after it (the parser state's `noMetadata`), so all of them read as empty but for `inText`. One that couldn't be read is Private when any segment
 * says so, in properties that could be read included. What it shows (`shows`) is from all of them too: of an unknown one, whatever it embeds as well.
 */
function combine(segs: (SegFacts | undefined)[], wasPrivate: boolean): NoteFacts {
	const all: StoredFacts[] = segs.map((s) => s?.facts ?? { error: 'unread', shows: [SHOWS_ANY] });
	const read = all.map(viewFacts);
	const saysPrivate = all.some((f) => ('saysPrivate' in f && f.saysPrivate) || ('properties' in f && isPrivate(f.properties)));
	const embeds = [...new Set(all.flatMap((f) => ('embeds' in f ? f.embeds : [])))];
	/** What they show beside what is listed. */
	const beside = (listed: readonly string[]) => {
		const shows = joinShows([...all.map((f) => f.shows ?? []), embeds], new Set(listed));
		return shows && { shows };
	};
	const unreadable = (error: string, facts?: FileFacts, inText?: Pick<FileFacts, 'tags' | 'links' | 'embeds'>): NoteFacts => ({
		private: wasPrivate,
		facts: JSON.stringify(stamp({ error, ...(saysPrivate && { saysPrivate }), ...(all.some((f) => 'offTop' in f) && { offTop: true }), ...beside(facts?.embeds ?? []), ...(inText && { inText }), ...facts }))
	});
	const bad = all.find((f, i): f is { error: string } => read[i] === null);
	if (bad) return unreadable(bad.error);
	const ok = read as FileFacts[];
	const unread = all.find((f): f is FileFacts & { error: string } => 'error' in f);
	// Usually the first segment; a cut can fall inside the frontmatter (a device's older layout, or a frontmatter
	// longer than a segment), and then only the segment it closes in has read it.
	const closed = segs.findIndex((s) => s && !s.end.start && !s.end.fm && !s.end.probe);
	const uniq = (xs: string[]) => [...new Set(xs)];
	const facts: FileFacts = {
		properties: closed < 0 ? {} : ok[closed].properties,
		tags: uniq(ok.flatMap((f) => f.tags)),
		links: uniq(ok.flatMap((f) => f.links)),
		embeds,
		hasCode: ok.some((f) => f.hasCode)
	};
	const texts = all.flatMap((f) => ('inText' in f && f.inText ? [f.inText] : []));
	const inText = { tags: uniq(texts.flatMap((f) => f.tags)), links: uniq(texts.flatMap((f) => f.links)), embeds: uniq(texts.flatMap((f) => f.embeds)) };
	if (unread) return unreadable(unread.error, facts, texts.length ? inText : undefined);
	return { private: isPrivate(facts.properties), facts: JSON.stringify(stamp({ ...facts, ...beside(embeds) })) };
}

function sameVector(a: Uint8Array, b: Uint8Array): boolean {
	const da = Y.decodeStateVector(a);
	const db = Y.decodeStateVector(b);
	if (da.size !== db.size) return false;
	for (const [k, v] of da) if (db.get(k) !== v) return false;
	return true;
}

function freshUpdate(text: string): Uint8Array {
	const d = new Y.Doc();
	textOf(d).insert(0, text);
	const u = Y.encodeStateAsUpdate(d);
	d.destroy();
	return u;
}

/** Where the server cuts a segment in two: a line start near the middle (after the frontmatter in the first). */
export function splitPoint(text: string, first: boolean): number {
	const mid = Math.floor(text.length / 2);
	// Where the facts reader finds the frontmatter's end (none when it never closes).
	const fm = first ? frontmatterBlock(text).length : 0;
	const after = text.indexOf('\n', Math.max(mid, fm));
	if (after !== -1 && after + 1 < text.length) return after + 1;
	const before = text.lastIndexOf('\n', mid);
	if (before > fm) return before + 1;
	let p = Math.max(mid, fm);
	if (/[\uDC00-\uDFFF]/.test(text[p] ?? '')) p--;
	if (text[p - 1] === '\r' && text[p] === '\n') p--;
	return p;
}
