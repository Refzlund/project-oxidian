import { backedUp, foldPath, isBackupOf, isCompanion, stemOf } from '@oxidian/paths';
import { EMPTY_FACTS, LIMITS, type CommitOp, type Level, type MarkedFolder, type PathSetting } from '@oxidian/protocol';
import { AGENT_EDITOR } from './access';
import { WAITS } from './agent-made';
import { getFile, pathKey, type FileRow } from './rows';
import type { Sharing } from './sharing';
import type { Sql } from './sql';
import { textHash } from './text-hash';

/*
	──────────────────────────────
	   Closed under another name too
	──────────────────────────────
	A file that somebody is kept from stays closed to them when it comes again under another name or in another folder, until its person
	shares it. The server is told of a move only when a device knows of one. Otherwise it hears of a file that went and of a new one, and
	`judge` tells, for each new file of a person's device, whether it may be one that went, and who was kept from that:

	- First of all by its device's certain word (`CommitOp.was`): it was deleted elsewhere while something was written in it there, and comes
	  back with that. This holds whoever deleted it, and however long ago (`back`).
	- By its content: the files that went (`left_closed`), and those its device says are missing there (`CommitOp.mayBe`). Where there are
	  any, only these count. Somebody was kept from it if they were kept from all of them, and can read that content in no other file.
	- Else by its name, for an hour and on the same device, or by its device's word: somebody waits if they were kept from one of them.
	- At its very place, for as long as deleted files are kept, if the one that went from there has a Private mark of its own (`markedThere`): its
	  person marked just this file, and has it among the deleted ones still. Not once a file that was open went from there after it. Nor a new
	  note that the app made empty: every one is "Untitled" at first, and nothing of the old one is in it.
	- Else it goes along with its folder (`alongside`), if that seems to be a closed one's new name by the files that wait there.
	- By its name or its folder, though, only if the last file that went from its very place was closed too (`lastAt`): a build writes its
	  files anew, open ones as well. Not so where its device says that it has the text of a closed one, changed (`CommitOp.alike`). And not
	  for whom nothing but a file's own words closed it: the new one says for itself what it is.
	- What a file held went, too, when something else was put in its place (`replaced`): a program may copy a file first, and then write
	  another one where it was. That counts for an hour, and says nothing at all once the file itself was shared: neither that its former text
	  is closed, nor that it's open. Its name and its folder are its own still, so they say nothing of others (`Was.still`).

	- Whatever it holds, by its name beside a closed file (`beside`): programs leave backups there (`a.md.bak`), swap files and locks, with the
	  words of that one in them now or with the next save. "Share now" shares what is in it then: with something else in it, it's a new file in
	  its place, which waits (`showsAnother`). So does one that others had already, and a new one that is given such a name (`named`).

	It waits then for its owner's "Share now", for those people alone, and is listed to its owner. Whoever isn't among them gets it as ever.

	→ KEY: a file waits only for a closed one that is gone or missing, or that holds something else now, and which that is, is known (`Judged.was`). That something in the vault
	  is closed, or that much went, is no reason: most of what programs make anew was open.
	→ KEY: only a file that nobody has yet can wait. What somebody has is never taken from them by a guess.
	→ KEY: a name never marks a folder. One is marked Private when the old one was closed as a whole and is empty, most of what went from
	  it is in the new one, by content and at the same place inside, and nobody else has anything there (`markFolder`).
	→ KEY: what was cut short (a list, a search) of closed files says "not sure", which waits.
	→ KEY: `left_closed` has names of closed files. Nothing outside of this file reads it, and nothing in it goes to anybody but its person.
	→ NOTE: a device may tell of the new file first. So what nobody has yet is judged again when a closed file goes (`settle`).
	→ NOTE: thousands go and come at once, often with one name, or one content. So nothing here goes through all of them for each of them.
	→ KEY: nothing is written for a person who has nothing closed (`closes`), nor for a new file that is none of those, by a device that says
	  so. Each row counts (schema.ts), and most vaults need none of them.
*/

/** A content shorter than this is no sign of one file, in bytes. (By its device's word, that decides.) */
const SAYS_FROM = 32;
/** So long a name counts after its file went, or after the last one of that device's came again; `NAME_MOST_MS` at most. */
const NAME_MS = 60 * 60_000;
const NAME_MOST_MS = 24 * NAME_MS;
/** So many files with a content are looked at, for whether somebody has it. */
const ALIKE = 20;
/** So many files that went are looked at for a new one, of its name and content, of its content, and of its name. Where there are more, that is said. */
const MOST = 100;
/** A content that was in more folders than this says nothing of a folder's name. */
const FOLDERS_MOST = 5;
/** So many folders in others are marked by one commit. Where there are more, the one around them is likely on its way, and their files wait one by one. */
const INNER_MOST = 20;

/** So many lines of a table are forgotten in a day at most, and so many rows each of them is at most, with its indexes. */
const FORGOTTEN_MOST = 100_000;
const LINE_ROWS = 4;

/** Whoever is invited next, in a list of people. */
export const NEXT = '';

/** Who makes a change, and on which device (null: the server itself). */
interface By {
	person: string;
	device: string | null;
}

/** What a device says of a new file (`CommitOp.mayBe`, `alike`, `stays`, `was`); undefined: an older one, which says nothing. */
type Word = { ids: readonly string[]; alike?: readonly string[]; stays?: readonly string[]; more: boolean; was?: string } | undefined;
/** What a file held. */
type Held = { hash: string; size: number };
/** Files from elsewhere that are in a folder that has another name now (`CommitOp.joined`). */
type Joined = Extract<CommitOp, { op: 'folder' }>['joined'];

/** A file that a new one may be. */
interface Was {
	fileId: string;
	path: string;
	hash: string;
	kept: readonly string[];
	/** Those of them who are by nothing but what it says itself. */
	byWords: readonly string[];
	at: number;
	/** Of one that is there, with something else in it than this: whom it's kept from by now. A copy of what it held shows no new name of its folder. */
	still?: readonly string[];
}

interface LeftRow {
	file_id: string;
	path: string;
	hash: string;
	kept: string;
	words: string;
	at: number;
}

const asWas = (row: LeftRow): Was => ({ fileId: row.file_id, path: row.path, hash: row.hash, kept: JSON.parse(row.kept), byWords: JSON.parse(row.words), at: row.at });

/** One that went, for a new file with other words. */
const unsaid = (was: Was): Was => ({ ...was, kept: was.kept.filter((person) => !was.byWords.includes(person)) });
/** The same for just this one: only a note says for itself who may see it. */
const forIt = (row: FileRow, was: Was): Was => (row.facts ? unsaid(was) : was);

/** Whether a file is a backup of another one by its name and its place. */
const isBeside = (row: FileRow, was: Was): boolean => foldPath(folderOf(row.path)) === foldPath(folderOf(was.path)) && isBackupOf(nameOf(row.path), nameOf(was.path));

interface Judged {
	/** The people a file isn't to open to by itself, of those it would open to where it is. */
	waits: readonly string[];
	/** The closed file it may be, when somebody waits. */
	was?: string;
	/** What it holds; left out for one that opens to nobody. */
	hash?: string;
	/** It's a backup of that one by its name (`closedBeside`). */
	beside?: true;
	/** When its content says which one it is, of those that went: the folder that seems to be a closed one's new name by it. */
	is?: { folder: string | null };
}

/** A note, with what it holds, and whom it's kept from once that was asked. */
interface Known {
	note: FileRow;
	hash: string;
	kept?: readonly string[];
}

/** A folder that may have another name now. */
interface Renamed {
	from: string;
	to: string;
}

export class LeftClosed {
	/** What this commit brought: the closed files that went, each content and name once; folders that files wait in by their content; folders to look at. */
	private readonly left = new Map<string, { hash: string; name: string }>();
	private readonly come = new Set<string>();
	/** New files that came before the one beside them that they are a backup of. */
	private readonly backups = new Set<string>();
	/** One of the new files is one that went. */
	private hasCome = false;
	/** The files whose content this commit replaced, by what they held: of a new one that holds just that, the device's word is that it's from there. */
	private readonly emptied = new Map<string, string[]>();
	private readonly renamed = new Map<string, Renamed[]>();
	/** By folder, for whom files wait there by their content, and for which closed one (`waitingIn`), as long as this commit goes on. */
	private readonly along = new Map<string, Map<string, string | null>>();
	/** Some notes (`ALIKE`) for each kind of facts: to read them for each new file of a large folder is what takes time. */
	private readonly notes = new Map<string | null, Known[]>();
	/** Which notes have the same facts, and which file went last from a place: each read once for a commit, as that is a look at all of them. */
	private byFacts: Map<string | null, string[]> | null = null;
	private places: Map<string, LeftRow> | null = null;
	/** When a file that was open went last from each place (`markedThere`). */
	private openPlaces: Map<string, number> | null = null;
	/** Whether the person whose commit this is has anything closed (`closes`). */
	private knownToClose: boolean | null = null;
	/** The people who have something new in their list since `takeNews`. */
	private readonly news = new Set<string>();
	/** While `mark` sets one: it's none of its person's own. */
	private marking = false;

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing,
		private readonly now: () => number,
		/** A live note's text. */
		private readonly textOf: (fileId: string) => string
	) {}

	// ── What goes ──

	/**
	 * A file is about to be deleted by a person's device: where it was, what it held and whom it was kept from is written down. (Of an open one
	 * too, where its person has closed ones: many files may hold the same, and one that others had says that this content is open.)
	 */
	leaves(row: FileRow, by: By): void {
		if (row.scope !== 'vault') return;
		const kept = this.keptFrom(row);
		if (!kept.length && !this.closes(by.person)) return;
		const { hash, size } = this.contentOf(row);
		if (!size) return;
		const name = nameKey(row.path);
		const left = this.writeDown(row, by, kept, { hash, size }, name, row.path_key);
		this.places?.set(row.path_key, left);
		if (!kept.length) return void this.openPlaces?.set(row.path_key, left.at);
		// Those told of before it, that wait already: with this one gone, their folder may be the old one as a whole.
		const told = this.sql.all<{ path: string }>(
			'SELECT f.path FROM came_from c JOIN files f ON f.file_id = c.file_id WHERE c.person = ? AND c.hash = ? AND c.name_key = ? AND c.file_id != ? AND f.deleted = 0 LIMIT ?',
			by.person,
			hash,
			name,
			row.file_id,
			MOST
		);
		for (const is of likest(row.path, told)) this.lookAt(by.person, row.path, is);
	}

	/**
	 * Something else was put in a file's place by a person's device: what it held until then is written down like that of one that went, if
	 * somebody was kept from it. (Without its name and its place: it's there still.)
	 * @param held - by the device's word. Of a file kept whole it has to be so; which texts a note has had isn't known without reading them all
	 */
	replaced(row: FileRow, by: By, held: Held): void {
		if (row.kind === 'blob' && row.hash !== held.hash && !this.sql.all('SELECT 1 FROM blob_versions WHERE file_id = ? AND hash = ? LIMIT 1', row.file_id, held.hash).length) return;
		const kept = row.scope === 'vault' && held.size ? this.keptFrom(row) : [];
		if (!kept.length) return;
		this.writeDown(row, by, kept, held, '', '');
		this.emptied.set(held.hash, [...(this.emptied.get(held.hash) ?? []), row.file_id]);
	}

	private writeDown(row: FileRow, by: By, kept: readonly string[], { hash, size }: Held, name: string, place: string): LeftRow {
		const left: LeftRow = { file_id: row.file_id, path: row.path, hash, kept: JSON.stringify(kept), words: JSON.stringify(this.byWords(row, kept)), at: this.now() };
		this.sql.run(
			'INSERT OR REPLACE INTO left_closed (file_id, person, device, path, path_key, name_key, hash, size, kept, words, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
			row.file_id,
			by.person,
			by.device,
			row.path,
			place,
			name,
			hash,
			size,
			left.kept,
			left.words,
			left.at
		);
		if (kept.length) this.left.set(`${hash} ${name}`, { hash, name });
		return left;
	}

	/** The people a file is kept from, and `NEXT` when whoever is invited next wouldn't get it. */
	private keptFrom(row: FileRow): string[] {
		const { sharing } = this;
		const others = sharing.others(row.owner);
		const shut = new Set([...sharing.shutOut(row), ...others.filter((person) => !sharing.opensTo(row, person))]);
		const next = !sharing.opensTo(row) || !!sharing.keptClosed.of(row.file_id)?.level;
		return [...(next ? [NEXT] : []), ...shut];
	}

	/** Of the people a file is kept from, those who are by nothing but what it says itself: written anew without that, it would open to them where it is. */
	private byWords(row: FileRow, kept: readonly string[]): string[] {
		if (row.kind !== 'note' || !kept.length || this.waitFor(row.file_id) || this.sharing.keptClosed.of(row.file_id)?.level) return [];
		const silent = { ...row, facts: JSON.stringify(EMPTY_FACTS) };
		const opensTo = (file: FileRow, person: string) => this.sharing.opensTo(file, person === NEXT ? undefined : person);
		return kept.filter((person) => !opensTo(row, person) && opensTo(silent, person));
	}

	/** What a live file holds. */
	contentOf(row: Pick<FileRow, 'file_id' | 'kind' | 'hash' | 'size'>): Held {
		if (row.kind !== 'note') return row;
		const text = this.textOf(row.file_id);
		return { hash: textHash(text), size: text.length };
	}

	// ── What comes ──

	/**
	 * @description A person's device is making this file right now, and nobody has it yet: whoever may not get it before its owner shares
	 *   it waits (`waits`).
	 * @param isEmpty - there is nothing in it, so far
	 * @param isNew - its app made it empty, for somebody to write in
	 */
	arrives(row: FileRow, by: By, isEmpty: boolean, word: Word, isNew = false): void {
		if (row.scope !== 'vault') return;
		for (const file of this.backupsOf(row)) if (file.owner === row.owner && this.isUnseen(file)) this.backups.add(file.file_id);
		const judged = this.back(row, word?.was) ?? this.judge(row, by, word, isEmpty, isNew);
		// (A device that doesn't say what is missing there may have told of the new files first, thousands of them.)
		this.write(row, judged, by, word === undefined);
	}

	/**
	 * @description Who would have to wait for a file that isn't made, as it's to go into another one (pdf-note-joins.ts).
	 * @param row - as if it were made, of the kind `blob` with its text's hash and size: there is no note to read them from
	 */
	wouldWait(row: FileRow, by: By, word: Word): readonly string[] {
		return (this.back(row, word?.was) ?? this.judge(row, by, word)).waits;
	}

	/**
	 * @description A file that is one that was deleted, by its device's word: whoever was kept from that waits for this one.
	 * → KEY: also whom only its own words closed it to (`unsaid`). They may have been put in elsewhere, after this device last had it. (Where
	 *   it has them still, it's closed by them, and nobody waits.)
	 * → NOTE: whom that was is written down when a person's device deletes it, for as long as deleted files are kept (`leaves`). Deleted by
	 *   an AI access, or longer ago, the marks and rules it has still say so.
	 * @returns null when nobody has to wait by that
	 */
	private back(row: FileRow, fileId: string | undefined): Judged | null {
		const gone = fileId === undefined ? null : getFile(this.sql, fileId);
		if (!gone?.deleted || gone.scope !== 'vault') return null;
		// (Whoever deleted it: by its key, which begins with that person.)
		const [left] = this.sql.all<LeftRow>(
			'SELECT l.file_id, l.path, l.hash, l.kept, l.words, l.at FROM people p CROSS JOIN left_closed l ON l.person = p.person_id AND l.hash = ? AND l.name_key = ? AND l.file_id = ? LIMIT 1',
			this.contentOf(gone).hash,
			nameKey(gone.path),
			gone.file_id
		);
		const isClosed = (person: string) => !this.sharing.opensTo(gone, person === NEXT ? undefined : person);
		const kept = left ? [] : [NEXT, ...this.sharing.others(gone.owner)].filter(isClosed);
		const was: Was = left ? asWas(left) : { fileId: gone.file_id, path: gone.path, hash: '', kept, byWords: [], at: this.now() };
		const waits = this.opensTo(row).filter((person) => this.isKept(was, person));
		return waits.length ? { waits, was: was.fileId, hash: this.contentOf(row).hash } : null;
	}

	/**
	 * @description To whom a new note would open that a person's device made at a path now, with nothing said in it that closes it: they'd
	 *   not wait for it either. Asked between commits, of a note that isn't there, and nothing is written down.
	 * → NOTE: by where it is and what it's called.
	 */
	opensNew(path: string, by: By): string[] {
		// (As one of a content that no file had. A note's own is read by its id, and this one has none.)
		const row = { file_id: '', path, path_key: pathKey(path, 'vault', by.person), scope: 'vault', owner: by.person, kind: 'blob', hash: '', size: 0, facts: JSON.stringify(EMPTY_FACTS), handed_from: null } as FileRow;
		this.forgetCommit();
		const { waits } = this.judge(row, by);
		// (What was read for it would be old by the next time.)
		this.forgetCommit();
		return this.opensTo(row).filter((person) => !waits.includes(person));
	}

	/** The places in a stretch of paths that closed files of a person went from (`path_key`, up to `to`). */
	placesLeft(person: string, from: string, to: string): string[] {
		return this.sql.all<{ path: string }>("SELECT DISTINCT path FROM left_closed WHERE person = ? AND path_key >= ? AND path_key < ? AND kept != '[]' LIMIT ?", person, from, to, MOST).map(({ path }) => path);
	}

	/**
	 * @description Whether a file that nobody has yet may be one that was closed, and to whom.
	 */
	private judge(row: FileRow, by: By, word?: Word, isEmpty = false, isNew = false): Judged {
		const opens = this.opensTo(row);
		const nobody: Judged = { waits: [], ...(isEmpty ? { hash: '' } : {}) };
		if (!opens.length) return nobody;
		let judged = isEmpty ? nobody : this.judgeByContent(row, by, opens, word);
		if (!judged.waits.length && !judged.is) {
			const there = isNew ? undefined : this.markedThere(row);
			const waits = there ? opens.filter((person) => this.isKept(there, person)) : [];
			if (waits.length) judged = { ...judged, waits, was: there!.fileId };
		}
		const closed = this.closedBeside(row, row.owner, true);
		const waits = opens.filter((person) => closed.some((was) => this.isKept(was, person)));
		if (!waits.length) return judged;
		return { ...judged, waits: [...new Set([...judged.waits, ...waits])], was: closed[0].fileId, beside: true };
	}

	private judgeByContent(row: FileRow, by: By, opens: readonly string[], word?: Word): Judged {
		const { hash, size } = this.contentOf(row);
		// (What one is a backup of by its name is asked by that alone, unless it's a copy: `closedBeside`.)
		const said = (word ? this.said(word, by.person, hash) : []).filter((was) => was.hash === hash || !isBeside(row, was));
		const same = this.unlessShared(row, [...said.filter((was) => was.hash === hash), ...this.leftByContent(row, hash, size, by)]);
		if (same.length) {
			const waits = this.keptByAll(row, same, opens);
			// (A copy of what one held that is there still: another file with the same may go yet, and close it to more people.)
			const is = same.every((was) => was.still) ? undefined : { folder: waits.length ? this.newNameOf(row, same, waits) : null };
			return { waits, was: same[0].fileId, hash, is };
		}
		const byName = this.leftByName(row, by);
		const closed = this.unlessShared(row, [...said, ...byName]).map((was) => forIt(row, was)).filter(({ kept }) => kept.length);
		// Where more of them are closed than are listed, whom those are kept from isn't known.
		const isCut = closed.length > 0 && (!!word?.more || byName.length > MOST);
		const waits = isCut ? opens : opens.filter((person) => closed.some((was) => this.isKept(was, person)));
		const found = waits.length ? { waits, was: closed[0].fileId } : this.alongside(row, opens);
		const last = found.waits.length ? this.lastAt(row, by) : undefined;
		if (!last) return { ...found, hash };
		const byText = closed.filter((was) => word?.alike?.includes(was.fileId));
		const files = [forIt(row, last), ...byText];
		const whose = opens.filter((person) => files.some((was) => this.isKept(was, person)));
		return { waits: whose, was: files.find((was) => whose.some((person) => this.isKept(was, person)))?.fileId, hash };
	}

	// ── What a program leaves beside a file ──

	/**
	 * The closed files that a file is a backup of by its name, with whom each says it's kept from (`forIt`).
	 * @param person - as far as they know of those
	 * @param isNew - also the one that had its name until a program gave it a backup's: this is that one, made anew
	 */
	private closedBeside(row: FileRow, person: string, isNew = false): Was[] {
		const itself = isNew ? this.known(person, this.backupsOf(row).filter((file) => this.hadName(file, row.path))) : [];
		return this.unlessShared(row, [...this.beside(row, person), ...itself]).map((was) => forIt(row, was)).filter(({ kept }) => kept.length);
	}

	/**
	 * The files whose backup, swap file or lock one is by its name, in the same folder, also those that went from there within the hour.
	 * → KEY: known here by the names alone, so whatever a device says, and before anything of it was ever sent. What it holds now may be
	 *   nothing, or the same as an open file does: with the next save it's something else.
	 */
	private beside(row: FileRow, person: string): Was[] {
		const [folder, name] = [folderOf(row.path), nameOf(row.path)];
		const at = (other: string) => pathKey(folder ? `${folder}/${other}` : other, 'vault', '');
		const { names, stem } = backedUp(name);
		const found = names.flatMap((other) => this.inPlaces(row, person, at(other), `${at(other)}\u0001`));
		if (stem !== null) {
			const called = this.inPlaces(row, person, `${at(stem)}.`, `${at(stem)}/`).filter(({ path }) => isBackupOf(name, nameOf(path)) && foldPath(stemOf(nameOf(path))) === foldPath(stem));
			// (Which of several it's of can't be told.)
			if (called.length) found.push({ ...called[0], kept: called[0].kept.filter((who) => called.every((was) => was.kept.includes(who))) });
		}
		return found;
	}

	/** Files beside one that are called as its backups: with something after its name, or in place of its ending. */
	private backupsOf({ path }: FileRow): FileRow[] {
		const key = pathKey(path, 'vault', '');
		const stem = stemOf(key);
		const [from, to] = stem === key ? [key, `${key}\uffff`] : [`${stem}.`, `${stem}/`];
		const there = this.sql.all<FileRow>(`SELECT * FROM files WHERE path_key > ? AND path_key < ? AND deleted = 0 AND scope = 'vault' AND ${SO_DEEP} LIMIT ?`, from, to, depthOf(path), MOST);
		return there.filter((file) => isBackupOf(nameOf(file.path), nameOf(path)));
	}

	/** Files of a folder from one name on up to another, and those that went from there within the hour where none is now: as far as somebody knows of them. */
	private inPlaces({ file_id, path }: FileRow, person: string, from: string, to: string): Was[] {
		const there = this.sql.all<FileRow>(`SELECT * FROM files WHERE path_key >= ? AND path_key < ? AND deleted = 0 AND scope = 'vault' AND file_id != ? AND ${SO_DEEP} LIMIT ?`, from, to, file_id, depthOf(path), MOST);
		const went = this.sql.all<LeftRow & { path_key: string }>(
			`SELECT l.file_id, l.path, l.path_key, l.hash, l.kept, l.words, l.at FROM people p CROSS JOIN left_closed l INDEXED BY left_closed_path
			 ON l.person = p.person_id AND l.path_key >= ? AND l.path_key < ? AND l.kept != '[]' WHERE l.at > ? AND l.file_id != ? AND ${SO_DEEP} ORDER BY l.at DESC LIMIT ?`,
			from,
			to,
			this.now() - NAME_MS,
			file_id,
			depthOf(path),
			MOST
		);
		const taken = new Set(there.map((file) => file.path_key));
		// (What Oxidian keeps beside a PDF that no note shows goes by that one's own marks and rules.)
		const last = went.filter(({ path_key }) => !taken.has(path_key) && !!taken.add(path_key)).map(asWas);
		return [...this.known(person, there, isCompanion(path) ? 'edit' : 'hidden'), ...last.filter((was) => getFile(this.sql, was.fileId)?.owner === person || !was.kept.includes(person))];
	}

	/**
	 * Files that are there, of those that a person knows of.
	 * @param unshown - what others have of an attachment that no note shows any more
	 * → KEY: whoever only waits for one, as it or a note that shows it is new, isn't kept from it (`Sharing.isAwaited`): what comes in along with it,
	 *   as the notes of a PDF do, waits for nothing else.
	 */
	private known(person: string, files: readonly FileRow[], unshown: Level = 'hidden'): Was[] {
		return files.flatMap((file) => {
			if (file.owner !== person && this.sharing.shutOut(file).includes(person)) return [];
			const kept = this.keptFrom(file).filter((who) => who === NEXT || !this.sharing.isAwaited(file, who, unshown));
			return [{ fileId: file.file_id, path: file.path, hash: file.hash, kept, byWords: this.byWords(file, kept), at: this.now() }];
		});
	}

	/** Whether a file had a name until lately. */
	private hadName(file: FileRow, path: string): boolean {
		const lost = this.sql.all<{ from_path: string | null }>("SELECT from_path FROM log WHERE file_id = ? AND action = 'rename' AND at > ?", file.file_id, this.now() - NAME_MS);
		return lost.some(({ from_path }) => from_path !== null && foldPath(from_path) === foldPath(path));
	}

	// ── What it was before ──

	/** The person's file that went last from the very same place, as long as a name counts. */
	private lastAt(row: FileRow, { person, device }: By): Was | undefined {
		if (!this.places) {
			const left = this.sql.all<LeftRow & { path_key: string }>('SELECT file_id, path, path_key, hash, kept, words, at FROM left_closed WHERE person = ? AND at > ? ORDER BY at, kept DESC', person, this.nameSince(device));
			this.places = new Map(left.map((was) => [was.path_key, was]));
		}
		const last = this.places.get(row.path_key);
		return last && asWas(last);
	}

	/**
	 * The file that went from the very place of a new one with a Private mark of its own, whichever of its person's devices deleted it, and however
	 * long ago, as long as it's kept. A few rows are read for it, and all that went only once there is one.
	 */
	private markedThere(row: FileRow): Was | undefined {
		const left = this.sql.all<LeftRow>("SELECT file_id, path, hash, kept, words, at FROM left_closed INDEXED BY left_closed_path WHERE person = ? AND path_key = ? AND kept != '[]' ORDER BY at DESC LIMIT ?", row.owner, row.path_key, MOST);
		if (!left.length) return undefined;
		const marked = new Set(this.sharing.pathSettings(row.owner).flatMap(({ kind, target, level }) => (kind === 'file' && level === 'hidden' ? [target] : [])));
		const went = left.find(({ file_id }) => marked.has(file_id) && getFile(this.sql, file_id)?.deleted);
		if (!went) return undefined;
		// (Read once for all that comes in with it: no index has them.)
		this.openPlaces ??= new Map(this.sql.all<{ path_key: string; at: number }>("SELECT path_key, MAX(at) AS at FROM left_closed WHERE person = ? AND kept = '[]' GROUP BY path_key", row.owner).map((open) => [open.path_key, open.at]));
		return (this.openPlaces.get(row.path_key) ?? 0) > went.at ? undefined : asWas(went);
	}

	/**
	 * Another file has its place and holds just what it did, as after a build: it isn't gone, and one elsewhere with that content is a copy.
	 * @param row - the new file that is asked about, which is no copy of itself
	 */
	private isBack({ fileId, path, hash }: Was, row: FileRow): boolean {
		const [there] = this.sql.all<FileRow>("SELECT * FROM files WHERE path_key = ? AND deleted = 0 AND scope = 'vault'", pathKey(path, 'vault', ''));
		return !!there && there.file_id !== fileId && there.file_id !== row.file_id && this.contentOf(there).hash === hash;
	}

	/** Those a file opens to by itself where it is, and `NEXT`. */
	private opensTo(row: FileRow): string[] {
		return [NEXT, ...this.sharing.others(row.owner)].filter((person) => this.sharing.opensTo(row, person === NEXT ? undefined : person));
	}

	/** Those a content is closed to: kept from every file that had it, from one of them still, and from every other that has it now. */
	private keptByAll(row: FileRow, same: readonly Was[], people: readonly string[]): string[] {
		const kept = people.filter((person) => same.every((was) => this.isKept(was, person)) && same.some(({ still }) => !still || still.includes(person)));
		if (!kept.length || same.every((was) => this.isBack(was, row))) return [];
		const elsewhere = this.keptElsewhere(row, same[0]);
		return kept.filter((person) => elsewhere.every((closed) => closed.includes(person)));
	}

	/** Somebody who came after a file went is one that would have been invited next. */
	private isKept(was: Was, person: string): boolean {
		return was.kept.includes(person) || (person !== NEXT && was.kept.includes(NEXT) && this.sharing.people.joined(person) > was.at);
	}

	/** Those of the files its device named that the person may know of at all, also ones that went just now. */
	private said({ ids, stays }: Pick<NonNullable<Word>, 'ids' | 'stays'>, person: string, hash: string): Was[] {
		return ids.flatMap((id) => {
			const row = getFile(this.sql, id);
			if (row?.deleted) return this.leftAs(row, person, hash);
			const knows = row && row.scope === 'vault' && (row.owner === person || !this.sharing.shutOut(row).includes(person));
			if (!knows) return [];
			const kept = this.keptFrom(row);
			const held = this.contentOf(row).hash;
			const before = held === hash ? [] : this.heldBefore(person, hash, id);
			// (One that the device says is there has something else in it on that device, which didn't come here yet.)
			return before.length ? before : [{ fileId: id, path: row.path, hash: held, kept, byWords: this.byWords(row, kept), at: this.now(), ...(stays?.includes(id) ? { still: kept } : {}) }];
		});
	}

	/**
	 * The person's files that held this within the last hour, until something else was put in their place. (Only so long: programs begin each of
	 * their files with the same.) Those that nobody of these is kept from any more say nothing by it, nor do those that hold it again.
	 * @param fileId - only this one; '': any
	 */
	private heldBefore(person: string, hash: string, fileId = ''): Was[] {
		const left = this.sql.all<LeftRow>("SELECT file_id, path, hash, kept, words, at FROM left_closed WHERE person = ? AND hash = ? AND name_key = '' AND ? IN ('', file_id) AND at > ? LIMIT ?", person, hash, fileId, this.now() - NAME_MS, MOST);
		return left.map(asWas).flatMap((was) => {
			const file = getFile(this.sql, was.fileId);
			if (!file || file.deleted) return [was];
			const still = this.contentOf(file).hash === hash ? [] : this.keptFrom(file);
			return was.kept.some((person) => still.includes(person)) ? [{ ...was, still }] : [];
		});
	}

	/** A file that went lately: with a content, or as a closed one. (Its index by name: SQLite takes the key else, and reads all that went in a month.) */
	private leftAs(row: FileRow, person: string, hash: string): Was[] {
		const since = this.now() - NAME_MS;
		const same = this.sql.all<LeftRow>('SELECT file_id, path, hash, kept, words, at FROM left_closed WHERE person = ? AND hash = ? AND name_key = ? AND file_id = ? AND at > ?', person, hash, nameKey(row.path), row.file_id, since);
		const left = same.length ? same : this.sql.all<LeftRow>("SELECT file_id, path, hash, kept, words, at FROM left_closed INDEXED BY left_closed_path WHERE person = ? AND path_key = ? AND file_id = ? AND at > ? AND kept != '[]'", person, row.path_key, row.file_id, since);
		return left.map(asWas);
	}

	/** Closed files of its name that went lately, `MOST` and one more at most. */
	private leftByName(row: FileRow, { person, device }: By): Was[] {
		return this.sql
			.all<LeftRow>("SELECT file_id, path, hash, kept, words, at FROM left_closed WHERE person = ? AND name_key = ? AND device IS ? AND at > ? AND kept != '[]' AND kept != words LIMIT ?", person, nameKey(row.path), device, this.nameSince(device), MOST + 1)
			.map(asWas);
	}

	/** From when on a name says something. (A large folder takes longer than the hour to come.) */
	private nameSince(device: string | null): number {
		const now = this.now();
		const last = this.sql.all<{ at: number }>('SELECT at FROM came_last WHERE device = ?', device)[0]?.at ?? 0;
		return now - (now - last < NAME_MS ? NAME_MOST_MS : NAME_MS);
	}

	/**
	 * Files that went with what a file holds, those of its name first. (Not all, where they are many: somebody waits who was kept from all
	 * that are looked at. What is short says nothing, unless the name does too.)
	 */
	private leftByContent(row: FileRow, hash: string, size: number, { person, device }: By): Was[] {
		const named = this.sql.all<LeftRow & { device: string | null }>('SELECT file_id, path, hash, kept, words, at, device FROM left_closed WHERE person = ? AND hash = ? AND name_key = ? LIMIT ?', person, hash, nameKey(row.path), MOST);
		if (size < SAYS_FROM) return named.filter((was) => was.device === device && was.at > this.nameSince(device)).map(asWas);
		const all = this.sql.all<LeftRow>("SELECT file_id, path, hash, kept, words, at FROM left_closed WHERE person = ? AND hash = ? AND name_key > '' LIMIT ?", person, hash, MOST);
		const left = [...named, ...all].map(asWas);
		return [...left, ...this.heldBefore(person, hash).filter((was) => !left.some(({ fileId }) => fileId === was.fileId))];
	}

	/** Its person took the mark off that a folder got under its new name: that is their word for what had left the old one by then. */
	private unlessShared(row: FileRow, files: readonly Was[]): Was[] {
		const once = [...new Map(files.map((was) => [was.fileId, was])).values()];
		if (!once.length || !this.sql.all('SELECT 1 FROM marked_closed WHERE person = ? AND off_at IS NOT NULL LIMIT 1', row.owner).length) return once;
		return once.filter((was) => !newNames(was.path, row.path).some((names) => this.isTakenOff(row.owner, names, was.at)));
	}

	/** Whether a file is in its first wait, and nobody else has it: that it opens where it is says nothing of what it holds yet. */
	private isUnseen(file: FileRow): boolean {
		return this.sharing.newFileHeld(file) && !this.sharing.isHad(file.file_id);
	}

	private notesWith(facts: string | null): Known[] {
		const known = this.notes.get(facts);
		if (known) return known;
		this.byFacts ??= groupBy(this.sql.all<{ file_id: string; key: string | null }>("SELECT file_id, facts AS key FROM files WHERE kind = 'note' AND deleted = 0"));
		const notes = (this.byFacts.get(facts) ?? []).slice(0, ALIKE).flatMap((id) => getFile(this.sql, id) ?? []);
		const read = notes.map((note): Known => ({ note, hash: this.contentOf(note).hash }));
		this.notes.set(facts, read);
		return read;
	}

	/** Whom other files with a content are kept from, some of those files (`ALIKE`). */
	private keptElsewhere(row: FileRow, was: Was): (readonly string[])[] {
		// (Of a note that went, what its text said is still there. One that is there says something else by now.)
		if (row.kind === 'note') {
			const notes = this.notesWith((was.still ? null : getFile(this.sql, was.fileId)?.facts) ?? row.facts);
			const others = notes.filter(({ note, hash }) => hash === was.hash && note.file_id !== row.file_id && note.file_id !== was.fileId && !this.isUnseen(note));
			return others.map((other) => (other.kept ??= this.keptFrom(other.note)));
		}
		const files = this.sql.all<FileRow>(
			`SELECT f.* FROM file_chunks c JOIN files f ON f.file_id = c.file_id
			 WHERE c.hash = (SELECT o.hash FROM file_chunks o JOIN blob_versions v ON v.file_id = o.file_id AND v.version = o.version WHERE o.file_id = ? AND o.ord = 0 AND v.hash = ? ORDER BY o.version DESC LIMIT 1) AND c.ord = 0
			   AND f.deleted = 0 AND f.hash = ? AND f.file_id != ? LIMIT ?`,
			was.fileId,
			was.hash,
			was.hash,
			row.file_id,
			ALIKE
		);
		return files.filter((file) => !this.isUnseen(file)).map((file) => this.keptFrom(file));
	}

	/**
	 * The folder that is the new name of one closed to these people, the outermost of such, if a file is one of these: by the one whose place
	 * inside is the most like its own.
	 */
	private newNameOf(row: FileRow, same: readonly Was[], people: readonly string[]): string | null {
		let folder: string | null = null;
		// (Days later another folder may hold some of the same, made by the same program: that is asked about file by file.)
		const lately = same.filter((was) => !was.still && was.at > this.now() - NAME_MOST_MS);
		for (const was of likest(row.path, lately)) {
			this.lookAt(row.owner, was, row.path);
			const names = newNames(was, row.path).find(({ from }) => this.isClosedTo(row.owner, from, people));
			if (names && (folder === null || names.to.length < folder.length)) folder = names.to;
		}
		return folder;
	}

	/** Whether these people are kept from all that somebody puts in a folder of theirs, by its place. */
	private isClosedTo(owner: string, folder: string, people: readonly string[]): boolean {
		return this.sharing.isClosedFolder(owner, folder) || people.every((person) => person !== NEXT && this.sharing.newFile(owner, person, { under: folder, without: [] }) === 'kept');
	}

	/**
	 * What else comes into a folder that seems to be a closed one under another name waits with it: files of that one wait there, whoever waits
	 * has nothing in it, and nothing was there before. So that ends as soon as its person shares one of them, or takes its mark off.
	 */
	private alongside(row: FileRow, people: readonly string[]): Judged {
		for (let folder = folderOf(row.path); folder; folder = folderOf(folder)) {
			const waiting = this.waitingIn(row, folder);
			if (!waiting) continue;
			const waits = people.filter((person) => waiting.get(person));
			return { waits, was: waiting.get(waits[0]) ?? undefined };
		}
		return { waits: [] };
	}

	/**
	 * Those for whom files wait in a folder by their content, each with the closed one of such a file; without it, what else comes into the
	 * folder doesn't wait for them. Null: none wait there.
	 */
	private waitingIn({ owner, file_id }: Pick<FileRow, 'owner' | 'file_id'>, folder: string): ReadonlyMap<string, string | null> | null {
		const key = foldPath(folder);
		const known = this.along.get(key);
		if (known) return known;
		const waiting = this.sql.all<{ people: string; was: string; at: number }>(
			`SELECT w.people, MIN(w.was) AS was, MIN(c.at) AS at FROM came_from c JOIN came_closed w ON w.file_id = c.file_id JOIN files f ON f.file_id = c.file_id
			 WHERE c.folder_key = ? AND f.owner = ? AND f.deleted = 0 GROUP BY w.people`,
			key,
			owner
		);
		if (!waiting.length) return null;
		const isOlder = this.wasThere(folder, waiting, { except: file_id });
		const people = new Map(waiting.flatMap(({ people, was }) => (JSON.parse(people) as string[]).map((person): [string, string | null] => [person, was])));
		// (One closed to everybody is that as long as nobody has anything there; one closed to some, for those of them who don't.)
		const isForAll = people.has(NEXT);
		const isOpen = isOlder || (isForAll && this.isHad(owner, folder, { except: file_id }));
		for (const person of people.keys()) if (isOpen || (!isForAll && this.isHad(owner, folder, { except: file_id, by: person }))) people.set(person, null);
		this.along.set(key, people);
		return people;
	}

	/** Whether somebody else has a file in a folder, or made one there. @param by - that person; `NEXT`: anybody */
	private isHad(owner: string, folder: string, { except = '', by = NEXT } = {}): boolean {
		const [from, to] = within(folder);
		return (
			this.sql.all(
				`SELECT 1 FROM files f WHERE f.path_key >= ? AND f.path_key < ? AND f.deleted = 0 AND f.scope = 'vault' AND f.file_id != ?
				   AND (CASE WHEN ? = '' THEN f.owner != ? ELSE f.owner = ? END
				     OR EXISTS (SELECT 1 FROM access a WHERE a.file_id = f.file_id AND a.level != 'hidden' AND a.person_id NOT LIKE ? AND ? IN ('', a.person_id))) LIMIT 1`,
				from,
				to,
				except,
				by,
				owner,
				by,
				AGENT_EDITOR + '%',
				by
			).length > 0
		);
	}

	/**
	 * Whether a folder has a file that was there well before these went or came, and that isn't known to be one that went: it isn't the new
	 * name of another one then.
	 * @param of - only by the files of this person; '': by anybody's
	 */
	wasThere(folder: string, files: readonly { at: number }[], { except = '', of = '' } = {}): boolean {
		const [from, to] = within(folder);
		const before = files.reduce((first, { at }) => Math.min(first, at), files[0]?.at ?? 0) - NAME_MS;
		return (
			this.sql.all(
				`SELECT 1 FROM files f WHERE f.path_key >= ? AND f.path_key < ? AND f.deleted = 0 AND f.scope = 'vault' AND f.file_id != ? AND f.created < ? AND ? IN ('', f.owner)
				   AND NOT EXISTS (SELECT 1 FROM came_from c WHERE c.file_id = f.file_id AND c.was = 1) LIMIT 1`,
				from,
				to,
				except,
				before,
				of
			).length > 0
		);
	}

	/** @param toJudge - it's to be found when a closed file goes after it (`maybeLeft`), as whoever waits already is */
	private write(row: FileRow, { waits, was, hash, is, beside }: Judged, { person, device }: By, toJudge = false): void {
		// (Also one that opens: it's known now which it is, and it counts among those of its folder.)
		const isNeeded = waits.length || ((is || toJudge) && this.closes(person));
		if (hash !== undefined && isNeeded) {
			this.hasCome ||= !!is;
			this.sql.run(
				'INSERT OR REPLACE INTO came_from (file_id, person, device, hash, name_key, was, folder_key, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				row.file_id,
				row.owner,
				device,
				hash,
				nameKey(row.path),
				is ? 1 : 0,
				is?.folder ? foldPath(is.folder) : null,
				this.now()
			);
		}
		if (!waits.length || !was) return;
		const people = new Set([...(this.waitFor(row.file_id) ?? []), ...waits]);
		this.sql.run('INSERT OR REPLACE INTO came_closed (file_id, people, was) VALUES (?, ?, ?)', row.file_id, JSON.stringify([...people]), was);
		if (is?.folder) {
			this.come.add(is.folder);
			const known = this.along.get(foldPath(is.folder));
			if (known && waits.some((person) => !known.has(person))) this.along.delete(foldPath(is.folder));
		}
		// (Its person is told once for each file: a program makes its lock anew each time, and some have the time of day in each backup's name. Those
		// that were taken away count until the daily clean-up.)
		if (!beside || !this.sql.all('SELECT 1 FROM came_closed WHERE was = ? AND file_id != ? LIMIT 1', was, row.file_id).length) this.news.add(row.owner);
	}

	/** Whether somebody waits for a file by what is written here; null: nobody does. */
	waits(fileId: string, person: string): boolean | null {
		return this.waitFor(fileId)?.includes(person) ?? null;
	}

	private waitFor(fileId: string): string[] | null {
		const [row] = this.sql.all<{ people: string }>('SELECT people FROM came_closed WHERE file_id = ?', fileId);
		return row ? JSON.parse(row.people) : null;
	}

	/** A file that is being made, once the server knows what else holds of it: whoever is invited next waits too, if they are among them. */
	keep({ file_id }: Pick<FileRow, 'file_id'>): void {
		if (!this.waits(file_id, NEXT)) return;
		// (It waits for everybody already, as a copy of one that is held.)
		if (this.sharing.keptClosed.of(file_id)?.level) this.sql.run('DELETE FROM came_closed WHERE file_id = ?', file_id);
		else this.sharing.keptClosed.set(file_id, WAITS);
	}

	// ── Once a commit is through ──

	/**
	 * What this commit's files say of others: new ones that nobody has yet, told of before the closed one that went, and folders. To be
	 * asked after each commit of a person's device.
	 */
	settle(by: By): void {
		this.notes.clear();
		this.along.clear();
		const earlier = [...this.backups].flatMap((id) => getFile(this.sql, id) ?? []);
		for (const row of [...this.maybeLeft(by), ...earlier]) {
			const from = this.emptied.size ? this.emptied.get(this.contentOf(row).hash) : undefined;
			const judged = this.judge(row, by, from && { ids: from, more: false });
			const had = this.waitFor(row.file_id) ?? [];
			const waits = judged.waits.filter((person) => !had.includes(person));
			if (!waits.length && (had.length || !judged.is)) continue;
			this.write(row, judged, by);
			if (waits.length) this.sharing.closeTo(row, waits);
		}
		this.along.clear();
		for (const folder of this.come) {
			if (![...(this.waitingIn({ owner: by.person, file_id: '' }, folder)?.values() ?? [])].some(Boolean)) continue;
			for (const row of this.cameTo(by.person, folder)) {
				const judged = this.alongside(row, this.opensTo(row));
				if (!judged.waits.length) continue;
				this.write(row, { ...judged, hash: this.contentOf(row).hash }, by);
				this.sharing.closeTo(row, judged.waits);
			}
		}
		if (this.hasCome && by.device) this.sql.run('INSERT OR REPLACE INTO came_last (device, at) VALUES (?, ?)', by.device, this.now());
		this.markFolders(by.person);
		this.forgetCommit();
	}

	/** The folders to look at, each once: the outermost first, and those in it if it isn't that one. */
	private markFolders(person: string): void {
		const asked = new Map<string, boolean>();
		const isIt = (names: Renamed) => {
			const key = `${names.from}\n${names.to}`;
			const is = asked.get(key) ?? this.markFolder(person, names);
			asked.set(key, is);
			return is;
		};
		const inner = [...this.renamed.values()].flatMap(([outer, ...rest]) => (isIt(outer) || !rest.length ? [] : [rest]));
		if (new Set(inner.map(([first]) => first.to)).size <= INNER_MOST) for (const folders of inner) folders.some(isIt);
	}

	/** A commit begins: what one that failed in the middle left here says nothing of this one. */
	begins(): void {
		this.forgetCommit();
		this.news.clear();
	}

	private forgetCommit(): void {
		for (const kept of [this.left, this.come, this.backups, this.emptied, this.renamed, this.along, this.notes]) kept.clear();
		this.knownToClose = this.byFacts = this.places = this.openPlaces = null;
		this.hasCome = false;
	}

	/** The person's new files that may be the closed ones that this commit deleted: with the content or the name of one, or empty as they came. */
	private maybeLeft({ person, device }: By): FileRow[] {
		if (!this.left.size) return [];
		const hashes = new Set([...this.left.values()].map((was) => was.hash));
		const names = new Set([...this.left.values()].map((was) => was.name));
		const ids = new Set<string>();
		const add = (which: string, ...of: (string | null)[]) => {
			for (const { file_id } of this.sql.all<{ file_id: string }>(`SELECT f.file_id FROM came_from f WHERE f.person = ? AND f.was = 0 AND ${which}`, person, ...of)) ids.add(file_id);
		};
		// (Also one that waits for somebody already: it may be closed to others too.)
		for (const hash of ['', ...hashes]) add('f.hash = ?', hash);
		for (const name of names) add(`f.name_key = ? AND f.device IS ? AND ${NOT_WAITING}`, name, device);
		// Those of a device that says what is missing there aren't written down. They are the few that began to wait just now.
		const others = this.notYetHad(this.justMade(), person).filter((row) => names.has(nameKey(row.path)) || hashes.has(this.contentOf(row).hash));
		return [...this.notYetHad(ids, person), ...others];
	}

	/**
	 * Files that are in their first wait, but for those written down here.
	 * → KEY: `UNION ALL`: to leave out what is there twice, a plain `UNION` reads through all files, at every commit that deletes a closed one.
	 */
	private justMade(): string[] {
		const known = 'EXISTS (SELECT 1 FROM came_from c WHERE c.file_id = f.file_id)';
		const ids = this.sql.all<{ file_id: string }>(
			`SELECT f.file_id FROM access f WHERE f.loosen_at IS NOT NULL AND NOT ${known} UNION ALL SELECT f.file_id FROM files f WHERE f.wait_device IS NOT NULL AND NOT ${known}`
		);
		// (In a vault nobody else is in, nobody waits for one: there the log says which are new.)
		const since = this.now() - LIMITS.holdMs;
		for (let last: { seq: number; at: number } | undefined = { seq: Number.MAX_SAFE_INTEGER, at: since }; last && last.at >= since && this.sharing.others('').length < 2; ) {
			const lines: { seq: number; at: number; file_id: string; action: string }[] = this.sql.all('SELECT seq, at, file_id, action FROM log WHERE seq < ? ORDER BY seq DESC LIMIT ?', last.seq, MOST);
			ids.push(...lines.filter(({ action }) => action === 'put' || action === 'note'));
			last = lines.at(-1);
		}
		return [...new Set(ids.map((file) => file.file_id))];
	}

	/** The person's new files in a folder. */
	private cameTo(person: string, folder: string): FileRow[] {
		const files = this.sql.all<{ file_id: string }>(`SELECT f.file_id FROM files f WHERE f.path_key >= ? AND f.path_key < ? AND f.deleted = 0 AND ${NOT_WAITING}`, ...within(folder));
		return this.notYetHad(files.map((file) => file.file_id), person);
	}

	/** Of a person's new files, those that nobody else has yet. */
	private notYetHad(ids: Iterable<string>, person: string): FileRow[] {
		return [...ids]
			.flatMap((id) => getFile(this.sql, id) ?? [])
			.filter((row) => row.owner === person && !row.deleted && row.scope === 'vault' && this.sharing.newFileHeld(row) && !this.sharing.isHad(row.file_id));
	}

	/**
	 * A file that was at one path is at another: the closed folders whose new name that may show are looked at in the end, from the outermost
	 * on, which is returned.
	 */
	private lookAt(person: string, was: string, is: string): Renamed | undefined {
		const folders = newNames(was, is).filter(({ from }) => this.sharing.isClosedFolder(person, from));
		if (folders.length) this.renamed.set([folderOf(was), folderOf(is)].map(foldPath).join('\n'), folders);
		return folders[0];
	}

	/**
	 * Marks a folder Private that is a closed one under another name, by what its files hold.
	 * @returns false: it isn't that one, but one inside it may be. True as well when more of its files have to come first
	 */
	private markFolder(person: string, { from, to }: Renamed): boolean {
		const { sharing } = this;
		if (sharing.isClosedFolder(person, to)) return true;
		if (sharing.ownFilesIn(person, from, 1).length) return false;
		const [first, end] = within(from);
		const left = this.sql.all<{ path_key: string; hash: string; size: number; at: number }>("SELECT path_key, hash, size, at FROM left_closed WHERE person = ? AND path_key >= ? AND path_key < ? AND kept != '[]'", person, first, end);
		const last = left.reduce((latest, { at }) => Math.max(latest, at), 0);
		const went = left.filter(({ at }) => at > last - NAME_MOST_MS);
		const [start, stop] = within(to);
		const came = new Map(
			this.sql
				.all<{ path_key: string; hash: string }>('SELECT f.path_key, c.hash FROM files f CROSS JOIN came_from c ON c.file_id = f.file_id WHERE f.path_key >= ? AND f.path_key < ? AND f.owner = ? AND f.deleted = 0', start, stop, person)
				.map((file) => [file.path_key, file.hash])
		);
		const found = went.filter(({ path_key, hash }) => came.get(start + path_key.slice(first.length)) === hash);
		if (this.isHad(person, to) || this.wasThere(to, went)) return false;
		if (isMost(found, went) && !this.isTakenOff(person, { from, to }, last)) this.mark(person, from, to);
		return true;
	}

	/** Marks a folder Private under its new name. Its person sees that in the Sharing view, and may take it off for good. */
	private mark(person: string, was: string, folder: string): void {
		const { sharing } = this;
		// What waits in it by itself goes by the mark from now on, and one mark says it for all that is in it.
		for (const { file_id } of sharing.ownFilesIn(person, folder)) {
			if (this.waits(file_id, NEXT) === null) continue;
			sharing.waitNoMore(file_id);
			this.sql.run('DELETE FROM came_closed WHERE file_id = ?', file_id);
		}
		this.set(person, folder, 'hidden');
		for (const inner of this.markedIn(person, folder)) {
			// (It had a mark of its own there: see below.)
			if (this.hasMark(person, inner.was)) continue;
			this.set(person, inner.folder, null);
			this.sql.run('DELETE FROM marked_closed WHERE person = ? AND folder_key = ?', person, foldPath(inner.folder));
		}
		// What had a mark of its own in the old one has it in the new one, too: its files may come after the others.
		for (const { target } of this.folderMarks(person)) {
			const is = folder + target.slice(was.length);
			if (inside(target, was) && !this.hasMark(person, is)) this.set(person, is, 'hidden');
		}
		this.tellOf(person, was, folder);
	}

	/** A person's own marks that make a folder Private. */
	private folderMarks(person: string): PathSetting[] {
		return this.sharing.pathSettings(person).filter((mark) => mark.kind === 'folder' && mark.level === 'hidden');
	}

	private hasMark(person: string, folder: string): boolean {
		return this.folderMarks(person).some((mark) => foldPath(mark.target) === foldPath(folder));
	}

	private set(person: string, folder: string, level: 'hidden' | null): void {
		this.marking = true;
		try {
			this.sharing.agentPrivacy.markFolder(person, folder, () => this.sharing.setPathSetting(person, 'folder', folder, level));
		} finally {
			this.marking = false;
		}
	}

	/** A folder is Private under its new name, with nothing that its person did in Oxidian: it's in their list from now on. */
	private tellOf(person: string, was: string, folder: string): void {
		this.sql.run('INSERT OR REPLACE INTO marked_closed (person, was, was_key, folder, folder_key, at) VALUES (?, ?, ?, ?, ?, ?)', person, was, foldPath(was), folder, foldPath(folder), this.now());
		this.news.add(person);
	}

	/** The folders inside one that were marked here. */
	private markedIn(person: string, folder: string): MarkedFolder[] {
		return this.marked(person).filter((marked) => inside(marked.folder, folder));
	}

	/** A person's folders that were marked here, as long as they are. */
	marked(person: string): MarkedFolder[] {
		const marks = new Set(this.sharing.pathSettings(person).flatMap((mark) => (mark.kind === 'folder' ? [foldPath(mark.target)] : [])));
		return this.sql.all<MarkedFolder & { folder_key: string }>('SELECT folder, was, folder_key FROM marked_closed WHERE person = ? AND off_at IS NULL ORDER BY folder', person).flatMap(({ folder, was, folder_key }) => (marks.has(folder_key) ? [{ folder, was }] : []));
	}

	/** A person sets a folder's mark, or takes it off. From then on it's their own word, for that folder alone: one inside it has its own. */
	marks(person: string, folder: string, level: 'hidden' | null): void {
		if (this.marking) return;
		const key = foldPath(folder);
		if (level) {
			this.sql.run('DELETE FROM marked_closed WHERE person = ? AND folder_key = ?', person, key);
			return;
		}
		this.sql.run('UPDATE marked_closed SET off_at = ? WHERE person = ? AND folder_key = ?', this.now(), person, key);
	}

	private isTakenOff(person: string, { from, to }: Renamed, at: number): boolean {
		return this.sql.all('SELECT 1 FROM marked_closed WHERE person = ? AND was_key = ? AND folder_key = ? AND off_at >= ?', person, foldPath(from), foldPath(to), at).length > 0;
	}

	// ── Moves a device found, with nothing that told of them ──

	/**
	 * @description A folder of somebody's has another name, by its device's word. Each closed folder in it, or it itself, is closed under
	 *   its new name too, also one that a rule closes by its place. But for one where somebody else has something now: its files wait one
	 *   by one (`moved`).
	 * @param joined - the files that are in it now and came from elsewhere
	 * @param move - moves its marks, but for those on these folders and in them
	 */
	folderMoved(person: string, from: string, to: string, joined: Joined, move: (but: readonly string[]) => void): void {
		const closed = this.closedIn(person, from).map((folder) => ({ from: folder, to: to + folder.slice(from.length) }));
		const shared = joined === 'many' ? null : (joined ?? []).filter(({ fileId }) => this.sharing.isHad(fileId));
		const isMixed = (names: Renamed) => this.isHad(person, names.to) || !shared || shared.some((file) => inside(file.to, names.to));
		const mixed = new Set(closed.filter(isMixed));
		move([...mixed].map((names) => names.from));
		for (const names of closed) {
			// (Of a name that has other capitals now, there is nothing to tell.)
			if (mixed.has(names) || foldPath(names.from) === foldPath(names.to)) continue;
			if (this.sharing.isClosedFolder(person, names.to)) this.tellOf(person, names.from, names.to);
			else this.mark(person, names.from, names.to);
		}
	}

	/** The outermost folders that are closed as a whole, of one and all that its person has in it. */
	private closedIn(person: string, folder: string): string[] {
		const { sharing } = this;
		if (sharing.isClosedFolder(person, folder)) return [folder];
		const folders = new Set<string>();
		for (const { path } of sharing.ownFilesIn(person, folder)) for (let above = folderOf(path); above.length > folder.length && !folders.has(above); above = folderOf(above)) folders.add(above);
		const closed = [...folders].filter((inner) => sharing.isClosedFolder(person, inner));
		return closed.filter((inner) => !closed.some((outer) => inside(inner, outer)));
	}

	/**
	 * @description A file is moved where no device saw it: that is no word of its owner's to open it. Whoever it opens to by that gets it
	 *   once its owner shares it (`UNSEEN`, sharing.ts), and here it's listed. To be asked once it's worked out who sees it.
	 * @param before - whom it was held from where it was (`Sharing.heldFrom`)
	 */
	moved(row: FileRow, before: readonly string[], device: string | null): void {
		const now = getFile(this.sql, row.file_id)!;
		// (Whoever is invited next: that it's kept from them is written down only when all of this is through, kept-closed.ts.)
		const next = this.sharing.opensTo(now) && !this.sharing.opensTo(row) ? [NEXT] : [];
		const waits = [...new Set([...next, ...this.sharing.heldFrom(row.file_id)])].filter((person) => !before.includes(person));
		if (!waits.length) return;
		const { hash } = this.contentOf(row);
		const folder = this.newNameOf(now, [{ fileId: row.file_id, path: row.path, hash, kept: waits, byWords: [], at: this.now() }], waits);
		this.write(now, { waits, was: row.file_id, hash, is: { folder } }, { person: row.owner, device });
	}

	/**
	 * A new file that nobody has yet has another name now: that of a closed one's backup, say, which a program wrote under a name of its own
	 * first. It waits as if it had been made there.
	 */
	named(fileId: string, by: By): void {
		const row = getFile(this.sql, fileId)!;
		if (row.owner !== by.person || row.scope !== 'vault' || !this.isUnseen(row)) return;
		const closed = this.closedBeside(row, row.owner, true);
		const waits = this.opensTo(row).filter((person) => !this.waits(fileId, person) && closed.some((was) => this.isKept(was, person)));
		if (!waits.length) return;
		this.write(row, { waits, was: closed[0].fileId, hash: this.contentOf(row).hash, beside: true }, by);
		this.sharing.closeTo(row, waits);
	}

	// ── A file written over by another one ──

	/**
	 * @description Whether a file that is there would show somebody what was closed to them: it's to hold now what another file held that
	 *   went, or is missing on the device. Or it's a closed file's backup by its name: what others have of it is what was in it as it was shared, and
	 *   what a program writes there next is the next one's.
	 * @param is - what it's to hold
	 */
	showsAnother(row: FileRow, is: { hash: string; size: number }, by: By, word?: Word): boolean {
		if (row.scope !== 'vault') return false;
		// (What others see may have changed since: this is asked between commits too.)
		this.notes.clear();
		this.byFacts = null;
		const said = word ? this.said(word, by.person, is.hash).filter((was) => was.fileId !== row.file_id && was.hash === is.hash) : [];
		const same = [...said, ...(is.size < SAYS_FROM ? [] : this.leftByContent(row, is.hash, is.size, by))];
		const alike = this.said({ ids: word?.alike ?? [] }, by.person, is.hash).filter((was) => was.fileId !== row.file_id).map(unsaid);
		const beside = this.contentOf(row).hash === is.hash ? [] : this.closedBeside(row, by.person);
		if (!same.length && !alike.length && !beside.length) return false;
		// (Somebody else's file is its owner's too.)
		const has = this.sharing.readers(row).filter((reader) => reader !== by.person);
		// (Whoever is invited next isn't shown one that waits: it's written over, and goes on waiting as the file it is.)
		const people = this.sharing.opensTo(row) && !this.waits(row.file_id, NEXT) ? [NEXT, ...has] : has;
		if (people.some((person) => beside.some((was) => this.isKept(was, person)))) return true;
		if (same.length) return this.keptByAll(row, same, people).length > 0;
		return people.some((person) => alike.some((was) => this.isKept(was, person)));
	}

	/** Of some files, those that somebody is kept from by more than their words, or was when they went lately. Not those this person can't know of. */
	closedOf(ids: readonly string[], person: string): string[] {
		return ids.filter((id) => {
			const row = getFile(this.sql, id);
			if (!row || row.scope !== 'vault') return false;
			if (row.deleted) return this.sql.all("SELECT 1 FROM left_closed INDEXED BY left_closed_path WHERE person = ? AND path_key = ? AND file_id = ? AND at > ? AND kept != '[]' AND kept != words", person, row.path_key, id, this.now() - NAME_MOST_MS).length > 0;
			if (row.owner !== person && this.sharing.shutOut(row).includes(person)) return false;
			const kept = this.keptFrom(row);
			return kept.length > this.byWords(row, kept).length;
		});
	}

	/** `hasClosed`, asked once for all of a commit. */
	private closes(person: string): boolean {
		return (this.knownToClose ??= this.hasClosed(person));
	}

	/**
	 * Whether anything that a person's device may have is closed to somebody by a mark or a rule, or waits, or was closed until lately: their
	 * own, or somebody else's that they see. (A note that is closed by its own words has them under another name too.) A device from before
	 * `CommitOp.mayBe` can't say what is missing there: its new files wait a little longer then (`Files.holdNew`), and what it deletes after
	 * them is heard of before anybody has one.
	 * → KEY: a few rows are read for it, never the files: it's asked at every commit.
	 */
	hasClosed(person: string): boolean {
		const is = (query: string, ...of: (string | number)[]) => this.sql.all(`${query} LIMIT 1`, ...of).length > 0;
		return (
			is('SELECT 1 FROM path_settings WHERE owner = ?', person) ||
			is("SELECT 1 FROM rules WHERE owner = ? AND level = 'hidden'", person) ||
			is('SELECT 1 FROM kept_closed WHERE level IS NOT NULL') ||
			is('SELECT 1 FROM came_closed') ||
			this.seesClosed(person) ||
			is("SELECT 1 FROM left_closed WHERE person = ? AND at > ? AND kept != '[]'", person, this.now() - NAME_MOST_MS)
		);
	}

	/** Whether somebody else's rule closes to others what this person may see. */
	private seesClosed(person: string): boolean {
		const rules = this.sql.all<{ owner: string; who: string; level: Level }>('SELECT owner, who, level FROM rules WHERE owner != ?', person).map((rule) => ({ ...rule, who: JSON.parse(rule.who) as 'everyone' | string[] }));
		const isFor = (who: 'everyone' | string[]) => who === 'everyone' || who.includes(person);
		return rules.some((rule) => rule.level === 'hidden' && (!isFor(rule.who) || rules.some((other) => other.owner === rule.owner && other.level !== 'hidden' && isFor(other.who))));
	}

	// ── Afterwards ──

	/** Whether a person has anything in their list: a file that waits here, or a folder that was marked. */
	hasList(person: string): boolean {
		return this.waiting(person).size > 0 || this.marked(person).length > 0;
	}

	/** Of a person's files, those that wait here; and which file of theirs each may be a copy of, where that one is there. */
	waiting(owner: string): Map<string, string | null> {
		const rows = this.sql.all<{ file_id: string; was: string | null }>(
			'SELECT c.file_id, w.file_id AS was FROM came_closed c JOIN files f ON f.file_id = c.file_id LEFT JOIN files w ON w.file_id = c.was AND w.owner = f.owner AND w.deleted = 0 AND w.file_id != c.file_id WHERE f.owner = ?',
			owner
		);
		return new Map(rows.map((row) => [row.file_id, row.was]));
	}

	/** Who has something new in their list since this was last asked. */
	takeNews(): string[] {
		const people = [...this.news];
		this.news.clear();
		return people;
	}

	/** Its owner shared it. */
	shared(fileId: string): void {
		this.sql.run('DELETE FROM came_closed WHERE file_id = ?', fileId);
	}

	/** Somebody left the vault: what was written down of theirs goes, and nobody waits for them. */
	forgetPerson(person: string): void {
		this.sql.run('DELETE FROM left_closed WHERE person = ?', person);
		this.sql.run('DELETE FROM marked_closed WHERE person = ?', person);
		this.sql.run('DELETE FROM came_from WHERE person = ?', person);
		for (const { file_id, people } of this.sql.all<{ file_id: string; people: string }>('SELECT file_id, people FROM came_closed WHERE people LIKE ?', `%${JSON.stringify(person)}%`)) {
			const left = (JSON.parse(people) as string[]).filter((other) => other !== person);
			if (left.length) this.sql.run('UPDATE came_closed SET people = ? WHERE file_id = ?', JSON.stringify(left), file_id);
			else this.sql.run('DELETE FROM came_closed WHERE file_id = ?', file_id);
		}
	}

	/**
	 * The daily clean-up: what went longer ago than deleted files are kept, what was replaced as long as that counts, and files that are gone.
	 * @param room - rows it may still write: thousands of files may have come or gone in one day. What doesn't fit goes on another day
	 */
	collect(keepMs: number, room: () => number): void {
		const forget = (table: string, key: string, which: string, ...of: number[]) =>
			this.sql.run(`DELETE FROM ${table} WHERE (${key}) IN (SELECT ${key} FROM ${table} WHERE ${which} LIMIT ?)`, ...of, Math.min(FORGOTTEN_MOST, Math.floor(room() / LINE_ROWS)));
		for (const table of ['came_closed', 'came_from']) forget(table, 'file_id', 'file_id NOT IN (SELECT file_id FROM files WHERE deleted = 0)');
		forget('came_from', 'file_id', 'at < ? AND file_id NOT IN (SELECT file_id FROM came_closed)', this.now() - NAME_MOST_MS);
		forget('left_closed', 'person, hash, name_key, file_id', "at < ? OR (name_key = '' AND at < ?)", this.now() - keepMs, this.now() - NAME_MS);
		this.sql.run('DELETE FROM marked_closed WHERE at < ?', this.now() - keepMs);
		this.sql.run('DELETE FROM came_last WHERE at < ?', this.now() - NAME_MOST_MS);
	}
}

/** Of a query for files: only those that are so many folders deep. (By `path`: a `path_key` begins with a character at which SQLite's functions end a text.) */
const SO_DEEP = "length(path) - length(replace(path, '/', '')) = ?";
/** How many folders a file is in. */
const depthOf = (path: string): number => path.split('/').length - 1;
/** Of the files of a table `f`: those nobody waits for by what is written here. */
const NOT_WAITING = 'NOT EXISTS (SELECT 1 FROM came_closed w WHERE w.file_id = f.file_id)';

/** Whether a folder is another one's new name by those files of it that are in there, by what they hold and at the same place inside: most of all that went, and more than a few bytes. */
export const isMost = (found: readonly { size: number }[], went: readonly unknown[]): boolean => found.length * 2 > went.length && (found.length > 1 || found[0].size >= SAYS_FROM);

/** Files by a key of theirs, in the order they come in. */
function groupBy<K>(rows: readonly { file_id: string; key: K }[]): Map<K, string[]> {
	const groups = new Map<K, string[]>();
	for (const { key, file_id } of rows) {
		const group = groups.get(key);
		if (group) group.push(file_id);
		else groups.set(key, [file_id]);
	}
	return groups;
}

/** The folders whose new name a file may show that was at one path and is at another, from the outermost inwards to the one it's in. */
function newNames(was: string, is: string): Renamed[] {
	const [old, now] = [was, is].map((path) => path.split('/').slice(0, -1));
	const along = sameInside(was, is);
	const names = Array.from({ length: along + 1 }, (_, i) => {
		const [from, to] = [old, now].map((folder) => folder.slice(0, folder.length - along + i).join('/'));
		return { from, to };
	});
	return names.filter(({ from, to }) => from && to && foldPath(from) !== foldPath(to) && !inside(to, from) && !inside(from, to));
}

/** Of files, those whose place inside is the most like that of one at `path`, one for each folder; none where that is said by too many. */
function likest(path: string, files: readonly { path: string }[]): string[] {
	const places = files.map((file) => ({ path: file.path, like: sameInside(file.path, path) }));
	const most = places.reduce((best, { like }) => Math.max(best, like), 0);
	const folders = new Map(places.filter(({ like }) => like === most).map((file) => [folderOf(file.path), file.path]));
	return folders.size > FOLDERS_MOST ? [] : [...folders.values()];
}

/** How many of the folders that two files are in have the same names, from the innermost outwards. */
export function sameInside(one: string, other: string): number {
	const [a, b] = [one, other].map((path) => foldPath(path).split('/').slice(0, -1).reverse());
	const differs = a.findIndex((name, i) => name !== b[i]);
	return differs === -1 ? a.length : differs;
}

/** The keys of all that is in a folder (`files.path_key`): from the first to the second, that one not included. */
export function within(folder: string): [string, string] {
	const key = pathKey(folder, 'vault', '');
	return [`${key}/`, `${key}0`];
}

const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const nameKey = (path: string): string => foldPath(nameOf(path));
export const inside = (path: string, folder: string): boolean => foldPath(path).startsWith(`${foldPath(folder)}/`);
