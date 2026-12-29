import { isInDoubt, SHOWS_ANY, withoutDoubt } from '@oxidian/metadata';
import { Y } from '@oxidian/notes';
import { classifyPath } from '@oxidian/paths';
import type { ErrorCode } from '@oxidian/protocol';
import { agentOf } from './access';
import { nameOf } from './attachments';
import { embedsOf } from './files';
import { factsOf } from './notes';
import { getFile, OVER, type FileRow } from './rows';
import type { NoteSegments } from './segments';
import { embedsOfPath, normaliseTarget, type Editor, type Sharing } from './sharing';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   What showed an attachment last
	──────────────────────────────
	Attachments and the text that embeds them come up apart. What a text embedded is kept here by name for a while, so that an attachment goes
	by it whichever of the two is first: one that nothing embeds any more waits for its owner to share it (`Sharing.release`), or for a note
	that others read to embed it. Its owner is told, and finds it in their list (`Sharing.heldFiles`).

	→ KEY: by the file's name alone, wherever it is, and by anything that could be an embed: one too many only waits for its owner.
	→ NOTE: of some notes not every file they show can be told (metadata's SHOWS_ANY). While one is closed to somebody, a new attachment of
	  its owner's waits too.
*/

/** What a device is told of an edit that it then puts aside: the others it sends again. */
export const PUT_ASIDE: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['too-large', 'forbidden', 'not-found']);
/** How long names are kept. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** In `meta`: the names, by whose they are, each with when it's forgotten; and the attachments that wait, by id. */
const NAME = 'last-shown:';
export const FILE = 'waits-unshown:';
/** So many names are kept of one text, and of one person, looked for at so many places. One with more stands for every name (`ANY`). */
const NAMES_MAX = 500;
const KEPT_MAX = 5000;
const PLACES_MAX = 5000;
/** Bounds the work for one edit. */
const TRIED_MAX = 20 * NAMES_MAX;
const ANY = '';
/** With `ANY`: which attachments count as new. */
const BEFORE_MS = 24 * 60 * 60 * 1000;
/** Bounds the work of looking for names outside of an embed: characters of a text, and words before an ending. */
const LOOSE_MAX = 2000;
const WORDS_MAX = 40;

export class LastShown {
	/** The people for whom something began to wait since `takeNews`. */
	private readonly news = new Set<string>();
	/** What the last change to a note let go of (`lettingGo`), as `embedsOfPath` gives it, if its owner made it themselves: they know. */
	private known: ReadonlySet<string> = new Set();

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing,
		private readonly configDir: string,
		private readonly now: () => number
	) {}

	/**
	 * A note is about to have these facts, or (null) to be deleted. What it lets go of is noted while the note is closed to somebody, or to
	 * whoever is invited next: for its owner, and for who changed it, as either may have made the attachment.
	 * → KEY: what stays is what `embedsOf` gives.
	 * @param note - as it stands before; a new one: as it is
	 */
	lettingGo(note: FileRow, facts: string | null, editor: Editor): void {
		this.known = new Set();
		if (note.scope !== 'vault') return;
		const stays = new Set(facts === null ? [] : embedsOf(facts));
		const named = [...new Set([note.facts, facts].flatMap((some) => (some ? namedIn(some) : [])))];
		// (One that was in doubt and surely is shown now hasn't gone.)
		const went = named.filter((target) => !stays.has(target) && !stays.has(withoutDoubt(target)) && !stays.has(withoutPipe(target)));
		const gone = namesOf(went).filter(isFile);
		if (!gone.length) return;
		const staying = new Set(namesOf([...stays].filter((target) => !isInDoubt(target))));
		if (editor === note.owner) this.known = new Set(went.map(normaliseTarget).filter((target) => !staying.has(nameOf(target))));
		else this.news.add(note.owner);
		if (!this.sharing.closedToSomebody(note)) return;
		for (const person of new Set([note.owner, this.personOf(editor)])) if (person !== null) this.keep(person, gone);
	}

	/** Text of `person`'s that embeds these (`embeddedNames`) was refused. */
	refused(person: string, names: Names): void {
		if (!names.length) return;
		this.sql.tx(() => {
			this.keep(person, names);
			this.holdNew(person, names);
		});
	}

	/** A note was worked out again, and may be closed to somebody from now on: with files that couldn't be told, new attachments wait (`made`). */
	workedOut(noteId: string): void {
		const note = this.showsUntold(noteId) ? getFile(this.sql, noteId) : null;
		if (note && !note.deleted && this.sharing.closedToSomebody(note)) this.holdNew(note.owner, 'any');
	}

	/** Somebody's attachments of these names wait: those that nobody has and no note embeds. */
	private holdNew(person: string, names: Names): void {
		const files =
			names === 'any'
				? this.sql.all<FileRow>("SELECT * FROM files WHERE owner = ? AND kind = 'blob' AND deleted = 0 AND created >= ?", person, this.now() - BEFORE_MS)
				: this.sharing.attachments.named(names, person).map(({ id }) => getFile(this.sql, id)!);
		for (const row of files) {
			// (One that a note embeds goes by that, and one that others have is no new one.)
			if (!this.isAttachment(row) || this.sharing.isHad(row.file_id) || this.sharing.embedders(row).length) continue;
			this.sharing.agentPrivacy.telling([row.file_id], null, () => {
				this.wait(row);
				this.sharing.changed(row.file_id, null);
			});
		}
	}

	/** A new file is made, and who sees it is about to be worked out. Returns whether it waits here. */
	made(row: FileRow): boolean {
		if (!this.isAttachment(row)) return false;
		const kept = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ? OR key = ?', keyOf(row.owner, nameOf(row.path)), keyOf(row.owner, ANY));
		if (!kept.some(({ value }) => Number(value) > this.now()) && !this.cantTell(row.owner)) return false;
		this.wait(row);
		return true;
	}

	/**
	 * An attachment that no note embeds goes on waiting, as another note's embeds changed (`Sharing.shown`): for its owner too. They're told of
	 * it, unless they took it out of that note themselves.
	 * @param again - nothing is new about its waiting, so one that is listed is as it was
	 */
	stays(row: FileRow, again = false): void {
		if (this.isAttachment(row) && !(again && this.isListed(row.file_id)) && this.isUnshown(row)) this.list(row, !embedsOfPath(row.path).some((embed) => this.known.has(embed)));
	}

	/** A new file waits for its owner from now on, as nothing says which note it belongs to (`Sharing.isLeft`). */
	left(row: FileRow): void {
		this.list(row);
	}

	/** The edits that a new file waited for are here (`Sharing.marked`), or it was moved: if it goes on waiting, it does so for its owner. */
	arrived(fileId: string): void {
		const row = this.isListed(fileId) ? getFile(this.sql, fileId) : null;
		if (row && !row.deleted) this.news.add(row.owner);
	}

	/**
	 * Somebody's attachments that wait for them alone. Nobody else has one, and it's held back from them, or it would open by its place and no
	 * note of theirs embeds it, or none that it surely belongs to (`Sharing.isLeft`).
	 */
	waiting(owner: string): Set<string> {
		return new Set(this.listedOf(owner).filter((row) => this.isWaiting(row)).map((row) => row.file_id));
	}

	/** Whether somebody has any, and somebody to share it with. (Asked at each start and each change of what waits: the first one found is enough.) */
	hasWaiting(person: string): boolean {
		return this.sharing.people.others(person).length > 0 && this.listedOf(person).some((row) => this.isWaiting(row));
	}

	/** Somebody's attachments that may wait for them alone: whether they do is worked out each time (`isWaiting`). */
	private listedOf(owner: string): FileRow[] {
		return this.sql.all<FileRow>('SELECT f.* FROM meta m JOIN files f ON f.file_id = substr(m.key, ?) WHERE m.key >= ? AND m.key < ? AND f.owner = ? AND f.deleted = 0', FILE.length + 1, ...rangeOf(FILE), owner);
	}

	private isWaiting(row: FileRow): boolean {
		if (this.sharing.isHad(row.file_id) || this.sharing.settingsCovering(row).length) return false;
		return this.sharing.heldFrom(row.file_id).length > 0 || (row.wait_mark === OVER ? this.sharing.opensTo(row) : this.isUnshown(row));
	}

	/** Who may see what was set anew: attachments of these people may wait for them only since then. */
	look(people: Iterable<string>): void {
		for (const person of people) if (this.hasWaiting(person)) this.news.add(person);
	}

	/** Whose attachments began to wait since this was last asked: they're told that there is something to share. */
	takeNews(): string[] {
		// (Somebody alone in the vault has nobody to share with. Once there is, the next start says it.)
		const people = [...this.news].filter((person) => this.hasWaiting(person));
		this.news.clear();
		return people;
	}

	/** Its owner shares it as it is: from here on it goes by its place, as one that no note ever embedded. (Another one of its name still waits.) */
	shared(fileId: string): void {
		if (!this.isListed(fileId)) return;
		this.sql.run('DELETE FROM meta WHERE key = ?', FILE + fileId);
		this.sql.run('DELETE FROM private_pictures WHERE file_id = ?', fileId);
		this.sql.run('UPDATE files SET embedded_ever = 0 WHERE file_id = ?', fileId);
	}

	/** Once a day: names whose time is over go, and attachments that are gone, or that others have by a note. */
	collect(): void {
		this.sql.run('DELETE FROM meta WHERE key >= ? AND key < ? AND CAST(value AS INTEGER) <= ?', ...rangeOf(NAME), this.now());
		for (const { key } of this.sql.all<{ key: string }>('SELECT key FROM meta WHERE key >= ? AND key < ?', ...rangeOf(FILE))) {
			const row = getFile(this.sql, key.slice(FILE.length));
			if (!row || row.deleted || (this.sharing.isHad(row.file_id) && this.sharing.embedders(row).length)) this.sql.run('DELETE FROM meta WHERE key = ?', key);
		}
	}

	private keep(person: string, names: Names): void {
		const until = String(this.now() + KEPT_MS);
		const put = (name: string) => this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', keyOf(person, name), until);
		if (names === 'any' || names.length > NAMES_MAX) return void put(ANY);
		names.forEach(put);
		const mine = rangeOf(keyOf(person, ''));
		if (this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM meta WHERE key >= ? AND key < ?', ...mine)[0].n <= KEPT_MAX) return;
		this.sql.run('DELETE FROM meta WHERE key >= ? AND key < ?', ...mine);
		put(ANY);
	}

	/** Whether a note of somebody's that is closed to anybody shows files that couldn't be told. */
	private cantTell(owner: string): boolean {
		return this.sharing.agentPrivacy.embeddedAs(SHOWS_ANY).some(({ noteId }) => {
			const note = getFile(this.sql, noteId);
			return note?.owner === owner && !note.deleted && this.sharing.closedToSomebody(note);
		});
	}

	private showsUntold(noteId: string): boolean {
		return this.sharing.agentPrivacy.embeddedAs(SHOWS_ANY).some((shown) => shown.noteId === noteId);
	}

	/** As an attachment stands that a note has let go of: to other people (`embedded_ever`), and to its owner's agents. */
	private wait(row: FileRow): void {
		this.sql.run('UPDATE files SET embedded_ever = 1 WHERE file_id = ?', row.file_id);
		this.sql.run('INSERT OR IGNORE INTO private_pictures (file_id) VALUES (?)', row.file_id);
		this.list(row);
	}

	/** It's in its owner's list from here on, for as long as it waits (`waiting`). */
	private list({ file_id, owner }: FileRow, isNews = true): void {
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', FILE + file_id, '1');
		if (isNews) this.news.add(owner);
	}

	private isListed(fileId: string): boolean {
		return this.sql.all(`SELECT 1 FROM meta WHERE key = '${FILE}' || ?`, fileId).length > 0;
	}

	/** No note of its owner's embeds it, and by its place it would open. */
	private isUnshown(row: FileRow): boolean {
		return !this.sharing.embedders(row).length && this.sharing.opensTo(row);
	}

	/** Whose change it was: their own, or that of an access of theirs. */
	private personOf(editor: Editor): string | null {
		const agent = agentOf(editor);
		if (agent === null) return typeof editor === 'string' ? editor : null;
		return this.sql.all<{ person_id: string }>('SELECT person_id FROM agents WHERE agent_id = ?', agent)[0]?.person_id ?? null;
	}

	private isAttachment(row: Pick<FileRow, 'kind' | 'path' | 'scope'>): boolean {
		return row.scope === 'vault' && row.kind === 'blob' && classifyPath(row.path, { configDir: this.configDir }) !== 'note';
	}
}

/** In a table a pipe is written `\|`: that `\` is none of the name's. */
const withoutPipe = (target: string) => target.replace(/\\$/, '');

/** Whether a name can be an attachment's: one without an ending is a note's. */
const isFile = (name: string) => /\.(?!md$)[^.]+$/.test(name);

const keyOf = (person: string, name: string) => `${NAME}${person}:${name}`;
/** The first key that begins with a prefix (which ends in a colon), and the first after all of them. */
const rangeOf = (prefix: string): [string, string] => [prefix, `${prefix.slice(0, -1)};`];

/** Names of files (`nameOf`), or `any` where there are too many places to look at. */
type Names = readonly string[] | 'any';

/**
 * @description The names (`nameOf`) of the files a text may embed: those that a note with it would (`embedsOf`), and whatever else looks
 *   like an embed. A piece of a note doesn't say whether it began within a block of code, say.
 */
export function embeddedNames(text: string): Names {
	const { facts } = factsOf('x.md', text, true);
	if (showsAny(facts)) return 'any';
	const targets = namedIn(facts);
	let places = 0;
	for (const [, target] of text.matchAll(/!\[\[([^\]\n]+)/g)) {
		if (++places > PLACES_MAX) return 'any';
		targets.push(target);
	}
	// (What an image is called may have brackets itself, a file's name too, and a title may follow it: every place it could begin and end at.)
	for (const [, rest] of text.matchAll(/!\[(?!\[)(?=([^]{1,2000}))/g)) {
		if (++places > PLACES_MAX) return 'any';
		for (const address of rest.split(/\]\(\s*/, 5).slice(1)) {
			const line = rest.slice(rest.indexOf(address)).split('\n', 1)[0];
			for (const { index } of [...line.matchAll(ENDS)].slice(0, 6)) targets.push(line.slice(0, index).replace(/^</, ''));
		}
	}
	return namesOf(targets.flatMap((target) => [target, decoded(target)]));
}

/** The names of the files that a file's facts say it shows. */
export const namesInFacts = (facts: string): Names => (showsAny(facts) ? 'any' : namesOf(namedIn(facts)));

/** What stored facts say of the files a note shows, whether they could be read as a whole or not (unlike `embedsOf`). */
type Showing = { embeds?: string[]; shows?: string[] };
const showsAny = (facts: string): boolean => (JSON.parse(facts) as Showing).shows?.includes(SHOWS_ANY) ?? false;

function namedIn(facts: string): string[] {
	const { embeds = [], shows = [] } = JSON.parse(facts) as Showing;
	return [...embeds, ...shows].filter((target) => target !== SHOWS_ANY && !WEB.test(target));
}

const namesOf = (targets: readonly string[]): string[] =>
	[...new Set(targets.map(withoutDoubt).flatMap((target) => (WEB.test(target) ? [] : [nameOf(normaliseTarget(target)), nameOf(target.trim())])))].filter(Boolean);

const WEB = /^\s*[a-z][a-z\d+.-]*:\/\//i;
/** Where the address of an image may end. */
const ENDS = /[)>]|\s["'(]/g;

function decoded(target: string): string {
	try {
		return decodeURIComponent(target);
	} catch {
		// RECOVER: a name with a % of its own.
		return target;
	}
}

/**
 * @description The names embedded in an edit of a note that was refused.
 * @param reads - whether what is in the note counts too, as an edit can be part of an embed: only for somebody who may read it, and only
 *   where the edit goes on from what is there. Else whatever is called like a file in it counts.
 */
export function namesInEdit(segments: NoteSegments, fileId: string, parts: readonly (readonly [string, Uint8Array])[], reads: boolean): Names {
	const typed = parts.map(([, update]) => typedIn(update));
	const names = new Set<string>();
	// (Repeats count too.)
	let tried = 0;
	for (const pieces of reads ? [] : typed) {
		const loose = looseNames(pieces);
		loose.forEach((name) => names.add(name));
		if ((tried += loose.length) > TRIED_MAX) return 'any';
	}
	for (const text of [...typed.map((pieces) => pieces.join('')), ...(reads ? [segments.textWith(fileId, parts)] : [])]) {
		const found = embeddedNames(text);
		if (found === 'any') return found;
		found.forEach((name) => names.add(name));
	}
	return [...names];
}

/**
 * @description The names of files in a text, in an embed or not: its brackets and its name may have been written one after the other.
 *   A name may have dots, round brackets and `#` in it, so it's whatever begins with a word and ends with an ending.
 * @param pieces - as they were written
 */
export function looseNames(pieces: readonly string[]): string[] {
	const whole = pieces.join('');
	if (whole.length > LOOSE_MAX) return [];
	const names = new Set<string>();
	for (const run of new Set([whole, ...pieces].flatMap((piece) => piece.split(/\[\[|\]\]|[|\n]/)))) {
		const starts = [...run.matchAll(/(?<![^\s()[\]#])\S/g)].map(({ index }) => index);
		for (const { index, 0: ending } of run.matchAll(/\.\w+/g)) {
			const before = starts.filter((start) => start < index).slice(-WORDS_MAX);
			for (const start of before) names.add(run.slice(start, index + ending.length));
		}
	}
	return namesOf([...names].flatMap((name) => [name, decoded(name)])).filter(isFile);
}

/** The pieces of text that an update brings. */
function typedIn(update: Uint8Array): string[] {
	try {
		return Y.decodeUpdate(update).structs.flatMap((struct) => (struct instanceof Y.Item && struct.content instanceof Y.ContentString ? [struct.content.str] : []));
	} catch {
		// RECOVER: no update at all brings nothing.
		return [];
	}
}
