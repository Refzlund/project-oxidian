import {
	fromBase64,
	LIMITS,
	randomId,
	SyncError,
	type AgentAudience,
	type CommitOp,
	type NoteHas,
	type CommitResult,
	type FileMeta,
	type LogEntry
} from '@oxidian/protocol';
import { IN_DOUBT, isInDoubt, SHOWS_ANY, withoutDoubt } from '@oxidian/metadata';
import { adminOnly, classifyPath, scopeOf, syncs } from '@oxidian/paths';
import { AGENT_EDITOR, editorOf, mayWritePath, type Reader } from './access';
import { chunksOf, getFile, pathKey, toMeta, type FileRow } from './rows';
import type { Level } from '@oxidian/protocol';
import type { AgentScope } from '@oxidian/access';
import { compareKeys } from './key-ranges';
import type { Sql } from './sql';
import type { Agents } from './agents';
import { CHUNK_GRACE_MS } from './clean-up';
import { normaliseTarget, UNSEEN, type Editor, type Sharing } from './sharing';
import { isBasePath } from './base-facts';
import { LogRepeats } from './log-repeats';
import type { Meter } from './meter';
import type { WriteKind } from './vault-host';

/** What the Worker read from a whole-file note's text: only the Worker sets this, never the device. */
export interface WorkerFacts {
	private: boolean;
	facts: string;
}

/**
 * What the Worker read from a base's YAML (`base`: the stored text of base-facts.ts, facts or `{"error": …}`).
 * Only the Worker sets this. Kept in `files.base_facts`, never `facts`: sharing rules don't see it.
 */
export interface WorkerBaseFacts {
	base: string;
}

interface LogRow {
	seq: number;
	file_id: string;
	action: string;
	path: string;
	/** Where a renamed file was; of a delete, the accesses that had the file until then (`sawIt`). */
	from_path: string | null;
	person: string | null;
	at: number;
}

export interface NoteSink {
	/** Stores a new note's first state (one update, or one per segment) and returns its facts, and whether it's empty. */
	create(fileId: string, updates: Uint8Array[], path: string): { private: boolean; facts: string; empty?: boolean };
	/** Whether a note that is to be deleted has words that whoever deletes it hasn't seen: `has` as their device says it (`CommitOp`), or undefined. */
	unseen(fileId: string, has: NoteHas | undefined): boolean;
	/**
	 * Of a new note, whether it's a PDF's annotations note, and what becomes of it by that (pdf-note-joins.ts). Null for any other.
	 * `isUnsure`: it may be a closed file of its person's, as far as its device says.
	 */
	annotations(reader: Reader, op: Extract<CommitOp, { op: 'note' }>, updates: Uint8Array[], isUnsure: () => boolean): Annotations | null;
}

/** What becomes of a new annotations note. */
export interface Annotations {
	/** The PDF's first one, and what puts all of this one into it. Live, so it can't be undone: the last thing its commit does. */
	joins?: {
		first: FileRow;
		join: () => void;
		/** It got one from this device before, this text (`CommitOp.unanswered`): then nothing is put into it, and the device goes on from that. */
		had?: string;
	};
	/** Where it goes instead, beside the PDF that moved. */
	path?: string;
	/** Its PDF is with the others, so it goes to them with no hold. */
	atOnce: boolean;
}

/** Where `chunks.sent` says when this reader last sent a chunk: all devices of a person are one, and so are an agent's machines. */
const sentBy = (reader: Reader): string => `$."${editorOf(reader)}"`;

/** The file pipeline: chunks, versions, commits and the numbered log. Runs inside the vault's single thread. */
export class Files {
	sharing!: Sharing;
	readonly repeats: LogRepeats;

	constructor(
		private readonly sql: Sql,
		private readonly configDir: string,
		private readonly now: () => number,
		private readonly agents: Agents,
		meter: Meter
	) {
		this.repeats = new LogRepeats(sql, configDir, now, meter);
	}

	head(): number {
		return this.sql.all<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM log')[0]?.seq ?? 0;
	}

	/**
	 * Leaves out of the log what the round under way wrote for one person about a file (`Sharing.tick`), from `first` to `last`: nobody can have
	 * read it yet. The file's own line stays as nobody's, `hidden`: it's told to no one, and `asKnown` goes by it.
	 */
	takeBack(person: string, fileId: string, first: number, last: number): void {
		this.sql.run("UPDATE log SET action = 'hidden', person = '' WHERE seq >= ? AND seq <= ? AND person = ? AND file_id = ?", first, last, person, fileId);
		this.sql.run('DELETE FROM log WHERE seq >= ? AND seq <= ? AND person = ?', first, last, person);
	}

	/**
	 * Which of these chunks the reader has to send before a file of theirs can hold them. A chunk being cleaned up counts as
	 * missing (so it's uploaded again, and a commit can't use it until the clean-up is done); a present one is marked as
	 * offered, so clean-up leaves it alone for a day.
	 * → KEY: a chunk is there for whoever can read it or sent it in the last day (`chunkPresent`), and missing to everybody
	 *   else, stored or not. A hash says what a content is: files that hold the same content are stored once, and each person,
	 *   and each agent, sends what they can't read themselves.
	 * @param toStore - the caller puts what is missing into storage next (http/store-chunk.ts)
	 * @throws server-error for `toStore` while one of them is being deleted there: that is over in a moment
	 */
	missing(reader: Reader, hashes: string[], toStore = false): string[] {
		if (toStore && hashes.some((h) => this.sql.all('SELECT 1 FROM gc_pending WHERE hash = ?', h).length > 0)) throw new SyncError('server-error');
		const now = this.now();
		const own = sentBy(reader);
		const since = now - CHUNK_GRACE_MS;
		const lacks = new Set(hashes);
		// (Cloudflare takes 100 values with a statement.)
		for (let i = 0; i < hashes.length; i += 90) {
			const batch = hashes.slice(i, i + 90);
			const marks = batch.map(() => '?').join(',');
			for (const { hash, sent } of this.sql.all<{ hash: string; sent: number | null }>(
				`SELECT hash, json_extract(sent, ?) > ? AS sent FROM chunks WHERE hash IN (${marks}) AND hash NOT IN (SELECT hash FROM gc_pending)`,
				own,
				since,
				...batch
			))
				if (sent || this.canReadChunk(reader, hash)) lacks.delete(hash);
			// Marked as asked for whoever asks: who lacks a chunk is about to send it, and no deletion may begin meanwhile (clean-up.ts).
			// What they sent themselves counts from now on again too: a large file may take longer than a day to send.
			this.sql.run(
				`UPDATE chunks SET offered = ?, sent = CASE WHEN json_extract(sent, ?) > ? THEN json_set(sent, ?, ?) ELSE sent END WHERE hash IN (${marks})`,
				now,
				own,
				since,
				own,
				now,
				...batch
			);
		}
		return [...lacks];
	}

	/**
	 * A reader sent this chunk, and storage has it: for a day they may put it in a file, though they can read it nowhere yet.
	 * → KEY: who sent it is written in the chunk's own row, which is written here anyway. A table of its own would be one more
	 *   row, or two with its index, for each chunk of a first sync, of the 100,000 a day on Cloudflare's free plan.
	 */
	chunkPresent(reader: Reader, hash: string, size: number): void {
		const now = this.now();
		this.sql.run('INSERT OR IGNORE INTO chunks (hash, size, created) VALUES (?, ?, ?)', hash, size, now);
		this.sql.run(
			`UPDATE chunks SET offered = ?, unused_since = NULL,
			 sent = json_set((SELECT json_group_object(key, value) FROM json_each(chunks.sent) WHERE value > ?), ?, ?) WHERE hash = ?`,
			now,
			now - CHUNK_GRACE_MS,
			sentBy(reader),
			now,
			hash
		);
	}

	// ── Versions ──

	/** A new content version of a blob: recorded, and the one it replaces starts its time in the history. */
	private recordVersion(fileId: string, version: number, op: { hash: string; size: number; mtime: number }, by: string): void {
		const now = this.now();
		this.sql.run('UPDATE blob_versions SET replaced = ? WHERE file_id = ? AND replaced IS NULL', now, fileId);
		this.sql.run(
			'INSERT OR REPLACE INTO blob_versions (file_id, version, hash, size, mtime, created, replaced, by_person) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
			fileId,
			version,
			op.hash,
			op.size,
			op.mtime,
			now,
			by
		);
	}

	/** A file's versions still kept, newest first, with each one's chunks (to restore it). The owner's only. */
	versions(reader: Reader, fileId: string): { path: string; deleted: boolean; versions: BlobVersion[] } {
		const row = getFile(this.sql, fileId);
		if (!row || this.sharing.level(reader, row) === 'hidden') throw new SyncError('not-found');
		if (row.owner !== reader.person) throw new SyncError('forbidden');
		const current = row.content_version ?? row.version;
		const versions = this.sql
			.all<{ version: number; hash: string; size: number; mtime: number; created: number; replaced: number | null }>(
				'SELECT version, hash, size, mtime, created, replaced FROM blob_versions WHERE file_id = ? AND hash != ? ORDER BY version DESC',
				fileId,
				''
			)
			.map((v) => ({ ...v, current: v.version === current && !row.deleted, chunks: chunksOf(this.sql, fileId, v.version) }))
			// Handed over from a removed person: only the current version and later ones (the rest may hold what was hidden).
			.filter((v) => v.current || !row.history_from || v.created >= row.history_from);
		return { path: row.deleted ? row.path : this.shownPath(reader, row), deleted: !!row.deleted, versions };
	}

	/**
	 * The reader's own deleted files whose content is still kept, most recently deleted first: `DELETED_MAX` of them, and as many
	 * again that an agent made and wrote last.
	 * → KEY: apart, as an agent clears up after itself without limit (its scratch files, a lane's copies): in one list those took
	 *   the place of what a person deleted, which nothing else reaches.
	 */
	deletedFiles(reader: Reader): DeletedFile[] {
		return [false, true].flatMap((agents) => this.deletedOf(reader, agents)).sort((a, b) => b.deleted - a.deleted);
	}

	/** @param agents - those an agent made and wrote last, or all the others */
	private deletedOf(reader: Reader, agents: boolean): DeletedFile[] {
		// Notes: their newest kept text, which is the text they had when deleted.
		const notes = this.sql
			.all<{ file_id: string; path: string; size: number; at: number }>(
				`SELECT f.file_id, f.path, nv.size, nv.created AS at FROM files f
				 JOIN note_versions nv ON nv.file_id = f.file_id AND nv.n = (SELECT MAX(n) FROM note_versions WHERE file_id = f.file_id)
				 WHERE f.owner = ? AND f.deleted = 1 AND f.kind = 'note'
				   AND (nv.own != 0 AND ${MADE_BY_AGENT}) = ?
				 ORDER BY nv.created DESC LIMIT ${DELETED_MAX}`,
				reader.person,
				agents ? 1 : 0
			)
			.map((r) => ({ fileId: r.file_id, path: r.path, size: r.size, deleted: r.at, kind: 'note' as const }));
		return [...notes, ...this.blobsDeleted(reader, agents)].sort((a, b) => b.deleted - a.deleted).slice(0, DELETED_MAX);
	}

	private blobsDeleted(reader: Reader, agents: boolean): DeletedFile[] {
		return this.sql
			.all<{ file_id: string; path: string; size: number; at: number }>(
				`SELECT f.file_id, f.path, bv.size, bv.replaced AS at FROM files f
				 JOIN blob_versions bv ON bv.file_id = f.file_id AND bv.version = COALESCE(f.content_version, f.version)
				 WHERE f.owner = ? AND f.deleted = 1 AND f.kind = 'blob' AND bv.hash != ''
				   AND (COALESCE(bv.by_person, '') LIKE '${AGENT_EDITOR}%' AND ${MADE_BY_AGENT}) = ?
				   AND NOT EXISTS (SELECT 1 FROM files g WHERE g.deleted = 0 AND g.path_key = f.path_key AND g.file_id != f.file_id AND 0)
				 ORDER BY bv.replaced DESC LIMIT ${DELETED_MAX}`,
				reader.person,
				agents ? 1 : 0
			)
			.map((r) => ({ fileId: r.file_id, path: r.path, size: r.size, deleted: r.at, kind: 'blob' as const }));
	}

	/** A chunk may be read by anyone who may see a current version that uses it, and by the owner of a file any kept version of which does. */
	canReadChunk(reader: Reader, hash: string): boolean {
		// Their own files, with the earlier versions still kept (to restore them). Asked first, as it ends at the first it finds: a
		// large file that is saved often has each of its chunks in every version, and all of them are asked for at each save.
		// → An agent reads as its person, but not what they keep of their files' past: that is theirs to restore.
		const own =
			!reader.agent &&
			this.sql.all(
				`SELECT 1 FROM file_chunks fc JOIN blob_versions bv ON bv.file_id = fc.file_id AND bv.version = fc.version
				 JOIN files f ON f.file_id = fc.file_id WHERE fc.hash = ? AND f.owner = ? LIMIT 1`,
				hash,
				reader.person
			).length > 0;
		if (own) return true;
		return this.sql
			.all<FileRow>(
				`SELECT f.* FROM file_chunks fc JOIN files f ON f.file_id = fc.file_id AND fc.version = COALESCE(f.content_version, f.version)
				 WHERE fc.hash = ? AND f.deleted = 0 LIMIT 50`,
				hash
			)
			.some((row) => this.sharing.level(reader, row) !== 'hidden');
	}

	// ── Base facts read after upload ──

	/**
	 * Live bases whose facts weren't read from the content they have now (uploaded before the server read bases,
	 * or changed by an older server after a rollback), with what the Worker needs to read them: their current
	 * chunks. At most `max`, in a fixed order, leaving out `skip` (`fileId:hash` of ones that failed to read), so
	 * a base that keeps failing never holds back the ones after it.
	 */
	basesToRead(max: number, skip: ReadonlySet<string> = new Set()): BaseToRead[] {
		// LIKE folds ASCII case, which is all `.base` has; the extension check in TS keeps it exact. Asking for
		// `skip.size` more is enough: at most that many of them are skipped.
		return this.sql
			.all<FileRow>(
				"SELECT * FROM files WHERE deleted = 0 AND kind = 'blob' AND path LIKE '%.base' AND (base_hash IS NULL OR base_hash != hash) ORDER BY rowid LIMIT ?",
				max + skip.size
			)
			.filter((row) => isBasePath(row.path) && !skip.has(`${row.file_id}:${row.hash}`))
			.slice(0, max)
			.map((row) => ({ fileId: row.file_id, hash: row.hash, size: row.size, chunks: chunksOf(this.sql, row.file_id, row.content_version ?? row.version) }));
	}

	/**
	 * Stores a base's facts the Worker read, when the base still has the content they were read from (`hash`) and
	 * they differ from what's stored. Returns whether anything was written (so its subscriptions are told).
	 */
	storeBaseFacts(fileId: string, hash: string, facts: string): boolean {
		const row = getFile(this.sql, fileId);
		if (!row || row.deleted || row.kind !== 'blob' || row.hash !== hash) return false;
		if (row.base_hash === hash && row.base_facts === facts) return false;
		this.sql.run('UPDATE files SET base_facts = ?, base_hash = ? WHERE file_id = ?', facts, hash, fileId);
		return true;
	}

	file(reader: Reader, fileId: string): FileMeta {
		const row = getFile(this.sql, fileId);
		const level = row ? this.sharing.level(reader, row) : 'hidden';
		if (!row || level === 'hidden') throw new SyncError('not-found');
		return this.meta(reader, row, level);
	}

	/**
	 * `hold`: new files wait for this device's live edits up to `mark` before others may get them. `device`: the caller's
	 * device or machine, for `beforeWrite` (null: a change the server makes itself).
	 */
	commit(reader: Reader, ops: CommitOp[], notes: NoteSink, facts: (WorkerFacts | WorkerBaseFacts | null)[] = [], hold: Hold | null = null, device: string | null = null): CommitResult[] {
		this.hold = hold;
		this.device = device;
		this.ownerCloses = null;
		// (A `put` may take the file there away, too, once an op before it has moved that: see `put`.)
		const moves = ops.some((op) => op.op === 'rename' || op.op === 'folder');
		const deletes = ops.length > 1 ? ops.flatMap((op) => (op.op === 'delete' || (moves && op.op === 'put' && op.fileId) ? [op.fileId!] : [])) : [];
		const accesses = deletes.length ? this.agents.notEnded() : [];
		this.sawFirst = accesses.length ? new Map(deletes.map((fileId) => [fileId, this.seenByAccesses(getFile(this.sql, fileId), accesses)])) : null;
		return ops.map((op, i) => {
			try {
				return this.sql.tx(() => this.apply(reader, hold ? this.asKnown(reader, op) : op, notes, facts[i] ?? null));
			} catch (e) {
				if (e instanceof SyncError) return { ok: false, code: e.code, current: e.detail as FileMeta | undefined };
				throw e;
			}
		});
	}

	/**
	 * @param most - entries of the log the page is made of, at most (an agent's: always `LIMITS.changesPage`)
	 * @param endFor - an agent's machine (its id) that has nothing yet, and asks for the log's end in place of all that is in it (`LogPage.end`)
	 */
	changes(reader: Reader, since: number, most: number = LIMITS.changesPage, endFor?: string): LogPage {
		if (reader.agent) {
			const { agent } = reader;
			if (endFor === undefined) return this.agentChanges(reader, agent, since);
			// (First, as what the answer says of new files goes by it. Not done yet: it asks again, as if nothing had been said.)
			const isDone = this.sharing.agentMade.readFor(agent, endFor, (line) => this.agentChanges(reader, agent, line));
			const answer = this.agentChanges(reader, agent, this.head());
			return isDone ? { ...answer, end: true } : { ...answer, next: 0, more: true };
		}
		const rows = this.sql.all<LogRow>(
			'SELECT seq, file_id, action, path, from_path, person FROM log WHERE seq > ? AND (person IS NULL OR person = ?) ORDER BY seq LIMIT ?',
			since,
			reader.person,
			most
		);
		const entries: LogEntry[] = [];
		this.eachEntry(rows, (r, row) => {
			if (r.action === 'hidden') {
				entries.push({ seq: r.seq, action: 'hidden', fileId: r.file_id, path: '' });
				return;
			}
			if (!row) return;
			const level = this.sharing.level(reader, row);
			if (level === 'hidden') return;
			const file = this.meta(reader, row, level);
			// Where it is now, as for an agent's machine: devices find what they have of it by its id.
			if (r.action === 'rename') entries.push({ seq: r.seq, action: 'rename', file, from: '' });
			else entries.push({ seq: r.seq, action: r.action as 'put' | 'note' | 'delete', file });
		});
		const more = rows.length === most;
		return { entries, next: more ? rows[rows.length - 1].seq : Math.max(since, this.head()), more };
	}

	/** Goes through entries of the log, each with its file as it is now, if there is one: what is asked of the files is read for all of them at once. */
	private eachEntry(entries: readonly LogRow[], look: (entry: LogRow, row: FileRow | null) => void): void {
		const { ahead } = this.sharing;
		ahead.during(ahead.batchOf(ahead.files(entries.map((entry) => entry.file_id))), () => {
			for (const entry of entries) look(entry, ahead.file(entry.file_id));
		});
	}

	/**
	 * `changes` for an agent's machine, which may see only part of what its person's own devices do. An entry about a file
	 * it may not see says nothing, except that a file it could see has left its folders: that one is `hidden`, by its id
	 * alone. `rescope`: what it may see changed for another reason since (its folders, or a file made Private): it compares
	 * what it has with the snapshot.
	 * → KEY: only where a file is NOW is ever told, and only one it may see. An entry is read long after it was written, and
	 *   its old path may be of a folder that was Private or hidden then and isn't any more: so a move is told as the file
	 *   at its new place (its id says which one it was), and one that left without a path (`path` is '').
	 * → KEY: of a file that is deleted only that is told, to an agent that had it then (`sawIt`), whatever its folders are now.
	 */
	private agentChanges(reader: Reader, agent: AgentScope, since: number): LogPage {
		const rows = this.sql.all<LogRow>(
			'SELECT seq, file_id, action, path, from_path, person, at FROM log WHERE seq > ? AND (person IS NULL OR person = ? OR person = ?) ORDER BY seq LIMIT ?',
			since,
			reader.person,
			editorOf(reader),
			LIMITS.changesPage
		);
		const page: LogPage = { entries: [], next: 0, more: rows.length === LIMITS.changesPage };
		if (this.sharing.oneAudience(reader)) page.oneAudience = true;
		const inFolders = (path: string) => this.sharing.lanes.sees(path, agent) !== 'hidden';
		/** Whether a move took a file out of its folders: by where it went then, as it may have come back since and be kept from it. */
		const hasLeft = (r: LogRow) => r.action === 'rename' && !!r.from_path && inFolders(r.from_path) && !inFolders(r.path);
		const made = this.sql.all<{ created: number }>('SELECT created FROM agents WHERE agent_id = ?', agent.agentId)[0]?.created ?? 0;
		this.eachEntry(rows, (r, row) => {
			if (r.action === RESCOPE) {
				page.rescope = true;
				return;
			}
			if (r.action === 'hidden') {
				// Its person lost it. Whether the agent ever had it isn't known here, and not said: it compares.
				if (inFolders(r.path)) page.rescope = true;
				return;
			}
			if (!row) return;
			if (row.deleted) {
				// (Where it had left its folders before that, it compares, as below.)
				if (hasLeft(r)) page.rescope = true;
				if (r.action !== 'delete' || r.at < made) return;
				const saw = sawIt(r.from_path);
				if (saw?.includes(agent.agentId)) page.entries.push({ seq: r.seq, action: 'delete', file: this.meta(reader, row, 'edit') });
				// (One that doesn't say who had it.)
				else if (!saw && inFolders(r.path)) page.rescope = true;
				return;
			}
			const level = this.sharing.level(reader, row);
			if (level === 'hidden') {
				// Moved out of its folders: the same.
				if (hasLeft(r)) page.rescope = true;
				return;
			}
			page.entries.push({ seq: r.seq, action: row.kind === 'note' ? 'note' : 'put', file: this.meta(reader, row, level) });
		});
		page.next = page.more ? rows[rows.length - 1].seq : Math.max(since, this.head());
		// (Asked last: what is given to it with these counts.)
		if (this.sharing.agentMade.waits(agent)) page.newWaits = true;
		return page;
	}

	/** The accesses that see a file, as `delete` keeps them in the log. */
	private seenByAccesses(row: FileRow | null, all = this.agents.notEnded()): string[] {
		if (!all.length || !row || row.deleted) return [];
		return this.sharing.agentMade.asking(() => all.filter((reader) => this.sharing.level(reader, row!) !== 'hidden').map((reader) => reader.agent.agentId));
	}

	/** Those of the files that a commit of several ops deletes, before the first of them: what one op opens for a moment and the next takes away, nobody had. */
	private sawFirst: ReadonlyMap<string, string[]> | null = null;

	private readonly rescoped = new Set<string>();

	/**
	 * Tells an agent's machines that what they may see changed other than by a file moving (see `agentChanges`): one log
	 * entry for them alone, written once the request is done (`writeRescopes`), however many of its changes asked for it.
	 */
	rescope(agentId: string): void {
		this.rescoped.add(agentId);
		this.sharing.agentMade.startsOver(agentId);
	}

	/** Whether an agent's machines are told to compare once this request is done. */
	compares(agentId: string): boolean {
		return this.rescoped.has(agentId);
	}

	/** Writes the entries `rescope` asked for. Returns whether there were any: the caller then announces the head. */
	writeRescopes(): boolean {
		if (!this.rescoped.size) return false;
		for (const agentId of this.rescoped) {
			const person = editorOf({ person: '', admin: false, agent: { agentId, folders: [], hidden: [], includePrivate: false } });
			this.sql.run('INSERT INTO log (file_id, action, path, person, at) VALUES (?, ?, ?, ?, ?)', '', RESCOPE, '', person, this.now());
		}
		this.rescoped.clear();
		return true;
	}

	/** Every live shared file in a folder or below it, whoever's. */
	private filesIn(folder: string, limit = -1): FileRow[] {
		const prefix = pathKey(folder.replace(/\/+$/, ''), 'vault', '') + '/';
		// Every key starting with `prefix`: from it up to the same text with its last character ('/') raised by one.
		return this.sql.all<FileRow>("SELECT * FROM files WHERE deleted = 0 AND scope = 'vault' AND path_key >= ? AND path_key < ? LIMIT ?", prefix, prefix.slice(0, -1) + '0', limit);
	}

	private holdsFiles(folder: string): boolean {
		return this.filesIn(folder, 1).length > 0;
	}

	/**
	 * The live files at some paths or anywhere below them, in any letter case, by the index and in its order, as `snapshot` reads all of them. With
	 * them any that a reader may be shown there though it's at another path (`shownPath`).
	 * @param tops - none of them below another
	 * → GOTCHA: as they were asked for, not in lower case: that of a Greek Σ depends on what follows, so an owner's name has to go first (`clashKeys`).
	 */
	private filesBelow(reader: Reader, tops: readonly string[]): FileRow[] {
		const found = new Map<string, FileRow>();
		const read = (where: string, ...keys: string[]) => {
			for (const row of this.sql.all<FileRow>(`SELECT * FROM files WHERE deleted = 0 AND ${where}`, ...keys)) found.set(row.file_id, row);
		};
		const scopes = ['vault', 'person'] as const;
		for (const key of new Set(tops.flatMap((top) => scopes.flatMap((scope) => this.clashKeys(top, scope, reader.person))))) read('path_key = ?', key);
		for (const key of new Set(tops.flatMap((top) => scopes.map((scope) => pathKey(top, scope, reader.person))))) read('path_key >= ? AND path_key < ?', `${key}/`, `${key}0`);
		return [...found.values()].sort((a, b) => compareKeys(a.path_key, b.path_key));
	}

	/**
	 * Every file a reader may see, for a first sync.
	 * @param paths - only those at one of these paths or below it, as the reader sees them, in any letter case; '' is the whole vault. The rest of
	 *   the answer is the same, but for `below`, which says that files were left out, and `newWaits`, which may be missing then: the machine is more
	 *   careful without it
	 * → GOTCHA: what an access with Private files may see depends on what it was given before, by the files ahead in the same list too
	 *   (`AgentMade.gives`): a new file in its first hold is in the whole list behind a closed one, and not in one without that.
	 *   The machine hears of it once the hold is over, as any other access does.
	 */
	snapshot(reader: Reader, paths: readonly string[] = ['']): { files: FileMeta[]; head: number; below?: true } & AgentAudience {
		const head = this.head();
		const keys = paths.includes('') ? [] : [...new Set(paths.map((path) => path.toLowerCase()))];
		const tops = keys.filter((key) => !keys.some((above) => key.startsWith(`${above}/`)));
		const rows = tops.length ? this.filesBelow(reader, paths.filter((path) => tops.includes(path.toLowerCase()))) : this.sql.all<FileRow>('SELECT * FROM files WHERE deleted = 0');
		const { ahead } = this.sharing;
		const seen = this.sharing.agentPrivacy
			.reading(() => ahead.each(rows, (row) => ({ row, level: this.sharing.level(reader, row) })))
			.filter((x) => x.level !== 'hidden');
		const levels = new Map(seen.map((x) => [x.row, x.level]));
		const all = ahead.each([...levels.keys()], (row) => this.meta(reader, row, levels.get(row)!));
		const isBelow = (path: string) => tops.some((top) => path === top || path.startsWith(`${top}/`));
		const files = tops.length ? all.filter((file) => isBelow(file.path.toLowerCase())) : all;
		return { files, head, ...(tops.length ? { below: true } : {}), ...(this.sharing.oneAudience(reader) ? { oneAudience: true } : {}), ...(reader.agent && this.sharing.agentMade.waits(reader.agent) ? { newWaits: true } : {}) };
	}

	/** Called for every file logged (what subscriptions watch): once for each at the end of a change made by `through`, else at each entry. */
	onLog: ((fileId: string) => void) | null = null;
	/**
	 * Called when a file began or ceased to go by a name: made, moved, deleted, or seen or no longer seen (`gone`) by `person`.
	 * `paths`: where it is and was; where that person last saw it, when it's gone for them.
	 */
	onNamed: ((fileId: string, paths: string[], person: string | null, gone: boolean) => void) | null = null;
	/** What the change under way logged (`through`). */
	private logged: { files: Set<string>; named: { fileId: string; paths: string[]; person: string | null; gone: boolean }[] } | null = null;

	/**
	 * Makes a change, and calls `onLog` once it's through for each file it logged, then `onNamed`: a file is looked at once, as
	 * it is then for everybody. Within another change, that one's end counts. One that throws calls nothing.
	 */
	through<T>(change: () => T): T {
		if (this.logged) return change();
		const logged: NonNullable<Files['logged']> = (this.logged = { files: new Set(), named: [] });
		let result: T;
		try {
			result = change();
		} finally {
			this.logged = null;
		}
		for (const fileId of logged.files) this.onLog?.(fileId);
		for (const { fileId, paths, person, gone } of logged.named) this.onNamed?.(fileId, paths, person, gone);
		return result;
	}

	/** @param made - it's a file's first entry */
	log(fileId: string, action: string, path: string, from: string | null = null, person: string | null = null, made = false): void {
		// A note's log entry says "this note changed": only the latest one matters, so older ones are dropped.
		if (action === 'note') this.sql.run("DELETE FROM log WHERE file_id = ? AND action = 'note' AND person IS ?", fileId, person);
		this.sql.run(
			'INSERT INTO log (file_id, action, path, from_path, person, at) VALUES (?, ?, ?, ?, ?, ?)',
			fileId,
			action,
			path,
			from,
			person,
			this.now()
		);
		// The same of any other file, but never past a move or a delete of it (log-repeats.ts).
		if (action === 'put') this.repeats.written(fileId);
		// An ordinary save tells everybody that the file changed, and changes no name.
		const saved = person === null && !made && (action === 'note' || action === 'put');
		const paths = action !== 'rename' || from === null || from === path ? [path] : [path, from];
		const gone = action === 'hidden';
		if (this.logged) {
			this.logged.files.add(fileId);
			if (!saved) this.logged.named.push({ fileId, paths, person, gone });
			return;
		}
		this.onLog?.(fileId);
		if (!saved) this.onNamed?.(fileId, paths, person, gone);
	}

	private hold: Hold | null = null;
	private device: string | null = null;
	/** `LeftClosed.hasClosed` of who makes the commit under way, once it's asked. */
	private ownerCloses: boolean | null = null;

	/** Whether the commit under way is a device's own, not a file the server makes itself. */
	get ofDevice(): boolean {
		return this.hold !== null;
	}

	/**
	 * Asked before anything is written to a path, by `commit` here and by the vault for live edits: throws to refuse it (a
	 * claimed folder, a live note in an exact one, an agent's deletes held). A move asks about both its paths. `fileId`:
	 * the file being deleted, for `delete` alone.
	 */
	beforeWrite: (reader: Reader, device: string | null, path: string, kind: WriteKind, fileId?: string) => void = () => {};
	/**
	 * Told after a commit changed a file: what an agent did is listed for its person. `from`: where a moved one was. `mayBe`: what its device says
	 * a new one may be (`CommitOp.mayBe`).
	 */
	afterWrite: (reader: Reader, row: FileRow, kind: WriteKind, made: boolean, more?: { from?: string; mayBe?: readonly string[] }) => void = () => {};

	/**
	 * How long a new file is held from other people (`hold_ms`), and what it waits for first. Only a note made empty
	 * is held while typed (its owner's choice, `note_hold`); a note made with its text for `LIMITS.newFileHoldMs`,
	 * its `Private` having been read from that first upload (made by a device from before `markAfter`:
	 * `LIMITS.holdMs`, as every new file was, since it doesn't say whether Obsidian made it empty). An attachment waits first:
	 * - for its device's live edits up to the commit's marker, when the server hadn't had them yet (as before);
	 * - else, from a device that marks after its commits (`markAfter`), for that next mark, so an image pasted while
	 *   the commit was on its way waits for the embed its note got meanwhile (which may make it private);
	 * then `LIMITS.newFileHoldMs`. From a device before `markAfter`, after its marker's edits if ahead, it is held
	 * `LIMITS.holdMs`, as every new file was, since an embed typed during its commit could still be on its way.
	 */
	private holdNew(fileId: string, scope: string, kind: 'empty-note' | 'note' | 'blob', owner: string, { looked, copyOf = [], atOnce = false }: { looked: boolean; copyOf?: readonly string[]; atOnce?: boolean }): void {
		if (scope !== 'vault') return;
		const from = this.hold;
		const waits = kind === 'blob' && !!from && (from.ahead || from.markAfter);
		const chosen = this.sql.all<{ h: number | null }>('SELECT note_hold AS h FROM people WHERE person_id = ?', owner)[0]?.h;
		// A device from before it marked after commits (`markAfter`) also sends no `madeEmpty`: its notes are held as before. So are the
		// files of one that doesn't say what is missing there (`looked`), where that matters; and one that holds what a closed one does, as
		// a program that moves a file may copy it first and delete the old one a little later (left-closed.ts).
		const older = !!from && (!from.markAfter || this.isUnsure(owner, looked, copyOf));
		const holdMs = kind === 'empty-note' ? (chosen ?? LIMITS.holdMs) : !older && (kind === 'note' || waits) ? (atOnce ? 0 : LIMITS.newFileHoldMs) : LIMITS.holdMs;
		this.sql.run('UPDATE files SET hold_ms = ? WHERE file_id = ?', holdMs, fileId);
		// A note waits for the edits ahead of it too: they may be its own (typed as it was made).
		if (from && (from.ahead || waits)) this.sql.run('UPDATE files SET wait_device = ?, wait_mark = ?, wait_run = ? WHERE file_id = ?', from.device, from.mark, from.run, fileId);
	}

	/** Whether a new file may be a closed one of its owner's, for all its device says (`holdNew`). */
	private isUnsure(owner: string, looked: boolean, copyOf: readonly string[] = []): boolean {
		const { leftClosed } = this.sharing;
		return looked ? copyOf.length > 0 && leftClosed.closedOf(copyOf, owner).length > 0 : (this.ownerCloses ??= leftClosed.hasClosed(owner));
	}

	/**
	 * A device's move of its person's own file or of a folder, which may have been closed since that device last read the log, or lately,
	 * where it doesn't say how far it had: they may not have known, so the move is no word of theirs to open it, as one that nothing told
	 * the device of (`unseen`). Closed is what was taken from somebody (`hidden`), or any file once their marks or rules changed (`marked`).
	 */
	private asKnown(reader: Reader, op: CommitOp): CommitOp {
		if ((op.op !== 'rename' && op.op !== 'folder') || op.unseen || reader.agent) return op;
		const file = op.op === 'rename' ? op.fileId : null;
		if (file !== null && getFile(this.sql, file)?.owner !== reader.person) return op;
		// (Further than the log goes, as after the server was put back from a copy: that says nothing.)
		const read = op.read !== undefined && op.read <= this.head() ? op.read : undefined;
		const isNews = (line?: { seq: number; at: number }) => !!line && (read === undefined ? line.at >= this.now() - LATELY_MS : line.seq > read);
		const [hidden] = file === null ? [] : this.sql.all<{ seq: number; at: number }>("SELECT seq, at FROM log WHERE file_id = ? AND action = 'hidden' ORDER BY seq DESC LIMIT 1", file);
		const [marked] = this.sql.all<{ seq: number; at: number }>("SELECT seq, at FROM log WHERE file_id = '' AND action = ? AND person = ? AND from_path IS NOT ? ORDER BY seq DESC LIMIT 1", MARKED, reader.person, this.device ?? '');
		return isNews(hidden) || isNews(marked) ? { ...op, unseen: true } : op;
	}

	/**
	 * Writes down that a person's marks or rules changed, for `asKnown`: nobody may have lost a file by it.
	 * → KEY: also when one is taken off, or goes to another place or person: whoever moves a file there by an older list means the old state.
	 * @param device - whose move of a folder or file took marks along (in the line's `from_path`): no news to it, and its files' own moves come right
	 *   after. So the latest line of each device is kept, beside that of all other changes (null).
	 */
	marked(person: string, device: string | null = null): void {
		this.sql.run("DELETE FROM log WHERE file_id = '' AND action = ? AND person = ? AND from_path IS ?", MARKED, person, device);
		this.sql.run('INSERT INTO log (file_id, action, path, from_path, person, at) VALUES (?, ?, ?, ?, ?, ?)', '', MARKED, '', device, person, this.now());
	}

	private apply(reader: Reader, op: CommitOp, notes: NoteSink, facts: WorkerFacts | WorkerBaseFacts | null): CommitResult {
		const { agentPrivacy } = this.sharing;
		const files = this.mayOpenOrHide(editorOf(reader), op, facts);
		// Of all that a move touches: each file goes by whose it is.
		const unseen = op.op === 'rename' && op.unseen ? files.filter((id) => editorFor(reader, op, getFile(this.sql, id)?.owner) === UNSEEN) : [];
		return agentPrivacy.telling(unseen, UNSEEN, () => agentPrivacy.telling(files, editorOf(reader), () => this.applyOne(reader, op, notes, facts)));
	}

	/**
	 * Files whose being Private for agents (agent-privacy.ts) an op on a file that's already there can change without a log
	 * entry saying so: the pictures a note embeds, a picture given another name than its notes embed it by, and those with the
	 * name of a file that is made, moved or deleted (`namedAs`). What a new note embeds is told by `Sharing.setEmbeds`.
	 */
	private mayOpenOrHide(editor: Editor, op: CommitOp, facts: WorkerFacts | WorkerBaseFacts | null): string[] {
		if (op.op === 'folder') return [];
		const privacy = this.sharing.agentPrivacy;
		const row = op.op !== 'note' && op.fileId ? getFile(this.sql, op.fileId) : null;
		if (!row) return 'path' in op ? privacy.namedAs(editor, op.path) : [];
		if (op.op === 'put') return facts && 'facts' in facts ? privacy.touchedBy(row, facts.facts, editor) : [];
		return [row.file_id, ...privacy.picturesOf(row, editor), ...privacy.namedAs(editor, row.path, ...(op.op === 'rename' ? [op.to] : []))];
	}

	private applyOne(reader: Reader, op: CommitOp, notes: NoteSink, facts: WorkerFacts | WorkerBaseFacts | null): CommitResult {
		switch (op.op) {
			case 'put':
				return this.put(reader, op, facts);
			case 'note':
				return this.createNote(reader, op, notes);
			case 'delete':
				return this.remove(reader, op, notes);
			case 'rename':
				return this.rename(reader, op);
			case 'folder':
				// Private marks are its person's to move.
				if (reader.agent) throw new SyncError('forbidden');
				this.sharing.agentPrivacy.turningBeside(reader.person, op.to);
				// Not a file: moves the caller's folder marks (see Sharing.moveFolder). No file id or version to report.
				if (op.unseen) this.sharing.leftClosed.folderMoved(reader.person, op.from, op.to, op.joined, (but) => this.sharing.moveFolder(reader.person, op.from, op.to, this.device, but));
				else this.sharing.moveFolder(reader.person, op.from, op.to, this.device);
				// Their agents' folders go along, before the files do; what was at the new place already is the agents' now, or Private.
				const real = this.renameOf(reader, op.from, op.to);
				for (const agentId of this.agents.moveFolder(reader.person, op.from, op.to, real)) this.rescope(agentId);
				// So does what lanes' files stand for, in everyone's lanes.
				if (this.sharing.lanes.moved(reader.person, op.from, op.to, real.moves)) for (const { agent } of this.agents.notEnded()) this.rescope(agent.agentId);
				this.sharing.agentPrivacy.tellUnder(reader.person, op.to);
				return { ok: true, fileId: '', version: 0 };
		}
	}

	/**
	 * What `Agents.moveFolder` asks of a rename by someone who isn't an agent's person. It counts when they can move a file of
	 * that folder, and to a place that is new: into one that is there already, each file they move is held back by itself
	 * (`AgentPrivacy.moved`), and the rest of it is none of theirs to hide.
	 */
	private renameOf(reader: Reader, from: string, to: string): { moves: () => boolean; holds: (owner: string, folder: string) => boolean } {
		let moves: boolean | null = null;
		return {
			moves: () => (moves ??= !this.holdsFiles(to) && this.filesIn(from).some((row) => this.sharing.level(reader, row) === 'edit')),
			holds: (owner, folder) => this.sharing.ownFilesIn(owner, folder).length > 0
		};
	}

	/** @param known - see `mayWritePath` */
	private classify(reader: Reader, path: string, known = '') {
		const cls = classifyPath(path, { configDir: this.configDir });
		if (!syncs(cls)) throw new SyncError('bad-request');
		if (!mayWritePath(reader, path, this.configDir, known)) throw new SyncError('forbidden');
		return cls;
	}

	/**
	 * Another live file the reader can see holds the path (or shows there for them). A file hidden from them
	 * doesn't: both exist, each person sees theirs at the path, and nothing tells the reader the other is there.
	 */
	private taken(reader: Reader, key: string, path: string): void {
		for (const row of this.sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0', key)) {
			const level = this.sharing.level(reader, row);
			if (level !== 'hidden') throw new SyncError('path-taken', undefined, this.meta(reader, row, level));
		}
		// "Plan (Basia).md": where the reader sees Basia's Plan.md, so a new file there would land on it.
		const plain = withoutOwner(path);
		if (plain === null) return;
		for (const row of this.sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0', pathKey(plain, 'vault', reader.person))) {
			const level = this.sharing.level(reader, row);
			if (level !== 'hidden' && this.shownPath(reader, row).toLowerCase() === path.toLowerCase()) throw new SyncError('path-taken', undefined, this.meta(reader, row, level));
		}
	}

	/** A file's details as this reader sees them: its path with its owner's name added after a clash. */
	meta(reader: Reader, row: FileRow, level: Level): FileMeta {
		const meta = toMeta(this.sharing.ahead, row, level);
		return row.deleted ? meta : { ...meta, path: this.shownPath(reader, row) };
	}

	/**
	 * Where the reader sees a file. Files at the same path that the reader can see: theirs keeps the path (or, if
	 * none is theirs, the one there longest); each other one gets its owner's name, `Plan (Basia).md`.
	 * → KEY: a file whose `path_key` no other live file shares always shows at its own path. `VaultCore.findNotes`
	 *   relies on it to search most files without asking here; change both together.
	 */
	shownPath(reader: Reader, row: Pick<FileRow, 'file_id' | 'path' | 'path_key' | 'scope' | 'owner'>): string {
		if (this.sharing.ahead.isAlone(row)) return row.path;
		const all = this.sql.all<FileRow & { rid: number }>('SELECT rowid AS rid, * FROM files WHERE path_key = ? AND deleted = 0', row.path_key);
		if (all.length < 2) return row.path;
		const seen = all.filter((r) => r.file_id === row.file_id || this.sharing.level(reader, r) !== 'hidden');
		if (seen.length < 2) return row.path;
		seen.sort((a, b) => (a.owner === reader.person ? 0 : 1) - (b.owner === reader.person ? 0 : 1) || a.rid - b.rid);
		if (seen[0].file_id === row.file_id) return row.path;
		const name = this.sql.all<{ name: string }>('SELECT name FROM people WHERE person_id = ?', row.owner)[0]?.name ?? 'someone';
		const rest = seen.slice(1).filter((r) => r.owner === row.owner);
		let n = Math.max(0, rest.findIndex((r) => r.file_id === row.file_id));
		// A name the reader already sees a real file at (someone named theirs "Plan (Basia).md"): the next number.
		for (let tries = 0; tries < 50; tries++, n++) {
			const shown = withOwner(row.path, n > 0 ? `${name} ${n + 1}` : name);
			const holders = this.sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0', pathKey(shown, row.scope, row.owner));
			if (!holders.some((h) => this.sharing.level(reader, h) !== 'hidden')) return shown;
		}
		return withOwner(row.path, `${name} ${row.file_id.slice(0, 6)}`);
	}

	/** The live file the reader sees at `path` (its owner's name added after a clash), in any letter case, or null: there is no second one that differs in that alone. */
	seenAt(reader: Reader, path: string): FileRow | null {
		const scope = scopeOf(classifyPath(path, { configDir: this.configDir }));
		for (const key of this.clashKeys(path, scope, reader.person))
			for (const row of this.sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0', key))
				if (this.sharing.level(reader, row) !== 'hidden' && this.shownPath(reader, row).toLowerCase() === path.toLowerCase()) return row;
		return null;
	}

	/** The path keys whose files' shown paths can depend on a file at `path`: its own, and the one its name may copy. */
	private clashKeys(path: string, scope: FileRow['scope'], owner: string): string[] {
		const plain = withoutOwner(path);
		return plain === null ? [pathKey(path, scope, owner)] : [pathKey(path, scope, owner), pathKey(plain, scope, owner)];
	}

	/**
	 * Files sharing a path with this one may now show elsewhere for `person` (this one became visible or hidden to
	 * them): each gets a log entry for that person only, so their devices fetch where they now see it.
	 * @param at - where it is, or was for them
	 */
	touchClashes(fileId: string, at: string, person: string): void {
		const row = getFile(this.sql, fileId);
		if (!row) return;
		const reader = this.sharing.people.readerFor(person);
		// (Where it is now only for who sees it there.)
		const paths = reader && this.sharing.level(reader, row) !== 'hidden' ? [at, row.path] : [at];
		for (const key of new Set(paths.flatMap((path) => this.clashKeys(path, row.scope, row.owner)))) {
			for (const other of this.sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0 AND file_id != ?', key, fileId)) {
				this.log(other.file_id, 'rename', other.path, other.path, person);
			}
		}
	}

	/**
	 * The same for an access's machines, which hear of a file's change by itself: one that they may see from now on is told
	 * with those that share its path, as each of these can have another name for them now. (In whichever order: a machine
	 * makes room for it either way.)
	 * → KEY: only those that the access may see. An entry for a hidden file would say, by the number that each answer ends
	 *   with, that there is one of that name.
	 */
	appeared(reader: Reader, row: FileRow): void {
		for (const key of this.clashKeys(row.path, row.scope, row.owner)) {
			for (const other of this.sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0 AND file_id != ?', key, row.file_id)) {
				if (this.sharing.level(reader, other) !== 'hidden') this.log(other.file_id, 'rename', other.path, other.path, editorOf(reader));
			}
		}
		this.log(row.file_id, row.kind === 'note' ? 'note' : 'put', row.path, null, editorOf(reader));
	}

	/**
	 * The people who see this file and another live one at `key`: only their shown paths can change when it
	 * appears, goes or moves there. Nobody else is told anything (a hidden file reveals nothing, not even when).
	 */
	clashWitnesses(row: FileRow, key: string): string[] {
		const keys = new Set([key, ...this.clashKeys(row.path, row.scope, row.owner)]);
		const others = [...keys].flatMap((k) => this.sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0 AND file_id != ?', k, row.file_id));
		if (!others.length) return [];
		const people = this.sql.all<{ person_id: string; admin: number }>('SELECT person_id, admin FROM people WHERE removed = 0');
		return people
			.map((p) => ({ person: p.person_id, admin: !!p.admin }))
			.filter((reader) => this.sharing.level(reader, row) !== 'hidden' && others.some((o) => this.sharing.level(reader, o) !== 'hidden'))
			.map((r) => r.person);
	}

	private tellWitnesses(fileId: string, at: string, people: string[]): void {
		for (const person of people) this.touchClashes(fileId, at, person);
	}

	private editable(reader: Reader, fileId: string, base: number): FileRow {
		const row = getFile(this.sql, fileId);
		if (!row) throw new SyncError('not-found');
		const level = this.sharing.level(reader, row);
		if (level === 'hidden') throw new SyncError('not-found');
		if (level !== 'edit') throw new SyncError('forbidden');
		if (row.deleted || row.version !== base) throw new SyncError('conflict', undefined, toMeta(this.sharing.ahead, row, level));
		return row;
	}

	private put(reader: Reader, op: Extract<CommitOp, { op: 'put' }>, read: WorkerFacts | WorkerBaseFacts | null): CommitResult {
		// A base's facts are stored on their own and touch no sharing; everything below about `facts` is a note's.
		const facts = read && 'facts' in read ? read : null;
		const baseFacts = read && 'base' in read ? read.base : null;
		// (What the caller can't see says nothing here either.)
		const there = op.fileId ? getFile(this.sql, op.fileId) : null;
		const cls = this.classify(reader, op.path, there && this.sharing.level(reader, there) !== 'hidden' ? there.path : '');
		// A note too large for live editing syncs as a whole file, with its facts read by the Worker.
		if (cls === 'note' && !facts) throw new SyncError('bad-request');
		if (this.missing(reader, op.chunks.map((c) => c.hash)).length) throw new SyncError('missing-chunks');
		if (op.chunks.reduce((n, c) => n + c.size, 0) !== op.size) throw new SyncError('bad-request');
		this.beforeWrite(reader, this.device, op.path, 'put');
		const scope = scopeOf(cls);
		let fileId: string;
		let version: number;
		if (!op.fileId) {
			if (op.base !== null) throw new SyncError('bad-request');
			const key = pathKey(op.path, scope, reader.person);
			this.taken(reader, key, op.path);
			fileId = randomId(12);
			version = 1;
			this.sql.run(
				'INSERT INTO files (file_id, path, scope, owner, kind, version, hash, size, mtime, path_key, content_version, base_facts, base_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
				fileId,
				op.path,
				scope,
				reader.person,
				'blob',
				version,
				op.hash,
				op.size,
				op.mtime,
				key,
				baseFacts,
				baseFacts === null ? null : op.hash
			);
			if (facts) this.sql.run('UPDATE files SET facts = ? WHERE file_id = ?', facts.facts, fileId);
			if (facts) this.sharing.lastShown.lettingGo(getFile(this.sql, fileId)!, facts.facts, editorOf(reader));
			this.recordVersion(fileId, version, op, editorOf(reader));
			this.holdNew(fileId, scope, 'blob', reader.person, { looked: !!op.mayBe || !!reader.agent, copyOf: op.copyOf });
			this.sharing.embedAccess.named(fileId, null, editorOf(reader));
			this.arrives(reader, fileId, !op.size, op);
			this.sharing.changed(fileId, editorOf(reader), true);
			if (facts) this.sharing.setEmbeds(fileId, embedsOf(facts.facts), editorOf(reader));
			// A new attachment may already be embedded by notes made before it arrived.
			else this.sharing.changed(fileId, editorOf(reader), false, undefined, true);
		} else {
			const row = this.editable(reader, op.fileId, op.base ?? -1);
			// (In any letter case: each device names a folder as its own disk does.)
			const isIt = (path: string) => path.toLowerCase() === op.path.toLowerCase();
			if (row.kind !== 'blob' || (!isIt(row.path) && !isIt(this.shownPath(reader, row)))) throw new SyncError('bad-request');
			// Another file was put over it: that one is a new file, and this one is gone (`files/over`, which an older device doesn't ask).
			if (this.mayBeClosed(reader, row.path) && this.sharing.leftClosed.showsAnother(row, op, { person: reader.person, device: this.device })) {
				if (row.owner !== reader.person) throw new SyncError('forbidden');
				this.remove(reader, { op: 'delete', fileId: row.file_id, base: row.version });
				return this.put(reader, { ...op, path: row.path, fileId: undefined, base: null }, read);
			}
			if (op.replaces && this.mayBeClosed(reader, row.path)) this.sharing.leftClosed.replaced(row, { person: reader.person, device: this.device }, { hash: row.hash, size: row.size });
			fileId = row.file_id;
			version = row.version + 1;
			this.sharing.agentPrivacy.writing(row, editorOf(reader));
			// Base facts always replaced with the content's, so they never outlive what they were read from.
			this.sql.run(
				'UPDATE files SET version = ?, content_version = ?, hash = ?, size = ?, mtime = ?, base_facts = ?, base_hash = ? WHERE file_id = ?',
				version,
				version,
				op.hash,
				op.size,
				op.mtime,
				baseFacts,
				baseFacts === null ? null : op.hash,
				fileId
			);
			this.recordVersion(fileId, version, op, editorOf(reader));
			if (facts) {
				this.sharing.lastShown.lettingGo(row, facts.facts, editorOf(reader));
				this.sql.run('UPDATE files SET facts = ? WHERE file_id = ?', facts.facts, fileId);
				this.sharing.changed(fileId, editorOf(reader));
				this.sharing.setEmbeds(fileId, embedsOf(facts.facts), editorOf(reader));
			}
		}
		op.chunks.forEach((c, ord) =>
			this.sql.run('INSERT INTO file_chunks (file_id, version, ord, hash, size) VALUES (?, ?, ?, ?, ?)', fileId, version, ord, c.hash, c.size)
		);
		const stored = getFile(this.sql, fileId)!;
		this.log(fileId, 'put', stored.path, null, null, !op.fileId);
		if (!op.fileId) this.tellWitnesses(fileId, stored.path, this.clashWitnesses(stored, stored.path_key));
		this.afterWrite(reader, stored, 'put', !op.fileId, op);
		return { ok: true, fileId, version };
	}

	/** A person's device made a file: it may be one that went (left-closed.ts). Not one the server makes itself, nor an access's (agent-made.ts). */
	private arrives(reader: Reader, fileId: string, isEmpty: boolean, { path, mayBe, alike, stays, mayBeMore, was }: Extract<CommitOp, { op: 'put' | 'note' }>, isNew = false): void {
		if (!this.mayBeClosed(reader, path)) return;
		this.sharing.leftClosed.arrives(getFile(this.sql, fileId)!, { person: reader.person, device: this.device }, isEmpty, mayBe && { ids: mayBe, alike, stays, more: !!mayBeMore, was }, isNew);
	}

	/** Whether left-closed.ts is asked of a file: one of a person's device, and none of the plugins, themes and settings that all devices share. */
	private mayBeClosed(reader: Reader, path: string): boolean {
		return this.ofDevice && !reader.agent && !adminOnly(classifyPath(path, { configDir: this.configDir }));
	}

	private createNote(reader: Reader, op: Extract<CommitOp, { op: 'note' }>, notes: NoteSink): CommitResult {
		if (this.classify(reader, op.path) !== 'note') throw new SyncError('bad-request');
		const updates = op.segments?.length ? op.segments.map(fromBase64) : [fromBase64(op.update)];
		const pdfs = notes.annotations(reader, op, updates, () => this.isUnsure(reader.person, !!op.mayBe, op.copyOf));
		const joins = pdfs?.joins;
		if (joins && joins.first.path_key === pathKey(op.path, joins.first.scope, joins.first.owner)) {
			joins.join();
			return { ok: false, code: 'path-taken', current: this.meta(reader, getFile(this.sql, joins.first.file_id)!, 'edit'), joined: true, ...(joins.had ? { had: joins.had } : {}) };
		}
		const made = this.makeNote(reader, pdfs?.path ? { ...op, path: pdfs.path } : op, updates, notes, { atOnce: !!pdfs?.atOnce, passes: !!joins });
		if (!joins) return made;
		// → KEY: joined, but not at the path its device has it at: made there and deleted at once. That is what every device understands: it
		//   takes its file away, or sends it again if more was drawn in it meanwhile.
		const gone = this.remove(reader, { op: 'delete', fileId: made.fileId, base: made.version });
		joins.join();
		return gone;
	}

	/** `atOnce`: `Annotations.atOnce`. `passes`: it's deleted at once, as another note has all it holds. */
	private makeNote(reader: Reader, op: Extract<CommitOp, { op: 'note' }>, updates: Uint8Array[], notes: NoteSink, { atOnce, passes }: { atOnce: boolean; passes: boolean }): Extract<CommitResult, { ok: true }> {
		const cls = this.classify(reader, op.path);
		this.beforeWrite(reader, this.device, op.path, 'note');
		const scope = scopeOf(cls);
		const key = pathKey(op.path, scope, reader.person);
		this.taken(reader, key, op.path);
		const fileId = randomId(12);
		this.sql.run(
			'INSERT INTO files (file_id, path, scope, owner, kind, version, mtime, path_key) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
			fileId,
			op.path,
			scope,
			reader.person,
			'note',
			op.mtime,
			key
		);
		const facts = notes.create(fileId, updates, op.path);
		// (What it shows, the other one does from now on: with this one deleted, a picture would wait as one that nothing shows any more.)
		if (passes) facts.facts = JSON.stringify({ ...JSON.parse(facts.facts), embeds: [], shows: undefined });
		this.sql.run('UPDATE files SET facts = ? WHERE file_id = ?', facts.facts, fileId);
		this.sharing.lastShown.lettingGo(getFile(this.sql, fileId)!, facts.facts, editorOf(reader));
		this.log(fileId, 'note', op.path, null, null, true);
		this.tellWitnesses(fileId, op.path, this.clashWitnesses(getFile(this.sql, fileId)!, key));
		// Made empty, as its device says, or empty as it arrived: typed after, so held while it's typed.
		this.holdNew(fileId, scope, facts.empty || op.madeEmpty ? 'empty-note' : 'note', reader.person, { looked: !!op.mayBe || !!reader.agent, copyOf: op.copyOf, atOnce });
		this.arrives(reader, fileId, facts.empty || !!op.madeEmpty, op, !!op.madeEmpty);
		this.sharing.changed(fileId, editorOf(reader), true);
		this.sharing.setEmbeds(fileId, embedsOf(facts.facts), editorOf(reader));
		this.afterWrite(reader, getFile(this.sql, fileId)!, 'note', true, op);
		return { ok: true, fileId, version: 1 };
	}

	/**
	 * @param notes - where somebody asks for it: words in a note that they haven't seen win over the delete. Absent where the server takes away what it
	 *   made or read in this same step
	 */
	private remove(reader: Reader, op: Extract<CommitOp, { op: 'delete' }>, notes?: NoteSink): CommitResult {
		const row = this.editable(reader, op.fileId, op.base);
		// → KEY: first, as an agent that may delete no more has its person told so (`Agents.mayDelete`): not for a delete that wouldn't go anyway.
		if (row.kind === 'note' && notes?.unseen(row.file_id, op.has)) throw new SyncError('conflict', undefined, this.meta(reader, row, 'edit'));
		this.beforeWrite(reader, this.device, row.path, 'delete', row.file_id);
		const witnesses = this.clashWitnesses(row, row.path_key);
		const first = this.sawFirst?.get(row.file_id);
		const saw = first && !first.length ? [] : this.seenByAccesses(row).filter((agentId) => !first || first.includes(agentId));
		if (this.mayBeClosed(reader, row.path)) this.sharing.leftClosed.leaves(row, { person: reader.person, device: this.device });
		this.sharing.lastShown.lettingGo(row, null, editorOf(reader));
		this.sql.run('UPDATE files SET deleted = 1, version = version + 1 WHERE file_id = ?', row.file_id);
		// Its last content is kept for a while too, like any replaced version.
		this.sql.run('UPDATE blob_versions SET replaced = ? WHERE file_id = ? AND replaced IS NULL', this.now(), row.file_id);
		this.log(row.file_id, 'delete', row.path, JSON.stringify(saw));
		this.tellWitnesses(row.file_id, row.path, witnesses);
		this.sharing.embedAccess.named(row.file_id, row.path, editorOf(reader));
		// What it embedded may now be orphaned, which never opens anything up.
		if (row.kind === 'note' || row.path.toLowerCase().endsWith('.md')) this.sharing.setEmbeds(row.file_id, [], editorOf(reader));
		this.sharing.dropMoved(row.owner, this.device);
		this.afterWrite(reader, row, 'delete', false);
		return { ok: true, fileId: row.file_id, version: row.version + 1 };
	}

	/**
	 * An access moves a file to where it just took one away that its person had marked Private: it goes on as that one, and so does the mark. (Its machine
	 * found out only then that the new file it had sent is an older one with an edit.)
	 */
	private keepsMark(row: FileRow, key: string, agentId: string): void {
		const marked = this.sql.all<{ file_id: string }>(
			"SELECT f.file_id FROM files f JOIN path_settings s ON s.kind = 'file' AND s.target = f.file_id AND s.owner = f.owner AND s.level = 'hidden' WHERE f.deleted = 1 AND f.owner = ? AND f.path_key = ?",
			row.owner,
			key
		);
		// (Of one it made itself: those are all that it takes back.)
		if (marked.some(({ file_id }) => this.agents.made(agentId, file_id) && this.agents.tookAway(agentId, file_id))) this.sharing.setPathSetting(row.owner, 'file', row.file_id, 'hidden');
	}

	private rename(reader: Reader, op: Extract<CommitOp, { op: 'rename' }>): CommitResult {
		const row = this.editable(reader, op.fileId, op.base);
		const cls = this.classify(reader, op.to, row.path.slice(0, Math.max(0, row.path.lastIndexOf('/'))));
		if (scopeOf(cls) !== row.scope || (row.kind === 'note' && cls !== 'note')) throw new SyncError('bad-request');
		if (!mayWritePath(reader, row.path, this.configDir, row.path)) throw new SyncError('forbidden');
		this.beforeWrite(reader, this.device, row.path, 'move');
		this.beforeWrite(reader, this.device, op.to, 'move', row.file_id);
		const key = pathKey(op.to, row.scope, row.owner);
		if (key !== row.path_key) this.taken(reader, key, op.to);
		// While it's at its old place: whoever loses it by that is told of that one.
		if (reader.agent) this.keepsMark(row, key, reader.agent.agentId);
		const leaving = key !== row.path_key ? this.clashWitnesses(row, row.path_key) : [];
		const heldFrom = op.unseen && !reader.agent ? this.sharing.heldFrom(row.file_id) : null;
		this.sharing.agentPrivacy.moved(reader, row, op.to);
		this.sharing.agentMade.moved(reader, row, op.to);
		// Asked while it's at its old place: what a new file would get at the new one decides from here on.
		this.sharing.agentPrivacy.turning(row.file_id);
		this.sharing.renaming(row);
		this.sql.run('UPDATE files SET path = ?, path_key = ?, version = version + 1 WHERE file_id = ?', op.to, key, row.file_id);
		this.log(row.file_id, 'rename', op.to, row.path);
		// A new path can match other rules (by folder, by name), and change which embeds point at it. Whoever loses it by that
		// is told it left the place they knew, never the new one.
		this.sharing.embedAccess.named(row.file_id, row.path, editorOf(reader));
		this.sharing.changed(row.file_id, editorFor(reader, op, row.owner), false, row.path);
		// Once it's worked out who sees it where it is now.
		if (key !== row.path_key) {
			this.tellWitnesses(row.file_id, row.path, leaving);
			this.tellWitnesses(row.file_id, op.to, this.clashWitnesses(getFile(this.sql, row.file_id)!, key));
		}
		if (heldFrom) this.sharing.leftClosed.moved(row, heldFrom, this.device);
		if (this.mayBeClosed(reader, op.to)) this.sharing.leftClosed.named(row.file_id, { person: reader.person, device: this.device });
		this.sharing.embedAccess.arrived(getFile(this.sql, row.file_id)!);
		this.sharing.lastShown.arrived(row.file_id);
		// The last file to leave a renamed Private folder ends that folder's old mark.
		this.sharing.dropMoved(row.owner, this.device);
		this.afterWrite(reader, getFile(this.sql, row.file_id)!, 'move', false, { from: row.path });
		return { ok: true, fileId: row.file_id, version: row.version + 1 };
	}
}

/**
 * Who makes a change to a file of `owner`'s, for sharing: a move no device saw is nobody's word to open what is the mover's own (`UNSEEN`). To
 * somebody else's file it's the mover's change, as any.
 */
const editorFor = (reader: Reader, op: CommitOp, owner?: string): Editor =>
	op.op === 'rename' && op.unseen && !reader.agent && owner === reader.person ? UNSEEN : editorOf(reader);

/** Most files `deletedFiles` lists of a person's, and most of their agents'. */
const DELETED_MAX = 200;
/** SQL: whether an agent made a file `f`. */
const MADE_BY_AGENT = 'f.file_id IN (SELECT file_id FROM agent_files WHERE made = 1)';

/** A deleted file that can still be brought back. */
export interface DeletedFile {
	fileId: string;
	path: string;
	size: number;
	deleted: number;
	kind: 'blob' | 'note';
}

/** How far back it's looked for news to a device that doesn't say how far it read. */
const LATELY_MS = 24 * 60 * 60_000;

/** The log action of somebody's marks or rules changing, which is no file's either (`Files.marked`). Devices are told only that the log is longer. */
const MARKED = 'marked';

/** The log action that is no file's: an agent's machines compare what they have with the snapshot (`Files.rescope`). */
const RESCOPE = 'scope';

/** The accesses that a `delete` in the log says had the file until then; null: it doesn't say. */
const sawIt = (saw: string | null): string[] | null => (saw === null ? null : (JSON.parse(saw) as string[]));

/** One page of the log. */
export interface LogPage extends AgentAudience {
	entries: LogEntry[];
	next: number;
	more: boolean;
	/** Only to an agent's machine: what it may see changed; it drops what the snapshot no longer lists, and gets what's new. */
	rescope?: true;
	/** Only to an agent's machine that asked for it (`changes?end=1`): it holds nothing, and `next` is the log's end. Not known yet: `next` is 0, with `more`. */
	end?: true;
}

/** `Notes/Plan.md` + Basia → `Notes/Plan (Basia).md`. */
export function withOwner(path: string, name: string): string {
	const slash = path.lastIndexOf('/');
	const dot = path.lastIndexOf('.');
	const cut = dot > slash + 1 ? dot : path.length;
	return `${path.slice(0, cut)} (${name.replace(/[\\/:*?"<>|()]/g, '')})${path.slice(cut)}`;
}

/** `Notes/Plan (Basia).md` → `Notes/Plan.md`; null when the name has no part in brackets at its end. */
export function withoutOwner(path: string): string | null {
	const m = path.match(/^(.*) \([^()/]+\)(\.[^./]+)?$/);
	return m ? m[1] + (m[2] ?? '') : null;
}

/**
 * The files a note shows, by its stored facts, as `Sharing.setEmbeds` takes them: its embeds, and what it shows in another way (metadata's
 * shows.ts: one may be in doubt, and SHOWS_ANY stands for some that couldn't be told). Of facts that carry an error all are in doubt: that
 * note stays as it was, so they're as closed as it is, and it opens none. One that says Private counts as any Private note.
 */
export function embedsOf(facts: string): string[] {
	try {
		const parsed = JSON.parse(facts) as { embeds?: unknown; shows?: unknown; error?: unknown; saysPrivate?: unknown };
		// (An embed's address may have a `|`, a file's name can't: it's no sign of ours.)
		const all = [...textsOf(parsed.embeds).map((embed) => embed.split('|', 1)[0]), ...textsOf(parsed.shows)];
		if (parsed.error === undefined || parsed.saysPrivate === true) return all;
		return all.map((name) => (name === SHOWS_ANY || isInDoubt(name) ? name : name + IN_DOUBT));
	} catch {
		return [];
	}
}

/**
 * What a note names (`embedsOf`) when it may be one that can't be read: what it surely showed until then goes on being that, as long as the
 * note names it, so whoever has a file by it keeps it.
 * @param before - what `embeds` has of it
 */
export function goesOnShowing(facts: string | null, names: string[], before: readonly string[]): string[] {
	if (!facts?.startsWith('{"error"')) return names;
	return names.map((name) => (isInDoubt(name) && before.includes(normaliseTarget(withoutDoubt(name))) ? withoutDoubt(name) : name));
}

const textsOf = (list: unknown): string[] => (Array.isArray(list) ? list.filter((e): e is string => typeof e === 'string') : []);

/** The device a commit's new files came from, with its live-edit count when it committed them (the marker). */
export interface Hold {
	device: string;
	mark: number;
	/** The server hadn't applied that device's edits up to `mark` yet: its new files wait for them. */
	ahead: boolean;
	/** The device sends a mark after each commit with new attachments, which they wait for (see `Files.holdNew`). */
	markAfter: boolean;
	/** The start of sync it's from (`CommitRequest.run`); null: it doesn't say. */
	run: string | null;
}

/** A base whose facts the Worker should read (`Files.basesToRead`): its id, current content hash, size and chunks. */
export interface BaseToRead {
	fileId: string;
	/** The content hash its facts will be stored against: a base changed meanwhile keeps its newer ones. */
	hash: string;
	size: number;
	chunks: { hash: string; size: number }[];
}

export interface BlobVersion {
	version: number;
	hash: string;
	size: number;
	mtime: number;
	/** When the server got it (0: from before versions were recorded). */
	created: number;
	/** When a newer version (or deleting the file) replaced it; kept until that's VERSION_KEEP_MS ago. */
	replaced: number | null;
	current: boolean;
	chunks: { hash: string; size: number }[];
}
