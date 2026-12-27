import { ofNewFiles } from '@oxidian/filters';
import { isCompanion } from '@oxidian/paths';
import type { Reader } from './access';
import { withOwner, type Files } from './files';
import { getFile, pathKey, type FileRow } from './rows';
import type { Sharing } from './sharing';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   Marks in hand on a PDF
	──────────────────────────────
	What somebody draws or types on a PDF is kept in the annotations note beside it (`a.pdf.annotations.md`, and its parts). While it's still
	in hand it goes to those who have that note, as it will once it's put down:

	- It goes by the notes its writer has there, all of them: whose note a mark would come into, and which part, isn't known here. Somebody
	  else's that the writer doesn't have says nothing.
	- As the PDF is moved, by all that belong to it: those it left behind, however many moves they are behind it, and those that went ahead of
	  it. A note belongs to the PDF it was beside, which the log's order says: another PDF that comes to that name, or had it before, has
	  notes of its own. With none beside it, by what a first one would be there as well.
	- With none yet, by what the first one would be, the writer's own: also whether it would wait for "Share now" (left-closed.ts). A rule
	  that goes by more than its folder can't be asked before the note is there, so it counts as closing it. The same for a part that was
	  there and went.
	- The first one then waits like any new file. What was shown before it was there goes on, unless the note itself says otherwise by now.

	→ KEY: asked anew for each message, by indexes alone and by the rules and marks that `Sharing` keeps at hand, so a change counts at once.
	  Only for one with something in hand: a pointer's way needs none of it. (More is read only while there is no note yet, and a closed one
	  of its name went lately: `LeftClosed.lastAt`.)
*/

/** A note beside a PDF, as far as it says who has it. */
type Beside = Pick<FileRow, 'file_id' | 'scope' | 'owner' | 'path' | 'created' | 'wait_device' | 'hold_ms'>;

/** What the answer is read from. */
interface From {
	sql: Sql;
	sharing: Sharing;
	files: Files;
	moved: MovedNotes;
}

/** So long a note may be ahead of its PDF, or on its way by a place where the PDF never was. (At one where it was it is found however long ago.) */
const AWAY_MS = 24 * 60 * 60_000;

/** A place where a file is or was: from one line of the log until another, and when it came and left. */
interface Stay {
	path: string;
	from: number;
	until: number;
	came: number;
	left: number;
}

/** Whether a file is a PDF, whose marks are kept in a note beside it. */
export const isPdf = ({ path }: Pick<FileRow, 'path'>): boolean => /\.pdf$/i.test(path);

/** A PDF's path as a key, and the PDF that an annotations note is beside, by its path. (It may have `.annotations` in a name of its own.) */
const keyOf = (pdf: string): string => pathKey(pdf, 'vault', '');
const pdfOf = (note: string): string => note.replace(/\.annotations(?: \d+-\d+)?\.md$/i, '');

/**
 * @description Who else gets what somebody has in hand on a PDF.
 * @param writer - who has it in hand
 * @param device - the one they have it in hand on, where a first note would be made
 * @returns says so of one who sees the PDF
 */
export function seesMarksInHand({ sql, sharing, files, moved }: From, writer: Reader, device: string, pdf: FileRow): (who: Reader) => boolean {
	const shown = files.shownPath(writer, pdf);
	const has = (note: Beside) => sharing.level(writer, note) !== 'hidden';
	const here = [...new Set([shown, pdf.path])].flatMap((path) => notesBeside(sql, path, pdf)).filter(has);
	const isBeside = here.length > 0;
	const notes = [...here, ...notesElsewhere(sql, moved, pdf, here).filter(has)];

	const first = `${shown}.annotations.md`;
	const firsts = new Map<string, (person: string) => boolean>();
	const getsNew = (path: string, person: string) => {
		if (!firsts.has(path)) firsts.set(path, newNote(sharing, writer, device, path));
		return firsts.get(path)!(person);
	};
	const getsFirst = (person: string) => getsNew(first, person);
	const key = `${keyOf(shown)}.annotations`;
	const went = sharing.leftClosed.placesLeft(writer.person, key, `${key}/`).filter((path) => isBesidePdf(path, shown) && !here.some((note) => pathKey(note.path, 'vault', '') === pathKey(path, 'vault', '')));
	const news = isBeside ? went : [first, ...went];
	const isComing = (note: Beside, person: string) => note.owner === writer.person && sharing.newFileHeld(note) && !note.wait_device && sharing.gives(person, note.file_id).soon !== 'hidden' && getsFirst(person);

	return (who) => {
		if (who.person === writer.person && !who.agent) return true;
		if (news.some((path) => who.agent || !getsNew(path, who.person))) return false;
		return notes.every((note) => sharing.level(who, note) !== 'hidden' || (!who.agent && isComing(note, who.person)));
	};
}

/** Whether a path is that of an annotations note of a PDF at another path. */
const isBesidePdf = (note: string, pdf: string): boolean => isCompanion(note) && keyOf(pdfOf(note)) === keyOf(pdf);

/** The live notes of a PDF at a path, its parts too. */
function notesBeside(sql: Sql, path: string, { scope, owner }: FileRow): Beside[] {
	// (After that name comes `.md`, or a space and a part's pages: both before a slash.)
	const key = `${pathKey(path, scope, owner)}.annotations`;
	return sql.all<Beside>('SELECT file_id, scope, owner, path, created, wait_device, hold_ms FROM files WHERE path_key >= ? AND path_key < ? AND deleted = 0', key, `${key}/`).filter((note) => isBesidePdf(note.path, path));
}

/** A name that a PDF was shown by at a place, and its stays there, the latest first. */
interface Name {
	path: string;
	stays: Stay[];
	/** Not its own: with its owner's added, for whom another file has that name already. */
	isOwners: boolean;
}

/**
 * The notes of a PDF that aren't beside it now, and were at one time by the log's order. Where they were together last says which went first: one
 * that the PDF left behind is its own for good, whichever of its moves it has followed by then; one that went ahead, for a while. They are looked
 * for wherever the PDF was, and elsewhere among those that moved lately.
 */
function notesElsewhere(sql: Sql, moved: MovedNotes, pdf: FileRow, here: readonly Beside[]): Beside[] {
	const names = namesOf(sql, pdf);
	const found = new Map<string, Beside>();
	for (const { path } of names.values()) for (const note of notesBeside(sql, path, pdf)) found.set(note.file_id, note);
	for (const note of moved.from(names.keys())) found.set(note.file_id, note);
	for (const { file_id } of here) found.delete(file_id);

	return [...found.values()].filter((note) => {
		for (const was of staysOf(sql, note)) {
			const name = names.get(keyOf(pdfOf(was.path)));
			const stay = name?.stays.find((stay) => wereTogether(was, stay));
			// (Another PDF that has such a name now has notes of its own.)
			if (!stay || (name!.isOwners && hasOther(sql, name!.path, pdf))) continue;
			const isRecent = was.left >= moved.since;
			// (Made there since it left, by a device that hadn't heard of that: unless it is beside another PDF now, which it is of then.)
			if (was.from === 0 && was.came > stay.left && !(isRecent && !hasOther(sql, pdfOf(note.path), pdf))) continue;
			return isRecent || was.until > stay.until;
		}
		return false;
	});
}

/** The names that a PDF was shown by, as keys. */
function namesOf(sql: Sql, pdf: FileRow): Map<string, Name> {
	const owner = sql.all<{ name: string }>('SELECT name FROM people WHERE person_id = ?', pdf.owner)[0]?.name;
	const names = new Map<string, Name>();
	const add = (path: string, stay: Stay, isOwners: boolean) => {
		const name = names.get(keyOf(path)) ?? { path, stays: [], isOwners };
		name.stays.push(stay);
		name.isOwners &&= isOwners;
		names.set(keyOf(path), name);
	};
	for (const stay of staysOf(sql, pdf)) {
		add(stay.path, stay, false);
		if (owner) add(withOwner(stay.path, owner), stay, true);
	}
	return names;
}

/** Whether a note and a PDF were at one place together: neither had gone when the other came. (Of when each was made, only the time is known.) */
const wereTogether = (note: Stay, pdf: Stay): boolean => note.until > pdf.from && note.from < pdf.until && note.left >= pdf.came;

/** Where a file is, and where it was, the latest first. */
function staysOf(sql: Sql, { file_id, path, created }: Pick<FileRow, 'file_id' | 'path' | 'created'>): Stay[] {
	const moves = sql.all<{ seq: number; at: number; from_path: string }>("SELECT seq, at, from_path FROM log WHERE file_id = ? AND action = 'rename' AND person IS NULL AND from_path IS NOT NULL ORDER BY seq", file_id);
	return [...moves, { seq: Infinity, at: Infinity, from_path: path }].map(({ seq, at, from_path }, i) => ({ path: from_path, from: moves[i - 1]?.seq ?? 0, until: seq, came: moves[i - 1]?.at ?? created, left: at })).reverse();
}

/** Whether another file is at a path now. */
const hasOther = (sql: Sql, path: string, { scope, owner, file_id }: FileRow): boolean =>
	sql.all('SELECT 1 FROM files WHERE path_key = ? AND deleted = 0 AND file_id != ? LIMIT 1', pathKey(path, scope, owner), file_id).length > 0;

/** A note that was given another name or place: which one, and when. */
interface Move {
	fileId: string;
	at: number;
}

/**
 * The annotations notes that were given another name or place lately, by the PDF they were beside. Read from the log: once what it has of
 * that time, and then only its new lines.
 */
export class MovedNotes {
	readonly #byPdf = new Map<string, Move[]>();
	/** The log's last line that was read (null: none yet), and when the ones that are too old were last let go of. */
	#seq: number | null = null;
	#sweptAt = 0;

	constructor(
		private readonly sql: Sql,
		private readonly now: () => number
	) {}

	/** Since when they are kept. */
	get since(): number {
		return this.now() - AWAY_MS;
	}

	/** Those that went from beside a PDF of any of these names (`keyOf`), wherever they are now. */
	from(names: Iterable<string>): FileRow[] {
		this.#read();
		const moves = [...names].flatMap((name) => this.#byPdf.get(name) ?? []).filter(({ at }) => at >= this.since);
		return [...new Set(moves.map(({ fileId }) => fileId))].flatMap((id) => getFile(this.sql, id) ?? []).filter((note) => !note.deleted);
	}

	#read(): void {
		this.#sweep();
		const head = this.sql.all<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM log')[0]?.seq ?? 0;
		this.#seq ??= this.sql.all<{ seq: number }>('SELECT seq FROM log WHERE at < ? ORDER BY seq DESC LIMIT 1', this.since)[0]?.seq ?? 0;
		if (head <= this.#seq) return;
		// (A line of one person's alone, with a name after a clash, is no move.)
		const lines = this.sql.all<{ file_id: string; from_path: string; at: number }>(
			"SELECT file_id, from_path, at FROM log WHERE seq > ? AND action = 'rename' AND person IS NULL AND from_path LIKE '%.annotations%'",
			this.#seq
		);
		this.#seq = head;
		for (const { file_id: fileId, from_path: path, at } of lines) {
			if (!isCompanion(path)) continue;
			const key = keyOf(pdfOf(path));
			this.#byPdf.set(key, [...(this.#byPdf.get(key) ?? []), { fileId, at }]);
		}
	}

	/** Now and then: what is too old goes. After a longer rest than that it's read anew, not line by line from where it was. */
	#sweep(): void {
		const now = this.now();
		if (now - this.#sweptAt < AWAY_MS / 24) return;
		if (now - this.#sweptAt > AWAY_MS) {
			this.#seq = null;
			this.#byPdf.clear();
		}
		this.#sweptAt = now;
		for (const [key, moves] of this.#byPdf) {
			const left = moves.filter(({ at }) => at >= this.since);
			if (left.length) this.#byPdf.set(key, left);
			else this.#byPdf.delete(key);
		}
	}
}

/** Whether a new annotations note that somebody made at a path would open to a person, whatever is in it. An AI access's waits for its person. */
function newNote(sharing: Sharing, { person: owner, agent }: Reader, device: string, path: string): (person: string) => boolean {
	if (agent) return () => false;
	const opens = sharing.leftClosed.opensNew(path, { person: owner, device });
	const place = { in: path.slice(0, Math.max(0, path.lastIndexOf('/'))) };
	const closing = sharing.rules(owner).filter((rule) => !rule.from && rule.level === 'hidden' && ofNewFiles(rule.ast, place, 'any').yes);
	return (person) => opens.includes(person) && !closing.some((rule) => rule.who === 'everyone' || rule.who.includes(person));
}
