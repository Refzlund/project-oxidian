import { changeBetween, textFromUpdate } from '@oxidian/notes';
import { joinPdfNotes, pdfOfNote, pdfSizeIn, type Deleted, type JoinedPdfNotes } from '@oxidian/notes/pdf-notes';
import { parseConflictName } from '@oxidian/paths';
import { SyncError, type CommitOp } from '@oxidian/protocol';
import type { Reader } from './access';
import type { Annotations, Files } from './files';
import { factsOf } from './notes';
import { pathKey, type FileRow } from './rows';
import type { Sharing } from './sharing';
import type { Sql } from './sql';
import { textHash } from './text-hash';

/*
	──────────────────────────────
	   PDFs' annotations notes
	──────────────────────────────
	A PDF has one annotations note, which its first mark makes. People who mark a PDF for the first time at once, or offline, each make
	one: the second is put into the first as it arrives (`arrives`), so everybody's marks are in the one note everybody has
	(`joinPdfNotes` says how). The first goes to the others with no hold, once they have its PDF: while they don't know of it, their
	first mark makes a second one, and what was drawn here goes from their screens before the note that has it comes.

	→ KEY: joined only where everybody has both as they would have the two apart: the first just as before (`Sharing.staysWithAll`), the second by
	  who may have it where it goes (`Sharing.mayStandIn`). Else, or where it can't be told, both are kept, as two files of any other kind are.
	→ KEY: nor where a mark of the second would be kept out of sight, as the first has another version of it: which one is newer can't be told.
	→ KEY: the server remembers which marks and comments were deleted from each annotations note: a device that comes back with an older
	  copy, or sends a first save again because the answer got lost, must not bring them back. Nothing but their ids is kept.
	→ KEY: and, of each device, which text the note last got from it (`had`). A device whose answer got lost goes on from that text: what it
	  has by then would be a second note, with other versions of its own marks and without those deleted since.
	→ NOTE: a note from before the server remembered them has no row saying it was made since (`made`). Joining is then left out
	  whenever a deleted mark could come back with it.
	→ NOTE: only what a person's device sends. An access is told that the path is taken, as of any note: it reads that one and writes in it.
*/

type NoteOp = Extract<CommitOp, { op: 'note' }>;

/** How far back in the log a PDF's move is looked for. The log has no index by where a file was, so every line that far is read. */
const LINES_BACK = 10_000;

/** What the vault does for a note that arrives. */
interface Live {
	textOf(fileId: string): string;
	/** Makes the change to the first note. `second`: the other one's text. */
	join(first: FileRow, joined: JoinedPdfNotes, second: string): void;
}

/** `"id":"…"` anywhere in a line. Inside a string of the line its quotes are escaped, so words never match. */
const idField = /"id":"([^"\\]+)"/g;

/** The deleted marks and comments of annotations notes, and joining a second one to the first. */
export class PdfNotes {
	constructor(
		private readonly sql: Sql,
		private readonly files: Files,
		private readonly sharing: Sharing,
		private readonly now: () => number
	) {}

	/** A new note of a person's device, before it's made: `NoteSink.annotations`. */
	arrives(reader: Reader, device: string | null, op: NoteOp, updates: Uint8Array[], isUnsure: () => boolean, live: Live): Annotations | null {
		if (reader.agent) return null;
		const plain = parseConflictName(op.path)?.original ?? op.path;
		if (pdfOfNote(plain) === null) return null;
		// → KEY: a first note is all of a PDF's marks, megabytes of them, and decoding them takes several times that: whole only where they're needed.
		const place = this.placeOf(reader, plain, pdfSizeIn(textIn(updates.slice(0, 1))));
		if (!place) return null;
		const atOnce = !this.sharing.newFileHeld(place.pdf);
		let whole: string | undefined;
		const textOf = () => (whole ??= textIn(updates));
		const sent = () => asMade(reader, op, op.path, textOf(), this.now());
		const there = () => asMade(reader, op, place.path, textOf(), this.now());
		const mayStandIn = (from: FileRow[], into: FileRow) => {
			if (isUnsure() || from.some((row) => this.sharing.agentMade.isCopyOfClosed(row))) return false;
			return this.sharing.mayStandIn(from, into, from.flatMap((row) => this.sharing.leftClosed.wouldWait(row, { person: reader.person, device }, wordOf(op))));
		};

		const first = this.firstOf(reader, place);
		if (first) {
			if (!mayStandIn(op.path === place.path ? [sent()] : [sent(), there()], first)) return { atOnce };
			// (Not when the first is elsewhere: this one goes from where its device has it, so what is new in it has to go in now.)
			const had = op.unanswered && op.path === place.path ? this.had(first.file_id, device) : undefined;
			if (had) return { joins: { first, join: () => undefined, had }, atOnce };
			const text = textOf();
			const joined = joinPdfNotes(live.textOf(first.file_id), text, this.deleted(first.file_id));
			if (!joined || joined.hides || !this.sharing.staysWithAll(first, factsOf(first.path, joined.text, true).facts)) return { atOnce };
			const join = () => {
				if (this.sharing.opensSoon(reader.person, first)) this.sharing.openNow(first);
				live.join(first, joined, text);
				this.sent(first.file_id, device, text);
			};
			return { joins: { first, join }, atOnce };
		}
		// The PDF moved while its first note was on its way: that goes beside it.
		const follows = place.path !== op.path && !parseConflictName(op.path) && !this.files.seenAt(reader, place.path) && mayStandIn([sent()], there());
		return follows ? { path: place.path, atOnce } : { atOnce };
	}

	/**
	 * Where a new annotations note belongs: beside its PDF, also when that moved while the note was on its way.
	 * → GOTCHA: another PDF may have come to the old place, or be on its way there. Only the size it was made for tells which one is meant.
	 * @param plain - where its device has it; of a conflict copy, which devices make that don't know `CommitResult.joined`, where the note itself is
	 * @param size - of the PDF it was made for; null when it doesn't say
	 * @returns null for any other note, and for one whose PDF its person doesn't see
	 */
	private placeOf(reader: Reader, plain: string, size: number | null): { path: string; pdf: FileRow } | null {
		const pdfPath = pdfOfNote(plain);
		if (pdfPath === null) return null;
		const here = this.files.seenAt(reader, pdfPath);
		if (here && (size === null || here.size === size)) return { path: plain, pdf: here };
		if (size === null) return null;

		// (A line for one person alone says how a file shows there now that another stands at its path: nothing moved.)
		const [moved] = this.sql.all<FileRow>(
			`SELECT f.* FROM log l JOIN files f ON f.file_id = l.file_id WHERE l.action = 'rename' AND l.person IS NULL AND l.from_path = ? AND f.deleted = 0
			 AND l.seq > (SELECT MAX(seq) FROM log) - ? ORDER BY l.seq DESC LIMIT 1`,
			pdfPath,
			LINES_BACK
		);
		if (!moved || moved.size !== size || this.files.seenAt(reader, moved.path)?.file_id !== moved.file_id) return here ? { path: plain, pdf: here } : null;
		return { path: moved.path + plain.slice(pdfPath.length), pdf: moved };
	}

	/**
	 * The annotations note a PDF has, when the reader writes in it, or will in a moment (`opensSoon`). One of somebody who doesn't have
	 * this PDF is another PDF's, theirs at the same path.
	 */
	private firstOf(reader: Reader, { path, pdf }: { path: string; pdf: FileRow }): FileRow | undefined {
		const people = this.sharing.readers(pdf);
		return this.sql
			.all<FileRow>("SELECT * FROM files WHERE path_key = ? AND kind = 'note' AND deleted = 0", pathKey(path, 'vault', reader.person))
			.find((row) => people.includes(row.owner) && (this.sharing.opensSoon(reader.person, row) || (this.sharing.level(reader, row) === 'edit' && this.files.shownPath(reader, row).toLowerCase() === path.toLowerCase())));
	}

	/**
	 * An annotations note was made: from now on every deletion in it is known. Any other note is passed over.
	 * @param textOf - its text
	 */
	made(fileId: string, path: string, device: string | null, textOf: () => string): void {
		if (pdfOfNote(path) === null) return;
		// (An empty id stands for "since it was made".)
		this.remember(fileId, ['']);
		this.sent(fileId, device, textOf());
	}

	/** A note holds what a device sent of it. Its answer may not get there: see `had`. */
	private sent(fileId: string, device: string | null, text: string): void {
		if (device) this.sql.run('INSERT OR REPLACE INTO pdf_sent (file_id, device, hash) VALUES (?, ?, ?)', fileId, device, textHash(text));
	}

	/** The text the note got from a device last, if any: the device knows best what it changed since. */
	private had(fileId: string, device: string | null): string | undefined {
		return this.sql.all<{ hash: string }>('SELECT hash FROM pdf_sent WHERE file_id = ? AND device = ?', fileId, device)[0]?.hash;
	}

	/**
	 * A note changed: the ids that went from it are remembered. Any note but an annotations note is passed over.
	 * @param changes - each changed segment's text before and after, all of one edit
	 */
	changed(fileId: string, path: string, changes: readonly { before: string; after: string }[]): void {
		if (pdfOfNote(path) === null) return;
		const gone = new Set<string>();
		const here = new Set<string>();
		for (const { before, after } of changes) {
			const change = changeBetween(before, after);
			if (!change?.remove) continue;
			// (The lines it touched, whole: an id may be cut by it.)
			const from = before.lastIndexOf('\n', change.at - 1) + 1;
			const rest = before.indexOf('\n', change.at + change.remove);
			const kept = rest < 0 ? 0 : before.length - rest;
			for (const [, id] of before.slice(from, before.length - kept).matchAll(idField)) gone.add(id);
			for (const [, id] of after.slice(from, after.length - kept).matchAll(idField)) here.add(id);
		}
		// One that moved to another segment of the note is still there.
		for (const id of here) gone.delete(id);
		if (gone.size) this.remember(fileId, gone);
	}

	/** What is known of what was deleted from a note. */
	deleted(fileId: string): Deleted {
		const ids = new Set(this.sql.all<{ id: string }>('SELECT id FROM pdf_deleted WHERE file_id = ?', fileId).map((row) => row.id));
		return { ids, complete: ids.delete('') };
	}

	private remember(fileId: string, ids: Iterable<string>): void {
		for (const id of ids) this.sql.run('INSERT OR IGNORE INTO pdf_deleted (file_id, id) VALUES (?, ?)', fileId, id);
	}
}

/** A new note's text, as its device sent it. */
function textIn(updates: readonly Uint8Array[]): string {
	try {
		return updates.map(textFromUpdate).join('');
	} catch {
		throw new SyncError('bad-request');
	}
}

/** What its device says of it (left-closed.ts); undefined for an older one, which says nothing. */
const wordOf = ({ mayBe, alike, stays, mayBeMore, was }: NoteOp) => mayBe && { ids: mayBe, alike, stays, more: !!mayBeMore, was };

/** The row a new note would have at a path, for whoever asks who would get it there. Never stored; of the kind `blob` as `LeftClosed.wouldWait` has it. */
const asMade = (reader: Reader, { mtime }: NoteOp, path: string, text: string, now: number): FileRow => {
	const { facts, private: isPrivate } = factsOf(path, text, true);
	return {
		file_id: '',
		path,
		scope: 'vault',
		owner: reader.person,
		kind: 'blob',
		version: 1,
		hash: textHash(text),
		size: text.length,
		mtime,
		deleted: 0,
		private: Number(isPrivate),
		facts,
		path_key: pathKey(path, 'vault', reader.person),
		embedded_ever: 0,
		created: now,
		content_version: null,
		handed_from: null,
		wait_device: null,
		wait_mark: null,
		wait_run: null
	};
};
