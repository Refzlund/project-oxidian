import { loosens, loosest } from '@oxidian/access';
import { fileOf, isInDoubt, withoutDoubt } from '@oxidian/metadata';
import { classifyPath } from '@oxidian/paths';
import { LEVEL_ORDER, LIMITS, stricter, type Level, type SharingAccess } from '@oxidian/protocol';
import type { AgentPrivacy } from './agent-privacy';
import type { Attachments } from './attachments';
import { embedsOf } from './files';
import type { Meter } from './meter';
import type { ReadAhead } from './read-ahead';
import { getFile, type FileRow, type NoteRef } from './rows';
import { isShut, normaliseTarget, UNSEEN } from './sharing';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   Files that notes embed
	──────────────────────────────
	How far a file that notes embed is open to each other person at most, by those notes. `access` says what somebody has of
	it, as it says of any file (sharing.ts `recompute`); this is a limit on top of that, a row per file and person in
	`embed_access`, and what somebody gets is the stricter of the two (`Sharing.level`).

	- A note SURELY names the file that Obsidian shows for its embed (`meaning`). The file is as open as the loosest of the notes
	  that surely name it.
	- Where Obsidian could show one file or another, the note MAY name each of them, as may one that shows a file only perhaps
	  (metadata's `isInDoubt`). A file that no note surely names is no more open than the strictest of those that may.
	- A note in its first wait says nothing yet: a file that somebody doesn't have goes by the note once that is open to them, and
	  is open to them then. One that they have they keep meanwhile.

	What makes the limit stricter applies at once. What would lift it goes as for `access`: the owner's own change waits
	(`LIMITS.loosenQuietMs`), anybody else's is held until the owner shares the file, and nothing lifts it that leaves no note
	that surely names the file.

	→ KEY: a limit never opens anything: it can only take away from what `access` gives.
	→ KEY: a note is looked at as its owner has it. The files of others count for it only where its owner sees them: how open a
	  file is must tell nobody that there is another they may not see.
	→ KEY: which files have a name decides too, so when one comes, goes or is moved, or its owner sees one of somebody else's from
	  now on or no more, the others of its name are worked out again (`named`, `seen`).
	→ NOTE: files that are there at the update are worked out in steps after it (`step`). Until those are done, `limit` works out
	  each file as it is asked for.
	→ GOTCHA: an older server leaves the table as it is. What changes while one runs is worked out at the next change of an embed.
*/

/** The limit on one file for one person. */
interface Limit {
	file_id: string;
	person_id: string;
	/** They get no more than this. */
	level: Level;
	/** What it is lifted to at `loosen_at`, or, without that, once the notes it waits for are open to them; null: nothing waits. */
	pending: Level | null;
	loosen_at: number | null;
	/** It stays until the owner shares the file (`HELD`), or it is none (`KEEPS`). */
	held: number;
}

/** Somebody other than the owner would have lifted a limit. */
const HELD = 1;
/**
 * They keep what they had of a file though no note of its owner's gives it to them, as there is work of theirs in it (shown-later.ts): the
 * row stands until one does. By then they have it as anybody may, and closed after that it's closed to them too.
 */
const KEEPS = 2;
/** The one list of no notes, as what is found by a list is kept by it (`notesOf`). */
const NONE: readonly string[] = [];

/** The notes that name a file: those that surely do, and all that may. */
interface Naming {
	/** What they end in, as `plain` spells it. */
	name: string;
	sure: readonly NoteRef[];
	all: readonly NoteRef[];
}

/** What somebody has of a file now, and once what they still wait for is over: by the notes that name it, or by `access`. */
export interface NowAndSoon {
	now: Level;
	soon: Level;
}

/** A live file that a note can embed. */
interface Embeddable {
	id: string;
	/** Spelled as `plain` does. */
	path: string;
	/** Of the path as it is written: Obsidian takes the shortest. */
	length: number;
	owner: string;
}

/** What `EmbedAccess` reads of every attachment, deleted or not. */
type BlobRow = Pick<FileRow, 'file_id' | 'path' | 'scope' | 'deleted' | 'owner'>;
const BLOBS = "SELECT file_id, path, scope, deleted, owner FROM files WHERE kind = 'blob' AND scope = 'vault'";

/** An embed that ends in the name it's kept by. */
interface Embed {
	noteId: string;
	owner: string;
	/** The note's path, as `plain` spells it. */
	from: string;
	/** The link as it's written, spelled as `plain` does; null: it's in doubt, or what `embeds` keeps of it isn't in the note's facts now. */
	link: string | null;
	target: string;
}

/** The files of a name whose path ends so, shortest first, and in the order of their paths. */
interface Ending {
	files: Embeddable[];
	byPath: Embeddable[];
}

/** How somebody's notes find the files of a name: by an end of their path, and whether they have one. */
interface Finding {
	withEnd: (end: string) => Ending;
	has: (file: Embeddable) => boolean;
}

/** What the embeds in one person's notes that end in a file name mean, by the ids of those notes. */
interface Meanings {
	/** By the file they surely name. */
	sure: Map<string, string[]>;
	/** By an end of a path: they may name any file whose path ends so. */
	may: Map<string, string[]>;
}

/**
 * Once a step after the update has asked for this much (`Meter.asked`) it leaves the rest to the next, as every request runs one first. It
 * goes by that and not by a number of files, since one that many notes embed costs far more than another.
 */
const ASKED_PER_STEP = 20_000;

/** What this asks of the sharing service. */
export interface EmbedAccessHost {
	readonly agentPrivacy: AgentPrivacy;
	readonly attachments: Attachments;
	readonly ahead: ReadAhead;
	/** Everybody but a file's owner. */
	others(owner: string): string[];
	/** Whose change a note makes to a file it embeds, when the note is worked out again for `editor`'s. */
	changerOf(fileId: string, editor: string | symbol | null): string | symbol | null;
	/** What somebody has of a note. */
	ofNote(person: string, note: NoteRef): NowAndSoon;
	/** The most whoever is invited next gets of a file that somebody else's change took from its notes, until its owner shares it. */
	keptToCome(fileId: string): Level;
	/** Whether an access made a file. */
	madeBy(agentId: string, fileId: string): boolean;
	/** Of the notes that name a file, those that count for it. */
	naming(notes: readonly NoteRef[], file: Pick<FileRow, 'file_id'>): NoteRef[];
	/** What `access` has for somebody of a file. */
	gives(person: string, fileId: string): NowAndSoon;
	/** A file opens to somebody then: agents wait for it as long. `anew`: they were kept from it until now, and didn't only wait. */
	agentsWaitToo(fileId: string, until: number, anew: boolean): void;
	/** Somebody has a file from now on, or has it no longer. `was`: where it was when they last saw it. */
	tell(person: string, row: FileRow, has: boolean, was?: string): void;
}

/** What `settle` may be told of the change it's asked for. */
export interface Settling {
	/** They have no row in `access` yet: what is kept from the others is kept from them too. */
	joins?: boolean;
	/** The note whose change it is. One that doesn't name the file can't be what would lift the limit. */
	via?: string;
	/** The access whose change it is, when it made the file too. */
	maker?: string;
	/** Where the file was before the move that asks for this. */
	was?: string;
	naming?: Naming;
}

export class EmbedAccess {
	/** By file name, as `plain` spells it: the live files a note can embed. Read when first asked for, then kept up (`named`). */
	private files: Map<string, Map<string, Embeddable>> | null = null;
	/** The embeds that end in a file name, until one changes or its note is moved. */
	private readonly embeds = new Map<string, Embed[]>();
	/** What those mean, by whose notes they're in, until they or the files of that name change. */
	private readonly meanings = new Map<string, Map<string, Meanings>>();
	/** Whether anybody keeps a file (`KEEPS`); null until that's looked up. */
	private anyKept: boolean | null = null;
	/** Notes, while many files are worked out at once (`together`). */
	private read: { notes: Map<string, FileRow | null> } | null = null;
	/** Somebody sees a file from now on, or no more, and the embeds of its name haven't been looked at since (`seen`). */
	private readonly unseen: { person: string; name: string; fileId: string; had: boolean; by: string }[] = [];
	/** While what embeds meant before is worked out: whether somebody saw a file then, by both ids. */
	private readonly saw = new Map<string, boolean>();
	/** The file `named` was called for: it's at its new place, and who sees it there isn't worked out yet. */
	private moving: string | null = null;
	/** Whether every file that was there at the update has been worked out: null until it's looked up. */
	private done: boolean | null = null;
	/** The files that `step` still has to work out, by name, the next name last: null until it first runs. */
	private toDo: [name: string, fileIds: string[]][] | null = null;
	/** `step` failed: not again before the server restarts. */
	private stopped = false;

	constructor(
		private readonly sql: Sql,
		private readonly host: EmbedAccessHost,
		private readonly configDir: string,
		private readonly now: () => number
	) {}

	// ── What somebody gets ──

	/** Whether a file that was there at the update still has no limit for somebody, and would shut them out: `limit` says it meanwhile. */
	waitsForIts(row: FileRow, person: string): boolean {
		return !this.of(row.file_id, person) && this.limit(row, person) === 'hidden';
	}

	/** The most somebody other than its owner gets of a file. */
	limit(row: Pick<FileRow, 'file_id' | 'owner' | 'path' | 'scope'>, person: string): Level {
		if (row.scope !== 'vault' || this.isNote(row)) return 'edit';
		return this.host.ahead.limit(row.file_id, person) ?? (this.finished() ? 'edit' : this.byNotes(this.naming(row), person).soon);
	}

	/** What the notes that name a file leave of it to whoever is invited next: `ofNote` says what they would have of a note. */
	byNotesToCome(row: FileRow, ofNote: (note: NoteRef) => Level, { sure, all } = this.naming(row)): Level {
		return this.isNote(row) || !all.length ? 'edit' : sure.length ? loosest(sure.map(ofNote)) : strictest(all.map(ofNote));
	}

	/** The most they get of it: that, and no more than what it's kept to for those who are here. */
	limitToCome(row: FileRow, ofNote: (note: NoteRef) => Level): Level {
		if (this.isNote(row)) return 'edit';
		const naming = this.naming(row);
		return stricter(this.byNotesToCome(row, ofNote, naming), this.toOthers(row.file_id, naming));
	}

	// ── What changes it ──

	/**
	 * Works a file's limit for somebody out again, before what they have of it in `access` is.
	 * @param gives - what `access` has, or is about to have. No limit is noted that takes nothing from that: it's asked again before
	 *   `access` has more
	 * @param editor - whose change it is; null: nobody's
	 */
	settle(row: FileRow, person: string, gives: NowAndSoon, editor: string | symbol | null, { joins, via, maker, was, naming = this.naming(row) }: Settling = {}): void {
		let had = this.of(row.file_id, person);
		if (!had && !naming.all.length && !joins && this.host.keptToCome(row.file_id) === 'edit') return;
		const by = this.byNotes(naming, person);
		if (had?.held === KEEPS) {
			// (Until its owner's notes name it again, as after it was moved, nothing of theirs says anything of it.)
			if (by.now === 'hidden' || !naming.all.length) return;
			this.forget(person, row.file_id);
			had = null;
		}
		const to = (level: Level, more: Partial<Pick<Limit, 'pending' | 'loosen_at' | 'held'>> = {}) => this.set(row, person, { level, pending: null, loosen_at: null, held: 0, ...more }, was);
		if (!had) {
			// What they have already stays theirs. More of a file that is kept from whoever is invited next waits for its owner's share.
			const most = joins ? this.toOthers(row.file_id, naming) : loosest([gives.now, this.host.keptToCome(row.file_id)]);
			const level = stricter(gives.now === 'hidden' ? by.now : by.soon, most);
			if (!loosens(level, gives.soon)) return;
			if (loosens(most, by.soon)) to(level, { held: naming.sure.length ? HELD : 0 });
			else to(level, { pending: loosens(level, by.soon) ? by.soon : null });
			return;
		}

		const { level, pending } = had;
		if (loosens(by.soon, level)) return to(by.soon);
		if (!loosens(level, by.soon)) return to(level);
		if (had.held) return;
		const opens = loosens(level, by.now);
		// An access may put a file it made in a note while that one waits: else a note closed it. Nor may it when another note closes it:
		// one that is still in its own wait may be closed yet, but for one the access made too.
		const itsOwn = maker !== undefined && pending !== null && naming.all.every((note) => {
			const has = this.ofNote(person, note);
			return note.file_id === via || has.now !== 'hidden' || (has.soon !== 'hidden' && this.host.madeBy(maker, note.file_id));
		});
		// (Whoever has it already gets more of it by a move that no device saw as by any: sharing.ts.)
		const byOther = editor !== null && editor !== row.owner && !itsOwn && !(editor === UNSEEN && level !== 'hidden');
		/** Somebody else puts the file in a note: that note counts no more later than now. */
		const theirs = byOther && via !== undefined && naming.sure.some((note) => note.file_id === via);
		const quietly = { pending: by.now, loosen_at: this.now() + LIMITS.loosenQuietMs };
		if (pending !== null && had.loosen_at === null) {
			// It waits for the notes that name it.
			if (theirs || (opens && byOther)) return to(level, { held: HELD });
			if (opens && editor !== null) return to(level, quietly);
			if (opens) return to(stricter(by.now, pending));
			return to(level, { pending: byOther ? stricter(pending, by.soon) : by.soon });
		}
		if (!naming.sure.length) return to(level);
		if (byOther) {
			if (pending === null && (opens || theirs || via === undefined)) to(level, { held: HELD });
			return;
		}
		to(level, opens ? quietly : {});
	}

	/**
	 * A file came, went or was moved: the others of its names are worked out again, as embeds may mean another of them now. Asked once
	 * it's so. The file itself comes after that, by whoever knows where it was; and then `arrived`, as others may not see it any more.
	 * @param was - where it was until now; null: nowhere
	 */
	named(fileId: string, was: string | null, editor: string | null): void {
		const row = getFile(this.sql, fileId);
		if (!row) return;
		const at = (place: FileRow) => (this.canBeEmbedded(place) ? embeddable(place) : null);
		const [before, now] = [was === null ? null : at({ ...row, path: was, deleted: 0 }), at(row)];
		this.together(() => {
			for (const name of new Set([before, now].flatMap((file) => (file ? [baseName(file.path)] : [])))) {
				const files = this.ofName(name);
				const lay = (file: Embeddable | null) => {
					files.delete(fileId);
					if (file && baseName(file.path) === name) files.set(fileId, file);
					this.drop(name);
				};
				// (What is in memory may be from just now, with the change in it, or from before.)
				lay(before);
				this.changing(name, editor, () => {
					lay(now);
					this.moving = fileId;
				});
			}
		}, () => (this.moving = null));
	}

	/** A file that was moved has been worked out again: whoever still sees it has it at its new place from now on. */
	arrived(row: FileRow): void {
		const name = baseName(plain(row.path));
		this.drop(name);
		for (const person of new Set(this.embedsOf(name).map((embed) => embed.owner))) if (person !== row.owner && this.sees(person, row.file_id)) this.seen(person, row, true);
	}

	/** Somebody sees a file of somebody else's from now on, or no more: what their notes embed may mean another file of theirs by that. */
	seen(person: string, row: FileRow, has: boolean): void {
		const name = baseName(plain(row.path));
		if (!this.embedsOf(name).some((embed) => embed.owner === person)) return;
		this.together(() => this.unseen.push({ person, name, fileId: row.file_id, had: !has, by: row.owner }));
	}

	/** Somebody has other files of these names as their own from now on: what their notes embed is looked at anew, for all they have of those. */
	tookOver(person: string, paths: readonly string[], by: string): void {
		this.together(() => {
			for (const name of new Set(paths.map((path) => baseName(plain(path))))) {
				if (!this.embedsOf(name).some((embed) => embed.owner === person)) continue;
				for (const { id, owner } of [...this.ofName(name).values()]) if (owner === person) this.settleAll(getFile(this.sql, id)!, by);
			}
		});
	}

	/** Changes what embeds that end in a name mean, and works out again the files that makes a difference to: all, or one person's. */
	private changing(name: string, editor: string | symbol | null, change: () => void, whose?: string): void {
		const owners = [...new Set(this.embedsOf(name).map((embed) => embed.owner))].filter((owner) => whose === undefined || owner === whose);
		const means = () => new Map(owners.map((owner) => [owner, this.meaningsOf(name, owner)]));
		const before = means();
		change();
		this.drop(name, whose);
		const after = means();
		const ends = new Map(owners.map((owner) => {
			const [was, is] = [before.get(owner)!.may, after.get(owner)!.may];
			return [owner, [...new Set([...was.keys(), ...is.keys()])].filter((end) => !same(was.get(end), is.get(end)))];
		}));
		for (const { id, path, owner } of [...this.ofName(name).values()]) {
			if (id === this.moving || !ends.has(owner)) continue;
			if (ends.get(owner)!.some((end) => path.endsWith(end)) || !same(before.get(owner)!.sure.get(id), after.get(owner)!.sure.get(id))) this.settleAll(getFile(this.sql, id)!, editor);
		}
	}

	/** Looks again at what the notes of those mean who see a file now or no more: all changes at once, as each alone may make no difference. */
	private lookAgain(): void {
		for (let next = this.unseen[0]; next; next = this.unseen[0]) {
			const { person, name, by } = next;
			const theirs = this.unseen.filter((u) => u.person === person && u.name === name);
			for (const u of theirs) {
				this.unseen.splice(this.unseen.indexOf(u), 1);
				const key = `${person} ${u.fileId}`;
				if (!this.saw.has(key)) this.saw.set(key, u.had);
			}
			this.drop(name, person);
			this.changing(name, by, () => this.saw.clear(), person);
		}
	}

	/** A note's embeds are about to change, or to be looked for from elsewhere as the note is moved. */
	embedding(noteId: string, targets: readonly string[] = []): void {
		this.embeddingAs([...this.host.agentPrivacy.embedsIn(noteId), ...targets].map((target) => baseName(plain(withoutDoubt(target)))));
	}

	/** Embeds that end in these names are about to change. */
	embeddingAs(names: readonly string[]): void {
		for (const name of names) {
			this.embeds.delete(name);
			this.drop(name);
		}
	}

	/** What embeds of a name mean is worked out anew when it's asked for next: all, or in one person's notes. */
	private drop(name: string, whose?: string): void {
		if (whose === undefined) this.meanings.delete(name);
		else this.meanings.get(name)?.delete(whose);
		this.host.attachments.changedName(name);
	}

	/** What is kept in memory may never have been (a transaction undone), or be another's now: read again when asked for. */
	forgetNames(): void {
		this.files = null;
		this.embeds.clear();
		this.meanings.clear();
	}

	/** A note was worked out again that `recompute` doesn't follow up itself: one kept as a whole file. */
	noteChanged(note: FileRow, editor: string | symbol | null): void {
		const names = new Set(this.host.agentPrivacy.embedsIn(note.file_id).map((target) => baseName(plain(withoutDoubt(target)))));
		this.together(() => {
			for (const name of names) for (const { id, owner } of [...this.ofName(name).values()]) if (owner === note.owner) this.settleAll(getFile(this.sql, id)!, this.host.changerOf(id, editor), { via: note.file_id });
		});
	}

	/** Whether a file's owner is offered to share it with somebody only its limit holds it from: once a note that person can read surely names it. */
	offers(row: FileRow, person: string): boolean {
		return this.of(row.file_id, person)?.held === HELD && this.host.gives(person, row.file_id).now !== 'hidden' && this.naming(row).sure.some((note) => this.ofNote(person, note).now !== 'hidden');
	}

	/** Its owner shares a file as it is now: nothing is held of before, and it goes by the notes that name it now. */
	release(row: FileRow): void {
		const naming = this.naming(row);
		for (const { person_id } of this.sql.all<Limit>('SELECT * FROM embed_access WHERE file_id = ? AND held != ?', row.file_id, KEEPS))
			this.set(row, person_id, { level: this.byNotes(naming, person_id).soon, pending: null, loosen_at: null, held: 0 });
	}

	/** Somebody has a file, and goes on having it as it is (`KEEPS`), unless a limit on it waits for something. */
	keep(row: FileRow, person: string): void {
		const had = this.of(row.file_id, person);
		if (had && (had.held || had.pending !== null)) return;
		this.anyKept = true;
		this.sql.run(
			'INSERT OR REPLACE INTO embed_access (file_id, person_id, level, pending, loosen_at, held) VALUES (?, ?, ?, NULL, NULL, ?)',
			row.file_id, person, had?.level ?? 'edit', KEEPS
		);
	}

	/** Whether they do. */
	keeps(fileId: string, person: string): boolean {
		return this.of(fileId, person)?.held === KEEPS;
	}

	/** All that somebody keeps. */
	keptBy(person: string): string[] {
		// (Hardly any vault has some: whether this one does is looked up once.)
		this.anyKept ??= this.sql.all('SELECT 1 FROM embed_access WHERE held = ? LIMIT 1', KEEPS).length > 0;
		return this.anyKept ? this.sql.all<{ file_id: string }>('SELECT file_id FROM embed_access WHERE person_id = ? AND held = ?', person, KEEPS).map((row) => row.file_id) : [];
	}

	/** Somebody is no longer in the vault, or took a file over. */
	forget(person: string, fileId?: string): void {
		if (fileId === undefined) this.sql.run('DELETE FROM embed_access WHERE person_id = ?', person);
		else this.sql.run('DELETE FROM embed_access WHERE file_id = ? AND person_id = ?', fileId, person);
	}

	// ── Time ──

	/** Lifts what is due, each as it's worked out by then. Returns how many files somebody has from now on. */
	tick(): number {
		const due = this.sql.all<Limit>('SELECT * FROM embed_access WHERE loosen_at IS NOT NULL AND loosen_at <= ?', this.now());
		let opened = 0;
		for (const had of due) {
			this.sql.tx(() => {
				const row = getFile(this.sql, had.file_id);
				const naming = row && !row.deleted ? this.naming(row) : null;
				const now = naming?.sure.length ? this.byNotes(naming, had.person_id).now : 'hidden';
				const level = stricter(now, had.pending ?? had.level);
				if (!row || !loosens(had.level, level)) {
					this.sql.run('UPDATE embed_access SET pending = NULL, loosen_at = NULL WHERE file_id = ? AND person_id = ?', had.file_id, had.person_id);
					return;
				}
				this.set(row, had.person_id, { level, pending: null, loosen_at: null, held: 0 });
				if (had.level === 'hidden' && this.host.gives(had.person_id, had.file_id).now !== 'hidden') opened++;
			});
		}
		return opened;
	}

	/** When `tick` or `step` next has work. */
	nextDue(): number | null {
		if (!this.stopped && !this.finished()) return this.now();
		return this.sql.all<{ t: number | null }>('SELECT MIN(loosen_at) AS t FROM embed_access WHERE loosen_at IS NOT NULL')[0]?.t ?? null;
	}

	/**
	 * @description Works out the next files that were there at the update: where it has got to is kept in `meta`, so that a restart goes on
	 *   from there. Never throws, as every request runs it first: if it can't go on it stops until the server starts again, and
	 *   `limit` works each file out as it is asked for.
	 * @param meter - counts what has been asked for
	 * @param enough - once this much has been, the other names are for the next step
	 * @returns whether there was anything to do
	 */
	step(meter: Pick<Meter, 'asked'>, enough = ASKED_PER_STEP): boolean {
		if (this.stopped || this.finished()) return false;
		try {
			this.done = this.sql.tx(() => {
				const last = this.host.agentPrivacy.withoutAsking(() => this.nextNames(meter, enough));
				// Written with it, so that no restart comes between.
				if (last) this.host.agentPrivacy.compareAll();
				return last;
			});
		} catch (e) {
			// REPORT: a bug here must not end a request.
			console.error('[oxidian-server] working out the files that notes embed stopped until the server restarts', e);
			this.stopped = true;
		}
		return true;
	}

	/**
	 * The files of a name all at once: which of them an embed means turns on who sees the others, and on no file of another name. So it makes
	 * no difference where a step ends.
	 * @returns whether those were the last
	 */
	private nextNames(meter: Pick<Meter, 'asked'>, enough: number): boolean {
		this.toDo ??= this.stillToDo();
		const until = meter.asked + enough;
		let reached = '';
		while (this.toDo.length && meter.asked < until) {
			const [name, fileIds] = this.toDo.pop()!;
			this.together(() => {
				for (const id of fileIds) this.settleAll(getFile(this.sql, id)!, null);
			});
			reached = name;
		}
		this.sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('embed_access', ?)", this.toDo.length ? `${REACHED}${reached}` : 'done');
		return !this.toDo.length;
	}

	/** Those with a name that notes embed. Files that come later are worked out then, and so are those that are first embedded later. */
	private stillToDo(): [name: string, fileIds: string[]][] {
		const reached = this.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'embed_access'")[0]?.value.slice(REACHED.length) ?? '';
		const files = new Map<string, string[]>();
		const rows = this.sql.all<BlobRow>(BLOBS);
		// A large vault's files are read once for both.
		this.files ??= this.byName(rows);
		for (const { file_id, path } of rows) {
			const name = baseName(plain(path));
			if (name > reached && this.host.agentPrivacy.embeddedAs(name).length) addTo(files, name, file_id);
		}
		return [...files].sort(([a], [b]) => (a < b ? 1 : -1));
	}

	/** Whether every file that was there at the update has its limits. */
	finished(): boolean {
		return (this.done ??= this.sql.all("SELECT 1 FROM meta WHERE key = 'embed_access' AND value = 'done'").length > 0);
	}

	// ── How it is worked out ──

	/**
	 * Works out many files, reading each note and what somebody has of it once: nothing done here changes that. Then what `seen` was
	 * called for meanwhile.
	 * @param after - done at the end whatever happens
	 */
	private together<T>(work: () => T, after?: () => void): T {
		if (this.read) {
			try {
				return work();
			} finally {
				after?.();
			}
		}
		this.read = { notes: new Map() };
		try {
			const done = work();
			this.lookAgain();
			return done;
		} finally {
			this.read = null;
			this.unseen.length = 0;
			this.saw.clear();
			after?.();
		}
	}

	/** Reads the limits on many files at once: until every one has its own they are worked out for it, each note once. */
	reading<T>(work: () => T): T {
		return this.finished() ? work() : this.together(work);
	}

	/** Works a file out again for everybody. */
	settleAll(row: FileRow, editor: string | symbol | null, more: Settling = {}): void {
		if (this.isNote(row)) return;
		const naming = this.naming(row);
		if (!naming.all.length && !this.sql.all('SELECT 1 FROM embed_access WHERE file_id = ? LIMIT 1', row.file_id).length) return;
		for (const person of this.host.others(row.owner)) this.settle(row, person, this.host.gives(person, row.file_id), editor, { ...more, naming });
	}

	private byNotes({ name, sure, all }: Naming, person: string): NowAndSoon {
		const [notes, pick, most]: [readonly NoteRef[], (levels: Level[]) => Level, Level] = sure.length ? [sure, loosest, 'edit'] : [all, strictest, 'hidden'];
		// (Many files may go by the same notes.)
		const lists = this.host.attachments.ofName(name, `by notes ${person}`, () => new WeakMap<readonly NoteRef[], NowAndSoon>());
		const known = lists.get(notes);
		if (known) return known;
		let has: NowAndSoon | null = null;
		for (const note of notes) {
			const { now, soon } = this.ofNote(person, note);
			has = has ? { now: pick([has.now, now]), soon: pick([has.soon, soon]) } : { now, soon };
			// The rest can't change it any more.
			if (has.now === most && has.soon === most) break;
		}
		has ??= { now: 'edit', soon: 'edit' };
		lists.set(notes, has);
		return has;
	}

	/** What `settle` goes by of other files, for a change of a file's owner or nobody's, as text (`Asking.goesBy`). */
	goesBy(row: Pick<FileRow, 'file_id' | 'owner' | 'path'>, others: readonly string[]): string {
		const naming = this.naming(row);
		const has = others.map((person) => this.byNotes(naming, person));
		return [naming.sure.length ? 'sure' : naming.all.length ? 'may' : 'none', ...has.map(({ now, soon }) => `${now} ${soon}`)].join();
	}

	/** What somebody has of a note. */
	private ofNote(person: string, note: NoteRef): NowAndSoon {
		return this.host.ofNote(person, note);
	}

	/** The notes that name a file (see the section above). */
	naming(row: Pick<FileRow, 'file_id' | 'owner' | 'path'>): Naming {
		const path = plain(row.path);
		const name = baseName(path);
		const { sure, may } = this.meaningsOf(name, row.owner);
		const counting = (ids: readonly string[]) => {
			const notes = this.notesOf(name, ids);
			const some = this.host.naming(notes, row);
			// (The same list, for what is kept by it.)
			return some.length === notes.length ? notes : some;
		};
		const surely = counting(sure.get(row.file_id) ?? NONE);
		const lists = [surely, ...[...may].flatMap(([end, ids]) => (path.endsWith(end) ? [counting(ids)] : []))].filter((notes) => notes.length);
		return { name, sure: surely, all: lists.length === 1 ? lists[0] : lists.flat() };
	}

	/** Whether a note surely names a file, whatever it counts for (`EmbedAccessHost.naming`). */
	surelyNames(noteId: string, row: Pick<FileRow, 'file_id' | 'owner' | 'path'>): boolean {
		return this.meaningsOf(baseName(plain(row.path)), row.owner).sure.get(row.file_id)?.includes(noteId) ?? false;
	}

	/** The live notes of a list of `Meanings`: many files may have the same one. */
	private notesOf(name: string, ids: readonly string[]): NoteRef[] {
		const lists = this.host.attachments.ofEmbeds(name, 'lists', () => new Map<readonly string[], NoteRef[]>());
		const known = lists.get(ids);
		if (known) return known;
		const notes = [...new Set(ids)].flatMap((id) => this.host.attachments.note(id) ?? []);
		lists.set(ids, notes);
		return notes;
	}

	/** A live note. */
	private note(id: string): FileRow | null {
		const known = this.read?.notes.get(id);
		if (known !== undefined) return known;
		const row = getFile(this.sql, id);
		const note = row && !row.deleted ? row : null;
		this.read?.notes.set(id, note);
		return note;
	}

	private embedsOf(name: string): Embed[] {
		const known = this.embeds.get(name);
		if (known) return known;
		const embeds = this.host.agentPrivacy.embeddedAs(name).flatMap(({ noteId, target, inDoubt }): Embed[] => {
			const note = this.note(noteId);
			if (!note) return [];
			const embed = { noteId, owner: note.owner, from: plain(note.path), target };
			if (inDoubt) return [{ ...embed, link: null }];
			// As it's written: `embeds` keeps it without its `./` or `/`.
			const named = embedsOf(note.facts ?? '{}').filter((e) => plain(normaliseTarget(withoutDoubt(e))) === target);
			// (A note that can't be read has all in doubt, those it surely showed before too: `goesOnShowing`.)
			const written = new Set((named.some((e) => !isInDoubt(e)) ? named.filter((e) => !isInDoubt(e)) : named).map((e) => plain(fileOf(withoutDoubt(e)))));
			return written.size ? [...written].map((link) => ({ ...embed, link })) : [{ ...embed, link: null }];
		});
		this.embeds.set(name, embeds);
		return embeds;
	}

	/** @param owner - whose notes: they name files of theirs alone (`meaning`) */
	private meaningsOf(name: string, owner: string): Meanings {
		const known = this.meanings.get(name)?.get(owner);
		if (known) return known;
		const meanings: Meanings = { sure: new Map(), may: new Map() };
		const { withEnd, has } = this.filesOf(name, owner);
		for (const embed of this.embedsOf(name)) {
			if (embed.owner !== owner) continue;
			const means = this.meaning(embed, withEnd, has);
			if (means) addTo('sure' in means ? meanings.sure : meanings.may, 'sure' in means ? means.sure : means.may, embed.noteId);
		}
		const byOwner = this.meanings.get(name) ?? new Map<string, Meanings>();
		this.meanings.set(name, byOwner.set(owner, meanings));
		return meanings;
	}

	/** The files that somebody's notes surely show by embeds that end in a name, whoever's they are. Of several that are as near, their own. */
	shownBy(person: string, name: string): Set<string> {
		const { withEnd, has } = this.filesOf(name, person);
		const shown = new Set<string>();
		for (const { owner, from, link } of this.embedsOf(name)) {
			if (owner !== person || link === null) continue;
			const files = this.pointsAt(from, link, withEnd, has)?.files ?? [];
			const own = files.filter((file) => file.owner === person);
			for (const file of own.length ? own : files) shown.add(file.id);
		}
		return shown;
	}

	/** Whose notes have embeds that end in a name. */
	embeddersOf(name: string): Set<string> {
		return new Set(this.embedsOf(name).map((embed) => embed.owner));
	}

	private filesOf(name: string, owner: string): Finding {
		const ending = new Map<string, Ending>();
		const withEnd = (end: string) => {
			const known = ending.get(end);
			if (known) return known;
			const files = [...this.ofName(name).values()].filter((file) => file.path.endsWith(end)).sort(shorter);
			const found = { files, byPath: [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) };
			ending.set(end, found);
			return found;
		};
		const seen = new Map<string, boolean>();
		/** Whether they have a file. Many embeds come by the same ones: each is asked once. */
		const has = (file: Embeddable) => {
			if (file.owner === owner) return true;
			const sees = seen.get(file.id) ?? this.sees(owner, file.id);
			seen.set(file.id, sees);
			return sees;
		};
		return { withEnd, has };
	}

	/**
	 * What Obsidian shows for an embed, of the files its note's owner has: the one at that path, from the note's folder for one that
	 * starts with `./` or `../`, else from the top of the vault; or, when nothing is there and it doesn't start with `/`, one whose path
	 * ends so: of those under the note's folder first, then of all, the one with the shortest path.
	 * @returns the file it surely is; or, where there are two alike, or it is somebody else's, the end of a path that says which it may
	 *   be; null when it's none
	 */
	private meaning({ owner, from, link, target }: Embed, withEnd: Finding['withEnd'], has: Finding['has']): { sure: string } | { may: string } | null {
		if (link === null) return { may: target.replace(/^(\.\.\/)+/, '') };
		const found = this.pointsAt(from, link, withEnd, has);
		if (!found) return null;
		return found.files.length === 1 && found.files[0].owner === owner ? { sure: found.files[0].id } : { may: found.path };
	}

	/** The file that a link in a note points at, and its path as the link has it; more than one where several lie at one path. */
	private pointsAt(from: string, link: string, withEnd: Finding['withEnd'], has: Finding['has']): { files: Embeddable[]; path: string } | null {
		const folders = from.split('/').slice(0, -1);
		let [under, path] = [folders.join('/'), link.replace(/^\//, '')];
		if (/^\.\.?\//.test(link)) {
			const parts = link.replace(/^\.\//, '').split('/');
			while (parts[0] === '..') {
				parts.shift();
				folders.pop();
			}
			under = folders.map((folder) => `${folder}/`).join('');
			path = under + parts.join('/');
		}

		const { files, byPath } = withEnd(path);
		const there = startingWith(byPath, path).filter((file) => file.path === path && has(file));
		if (!there.length && link.startsWith('/')) return null;
		// Two at one path are somebody's each: they see the later one with its owner's name added.
		const first = there.length ? there : (nearest(startingWith(byPath, under).sort(shorter), has) ?? nearest(files, has));
		return first ? { files: first, path } : null;
	}

	/** Whether somebody has a file of somebody else's, by what is stored. */
	private sees(person: string, fileId: string): boolean {
		const saw = this.saw.get(`${person} ${fileId}`);
		if (saw !== undefined) return saw;
		// (Where it's going they may not see it. If they do, `arrived` says so.)
		if (fileId === this.moving) return false;
		return this.host.gives(person, fileId).now !== 'hidden' && this.of(fileId, person)?.level !== 'hidden';
	}

	/** The live files of a name that a note can embed, whoever's. */
	private ofName(name: string): Map<string, Embeddable> {
		this.files ??= this.byName(this.sql.all<BlobRow>(`${BLOBS} AND deleted = 0`));
		return this.filesNamed(this.files, name);
	}

	private byName(rows: readonly BlobRow[]): Map<string, Map<string, Embeddable>> {
		const files = new Map<string, Map<string, Embeddable>>();
		for (const row of rows) if (this.canBeEmbedded(row)) this.filesNamed(files, baseName(plain(row.path))).set(row.file_id, embeddable(row));
		return files;
	}

	private filesNamed(all: Map<string, Map<string, Embeddable>>, name: string): Map<string, Embeddable> {
		const files = all.get(name) ?? new Map<string, Embeddable>();
		all.set(name, files);
		return files;
	}

	/** Not a note, nor a file in a folder Obsidian doesn't show. */
	private canBeEmbedded(row: Pick<FileRow, 'path' | 'scope' | 'deleted'>): boolean {
		return !row.deleted && row.scope === 'vault' && !this.isNote(row) && !`/${row.path}`.includes('/.');
	}

	/** What a file is kept to for somebody who joins, by what it is kept to for the others: held, or without a note that surely names it. */
	private toOthers(fileId: string, { sure }: Naming): Level {
		const limits = this.sql.all<Limit>('SELECT * FROM embed_access WHERE file_id = ?', fileId).filter((l) => l.held || (!sure.length && l.pending === null));
		return limits.reduce<Level>((level, l) => stricter(level, l.level), this.host.keptToCome(fileId));
	}

	private of(fileId: string, person: string): Limit | null {
		return this.sql.all<Limit>('SELECT * FROM embed_access WHERE file_id = ? AND person_id = ?', fileId, person)[0] ?? null;
	}

	/** Stores a limit, and tells of it when it takes the file from somebody or gives it to them. `last`: where it was when they last saw it. */
	private set(row: FileRow, person: string, to: Omit<Limit, 'file_id' | 'person_id'>, last?: string): void {
		const had = this.of(row.file_id, person);
		if (had && had.level === to.level && had.pending === to.pending && had.loosen_at === to.loosen_at && had.held === to.held) return;
		const [before, has] = [had?.level ?? 'edit', to.level].map((level) => level !== 'hidden');
		// Its owner's agents have what others only wait for, as `Sharing.change` has it.
		const [was, is] = [!!had && isShut(had), isShut(to)];
		if (before !== has || was !== is) this.host.agentPrivacy.turning(row.file_id);
		if (to.level === 'edit') this.forget(person, row.file_id);
		else this.sql.run(
			`INSERT INTO embed_access (file_id, person_id, level, pending, loosen_at, held) VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT (file_id, person_id) DO UPDATE SET level = excluded.level, pending = excluded.pending,
			 loosen_at = excluded.loosen_at, held = excluded.held`,
			row.file_id, person, to.level, to.pending, to.loosen_at, to.held
		);
		if (!is && to.loosen_at !== null) this.host.agentsWaitToo(row.file_id, to.loosen_at, was);
		if (before !== has && !row.deleted) this.host.tell(person, row, has, last);
	}

	private isNote(row: Pick<FileRow, 'path'>): boolean {
		return classifyPath(row.path, { configDir: this.configDir }) === 'note';
	}
}

/**
 * What the owner is shown somebody has of a file: a row of `access` and its limit together, now and once both waits are over.
 * @param offered - whether that limit is held and the owner is offered to share the file (`EmbedAccess.offers`)
 */
export function atMost(has: { person_id: string } & Omit<Limit, 'file_id' | 'person_id'>, most: Pick<Limit, 'level' | 'pending' | 'loosen_at'>, offered: boolean): SharingAccess {
	const level = stricter(has.level, most.level);
	const later = stricter(has.pending ?? has.level, most.pending ?? most.level);
	const waits = loosens(level, later);
	const until = Math.max(has.pending ? (has.loosen_at ?? 0) : 0, most.pending ? (most.loosen_at ?? 0) : 0);
	return { person: has.person_id, level, pending: waits ? later : null, loosenAt: waits && until ? until : null, held: !!has.held || offered };
}

/** What `meta` has of the update before the name it has got to. */
const REACHED = 'to ';

const strictest = (levels: Level[]): Level => levels.reduce<Level>((a, b) => (LEVEL_ORDER[a] <= LEVEL_ORDER[b] ? a : b), 'edit');
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** A path or an embed as two of them are compared, as in agent-privacy.ts. */
const plain = (path: string) => path.normalize('NFC').toLowerCase();
const embeddable = (row: Pick<FileRow, 'file_id' | 'path' | 'owner'>): Embeddable => ({ id: row.file_id, path: plain(row.path), length: row.path.normalize('NFC').length, owner: row.owner });
const same = (a: readonly string[] = [], b: readonly string[] = []) => a.length === b.length && a.every((id, i) => id === b[i]);

const shorter = (a: Embeddable, b: Embeddable) => a.length - b.length;

/** Those whose path starts so, of files in the order of their paths: many notes ask it of the same many files. */
function startingWith(files: readonly Embeddable[], start: string): Embeddable[] {
	let [first, end] = [0, files.length];
	while (first < end) {
		const middle = (first + end) >> 1;
		if (files[middle].path < start) first = middle + 1;
		else end = middle;
	}
	while (files[end]?.path.startsWith(start)) end++;
	return files.slice(first, end);
}

/** The first of the files (shortest path first) that do, with those as short; null when none does. */
function nearest(files: readonly Embeddable[], does: (file: Embeddable) => boolean): Embeddable[] | null {
	const first = files.findIndex(does);
	if (first < 0) return null;
	const found = [files[first]];
	for (let i = first + 1; i < files.length && files[i].length === found[0].length; i++) if (does(files[i])) found.push(files[i]);
	return found;
}

function addTo(ids: Map<string, string[]>, key: string, id: string): void {
	const list = ids.get(key);
	if (list) list.push(id);
	else ids.set(key, [id]);
}
