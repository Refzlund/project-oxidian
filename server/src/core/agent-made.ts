import { foldPath } from '@oxidian/paths';
import { LIMITS } from '@oxidian/protocol';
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
	- a folder that is closed as a whole is so at its new name too, when an access renames it (`moved`).

	→ KEY: "was given" is written down before the first such file goes out (`gives`), whichever way it goes: all of them ask
	  `Sharing.level`. A file it has already counts from when it's closed (`closes`), and one it makes itself in a closed place from when
	  it's made (`keep`). It holds for good, also when its person takes Private files from the access again: its machines may still have
	  what they made of them and haven't sent. An access that was never given one makes files as open as its person's own.
	→ KEY: so an access that wasn't gets a new file only when its first hold is over, as other people do: its owner may close it yet, and
	  nothing would tell of what was made of it by then.
	→ KEY: where a file is closed to everybody by its place, nothing is kept of it: there is nothing to share.
	→ NOTE: what an access writes into a file that others see already, they see. A lane's copy of a file goes by that file
	  (`Lanes.guard`), and isn't kept here (`copying`), but for one that is a moment old when the access is first given a closed file (`note`).
*/

/** `meta`: the accesses that were given a file somebody can't see, by `closed-given:<agentId>`. */
const GIVEN = 'closed-given:';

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

/** What accesses make of files that somebody can't see. */
export class AgentMade {
	/** The accesses that were given one; null: not read yet. */
	private given: Set<string> | null = null;
	/** Whether every access with Private files was given one; null: not read since that changed. (Never which weren't, with their folders: those are renamed.) */
	private allGiven: boolean | null = null;
	/** The files that had a name once: by the lines of the log up to `seq` (`hadName`). */
	private names: { byKey: Map<string, Set<string>>; seq: number } | null = null;
	/** The server is making a copy that goes by its original. */
	private copies = false;
	/** Somebody only asks what an access gets. */
	private asks = false;

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing,
		private readonly agentPrivacy: AgentPrivacy
	) {}

	/** An access was made or changed, or what was written may never have been (a transaction undone): read again when asked for. */
	forget(): void {
		this.given = null;
		this.allGiven = null;
		this.names = null;
	}

	// ── What it's given ──

	/**
	 * @description Whether an access with its person's Private files gets a file they see: it does, and that it did is noted when somebody
	 *   can't see it. Not while a new one is in its first hold, unless what is closed was given to it before, or this one is already.
	 * @param given - a row, or a few columns of one (the rest is then read here)
	 */
	gives(given: Pick<FileRow, 'file_id'>, person: string, agentId: string): boolean {
		if (this.wasGiven(agentId)) return true;
		const row = 'facts' in given ? (given as FileRow) : getFile(this.sql, given.file_id);
		if (!row) return false;
		const waits = this.agentPrivacy.waitsToBeSeen(row, person, agentId);
		if (!this.isClosed(row, agentId, waits)) return !waits;
		// Its own work may only wait: for the note a picture is in, or for the rest of its frontmatter. It's closed where its place or its
		// own words close it.
		if (!this.asks && !(this.agentPrivacy.isOwnWork(row, agentId) && this.whoGets(row).every(Boolean))) this.note(agentId);
		return true;
	}

	/**
	 * @description Files may have been closed to somebody just now, and with a note the pictures in it: whether an access has one is noted
	 *   at once, as its machine may not ask for it again.
	 * → KEY: asked wherever a file may be closed: it was changed, or its place (`Sharing.changed`), somebody lost it or joined without it,
	 *   or a note lets go of it or a file comes to its name (`AgentPrivacy.telling`). Never while attachments are worked out again, as one
	 *   may be passed over there (attachments.ts).
	 */
	closes(fileIds: () => readonly string[]): void {
		if (!this.watches()) return;
		let waiting = this.notGiven();
		const look = (id: string) => {
			const file = getFile(this.sql, id);
			if (!file || file.deleted) return [];
			for (const reader of waiting) this.sharing.level(reader, file);
			waiting = waiting.filter(({ agent }) => !this.wasGiven(agent.agentId));
			return waiting.length ? this.agentPrivacy.picturesIn(file.owner, [id]) : [];
		};
		for (const id of new Set(fileIds())) {
			if (!waiting.length) return;
			look(id).forEach(look);
		}
	}

	/** Whether an access with Private files wasn't given a closed one yet: then there is something to note. */
	watches(): boolean {
		this.allGiven ??= !this.notGiven().length;
		return !this.allGiven;
	}

	private notGiven(): AgentReader[] {
		return this.sharing.people.agents.notEnded().filter(({ agent }) => agent.includePrivate && !this.wasGiven(agent.agentId));
	}

	private wasGiven(agentId: string): boolean {
		this.given ??= new Set(this.sql.all<{ key: string }>('SELECT key FROM meta WHERE key >= ? AND key < ?', GIVEN, `${GIVEN.slice(0, -1)};`).map(({ key }) => key.slice(GIVEN.length)));
		return this.given.has(agentId);
	}

	private note(agentId: string): void {
		if (this.wasGiven(agentId)) return;
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', GIVEN + agentId, '1');
		this.given!.add(agentId);
		this.allGiven = null;
		// What it made a moment ago, and nobody has yet, it may still be writing.
		const making = this.sql.all<FileRow>(
			`SELECT f.* FROM agent_files m CROSS JOIN files f ON f.file_id = m.file_id
			 WHERE m.agent_id = ? AND m.made = 1 AND f.deleted = 0 AND f.scope = 'vault' AND (f.wait_device IS NOT NULL OR f.created + COALESCE(f.hold_ms, ?) > ?)`,
			agentId,
			LIMITS.holdMs,
			this.sharing.now()
		);
		for (const row of making.filter((file) => this.whoGets(file).some(Boolean))) {
			this.sharing.waitForShare(row);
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

	/** An access is making this file right now, and nobody has it yet: it waits for its person to share it, where anybody would get it. */
	keep(row: FileRow, agentId: string): void {
		const gets = this.whoGets(row);
		if (this.wasGiven(agentId)) {
			if (!this.copies && gets.some(Boolean)) this.sharing.keptClosed.set(row.file_id, WAITS);
		} else if (!gets.every(Boolean) && this.sharing.people.agents.notEnded().some(({ agent }) => agent.agentId === agentId && agent.includePrivate)) this.note(agentId);
	}

	/**
	 * @description A person's device is making this file right now. A conflict copy holds a version of the file it's named after: while that
	 *   one is held or waits, or is closed to somebody who would get the copy, the copy waits too. Its device says nothing but the name,
	 *   which may be another file's by now, or cut short.
	 *   → So all that have or had the name count, other people's too when the copy's owner has them. When there is none now, it can't be
	 *     told: then it waits if anything of its owner's is held.
	 */
	keepCopy(row: FileRow): void {
		if (!CONFLICT.test(row.path)) return;
		const { sharing } = this;
		const gets = [undefined, ...sharing.others(row.owner)].filter((person) => sharing.opensTo(row, person));
		if (!gets.length) return;
		// (One that was cut short may have lost its extension.)
		const originals = this.hadName(row.path.replace(CONFLICT, '$1$2'), row.owner, !/\)(\.[^./]+)?$/.test(row.path));
		const held = new Set(sharing.heldOf(row.owner).map((file) => file.file_id));
		const isThere = originals.some((file) => !file.deleted);
		if ((!isThere && held.size) || originals.some((file) => held.has(file.file_id) || gets.some((person) => this.isClosedTo(file, person)))) sharing.keptClosed.set(row.file_id, WAITS);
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
			"SELECT seq, file_id, COALESCE(from_path, path) AS was FROM log WHERE seq > ? AND action IN ('rename', 'delete') ORDER BY seq",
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
			return this.sharing.setPathSetting(person, 'folder', now.join('/'), 'hidden');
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
