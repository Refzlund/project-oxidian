import { withoutDoubt } from '@oxidian/metadata';
import type { NoteRef } from './rows';
import type { Editor } from './sharing';
import type { Sql, SqlValue } from './sql';

/*
	──────────────────────────────
	  Attachments, once each
	──────────────────────────────
	When a note changes, who sees each attachment of its owner is worked out again (`Sharing.recompute`), as an embed counts for all
	of them. For nearly every one nothing comes of it. Which those are is kept here, so that they are passed over (`again`).

	→ KEY: why passing one over is the same as working it out. `recompute` of an attachment, with `EmbedAccess.settle` in it, goes by
	  1. its own rows, in the tables of `BY_FILE`;
	  2. people, rules and marks (`FOR_ALL`);
	  3. the notes that embed something of its name, and the other files of that name. For a change of its owner's or nobody's, only by
	     what each person has of those notes together, which `Asking.goesBy` puts in a text; for anybody else's by each one's rows;
	  4. whose change it is, so each has a list of its own (`Round`). Which note changed counts only for somebody else's change, and only
	     for the files it names: those are worked out each time;
	  5. the time, where a wait starts or starts anew.
	  All of that but the time is in the database. So one that was worked out and left every row as it was does so again until something
	  of 1, 2 or 3 is written, and, when it has a wait, until the clock moves (`Kept.at`).
	→ KEY: every write comes by here (`write`), so no change can forget to say so. One that doesn't show which file it is about counts
	  for all of them. A test holds the lists of tables below against what is read.
	→ NOTE: memory only. After a start, or a change that was undone (`forget`), each is worked out once more.
*/

/** A live attachment of somebody's. */
export interface Attachment {
	readonly id: string;
	readonly path: string;
	readonly owner: string;
	readonly scope: string;
	/** Where it comes among the others: by `path_key` first, as the database has them. */
	readonly key: string;
	readonly rowid: number;
	/** A note has embedded something since it's here (`files.embedded_ever`). */
	readonly embedded: boolean;
	/** The names it's found by (`nameOf`). */
	readonly names: readonly string[];
}

/** What was found for one that needn't be worked out again. */
interface Kept {
	/** `Asking.goesBy` then; null: every write about a file or note of its name counts. */
	goesBy: string | null;
	/** Only as long as the clock says this: a wait of its own starts anew with every change. Null: at any time. */
	at: number | null;
}

/** The attachments of one person, as they stand to the changes of one other, or their own. */
interface Round {
	owner: string;
	by: Editor;
	kept: Map<string, Kept>;
	/** What `Kept.goesBy` says, each text once. */
	texts: Map<string, string>;
	/** Those that are worked out each time. */
	open: Set<string>;
	/** Those that changed something the last time, at `now`: the next time may show that they only write what is there. */
	wrote: Set<string>;
	now: number;
	/** What was written since they were last gone through: files by id, and the names of those and of what they embed. */
	files: Set<string>;
	names: Set<string>;
}

/** What `again` asks of whoever works them out. */
export interface Asking {
	/** Whose change it counts as for a file. */
	by(id: string): Editor;
	/** Those `by` can say. */
	editors: readonly Editor[];
	/** The note that changed. */
	note: string;
	now: number;
	/** All that `workOut` goes by of other files, as text: the same text, the same outcome. Null: it can't be told. */
	goesBy(file: Attachment): string | null;
	workOut(file: Attachment, by: Editor): void;
}

/** The tables that hold rows about one file each, by its id. */
export const BY_FILE: ReadonlySet<string> = new Set(['files', 'access', 'embed_access', 'kept_closed', 'made_closed', 'agent_files', 'embeds']);
/** The others that access to an attachment goes by. */
export const FOR_ALL: ReadonlySet<string> = new Set(['people', 'rules', 'path_settings', 'meta']);
/** Those that only what others keep here goes by too: what is Private to agents (agent-privacy.ts). */
export const FOR_AGENTS: ReadonlySet<string> = new Set(['lifted_marks', 'lanes', 'lane_places']);
/** What `recompute` writes of an attachment itself. */
const OWN = ['access', 'embed_access', 'files'] as const;
/** So many lists are kept (`Round`), the last used ones: a vault has a few people, but any number of agents. */
const MOST_ROUNDS = 8;
/** Something is kept of so many files or names at most, as an object of Cloudflare's has little memory: past that it's asked for again. */
const MOST_KNOWN = 20_000;

export class Attachments {
	/** Every live attachment, by its owner. Read when first asked for, then kept up (`look`). */
	private byOwner: Map<string, Theirs> | null = null;
	private rounds: Round[] = [];
	/** The names a file has to do with: its own, and those its embeds end in. */
	private readonly namesOf = new Map<string, readonly string[]>();
	/** What others keep here: until something is written about a file, a name (`embeds`: which files or embeds have it), or that counts for all. */
	private readonly known = { files: new Map<string, Known>(), names: new Map<string, Known>(), embeds: new Map<string, Known>(), all: new Map<string, unknown>() as Known };
	/** Every write so far, and those that weren't about `file` itself, while one is worked out. */
	private writes = 0;
	private elsewhere = 0;
	private file: string | null = null;
	/** How often all that was found was let go of. */
	private forgotten = 0;

	/** @param sql - the database itself: what is written by way of it isn't seen here */
	constructor(private readonly sql: Sql) {}

	// ── What is written ──

	/** Makes a write, and lets go of all that went by what it changes. */
	write<T>(query: string, params: readonly SqlValue[], make: () => T): T {
		const { table, at } = subjectOf(query);
		this.writes++;
		const id = at === null ? null : params[at];
		if (!OWN.includes(table as never) || id !== this.file) this.elsewhere++;
		if (table && !BY_FILE.has(table)) {
			if (FOR_ALL.has(table) && !isBookkeeping(table, query, params)) this.forgetFindings();
			else if (FOR_AGENTS.has(table)) this.forgetKnown();
			return make();
		}
		if (!table || typeof id !== 'string') {
			this.forget();
			return make();
		}
		// (A file that is moved, or a note that embeds something else, has to do with other names before and after.)
		const names = table === 'files' || table === 'embeds';
		this.changed(id, names);
		if (names) this.namesOf.delete(id);
		const made = make();
		if (table === 'files') this.look(id);
		if (names) this.changed(id, names);
		return made;
	}

	/** Lets go of everything: what was read may never have been (a transaction undone). */
	forget(): void {
		this.byOwner = null;
		this.namesOf.clear();
		this.forgetFindings();
	}

	private forgetFindings(): void {
		this.forgotten++;
		this.rounds = [];
		this.forgetKnown();
	}

	/** Lets go of what others keep here. */
	forgetKnown(): void {
		this.known.files.clear();
		this.known.names.clear();
		this.known.embeds.clear();
		this.known.all.clear();
	}

	/** @param embeds - which files or embeds have a name may change by it */
	private changed(id: string, embeds: boolean): void {
		const names = this.names(id);
		this.known.files.delete(id);
		for (const name of names) {
			if (embeds) this.known.embeds.delete(name);
			this.changedName(name);
		}
		for (const round of this.rounds) round.files.add(id);
	}

	/** What embeds of a name mean is another now, or may be: those that go by it are looked at again. */
	changedName(name: string): void {
		this.known.names.delete(name);
		for (const round of this.rounds) round.names.add(name);
	}

	private names(id: string): readonly string[] {
		const known = this.namesOf.get(id);
		if (known) return known;
		const paths = this.sql.all<{ path: string }>('SELECT path FROM files WHERE file_id = ? UNION ALL SELECT target FROM embeds WHERE note_id = ?', id, id);
		const names = [...new Set(paths.flatMap(({ path }) => [nameOf(path), nameOf(withoutDoubt(path))]))];
		if (this.namesOf.size >= MOST_KNOWN) this.namesOf.clear();
		this.namesOf.set(id, names);
		return names;
	}

	// ── What is kept for others ──

	/** What `make` gives, kept until something is written about this file. */
	ofFile<T>(id: string, what: string, make: () => T): T {
		return keep(this.known.files, id, what, make);
	}

	/** A live file, as much of it as is needed of a note. */
	note(id: string): NoteRef | null {
		return this.ofFile(id, 'note', () => this.sql.all<NoteRef>('SELECT file_id, owner, path, scope FROM files WHERE file_id = ? AND deleted = 0', id)[0] ?? null);
	}

	/** What `make` gives, kept until something is written about a file of this name (`nameOf`), or a note that embeds one. */
	ofName<T>(name: string, what: string, make: () => T): T {
		return keep(this.known.names, name, what, make);
	}

	/** What `make` gives, kept until a file of this name is made, moved or deleted, or a note that embeds one is, or embeds something else. */
	ofEmbeds<T>(name: string, what: string, make: () => T): T {
		return keep(this.known.embeds, name, what, make);
	}

	/** What `make` gives, kept until people, rules or marks change. */
	ofAll<T>(what: string, make: () => T): T {
		return once(this.known.all as Map<string, T>, what, make);
	}

	// ── Somebody's attachments ──

	/** Somebody's live attachments, in the order of the database. */
	of(owner: string): readonly Attachment[] {
		return this.listOf(owner).all;
	}

	/** The live attachments of some names (`nameOf`), in the order of the database: one person's, or everybody's. */
	named(names: Iterable<string>, owner?: string): Attachment[] {
		const asked = [...new Set(names)];
		if (!asked.length) return [];
		this.byOwner ??= this.readAll();
		const lists = owner === undefined ? [...this.byOwner.values()] : [this.listOf(owner)];
		return asked.flatMap((name) => lists.flatMap(({ byName }) => [...(byName.get(name) ?? [])].filter((file) => nameOf(file.path) === name))).sort(byPlace);
	}

	private listOf(owner: string): Theirs {
		this.byOwner ??= this.readAll();
		return once(this.byOwner, owner, nobodys);
	}

	private readAll(): Map<string, Theirs> {
		const lists = new Map<string, Theirs>();
		for (const row of this.sql.all<BlobRow>(`SELECT ${COLUMNS} FROM files WHERE deleted = 0 AND kind = 'blob' ORDER BY path_key, rowid`)) {
			const list = once(lists, row.owner, nobodys);
			add(list, attachmentOf(row), list.all.length);
		}
		return lists;
	}

	/** A file's row was written: the lists have it as it is now. */
	private look(id: string): void {
		if (!this.byOwner) return;
		const row = this.sql.all<BlobRow>(`SELECT ${COLUMNS} FROM files WHERE file_id = ? AND deleted = 0 AND kind = 'blob'`, id)[0];
		const now = row ? attachmentOf(row) : null;
		for (const { all, byId, byName } of this.byOwner.values()) {
			const had = byId.get(id);
			if (!had) continue;
			if (now && same(had, now)) return;
			all.splice(placeOf(all, had), 1);
			byId.delete(id);
			for (const name of had.names) byName.get(name)?.delete(had);
		}
		if (!now) return;
		const list = this.listOf(now.owner);
		add(list, now, placeOf(list.all, now));
	}

	// ── Working them out again ──

	/** Works out again all of somebody's attachments, in their order, but for those that nothing would come of. */
	again(owner: string, asking: Asking): void {
		let last: Attachment | null = null;
		let forgotten: number;
		// (Once more from where it is, when all that was found is let go of on the way.)
		do {
			forgotten = this.forgotten;
			last = this.goThrough(owner, asking, last);
		} while (forgotten !== this.forgotten);
	}

	/** @returns the last one it came to, if that wasn't all of them */
	private goThrough(owner: string, asking: Asking, after: Attachment | null): Attachment | null {
		const { forgotten } = this;
		const rounds = asking.editors.map((by) => this.round(owner, by, asking.now));
		for (const round of rounds) this.lookAgain(round, asking);
		const { byId } = this.listOf(owner);
		const isNext = (file: Attachment | undefined, last: Attachment | null): file is Attachment => !!file && (!last || byPlace(file, last) > 0);
		const theirs = (round: Round) => [...round.open].filter((id) => asking.by(id) === round.by);

		let queue = rounds.flatMap(theirs).map((id) => byId.get(id)).filter((file) => isNext(file, after)).sort(byPlace);
		const queued = new Set(queue.map((file) => file.id));
		for (let i = 0; i < queue.length; i++) {
			const file = byId.get(queue[i].id);
			if (!file) continue;
			const by = asking.by(file.id);
			this.workOut(rounds.find((round) => round.by === by)!, file, asking);
			if (forgotten !== this.forgotten) return file;
			// What that changed may count for some that come after it. Those before it have had their turn, and wait for the next change.
			const more = rounds
				.flatMap((round) => this.lookAgain(round, asking).filter((id) => asking.by(id) === round.by && !queued.has(id)))
				.map((id) => byId.get(id))
				.filter((other) => isNext(other, file));
			if (!more.length) continue;
			for (const { id } of more) queued.add(id);
			queue = [...queue.slice(0, i + 1), ...[...queue.slice(i + 1), ...more].sort(byPlace)];
		}
		return null;
	}

	private round(owner: string, by: Editor, now: number): Round {
		let round: Round | undefined = this.rounds.find((r) => r.owner === owner && r.by === by);
		round ??= { owner, by, kept: new Map(), texts: new Map(), open: new Set(this.listOf(owner).byId.keys()), wrote: new Set(), now, files: new Set(), names: new Set() };
		this.rounds = [...this.rounds.filter((r) => r !== round), round].slice(-MOST_ROUNDS);
		if (round.now !== now) {
			round.now = now;
			round.wrote.clear();
			for (const [id, { at }] of round.kept) if (at !== null) this.reopen(round, id);
		}
		return round;
	}

	private reopen(round: Round, id: string): void {
		round.kept.delete(id);
		round.open.add(id);
	}

	/**
	 * Looks at what was written since: those that go by it are to be worked out again.
	 * @returns which those are, beside the ones that were already
	 */
	private lookAgain(round: Round, { goesBy, note }: Asking): string[] {
		const { byId, byName } = this.listOf(round.owner);
		const { files } = round;
		// The note that is changed counts apart for a file it names, when it isn't its owner who changes it (`workOut`).
		const names = isOwn(round) ? round.names : new Set([...round.names, ...this.names(note)]);
		if (files.size) round.files = new Set();
		if (round.names.size) round.names = new Set();

		const reopened: string[] = [];
		const reopen = (id: string) => {
			if (round.open.has(id)) return;
			this.reopen(round, id);
			reopened.push(id);
		};
		for (const id of files)
			if (byId.has(id)) reopen(id);
			else {
				round.open.delete(id);
				round.kept.delete(id);
			}
		for (const name of names)
			for (const file of byName.get(name) ?? []) {
				const kept = round.kept.get(file.id);
				if (kept && (kept.goesBy === null || kept.goesBy !== goesBy(file))) reopen(file.id);
			}
		return reopened;
	}

	private workOut(round: Round, file: Attachment, { note, now, goesBy, workOut }: Asking): void {
		// Written a second time at the same moment: compared, as a wait that starts anew is then the same wait.
		const before = round.wrote.has(file.id) ? this.stateOf(file.id) : null;
		const [writes, elsewhere] = [this.writes, this.elsewhere];
		this.file = file.id;
		try {
			workOut(file, round.by);
		} finally {
			this.file = null;
		}
		const quiet = this.writes === writes;
		if (!quiet && (this.elsewhere !== elsewhere || before === null || before !== this.stateOf(file.id))) {
			round.wrote.add(file.id);
			return;
		}
		if (!isOwn(round) && this.names(note).some((name) => file.names.includes(name))) return;
		const says = goesBy(file);
		if (says === null) return;
		// (Most have the same few texts: each is kept once.)
		const text = once(round.texts, says, () => says);
		round.files.delete(file.id);
		round.open.delete(file.id);
		round.kept.set(file.id, { goesBy: isOwn(round) ? text : null, at: quiet && !this.waits(file.id) ? null : now });
	}

	/** An attachment's own rows, as text. */
	private stateOf(id: string): string {
		return JSON.stringify(OWN.map((table) => this.sql.all(`SELECT * FROM ${table} WHERE file_id = ?`, id)));
	}

	/** Whether somebody waits for more of a file: a wait that is started anew at the same moment writes nothing. */
	private waits(id: string): boolean {
		return this.sql.all('SELECT 1 FROM embed_access WHERE file_id = ? AND loosen_at IS NOT NULL', id).length > 0;
	}
}

/** Whether the changes are nobody's, or by whose attachments they are. */
const isOwn = ({ owner, by }: Round): boolean => by === null || by === owner;

/** Somebody's attachments: in their order, by id, and by every name they're found by. */
interface Theirs {
	all: Attachment[];
	byId: Map<string, Attachment>;
	byName: Map<string, Set<Attachment>>;
}
const nobodys = (): Theirs => ({ all: [], byId: new Map(), byName: new Map() });

function add({ all, byId, byName }: Theirs, file: Attachment, at: number): void {
	all.splice(at, 0, file);
	byId.set(file.id, file);
	for (const name of file.names) once(byName, name, () => new Set<Attachment>()).add(file);
}

interface BlobRow {
	rowid: number;
	file_id: string;
	path: string;
	owner: string;
	scope: string;
	path_key: string;
	embedded_ever: number;
}
const COLUMNS = 'rowid AS rowid, file_id, path, owner, scope, path_key, embedded_ever';

function attachmentOf({ rowid, file_id: id, path, owner, scope, path_key: key, embedded_ever }: BlobRow): Attachment {
	// (Spelled as an embed of it is looked for by path and by name, and as embed-access.ts looks: accents may make a difference.)
	const lower = path.toLowerCase();
	return { id, path, owner, scope, key, rowid, embedded: !!embedded_ever, names: [...new Set([path, lower, baseName(path).toLowerCase()].map(nameOf))] };
}

const same = (a: Attachment, b: Attachment) => a.path === b.path && a.owner === b.owner && a.scope === b.scope && a.key === b.key && a.rowid === b.rowid && a.embedded === b.embedded;

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** What a path or an embed ends in, as files and embeds are matched by it: any capitals, and an accented letter however it's stored. */
export const nameOf = (path: string): string => baseName(path.normalize('NFC').toLowerCase());

const byPlace = (a: Attachment, b: Attachment) => byBytes(a.key, b.key) || a.rowid - b.rowid;

/** The first place in a list that isn't before a file. */
function placeOf(all: readonly Attachment[], file: Attachment): number {
	let [first, end] = [0, all.length];
	while (first < end) {
		const middle = (first + end) >> 1;
		if (byPlace(all[middle], file) < 0) first = middle + 1;
		else end = middle;
	}
	return first;
}

/** The order SQLite has texts in: by whole characters, where JavaScript goes by halves of the rarer ones. */
function byBytes(a: string, b: string): number {
	if (a === b) return 0;
	let i = 0;
	while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) i++;
	const [x, y] = [a, b].map((text) => (i < text.length ? text.charCodeAt(i) : -1));
	const isHalf = (code: number) => code >= 0xd800 && code < 0xe000;
	return isHalf(x) === isHalf(y) || x < 0xd800 || y < 0xd800 ? x - y : isHalf(x) ? 1 : -1;
}

/**
 * Whether a write is to a row of `meta` that has nothing to do with access: when to tell whom, or to clean up, which is written every few
 * seconds while agents work. One of its rows counts, that of the limits' first working out (embed-access.ts), and so does a write that
 * doesn't show which row it's to.
 */
function isBookkeeping(table: string, query: string, params: readonly SqlValue[]): boolean {
	if (table !== 'meta') return false;
	const [, named, given] = /(?:\(key, value\) VALUES \(|^DELETE FROM meta WHERE key = )(?:'(\w+)'|(\?))(?:, (?:\?|'[^']*')\))?$/.exec(query) ?? [];
	const key = given ? params[0] : named;
	return typeof key === 'string' && key !== COUNTS_IN_META;
}
export const COUNTS_IN_META = 'embed_access';

/** Which table a write is to ('' for one that isn't read), and which of its parameters is the id of the one file it's about; null: none is. */
function subjectOf(query: string): { table: string; at: number | null } {
	return once(subjects, query, () => {
		const table = /^\s*(?:INSERT(?: OR \w+)? INTO|REPLACE INTO|UPDATE(?: OR \w+)?|DELETE FROM)\s+(\w+)/i.exec(query)?.[1]?.toLowerCase() ?? '';
		const made = /INTO\s+\w+\s*\(([^)]*)\)\s*VALUES\s*\(([^)]*)\)/i.exec(query);
		if (made) {
			const at = made[1].split(',').findIndex((column) => /^\s*(file_id|note_id)\s*$/.test(column));
			return { table, at: at >= 0 && made[2].split(',').slice(0, at + 1).every((value) => value.trim() === '?') ? at : null };
		}
		if (/^\s*(INSERT|REPLACE)/i.test(query)) return { table, at: null };
		const [before, after] = query.split(/\bWHERE\s+(?:file_id|note_id)\s*=\s*(?=\?)/i);
		// (An OR would make it about others too.)
		return { table, at: after === undefined || /\bOR\b/i.test(after) ? null : before.split('?').length - 1 };
	});
}
const subjects = new Map<string, { table: string; at: number | null }>();

/** What a map has under a key, made when it has nothing. */
function once<T>(map: Map<string, T>, key: string, make: () => T): T {
	const known = map.get(key);
	if (known !== undefined) return known;
	const made = make();
	map.set(key, made);
	return made;
}

/** What is kept of one file or name, by what it is. */
type Known = Map<string, unknown>;
function keep<T>(all: Map<string, Known>, key: string, what: string, make: () => T): T {
	if (all.size >= MOST_KNOWN && !all.has(key)) all.clear();
	return once(once(all, key, () => new Map()) as Map<string, T>, what, make);
}
