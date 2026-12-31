import type { AgentScope } from '@oxidian/access';
import { foldPath } from '@oxidian/paths';
import { EMPTY_FACTS, LIMITS } from '@oxidian/protocol';
import { AGENT_EDITOR, type Reader } from './access';
import type { AgentPrivacy } from './agent-privacy';
import type { AgentReader } from './agents';
import type { Kept } from './kept-closed';
import { getFile, pathKey, type FileRow, type NoteRef } from './rows';
import type { Sharing } from './sharing';
import type { Sql } from './sql';

/*
	──────────────────────────────
	  What an access makes of closed files
	──────────────────────────────
	An access can be given everything its person sees (`Agent.includePrivate`): their Private files, and files that somebody else
	in the vault can't see. What it makes of those must be no more open than they are, and what a new file is made of can't be told
	by looking at it. So, once an access was given such a file:

	- a file it makes where anybody would see it waits until its person shares it, from its first commit on, the way kept-closed.ts and
	  `access` hold what an agent would open (`keep`);
	- one it makes where nobody would, as in a folder that is closed as a whole, waits like that from when somebody would: its person opened
	  the folder, say (`opens`). There, the closed file it's made of may be one that stays closed;
	- a folder that is closed as a whole is so at its new name too, when an access renames it (`moved`).

	→ KEY: "was given" is written down before the first such file goes out (`gives`), whichever way it goes: all of them ask
	  `Sharing.level`. A file it has already counts from when it's closed (`closes`), and one it makes itself in a closed place from when
	  it's made (`keep`). Not one of its own that only its own words close (`isClosedOut`): nobody gave it that. It holds for good, also when its person takes Private files from the access again: its machines may still have
	  what they made of them and haven't sent. An access that was never given one makes files as open as its person's own.
	→ KEY: so an access that wasn't gets a new file only when its first hold is over, as other people do: its owner may close it yet, and
	  nothing would tell of what was made of it by then.
	→ KEY: where a file is closed to everybody by its place, nothing is kept of it: there is nothing to share. Only that it was made there
	  is written down (`made_closed`).
	→ KEY: it opens with its folder where that surely shows nothing else: every closed file that the accesses which wrote in it were ever
	  given was closed by folders alone, and all of those are open by now (`Given`). What isn't known of an access counts as closed. And
	  its person may close one of them again while everybody still waits for the folder: then it's asked once more (`note`).
	→ NOTE: that goes by files, not by their texts: what was taken out of a file, or a file that was deleted, before its folder was opened
	  isn't looked for in what is made there.
	→ NOTE: what an access writes into a file that others see already, they see. A lane's copy of a file goes by that file
	  (`Lanes.guard`), and isn't kept here (`copying`), but for one that is a moment old when the access is first given a closed file (`note`),
	  and where nobody would get either: then it goes by that file once somebody would (`opens`).
*/

/** `meta`: the accesses that were given a file somebody can't see, by `closed-given:<agentId>`; and what those were: `ANY`, or the folders (JSON). */
const GIVEN = 'closed-given:';
const ANY = '1';
/**
 * What closed files an access was given: only such that nothing but these folders closed, each as a whole (in lower case); or `any`: also
 * others, or it isn't known.
 */
type Given = ReadonlySet<string> | 'any';
/** With more folders than this it counts as `any`: they're asked about one by one. */
const MOST_FOLDERS = 100;
/** Of more files than this at once, who is kept from them is read in one go. */
const MANY_FILES = 50;

/**
 * What `kept_closed` has of a file that waits here: nobody gets it, and no access without Private files that hadn't a hand in it.
 * → KEY: `agent_files` says who made it (`Sharing.waitingMade`). What an access left unread and mended is kept the same way, and waits
 *   for its owner's share no less.
 */
export const WAITS: Kept = { level: 'hidden', says: 'unread', was: null, until: null };
/** SQL: `WAITS`, of `kept_closed k`. */
export const WAITING = "k.level = 'hidden' AND k.says = 'unread' AND k.until IS NULL AND k.by_notes = 0";

/** The name of a conflict copy, whoever gave it: `Plan (conflict Ada 2026-12-09 1530).md`. Its end may be missing. */
const CONFLICT = /^(.*) \(conflict\b[^/]*?(?:\)(\.[^./]+)?)?$/;

/** So many names are kept at most (`AgentMade.hadName`), as an object of Cloudflare's has little memory: past that the log is read again. */
const MOST_NAMES = 20_000;

/** So many pages of the log are read for a machine at most while one question is answered (`AgentMade.readFor`). */
const PAGES_AT_ONCE = 3;
/** So many machines are read for at the same time at most: each asks on at once, but for one that never comes back. */
const MOST_READING = 1000;

/** A file as if it said nothing of itself: closed by where it is and what it's called alone, if at all. */
const NO_FACTS = JSON.stringify(EMPTY_FACTS);
const silent = (row: FileRow): FileRow => ({ ...row, facts: NO_FACTS });

/** What accesses make of files that somebody can't see. */
export class AgentMade {
	/** The accesses that were given one, and what; null: not read yet. */
	private given: Map<string, Given> | null = null;
	/** Whether every access with Private files was given `any`; null: not read since that changed. (Never which weren't, with their folders: those are renamed.) */
	private allGiven: boolean | null = null;
	/** Whose each of those is, as asked for (`isOf`). */
	private readonly persons = new Map<string, string | null>();
	/** `made_closed`: since when somebody would get each of these files (null: nobody would); null: not read yet. In memory, as every change to a file asks. */
	private madeClosed: Map<string, number | null> | null = null;
	/** What is looked at once all of many files are through (`many`); null: each at once. */
	private later: Set<string> | null = null;
	/** The files that had a name once: by the lines of the log up to `seq` (`hadName`). */
	private names: { byKey: Map<string, Set<string>>; seq: number } | null = null;
	/** The server is making a copy that goes by its original. */
	private copies = false;
	/** Somebody only asks what an access gets. */
	private asks = false;
	/**
	 * Machines that the log is being read for (`readFor`), by their id: whose each is, and up to where it was read. In memory: it's read again from its
	 * start otherwise. (Not for `forget`: it's never read within what may be undone.)
	 */
	private readonly readTo = new Map<string, { agentId: string; line: number }>();
	/** The people for whom a file began to wait since `takeNews`. */
	private readonly news = new Set<string>();

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing,
		private readonly agentPrivacy: AgentPrivacy
	) {}

	/** An access was made or changed, or what was written may never have been (a transaction undone): read again when asked for. */
	forget(): void {
		this.given = null;
		this.allGiven = null;
		this.persons.clear();
		this.madeClosed = null;
		this.names = null;
		this.news.clear();
	}

	/** Whose accesses made files that wait for them now, since this was last asked: they're told that there is something to share. */
	takeNews(): string[] {
		// (Somebody alone in the vault has nobody to share with. Once there is, the next start says it: `hasWaiting`.)
		const people = [...this.news].filter((person) => this.sharing.people.others(person).length > 0);
		this.news.clear();
		return people;
	}

	/** A file waits from here on for its person to share it, whoever would have it by now. */
	private startsWaiting(row: FileRow): void {
		this.sharing.waitForShare(row);
		this.news.add(row.owner);
	}

	// ── What it's given ──

	/**
	 * @description Whether an access with its person's Private files gets a file they see: it does, and that it did is noted when somebody
	 *   can't see it. Not while a new one is in its first hold, unless what is closed was given to it before, or this one is already.
	 * @param given - a row, or a few columns of one (the rest is then read here)
	 */
	gives(given: Pick<FileRow, 'file_id'>, person: string, agentId: string): boolean {
		const had = this.givenTo(agentId);
		if (had === 'any') return true;
		const row = 'facts' in given ? (given as FileRow) : getFile(this.sql, given.file_id);
		if (!row) return !!had;
		const waits = !had && this.agentPrivacy.waitsToBeSeen(row, person, agentId);
		if (!this.isClosed(row, agentId, waits)) return !waits;
		// (By folders it's known of already: most files, and nothing more is asked of those.)
		const by = this.closers(row, person);
		if (this.asks || (had && by?.every((folder) => had.has(folder.toLowerCase())))) return true;
		// Its own work may only wait: for the note a picture is in, or for the rest of its frontmatter. And whatever it says itself, the access
		// wrote that.
		const isOwn = this.agentPrivacy.isOwnWork(row, agentId);
		if (isOwn && !this.isClosedOut(row)) return true;
		if (!had || !this.isOpening(row)) this.note(agentId, isOwn ? this.closers(silent(row), person) : by);
		return true;
	}

	/**
	 * @description A machine of an access begins at the end of the log. What it would have been given by reading all of that is noted first, as if it had:
	 *   the log is read for it here, page by page, as it would itself.
	 * → KEY: all of it for each machine, as each would read all of it: what was read for another of its access counts for that one alone.
	 * → KEY: nobody is answered meanwhile, and a log can be long: a few pages each time it asks.
	 * @param device - the machine's id, as the server gave it when it signed in
	 * @param page - the log from a line on, as the machine gets it
	 * @returns whether that is done
	 */
	readFor({ agentId, includePrivate }: AgentScope, device: string, page: (since: number) => { next: number; more: boolean }): boolean {
		const at = this.readTo.get(device) ?? { agentId, line: 0 };
		this.readTo.set(device, at);
		// (The one that began longest ago goes. Should it ask on after all, it begins anew.)
		if (this.readTo.size > MOST_READING) this.readTo.delete(this.readTo.keys().next().value!);
		// (Given `any`, there is nothing more to note.)
		for (let pages = 0; includePrivate && this.givenTo(agentId) !== 'any'; pages++) {
			if (pages === PAGES_AT_ONCE) return false;
			const { next, more } = page(at.line);
			if (!more) break;
			at.line = next;
		}
		this.readTo.delete(device);
		return true;
	}

	/**
	 * The log is to be read from its start again. For a machine that signed in: that may be another program than the one that asked until now, as where
	 * its folder was copied. For all of an access's: what they may see changed other than by a file moving (`Files.rescope`), and no line names a file for it.
	 * @param id - the machine's, or the access's
	 */
	startsOver(id: string): void {
		for (const [device, { agentId }] of this.readTo) if (device === id || agentId === id) this.readTo.delete(device);
	}

	/** Whether a file is open by now, and whoever hasn't got it only waits for it: were it closed again until then, that is noted by itself (`closes`). */
	private isOpening(row: FileRow): boolean {
		const { sharing } = this;
		if (!this.whoGets(row).every(Boolean) || sharing.keptClosed.of(row.file_id)) return false;
		// (A picture waits for the note that shows it, and that may not be worked out yet.)
		if (sharing.shutOut(row).some((person) => row.kind === 'note' || !sharing.isAwaited(row, person, 'hidden'))) return false;
		return this.isForNewcomers(row);
	}

	/** Whether the notes that show a picture leave it to whoever is invited next. */
	private isForNewcomers(row: FileRow): boolean {
		return row.kind === 'note' || !this.sharing.embedAccess.naming(row).all.length || this.sharing.newcomerGets(row) !== 'hidden';
	}

	/**
	 * What is to be known of a file to tell that nothing is to note of it, without asking what each access has of it: the folders that alone
	 * close it (in lower case), also were it to say nothing of itself; none when it's open to everybody, or about to be. Null: something else
	 * may close it, or it waits.
	 * @param shut - the files somebody is kept from (`Sharing.shutFiles`), when that was read for many
	 */
	private byFolders(row: FileRow, shut: ReadonlySet<string> | null): string[] | null {
		const { sharing } = this;
		const isKept = !!sharing.keptClosed.of(row.file_id);
		if (isKept && !this.isWaiting(row.file_id)) return null;
		if (this.whoGets(row).every(Boolean)) {
			if (isKept) return null;
			const isShut = shut ? shut.has(row.file_id) : sharing.shutOut(row).length > 0 || sharing.heldFrom(row.file_id).length > 0;
			return isShut || !this.isForNewcomers(row) ? null : [];
		}
		const by = this.closers(row, row.owner);
		const alone = by && (row.facts === NO_FACTS ? by : this.closers(silent(row), row.owner));
		return by && alone && [...new Set([...by, ...alone].map((folder) => folder.toLowerCase()))];
	}

	/** Whether that is so of an access that was given only files which folders alone close: it has nothing of others by this one. */
	private isKnown(row: FileRow, by: readonly string[] | null, agentId: string): boolean {
		const had = this.givenTo(agentId);
		if (!by || !had || had === 'any') return false;
		return !by.length || (this.isOf(agentId, row.owner) && by.every((folder) => had.has(folder)));
	}

	/** Whether an access is somebody's. */
	private isOf(agentId: string, person: string): boolean {
		if (!this.persons.has(agentId)) this.persons.set(agentId, this.sql.all<{ person_id: string }>('SELECT person_id FROM agents WHERE agent_id = ?', agentId)[0]?.person_id ?? null);
		return this.persons.get(agentId) === person;
	}

	/** The folders that alone close a file (`Sharing.closingFolders`), those of the notes that show a picture included; null: something else does, or may. */
	private closers(row: FileRow, person: string): string[] | null {
		const { sharing, agentPrivacy } = this;
		// (One that waits as an access made it is no more than that.)
		if (row.owner !== person || (sharing.keptClosed.of(row.file_id) && !this.isWaiting(row.file_id))) return null;
		const by = sharing.closingFolders(row);
		if (!by || row.kind === 'note') return by;
		if (agentPrivacy.wasPrivate(row.file_id)) return null;
		for (const { file_id } of sharing.embedAccess.naming(row).all) {
			const note = getFile(this.sql, file_id);
			if (!note || note.kind !== 'note') return null;
			if (this.whoGets(note).every(Boolean) && !sharing.keptClosed.of(file_id)) continue;
			const its = this.closers(note, person);
			if (!its) return null;
			by.push(...its);
		}
		return by;
	}

	/**
	 * @description Files may have been closed to somebody just now, and with a note the pictures in it: whether an access has one is noted
	 *   at once, as its machine may not ask for it again.
	 * → KEY: asked wherever a file may be closed: it was changed, or its place (`Sharing.changed`), somebody lost it or joined without it,
	 *   or a note lets go of it or a file comes to its name (`AgentPrivacy.telling`). Never while attachments are worked out again, as one
	 *   may be passed over there (attachments.ts).
	 * → KEY: a folder or a rule comes by every file there is, and nobody is answered meanwhile. So what folders alone close is told from the
	 *   file by itself (`byFolders`), and only what is left is asked about access by access.
	 * @param files - their ids, or their rows as they were read for this change
	 */
	closes(files: () => readonly (string | FileRow)[]): void {
		if (!this.watches()) return;
		if (this.later) return files().forEach((file) => this.later!.add(typeof file === 'string' ? file : file.file_id));
		let waiting = this.notGiven();
		const isDone = () => !waiting.length && !this.isByFolders();
		const all = new Map(files().map((file): [string, FileRow | null] => (typeof file === 'string' ? [file, null] : [file.file_id, file])));
		const shut = new Map<string, ReadonlySet<string>>();
		const shutOf = (owner: string) => shut.get(owner) ?? shut.set(owner, this.sharing.shutFiles(owner)).get(owner)!;
		const look = (id: string, row = getFile(this.sql, id)) => {
			if (isDone() || !row || row.deleted) return;
			const by = this.isByFolders() ? this.byFolders(row, all.size > MANY_FILES && this.sharing.embedAccess.finished() ? shutOf(row.owner) : null) : null;
			const nothingBy = new Set([...this.allThatWereGiven().keys()].filter((agentId) => this.isKnown(row, by, agentId) || this.isOwnWaiting(row, agentId)));
			const asked = waiting.filter(({ agent }) => !nothingBy.has(agent.agentId));
			const file = asked.length ? getFile(this.sql, id)! : row;
			for (const reader of asked) this.sharing.level(reader, file);
			if (asked.length) waiting = waiting.filter(({ agent }) => this.givenTo(agent.agentId) !== 'any');
			this.hadAt(file, file.path, nothingBy);
		};
		const owners = new Map<string, string[]>();
		for (const [id, given] of all) {
			const row = given ?? getFile(this.sql, id);
			look(id, row);
			if (isDone()) return;
			if (row && !row.deleted) owners.get(row.owner)?.push(id) ?? owners.set(row.owner, [id]);
		}
		for (const [owner, ids] of owners) for (const id of this.agentPrivacy.picturesIn(owner, ids)) if (!all.has(id)) look(id);
	}

	/** Works out many files at once: what that closes (`closes`) is looked at when all of them are through, each once. */
	many(files: readonly FileRow[], work: () => void): void {
		const later = (this.later ??= new Set());
		try {
			work();
		} finally {
			this.later = null;
		}
		files.forEach((file) => later.delete(file.file_id));
		this.closes(() => [...files, ...later]);
	}

	/** Whether all that closes a file is that it waits, as this access made it. */
	private isOwnWaiting(row: FileRow, agentId: string): boolean {
		return this.wasGiven(agentId) && this.isWaiting(row.file_id) && !this.isClosedOut(row) && this.agentPrivacy.isOwnWork(row, agentId);
	}

	/** A file is at another place now (`hadAt`). */
	movedOn(fileId: string, was: string): void {
		const row = this.isByFolders() ? getFile(this.sql, fileId) : null;
		if (row && !row.deleted) this.hadAt(row, was);
	}

	/**
	 * Something may close a file by now that didn't where these accesses were given it, in a folder that was closed as a whole: then it counts,
	 * also when they wouldn't get it any more. They have ended, say, or have other folders, and what they made of it is still there.
	 * @param nothingBy - the accesses of which it's known that there is nothing to note
	 */
	private hadAt(row: FileRow, path: string, nothingBy?: ReadonlySet<string>): void {
		const at = path.toLowerCase();
		const had = [...this.allThatWereGiven()].filter(([agentId, given]) => given !== 'any' && [...given].some((folder) => at.startsWith(`${folder}/`)) && !nothingBy?.has(agentId));
		if (!had.length) return;
		const { sharing } = this;
		if (this.whoGets(row).every(Boolean) && !sharing.keptClosed.of(row.file_id)?.level && !sharing.heldFrom(row.file_id).length) return;
		for (const [agentId] of had) {
			// (What it wrote itself nobody gave it: `gives`.)
			const isOwn = this.agentPrivacy.isOwnWork(row, agentId);
			// (Somebody else's folders are theirs to open.)
			if (!isOwn || this.isClosedOut(row)) this.note(agentId, this.isOf(agentId, row.owner) ? this.closers(isOwn ? silent(row) : row, row.owner) : null);
		}
	}

	/** Whether there is an access that was only given files which folders alone close. */
	private isByFolders(): boolean {
		return [...this.allThatWereGiven().values()].some((given) => given !== 'any');
	}

	/** Whether there is something to note: an access with Private files wasn't given `any` yet, or one was that only had files closed by folders. */
	watches(): boolean {
		this.allGiven ??= !this.notGiven().length && !this.isByFolders();
		return !this.allGiven;
	}

	private notGiven(): AgentReader[] {
		return this.sharing.people.agents.notEnded().filter(({ agent }) => agent.includePrivate && this.givenTo(agent.agentId) !== 'any');
	}

	/**
	 * Whether whatever an access makes waits for its person's share, where anybody would get it (`keep`). Its machine is told so
	 * (`AgentAudience.newWaits`). Not one that has no Private files any more: what it had is taken from its machines, and copies with it.
	 */
	waits({ agentId, includePrivate }: Pick<AgentScope, 'agentId' | 'includePrivate'>): boolean {
		return includePrivate && this.wasGiven(agentId);
	}

	private wasGiven(agentId: string): boolean {
		return this.givenTo(agentId) !== undefined;
	}

	private givenTo(agentId: string): Given | undefined {
		return this.allThatWereGiven().get(agentId);
	}

	private allThatWereGiven(): Map<string, Given> {
		this.given ??= new Map(
			this.sql
				.all<{ key: string; value: string }>('SELECT key, value FROM meta WHERE key >= ? AND key < ?', GIVEN, `${GIVEN.slice(0, -1)};`)
				.map(({ key, value }) => [key.slice(GIVEN.length), value === ANY ? 'any' : new Set(JSON.parse(value) as string[])])
		);
		return this.given;
	}

	/** @param by - the folders that alone close what it was given; null: something else does, or may */
	private note(agentId: string, by: readonly string[] | null): void {
		const had = this.givenTo(agentId);
		const all = new Set([...(had === 'any' ? [] : (had ?? [])), ...(by ?? []).map((folder) => folder.toLowerCase())]);
		const now: Given = had === 'any' || !by || all.size > MOST_FOLDERS ? 'any' : all;
		if (had === 'any' || (had && now !== 'any' && now.size === had.size)) return;
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', GIVEN + agentId, now === 'any' ? ANY : JSON.stringify([...now]));
		this.allThatWereGiven().set(agentId, now);
		this.allGiven = null;
		// What it made in a folder that is just being opened may be made of this.
		const lately = this.sharing.now() - LIMITS.loosenQuietMs;
		for (const [fileId, opened] of [...this.allMadeClosed()]) {
			if (opened !== null && opened > lately && this.sharing.people.agents.touched(agentId, fileId)) this.sharing.recompute(fileId, AGENT_EDITOR + agentId);
		}
		if (had) return;
		// What it made a moment ago, and nobody has yet, it may still be writing.
		const making = this.sql.all<FileRow>(
			`SELECT f.* FROM agent_files m CROSS JOIN files f ON f.file_id = m.file_id
			 WHERE m.agent_id = ? AND m.made = 1 AND f.deleted = 0 AND f.scope = 'vault' AND (f.wait_device IS NOT NULL OR f.created + COALESCE(f.hold_ms, ?) > ?)`,
			agentId,
			LIMITS.holdMs,
			this.sharing.now()
		);
		for (const row of making.filter((file) => this.whoGets(file).some(Boolean))) {
			this.startsWaiting(row);
			this.sharing.recompute(row.file_id, AGENT_EDITOR + agentId);
		}
	}

	/** Looks at what accesses would get, without giving it to them. */
	asking<T>(look: () => T): T {
		this.asks = true;
		try {
			return look();
		} finally {
			this.asks = false;
		}
	}

	/**
	 * Whether somebody can't see a file, or whoever is invited next wouldn't. Somebody who waits for it can't either, as its owner may
	 * close it again until then; but for one in its first hold (`waits`), which everybody waits for.
	 */
	private isClosed(row: FileRow, agentId: string, waits: boolean): boolean {
		const { sharing } = this;
		if (this.agentPrivacy.saysPrivate(row, agentId) || sharing.keptClosed.of(row.file_id)?.level || !sharing.opensTo(row)) return true;
		if (!sharing.others(row.owner).length) return this.isClosedTo(row, undefined);
		return sharing.isLacked(row) && (!waits || sharing.shutOut(row).length > 0);
	}

	/**
	 * Whether somebody doesn't get a file and not only waits for it, or whoever is invited next (undefined) wouldn't: by its place, its own
	 * words, or the notes that show it. (Not an attachment that no note shows: that one is kept from newcomers for being in no use.)
	 */
	private isClosedTo(file: FileRow, person: string | undefined): boolean {
		const { sharing } = this;
		if (!sharing.opensTo(file, person)) return true;
		if (person !== undefined) return sharing.shutOut(file).includes(person);
		return sharing.embedAccess.naming(file).all.length > 0 && sharing.newcomerGets(file) === 'hidden';
	}

	/** Whether each of the others, and whoever is invited next, gets a file by its place and its own words (`Sharing.opensTo`). */
	private whoGets(row: FileRow): boolean[] {
		return [undefined, ...this.sharing.others(row.owner)].map((person) => this.sharing.opensTo(row, person));
	}

	/**
	 * Whether a file an access made is closed to somebody by where it is or what it's called, and not only by what the access wrote in it.
	 * (What others wrote in it since is theirs: then it isn't its own work, `AgentPrivacy.isOwnWork`.)
	 */
	private isClosedOut(row: FileRow): boolean {
		return !this.whoGets(row).every(Boolean) && !this.whoGets(silent(row)).every(Boolean);
	}

	// ── What it makes ──

	/** Makes copies that are kept from whoever their originals are kept from (`Lanes.guard`): they don't wait for anybody. */
	copying<T>(make: () => T): T {
		this.copies = true;
		try {
			return make();
		} finally {
			this.copies = false;
		}
	}

	/**
	 * An access is making this file right now, and nobody has it yet: it waits for its person to share it, where anybody would get it. Where
	 * nobody would, it's written down that it was made there (`opens`).
	 */
	keep(row: FileRow, agentId: string): void {
		const had = this.wasGiven(agentId);
		if (this.isClosedOut(row) && this.sharing.people.agents.notEnded().some(({ agent }) => agent.agentId === agentId && agent.includePrivate)) this.note(agentId, this.closers(silent(row), row.owner));
		if (!this.wasGiven(agentId)) return;
		if (!this.whoGets(row).some(Boolean)) this.madeThere(row.file_id);
		else if (had && !this.copies) {
			this.sharing.keptClosed.set(row.file_id, WAITS);
			this.news.add(row.owner);
		}
	}

	/** It's written down that an access made this file, and that it lies where nobody gets it. */
	private madeThere(fileId: string): void {
		if (this.allMadeClosed().has(fileId)) return;
		this.sql.run('INSERT OR IGNORE INTO made_closed (file_id) VALUES (?)', fileId);
		this.allMadeClosed().set(fileId, null);
	}

	private allMadeClosed(): Map<string, number | null> {
		this.madeClosed ??= new Map(this.sql.all<{ file_id: string; opened: number | null }>('SELECT file_id, opened FROM made_closed').map((row) => [row.file_id, row.opened]));
		return this.madeClosed;
	}

	/**
	 * A file's place, its words or its person's rules changed. One that an access made where nobody got it, and that somebody would get now,
	 * waits from here on for its person to share it, unless it surely holds nothing of what is still closed.
	 */
	opens(row: FileRow): void {
		// Closed to everybody by its place, a file waits for nothing any more (`goesOnWaiting`): so it's one that was made where nobody gets it.
		// (Asked by the accesses that were given something: no index of `agent_files` goes by the file alone.)
		const isMade = () => [...this.allThatWereGiven().keys()].some((agentId) => this.sharing.people.agents.made(agentId, row.file_id));
		if (this.isWaiting(row.file_id) && !this.allMadeClosed().has(row.file_id) && !this.whoGets(row).some(Boolean) && isMade()) this.madeThere(row.file_id);
		const since = this.allMadeClosed().get(row.file_id);
		if (since === undefined) return;
		const now = this.sharing.now();
		// (Everybody had it by then who gets it: it's a file like any other, also in a folder that is closed again.)
		if (since !== null && since + LIMITS.loosenQuietMs <= now) return this.decided(row.file_id);
		const opened = this.whoGets(row).some(Boolean) ? (since ?? now) : null;
		if (opened !== null && this.mayHoldClosed(row)) {
			this.decided(row.file_id);
			this.startsWaiting(row);
		} else if (opened !== since) {
			this.sql.run('UPDATE made_closed SET opened = ? WHERE file_id = ?', opened, row.file_id);
			this.allMadeClosed().set(row.file_id, opened);
		}
	}

	/** Whether a file that an access made may hold something of one that is still closed: a lane's copy when its original is, any other by what the accesses that wrote in it were given. */
	private mayHoldClosed(row: FileRow): boolean {
		const { people, lanes, keptClosed } = this.sharing;
		const copied = lanes.copyOf(row.file_id)?.base_file_id;
		if (copied) {
			const original = getFile(this.sql, copied);
			return !original || !!original.deleted || !this.whoGets(original).every(Boolean) || !!keptClosed.of(copied);
		}
		return [...this.allThatWereGiven()].some(([agentId, given]) => this.isStillClosed(given, row.owner) && people.agents.touched(agentId, row.file_id));
	}

	private isStillClosed(given: Given, person: string): boolean {
		return given === 'any' || [...given].some((folder) => this.sharing.isClosedFolder(person, folder));
	}

	/** Whether a file that was made where nobody got it waits is decided, or its person shares it: it's as any other from here on. */
	decided(fileId: string): void {
		if (this.allMadeClosed().delete(fileId)) this.sql.run('DELETE FROM made_closed WHERE file_id = ?', fileId);
	}

	/**
	 * @description A person's device is making this file right now. A conflict copy holds a version of the file it's named after: while that
	 *   one is held or waits, or is closed to somebody who would get the copy, the copy waits too. Its device says nothing but the name,
	 *   which may be another file's by now, or cut short.
	 *   → So all that have or had the name count, other people's too when the copy's owner has them. When there is none now, it can't be
	 *     told: then it waits if anything of its owner's is held.
	 */
	keepCopy(row: FileRow): void {
		if (this.isCopyOfClosed(row)) this.sharing.keptClosed.set(row.file_id, WAITS);
	}

	/** Whether a conflict copy waits (`keepCopy`). */
	isCopyOfClosed(row: FileRow): boolean {
		if (!CONFLICT.test(row.path)) return false;
		const { sharing } = this;
		const gets = [undefined, ...sharing.others(row.owner)].filter((person) => sharing.opensTo(row, person));
		if (!gets.length) return false;
		// (One that was cut short may have lost its extension.)
		const originals = this.hadName(row.path.replace(CONFLICT, '$1$2'), row.owner, !/\)(\.[^./]+)?$/.test(row.path));
		const held = new Set(sharing.heldOf(row.owner).map((file) => file.file_id));
		const isThere = originals.some((file) => !file.deleted);
		return (!isThere && held.size > 0) || originals.some((file) => held.has(file.file_id) || gets.some((person) => this.isClosedTo(file, person)));
	}

	/**
	 * The files that have a name or had it, deleted ones too: somebody's own, and those of others that they see, as a wait would tell them
	 * something of any other. The log has a line for each time a file lost its name: those are read once, and then only the new ones.
	 * @param isCut - the name's extension isn't known
	 */
	private hadName(path: string, owner: string, isCut: boolean): FileRow[] {
		this.names ??= { byKey: new Map(), seq: 0 };
		const { byKey } = this.names;
		for (const line of this.sql.all<{ seq: number; file_id: string; was: string }>(
			"SELECT seq, file_id, CASE action WHEN 'rename' THEN COALESCE(from_path, path) ELSE path END AS was FROM log WHERE seq > ? AND action IN ('rename', 'delete') ORDER BY seq",
			this.names.seq
		)) {
			const key = pathKey(line.was, 'vault', '');
			byKey.set(key, (byKey.get(key) ?? new Set()).add(line.file_id));
			this.names.seq = line.seq;
		}
		const key = pathKey(path, 'vault', '');
		// (From the name with a dot up to the next character after it.)
		const has = this.sql.all<{ file_id: string }>('SELECT file_id FROM files WHERE deleted = 0 AND path_key >= ? AND path_key < ?', isCut ? `${key}.` : key, isCut ? `${key}/` : `${key}\u0000`);
		const had = isCut ? [...byKey].flatMap(([name, ids]) => (name.startsWith(`${key}.`) ? [...ids] : [])) : (byKey.get(key) ?? []);
		const ids = new Set([...has.map((file) => file.file_id), ...had]);
		if (byKey.size > MOST_NAMES) this.names = null;
		const reader = this.sharing.people.readerFor(owner);
		return [...ids].flatMap((id) => getFile(this.sql, id) ?? []).filter((file) => file.scope === 'vault' && (file.owner === owner || (!!reader && this.sharing.level(reader, file) !== 'hidden')));
	}

	// ── What waits ──

	/** Whether anything that an access of somebody's made waits for them (`Sharing.waitingMade`): asked each time a device of theirs connects. */
	hasWaiting(person: string): boolean {
		const accesses = [...this.allThatWereGiven().keys()];
		if (!accesses.length || !this.sharing.people.others(person).length) return false;
		return this.sharing.keptClosed.files().some((fileId) => {
			const row = this.isWaiting(fileId) ? getFile(this.sql, fileId) : null;
			return !!row && !row.deleted && row.owner === person && !this.sharing.settingsCovering(row).length && accesses.some((agentId) => this.sharing.people.agents.made(agentId, fileId));
		});
	}

	isWaiting(fileId: string): boolean {
		const kept = this.sharing.keptClosed.of(fileId);
		return !!kept && kept.level === WAITS.level && kept.says === WAITS.says && kept.until === null && !kept.byNotes;
	}

	/** Whether a file waits, and nothing but that keeps everybody from it: then no change ends the wait but its owner's share. */
	goesOnWaiting(row: FileRow): boolean {
		return this.isWaiting(row.file_id) && this.whoGets(row).some(Boolean);
	}

	/**
	 * Whether a note that waits says nothing of a file it embeds, as others have that, or it was there before an access made the note: else a
	 * new note that only names somebody's picture would take it from them, and from their other accesses, until the note is shared. A newer
	 * one that nobody else has goes by it as by any note.
	 */
	saysNothingOf({ file_id }: NoteRef, file: Pick<FileRow, 'file_id'>): boolean {
		return this.isWaiting(file_id) && (this.sharing.isHad(file.file_id) || this.isOlder(file.file_id, file_id));
	}

	/** Whether a file was there before an access made a note. (By their rows, as `created` moves on with a hold.) */
	private isOlder(fileId: string, noteId: string): boolean {
		return (
			this.sql.all('SELECT 1 FROM files f JOIN files n ON n.file_id = ? WHERE f.file_id = ? AND f.rowid < n.rowid AND EXISTS (SELECT 1 FROM agent_files m WHERE m.file_id = n.file_id AND m.made = 1)', noteId, fileId)
				.length > 0
		);
	}

	/**
	 * @description Its owner is about to share a note that waits, as an access made it: what of the files it shows goes along with it.
	 * @param shows - the files its embeds may mean
	 * @returns `along`: those the same access made, that this note surely shows. `stay`: all others that somebody would get by the note and
	 *   doesn't have. Each waits for a share of its own, whoever put it there
	 */
	shared(note: FileRow, shows: readonly string[]): { along: FileRow[]; stay: FileRow[] } {
		const maker = this.isWaiting(note.file_id) ? this.sql.all<{ agent_id: string }>('SELECT agent_id FROM agent_files WHERE file_id = ? AND made = 1', note.file_id)[0]?.agent_id : undefined;
		if (maker === undefined) return { along: [], stay: [] };
		const along: FileRow[] = [];
		const stay: FileRow[] = [];
		for (const row of shows.flatMap((id) => getFile(this.sql, id) ?? [])) {
			if (this.sharing.people.agents.made(maker, row.file_id) && this.sharing.embedAccess.surelyNames(note.file_id, row)) along.push(row);
			else if (this.whoGets(row).some(Boolean) && (this.agentPrivacy.saysPrivate(row, '') || this.sharing.lackedBySomebody(row))) stay.push(row);
		}
		return { along, stay };
	}

	// ── What it moves ──

	/**
	 * @description An access is about to move a file of its person's out of a folder that is closed to everybody, to one that isn't. When
	 *   that is the folder under its new name, it's marked Private there too, before the file comes: its person goes on making files in
	 *   it. The old one keeps its mark, as files may still be there, or a folder of that name come again.
	 *   → What tells it from a file moved to some other place: its person sees nothing in the new folder yet. A machine sends the files
	 *     one by one, in as many requests as it takes, and the first of them finds it so.
	 */
	moved({ agent, person }: Reader, row: Pick<FileRow, 'owner' | 'scope' | 'path'>, to: string): void {
		if (!agent || !(agent.includePrivate || this.wasGiven(agent.agentId)) || row.owner !== person || row.scope !== 'vault') return;
		const [was, is] = [row.path, to].map((path) => path.split('/').slice(0, -1));
		const closed = (folder: readonly string[]) => folder.length > 0 && this.sharing.isClosedFolder(person, folder.join('/'));
		if (!closed(was) || closed(is)) return;

		let along = 0;
		while (along < Math.min(was.length, is.length) && foldPath(was[was.length - 1 - along]) === foldPath(is[is.length - 1 - along])) along++;
		// From the outermost folder that may have been renamed, inwards to the one the file is in.
		for (; along >= 0; along--) {
			const [old, now] = [was, is].map((folder) => folder.slice(0, folder.length - along));
			if (!now.length || !closed(old) || this.holdsAnything(person, now.join('/'))) continue;
			const folder = now.join('/');
			return this.sharing.agentPrivacy.markFolder(person, folder, () => this.sharing.setPathSetting(person, 'folder', folder, 'hidden'));
		}
	}

	/** Whether somebody has a file in a folder: only the first one is looked for, as this is asked for each file that is moved there. */
	private holdsAnything(person: string, folder: string): boolean {
		const key = pathKey(folder, 'vault', '');
		return this.sql.all(
			`SELECT 1 FROM files f WHERE f.path_key >= ? AND f.path_key < ? AND f.deleted = 0 AND f.scope = 'vault'
			   AND (f.owner = ? OR EXISTS (SELECT 1 FROM access a WHERE a.file_id = f.file_id AND a.person_id = ? AND a.level != 'hidden')) LIMIT 1`,
			key + '/',
			key + '0',
			person,
			person
		).length > 0;
	}
}
