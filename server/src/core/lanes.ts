import { agentMayWrite, agentReaches, agentSees } from '@oxidian/access';
import { foldPath, hiddenChoiceProblem } from '@oxidian/paths';
import { layoutText, textOf, Y } from '@oxidian/notes';
import {
	lanesFolder,
	LEVEL_ORDER,
	LIMITS,
	randomId,
	SyncError,
	toBase64,
	utf8,
	type CommitOp,
	type ErrorCode,
	type Lane,
	type LaneDiff,
	type LaneDiscardRequest,
	type LaneFile,
	type LaneMergeRequest,
	type LaneMergeResult,
	type LaneOpenRequest,
	type LaneTexts,
	type Principal
} from '@oxidian/protocol';
import { AGENT_EDITOR, editorOf, type Reader } from './access';
import { firstEditFolder } from './agents';
import { withoutOwner, type WorkerBaseFacts, type WorkerFacts } from './files';
import type { CopyOf } from './lane-places';
import { filesIn, inExactFolder, inFolder, isVaultFolder, knowsFolder, overlap, relativeTo, seesFilesIn, type PlacedFile } from './folder-state';
import { contentKey, holds, judge, versionOf, type Content, type Taken, type Verdict } from './lane-merge';
import { chunksOf, getFile, pathKey, type FileRow } from './rows';
import { bytes } from './sql';
import type { VaultHost } from './vault-host';

/*
	──────────────────────────────
	            Lanes
	──────────────────────────────
	A lane is a folder of ordinary files standing for changes to a base folder (`Lane` in `protocol/agents.ts`). What this
	keeps beside them is what each file was taken from: `lane_files` (the base file, its version and content hash, or that
	the lane removes it) and, for a note up to 1 MB, its text then (`lane_texts`, in parts), so a merge can tell the lane's
	changes from the base's. Files in the lane's folder without a row were made in the lane.

	→ KEY: a merge writes the base through `VaultHost.commit` and `setNoteText`, as the caller: an agent that may only read
	  the base gets those files back as `refused`, and its person merges them from Obsidian. No right is worked out here.
	→ KEY: what a merge does to a file is decided by `judge` (lane-merge.ts) from the contents right before it's written, with
	  no outside call in between.
	→ KEY: a copy is never more open than what it was copied from (`guard`): the lane's folder can have looser sharing than
	  the base, and an agent taking a file must not be what shows it to someone: a person, another agent, or someone invited
	  later. An access goes by more than that, whenever it looks: by the place in the base each file stands for, one made in
	  the lane too (lane-places.ts).
	→ A lane is changed only by its maker (the workspace, or the person) and by the person that workspace works for.
*/

interface LaneRow {
	lane_id: string;
	name: string;
	base: string;
	folder: string;
	person_id: string;
	agent_id: string | null;
	created: number;
	state: Lane['state'];
	closed: number | null;
	/** The ids of the chats it was opened from (JSON); null for a person's, and from before that was kept. */
	chats: string | null;
}

/** What one file of a lane was taken from. Paths are relative to the base, and so to the lane's folder. */
interface TakenRow {
	/** `path` in lower case. */
	path_key: string;
	path: string;
	base_file_id: string;
	base_version: number;
	/** `contentKey` of what the base held. */
	base_hash: string;
	/** The lane deletes the file; it holds no copy. */
	removed: number;
}

/** One file a lane stands for, as a reader sees it. */
interface Entry {
	path: string;
	key: string;
	/** The lane's own file; null when the lane deletes the base's. */
	file: PlacedFile | null;
	taken: TakenRow | null;
}

/** The base's side of an entry. */
interface BaseSide {
	row: FileRow;
	is: 'taken' | 'replaced' | 'other';
}

/** An entry compared with the base: what `LaneFile` says of it, and what merging it would do. */
interface Compared {
	base: BaseSide | null;
	verdict: Verdict;
	file: LaneFile;
}

/** The longest note whose text is kept when it's taken, in UTF-16 code units, and the size of one stored part, in bytes. */
const TEXT_MAX = 1024 * 1024;
const TEXT_PART = 1024 * 1024;
/** Merged and discarded lanes are listed this long. */
const CLOSED_KEPT_MS = 30 * 86_400_000;
/** How long after a copy was deleted a new file with its name alone may be it (`sentAnew`): a device cut short goes on later. */
const ANEW_MS = 86_400_000;
/** Random names tried for a lane's folder (`Lanes/redesign x7Qa`): the first is free unless chance has it otherwise. */
const FOLDER_TRIES = 5;
/** Longest path the protocol takes (`VaultPathSchema`). */
const PATH_MAX = 1024;
/** Refusals that say the caller may not change the file, or not now; anything else is something in the way. */
const REFUSED: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['forbidden', 'claimed', 'delete-brake', 'history-full', 'not-found']);

/** `lanesFolder`, or the folder itself when it is one: an agent may have been given another base's lanes alone to edit. */
const lanesIn = (folder: string): string => (/(^|\/)lanes$/i.test(folder) ? folder : lanesFolder(folder));

/** Lanes over the vault's folders. */
export class Lanes {
	constructor(private readonly host: VaultHost) {}

	/** Lanes whose base and folder the caller may see, the newest first; merged and discarded ones for 30 days. */
	list(p: Principal): Lane[] {
		const reader = this.host.people.authorize(p);
		return this.host.sql
			.all<LaneRow>("SELECT * FROM lanes WHERE state = 'open' OR closed > ? ORDER BY created DESC, rowid DESC", this.host.now() - CLOSED_KEPT_MS)
			.filter((lane) => this.visible(reader, lane))
			.map((lane) => this.view(reader, lane));
	}

	/** Every lane's folder that a person sees a file in, long closed ones too (`LanesAnswer.folders`); an agent has no use for them. */
	folders(p: Principal): string[] {
		const reader = this.host.people.authorize(p);
		return reader.agent ? [] : this.host.sharing.lanes.folders().filter((folder) => seesFilesIn(this.host, reader, folder));
	}

	/**
	 * @description Opens a lane, or answers the caller's own open one with that name on that base (`Lane.already`). One of
	 *   theirs that was merged is opened again in the same folder, where files that came late may be.
	 * @throws not-found when the caller sees nothing of the base; forbidden when it may not make files where the lane would
	 *   be; too-many past `LIMITS.lanesOpenMax`; bad-request for a base in another open lane, and for a hidden folder (`in`) no
	 *   agent may have
	 */
	open(p: Principal, req: LaneOpenRequest): Lane {
		const { sql } = this.host;
		const reader = this.host.people.authorize(p);
		const agentId = reader.agent?.agentId ?? null;
		if (req.in !== undefined && hiddenChoiceProblem(req.in) !== null) throw new SyncError('bad-request');
		const all = sql
			.all<LaneRow>('SELECT * FROM lanes WHERE person_id = ? AND agent_id IS ? ORDER BY created DESC, rowid DESC', reader.person, agentId);
		const mine = all.filter((lane) => lane.name.toLowerCase() === req.name.toLowerCase() && foldPath(lane.base) === foldPath(req.base));
		const open = mine.find((lane) => lane.state === 'open');
		if (open && this.visible(reader, open)) return { ...this.view(reader, open), already: true };

		if (!isVaultFolder(req.base, this.host.configDir) || !seesFilesIn(this.host, reader, req.base)) throw new SyncError('not-found');
		if (all.filter((lane) => lane.state === 'open').length >= LIMITS.lanesOpenMax) throw new SyncError('too-many');
		const others = this.openLanes();
		if (others.some((lane) => inFolder(req.base, lane.folder))) throw new SyncError('bad-request');
		const again = mine.find((lane) => lane.state === 'merged');
		const folder = this.folderFor(reader, req, others, again?.folder ?? null);

		const now = this.host.now();
		const laneId = again && again.folder === folder ? again.lane_id : randomId(9);
		sql.tx(() => {
			this.forgetOld();
			this.forgetTaken(laneId);
			sql.run(
				"INSERT OR REPLACE INTO lanes (lane_id, name, base, folder, person_id, agent_id, created, state, closed, chats) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?)",
				laneId,
				req.name,
				req.base,
				folder,
				reader.person,
				agentId,
				now,
				reader.agent?.chats ? JSON.stringify(reader.agent.chats) : null
			);
			this.host.sharing.lanes.changed();
		});
		this.host.nudge('agents', reader.person);
		// A machine that knows of a claim over it hears that the claim doesn't hold in it (`Claim.lanes`).
		if (sql.all('SELECT 1 FROM claims LIMIT 1').length) this.host.nudge('folders');
		return this.view(reader, this.row(laneId)!);
	}

	/** Every file the lane changes, compared with the base as it is now. */
	diff(p: Principal, laneId: string): LaneDiff {
		const reader = this.host.people.authorize(p);
		return this.diffFor(reader, this.seen(reader, laneId));
	}

	/**
	 * One note's three texts. What was taken is an EARLIER text of the base's note, so it's told only to the lane's person,
	 * and to the agent that made the lane while it still sees that note. Anyone else who sees the note now may not have then.
	 * @throws not-found for a path that isn't in the lane as the caller sees it; too-large for a note over 2 MB
	 */
	texts(p: Principal, laneId: string, path: string): LaneTexts {
		const reader = this.host.people.authorize(p);
		const lane = this.seen(reader, laneId);
		const entry = this.entries(reader, lane).find((e) => e.key === path.toLowerCase());
		if (!entry) throw new SyncError('not-found');
		const { base, file } = this.compare(reader, lane, entry);
		const original = entry.taken ? getFile(this.host.sql, entry.taken.base_file_id) : null;
		const mayKnow = this.isOwn(reader, lane) && (!reader.agent || (!!original && this.host.sharing.level(reader, original) !== 'hidden'));
		return {
			taken: entry.taken && mayKnow ? this.takenText(lane.lane_id, entry.key) : null,
			base: base ? this.noteText(base.row.file_id) : null,
			lane: entry.file ? this.noteText(entry.file.file_id) : null,
			version: file.version
		};
	}

	/**
	 * @description Copies base files into the lane, or marks them removed by it. What the lane changed is never touched: a
	 *   file taken before is taken again (as the base has it now) or marked removed only while its copy is still what was
	 *   taken, and a file the lane made itself is left alone. The answer says how each stands.
	 * @throws not-found for a path the caller sees no base file at (then nothing at all is taken); any refusal of the copy
	 *   itself (the files before it are taken)
	 */
	take(p: Principal, laneId: string, paths: string[], remove: boolean): LaneDiff {
		const reader = this.host.people.authorize(p);
		const lane = this.own(reader, laneId);
		if (lane.state !== 'open') throw new SyncError('not-found');
		const wanted = paths.map((path) => {
			const row = this.shown(reader, `${lane.base}/${path}`);
			if (!row || this.openLanes().some((l) => inFolder(row.path, l.folder))) throw new SyncError('not-found');
			return row;
		});
		for (const row of wanted) this.takeOne(p, reader, lane, row, remove);
		return this.diffFor(reader, lane);
	}

	/**
	 * @description Puts the lane's changes into the base, file by file; what merged leaves the lane. One file's refusal is
	 *   that file's answer. The lane is merged once this took its last file.
	 *   With `seen`, a file that isn't as it was shown is left as it is (`changed`).
	 * @throws bad-request without `seen` from a person, or with `keep` from an agent: someone's version is given up by it
	 */
	merge(p: Principal, laneId: string, req: LaneMergeRequest): LaneMergeResult {
		const reader = this.host.people.authorize(p);
		const lane = this.own(reader, laneId);
		// A person accepts what they saw, whichever client asks for them; and nobody gives up a version unseen.
		if (!req.seen && (!reader.agent || Object.keys(req.keep ?? {}).length)) throw new SyncError('bad-request');
		const result: Omit<LaneMergeResult, 'lane'> = { merged: [], conflicts: [], refused: [], changed: [] };
		if (lane.state !== 'open') return { lane: this.view(reader, lane), ...result };

		const only = req.paths ? new Set(req.paths.map((path) => path.toLowerCase())) : null;
		const keep = byKey(req.keep ?? {});
		const seen = req.seen && byKey(req.seen);
		const entries = this.entries(reader, lane).filter((e) => !only || only.has(e.key));
		for (const entry of entries) {
			const now = this.compare(reader, lane, entry);
			// Before anything is done with it, dropping it by `keep` included: nobody has looked at this one.
			if (seen && seen.get(entry.key) !== now.file.version) {
				result.changed.push(now.file);
				continue;
			}
			const answer = this.mergeOne(p, reader, lane, entry, now, keep.get(entry.key));
			if (answer === 'merged') result.merged.push(entry.path);
			else if (answer === 'refused') result.refused.push(entry.path);
			else if (answer) result.conflicts.push(answer);
		}

		// (Asked as its person too: an access narrowed since doesn't see all that is left of its own lane.)
		if (entries.length && !this.entries(reader, lane).length && !this.leftFor(lane).length) this.close(lane, 'merged');
		return { lane: this.view(reader, this.row(laneId)!), ...result };
	}

	/**
	 * Closes the lane and deletes what its agent took or made in it (kept 30 days under Recently deleted). The base is left
	 * alone, and so is what a person wrote in the lane's folder: that stays, as ordinary files.
	 * @throws bad-request from a person without `seen`; changed (detail: those files now) when one it would delete isn't as it
	 *   was shown, and then nothing is deleted; the first refusal, when a file couldn't be deleted (an agent's deletes held):
	 *   the lane then stays open
	 */
	discard(p: Principal, laneId: string, req: LaneDiscardRequest): void {
		const reader = this.host.people.authorize(p);
		const lane = this.own(reader, laneId);
		if (!reader.agent && !req.seen) throw new SyncError('bad-request');
		if (lane.state !== 'open') return;
		const going = this.entries(reader, lane).filter((e) => !e.file || this.isLaneWork(lane, e, e.file, !!reader.agent));
		if (req.seen) {
			const seen = byKey(req.seen);
			const changed = going.map((e) => this.compare(reader, lane, e).file).filter((f) => seen.get(f.path.toLowerCase()) !== f.version);
			if (changed.length) throw new SyncError('changed', undefined, changed);
		}
		const files = going.flatMap((e) => (e.file ? [getFile(this.host.sql, e.file.file_id)!] : []));
		const results = files.length ? this.host.commit(p, files.map((row) => ({ op: 'delete' as const, fileId: row.file_id, base: row.version }))) : [];
		for (const r of results) if (!r.ok) throw new SyncError(r.code, undefined, r.current);
		for (const e of going) if (!e.file) this.forgetTaken(laneId, e.key);
		// Work of the lane that an access narrowed since doesn't see is there still: it stays open for its person to look at.
		if (reader.agent && this.leftFor(lane).some((e) => !e.file || this.isLaneWork(lane, e, e.file, true))) return;
		this.close(lane, 'discarded');
	}

	/** What a lane holds as its person sees it. */
	private leftFor(lane: LaneRow): Entry[] {
		const person = this.host.people.readerFor(lane.person_id);
		return person ? this.entries(person, lane) : [];
	}

	/**
	 * Whether a file in a lane's folder is the lane's own work, to go with it: a copy as it was taken, or a file its agent
	 * made or changed there. In a person's own lane: their files.
	 * @param unseen - nobody has looked at it, as an agent discards: then not one a person changed last either
	 */
	private isLaneWork(lane: LaneRow, entry: Entry, file: PlacedFile, unseen: boolean): boolean {
		if (!lane.agent_id) return file.owner === lane.person_id;
		const { people, sql } = this.host;
		const row = getFile(sql, file.file_id)!;
		const taken = this.takenOf(lane.lane_id, entry.taken);
		if (taken && holds(this.content(row), taken)) return true;
		if (unseen && this.writtenByPerson(row)) return false;
		if (taken) return people.agents.touched(lane.agent_id, file.file_id);
		return people.agents.made(lane.agent_id, file.file_id);
	}

	/** Whether the last to change a file is known, and is a person. */
	private writtenByPerson(row: FileRow): boolean {
		const { history, sql } = this.host;
		if (row.kind === 'note') return history.lastDevice(row.file_id)?.agent === false;
		const by = sql.all<{ by_person: string | null }>('SELECT by_person FROM blob_versions WHERE file_id = ? ORDER BY version DESC LIMIT 1', row.file_id)[0]?.by_person;
		return !!by && !by.startsWith(AGENT_EDITOR);
	}

	// ── Taking ──

	private takeOne(p: Principal, reader: Reader, lane: LaneRow, base: FileRow, remove: boolean): void {
		const path = relativeTo(this.host.files.shownPath(reader, base), lane.base);
		const key = path.toLowerCase();
		const content = this.content(base);
		const copy = this.shown(reader, `${lane.folder}/${path}`);
		if (copy) {
			const taken = this.takenOf(lane.lane_id, this.takenRow(lane.lane_id, key));
			// The lane's own work.
			if (!taken || !holds(this.content(copy), taken)) return;
			if (!remove && this.refresh(p, reader, base, content, copy)) return this.remember(lane.lane_id, path, base, content, false);
			this.must(this.host.commit(p, [{ op: 'delete', fileId: copy.file_id, base: copy.version }])[0]);
		}
		if (!remove) this.copy(p, reader, base, content, `${lane.folder}/${path}`);
		this.remember(lane.lane_id, path, base, content, remove);
	}

	/**
	 * Brings an unchanged copy up to what the base holds now. False when it must be made anew instead: the base is a file of
	 * another kind now, or is kept from someone the copy is open to: a person or an agent, or everyone, as it was made Private.
	 */
	private refresh(p: Principal, reader: Reader, base: FileRow, content: Content, copy: FileRow): boolean {
		if (base.kind !== copy.kind || this.lacksMark(reader, base, copy) || this.openedTo(reader, base, copy).length || this.openedToComing(base, copy)) return false;
		// Before its text is there: another file may have come to the place, and be kept from whoever has the copy open.
		this.host.sharing.lanes.copied(copy.file_id, { base_file_id: base.file_id, by_agent: reader.agent?.agentId ?? null });
		if (content.note) this.host.setNoteText(p, copy.file_id, content.text);
		else if (copy.hash !== base.hash) this.put(p, base, { path: copy.path, fileId: copy.file_id, base: copy.version });
		return true;
	}

	/** Makes the lane's copy of a base file: a live note of a live note, and a whole file by its chunks. */
	private copy(p: Principal, reader: Reader, base: FileRow, content: Content, path: string): void {
		if (path.length > PATH_MAX) throw new SyncError('bad-request');
		const copyId = this.host.sharing.agentMade.copying(() => (content.note ? this.copyNote(p, content.text, path) : this.put(p, base, { path, base: null })));
		this.host.sharing.lanes.copied(copyId, { base_file_id: base.file_id, by_agent: reader.agent?.agentId ?? null });
		this.guard(reader, base, copyId);
	}

	/** @returns the new note's id. It stays a live note in a lane that lies in an exact folder too */
	private copyNote(p: Principal, text: string, path: string): string {
		return this.host.copied(() => this.must(this.host.commit(p, [newNote(path, text, this.host.now())])[0]));
	}

	/**
	 * Stores a file's content as another file's, by its chunks: a new file (`base` null), or the next version of one.
	 * @returns the file's id
	 * @throws any refusal of the commit
	 */
	private put(p: Principal, from: FileRow, to: { path: string; fileId?: string; base: number | null }): string {
		const chunks = chunksOf(this.host.sql, from.file_id, from.content_version ?? from.version);
		return this.must(this.host.commit(p, [{ op: 'put', ...to, hash: from.hash, size: from.size, mtime: from.mtime, chunks }], [factsOf(from)])[0]);
	}

	/**
	 * Keeps a new copy from everyone its original is kept from: Private when the original is, by a mark or by the notes that
	 * embed it (its own `Private: true` came along), and held (until its person shares it) from each person and agent who
	 * has less of the original (one still waiting for it included: the wait may end with them not getting it), and from
	 * whoever is invited later (kept-closed.ts). The copy is seconds old and hidden from everyone else still, so nobody
	 * loses anything.
	 */
	private guard(reader: Reader, base: FileRow, copyId: string): void {
		const { sharing, sql } = this.host;
		const copy = getFile(sql, copyId)!;
		if (this.lacksMark(reader, base, copy)) sharing.setPathSetting(reader.person, 'file', copyId, 'hidden');
		const opened = this.openedTo(reader, base, copy);
		// Asked before anyone is held: a file held from someone is held from newcomers too, only not once they are gone.
		const level = this.openedToComing(base, copy);
		for (const who of opened) sql.run("INSERT OR REPLACE INTO access (file_id, person_id, level, pending, loosen_at, held) VALUES (?, ?, 'hidden', NULL, NULL, 1)", copyId, who);
		if (level) sharing.keptClosed.set(copyId, { level, says: null, was: null, until: null });
	}

	/**
	 * @description A person's device sent a new file. When a lane's folder is renamed outside Obsidian and nothing tells the device,
	 *   its files come like that: each deleted, and made anew elsewhere. One that was a lane's copy is that still, where lanes lie, and
	 *   kept from everyone its original is kept from.
	 * → KEY: this only ever takes something from an access's sight, so it needn't be sure. The access that took the copy keeps it, and
	 *   its owner can share it (`LanePlaces.shared`).
	 * @param mayBe - the files that it may be, as its device says, and that are missing there: their deletes may come later than this one
	 */
	sentAnew(reader: Reader, file: FileRow, mayBe: readonly string[] = []): void {
		const { people, sharing } = this.host;
		if (file.scope !== 'vault' || !sharing.lanes.mayLieAt(file.path)) return;
		const copy = this.copyAnew(reader.person, file, mayBe);
		// (One its owner shared as it is was let out of its tie, and says nothing of a new file.)
		if (!copy || copy.base_file_id === null) return;
		sharing.lanes.copied(file.file_id, { base_file_id: copy.base_file_id, by_agent: copy.by_agent });
		const base = getFile(this.host.sql, copy.base_file_id);
		if (base) this.guard(people.agents.notEnded().find(({ agent }) => agent.agentId === copy.by_agent) ?? reader, base, file.file_id);
	}

	/**
	 * The copy a new file of a person's may be. It's known by what it holds; or, as it may have been written to meanwhile, by the name
	 * of one that was deleted in the last day, or is missing on the device that sent it. Of several, the one whose folders are named most
	 * alike, and then the most closed one.
	 */
	private copyAnew(person: string, file: FileRow, mayBe: readonly string[]): (Held & CopyOf) | null {
		const name = nameOf(file.path);
		const copies = this.host.sql
			.all<Held & CopyOf>('SELECT f.file_id, f.path, f.kind, f.size, f.hash, f.deleted, c.base_file_id, c.by_agent FROM lane_copies c JOIN files f ON f.file_id = c.file_id WHERE f.owner = ?', person)
			.filter((copy) => nameOf(copy.path) === name || (copy.kind !== 'note' && copy.hash === file.hash))
			.map((copy) => ({ copy, same: this.holdsSame(copy, file), alike: sameEnd(copy.path, file.path) }))
			.filter(({ copy, same }) => same || (copy.deleted ? this.deletedAt(copy.file_id) > this.host.now() - ANEW_MS : mayBe.includes(copy.file_id)))
			.sort((a, b) => Number(b.same) - Number(a.same) || b.alike - a.alike);
		const [best] = copies;
		const alike = copies.filter(({ same, alike }) => same === best.same && alike === best.alike).map(({ copy }) => copy);
		if (alike.length < 2) return alike[0] ?? null;
		return alike.map((copy) => ({ copy, shut: this.shutTo(copy.base_file_id) })).sort((a, b) => b.shut - a.shut)[0].copy;
	}

	/** How many people and accesses a file is kept from. */
	private shutTo(fileId: string | null): number {
		const { people, sharing, sql } = this.host;
		const row = fileId === null ? null : getFile(sql, fileId);
		return row ? sharing.shutOut(row).length + people.agents.notEnded().filter((agent) => sharing.level(agent, row) === 'hidden').length : -1;
	}

	/** Whether two files hold the same, and not just nothing. A note that is live and one kept whole can't be compared here. */
	private holdsSame(a: Held, b: Held): boolean {
		if (a.kind !== b.kind) return false;
		if (a.kind !== 'note') return a.size > 0 && a.hash === b.hash;
		const [one, other] = [a, b].map((row) => this.host.segments.textUpTo(row.file_id, TEXT_MAX));
		return !!one && one === other;
	}

	private deletedAt(fileId: string): number {
		return this.host.sql.all<{ at: number | null }>("SELECT MAX(at) AS at FROM log WHERE file_id = ? AND action = 'delete'", fileId)[0]?.at ?? 0;
	}

	/**
	 * What someone invited now would get of the original, when the copy would give them more; null when it wouldn't. In a
	 * vault with nobody else yet, a rule for everyone refuses no one `openedTo` asks about.
	 */
	private openedToComing(base: FileRow, copy: FileRow): FileLevel | null {
		const { sharing } = this.host;
		const [had, has] = [sharing.newcomerGets(base), sharing.newcomerLevel(copy)];
		return LEVEL_ORDER[has] > LEVEL_ORDER[had] ? had : null;
	}

	/** Whether a file is Private in a way its copy isn't. */
	private lacksMark(reader: Reader, base: FileRow, copy: FileRow): boolean {
		const { sharing } = this.host;
		return sharing.keptPrivate(base, reader.agent?.agentId ?? '') && !sharing.keptPrivate(copy, '');
	}

	/**
	 * Who a copy is, or is about to be, more open to than its original, as `access` names them: people by their id, and
	 * agents, the caller aside, that may look into the lane's folder and not at the original.
	 */
	private openedTo(caller: Reader, base: FileRow, copy: FileRow): string[] {
		const { people, sharing, sql } = this.host;
		const access = sql.all<{ person_id: string; level: FileLevel; pending: FileLevel | null; held: number }>('SELECT person_id, level, pending, held FROM access WHERE file_id = ?', copy.file_id);
		const persons = access.filter((a) => {
			const reader = people.readerFor(a.person_id);
			return !!reader && LEVEL_ORDER[a.pending ?? a.level] > LEVEL_ORDER[sharing.level(reader, base)];
		});
		// By the folder alone, not `sharing.level`: a file just made is hidden from other agents only for a moment.
		const agents = people.agents.notEnded().filter(({ agent, ...reader }) => {
			const who = AGENT_EDITOR + agent.agentId;
			if (agent.agentId === caller.agent?.agentId || access.some((a) => a.person_id === who && a.held)) return false;
			if (agentSees(copy.path, agent) === 'hidden' || (!agent.includePrivate && sharing.keptPrivate(copy, agent.agentId))) return false;
			// (Whoever is kept from the original is kept from the copy above, or by its place, and their accesses with them.)
			return sharing.level({ ...reader, agent }, base) === 'hidden' && sharing.level(reader, base) !== 'hidden';
		});
		return [...persons.map((a) => a.person_id), ...agents.map(({ agent }) => AGENT_EDITOR + agent.agentId)];
	}

	// ── Merging ──

	/** Merges one file. Null: there was nothing left to do, and it left the lane. */
	private mergeOne(p: Principal, reader: Reader, lane: LaneRow, entry: Entry, now: Compared, keep: 'lane' | 'base' | undefined): 'merged' | 'refused' | LaneFile | null {
		if (keep === 'base') return this.leave(p, lane, entry) ? 'merged' : 'refused';
		const { base, verdict } = now;
		if (verdict.state === 'same') return this.leave(p, lane, entry) ? null : 'refused';

		const chosen = verdict.state === 'conflict' && keep === 'lane';
		const plan = chosen ? this.laneStands(lane, entry, base) : verdict.state === 'ready' ? verdict : null;
		const conflict: LaneFile = { ...now.file, state: 'conflict' };
		if (!plan) return conflict;

		const code = this.write(p, lane, entry, base, plan, () => base && plan.write !== 'delete' && this.keepBefore(p, reader, base.row, chosen));
		if (code) return REFUSED.has(code) ? 'refused' : conflict;
		// Left behind when it can't be deleted now; it then says what the base does (`same`), and leaves with a later merge.
		if (plan.write === 'move') this.forgetTaken(lane.lane_id, entry.key);
		else this.leave(p, lane, entry);
		return 'merged';
	}

	/**
	 * Before a merge writes over a live note: its text now goes in its history, however recent the last version is, when a
	 * person chose to replace it, and when an agent replaces what someone else wrote last. Not all an agent's merges do: they
	 * could push the useful versions out. Nothing for a caller who may not write it, who would fill the history alone.
	 */
	private keepBefore(p: Principal, reader: Reader, base: FileRow, chosen: boolean): void {
		const { history, segments, sharing } = this.host;
		if (base.kind !== 'note' || sharing.level(reader, base) !== 'edit') return;
		if (reader.agent) history.keepOthers(base.file_id, segments.text(base.file_id), p.device, editorOf(reader));
		else if (chosen) history.keep(base.file_id, segments.text(base.file_id), editorOf(reader));
	}

	/** What the lane's version replacing whatever the base has comes to; null when it can't (`judge`: a note and a file). */
	private laneStands(lane: LaneRow, entry: Entry, base: BaseSide | null): Ready | null {
		if (this.inALane(`${lane.base}/${entry.path}`)) return null;
		if (!entry.file) return { state: 'ready', write: 'delete' };
		if (!base) return { state: 'ready', write: 'move' };
		return base.row.kind === getFile(this.host.sql, entry.file.file_id)!.kind ? { state: 'ready', write: 'lane' } : null;
	}

	/** Changes the base as the caller, once `first` is done. @returns the refusal of either, or null when it's done */
	private write(p: Principal, lane: LaneRow, entry: Entry, base: BaseSide | null, plan: Ready, first: () => void): ErrorCode | null {
		const { sql, segments } = this.host;
		const file = entry.file && getFile(sql, entry.file.file_id)!;
		try {
			first();
			if (plan.write === 'move') {
				const to = `${lane.base}/${entry.path}`;
				if (to.length > PATH_MAX) return 'bad-request';
				this.must(this.host.commit(p, [{ op: 'rename', fileId: file!.file_id, to, base: file!.version }])[0]);
			} else if (plan.write === 'delete') this.must(this.host.commit(p, [{ op: 'delete', fileId: base!.row.file_id, base: base!.row.version }])[0]);
			else if (plan.write === 'text') this.host.setNoteText(p, base!.row.file_id, plan.text);
			else if (file!.kind === 'note') this.host.setNoteText(p, base!.row.file_id, segments.text(file!.file_id));
			else this.put(p, file!, { path: base!.row.path, fileId: base!.row.file_id, base: base!.row.version });
			return null;
		} catch (e) {
			// RECOVER: this one file's answer; the others are merged on.
			if (e instanceof SyncError) return e.code;
			throw e;
		}
	}

	/** A file leaves the lane: its copy is deleted (Recently deleted), and what it was taken from forgotten. */
	private leave(p: Principal, lane: LaneRow, entry: Entry): boolean {
		if (entry.file) {
			const row = getFile(this.host.sql, entry.file.file_id)!;
			if (!this.host.commit(p, [{ op: 'delete', fileId: row.file_id, base: row.version }])[0].ok) return false;
		}
		this.forgetTaken(lane.lane_id, entry.key);
		return true;
	}

	// ── A lane against its base ──

	private diffFor(reader: Reader, lane: LaneRow): LaneDiff {
		return { lane: this.view(reader, lane), files: this.entries(reader, lane).map((entry) => this.compare(reader, lane, entry).file) };
	}

	/**
	 * The files a lane stands for, as a reader sees it: its folder's files, and the base files it removes. A removed one
	 * that is gone from the base, or hidden from the reader, isn't listed: there is nothing left to do, or to know.
	 */
	private entries(reader: Reader, lane: LaneRow): Entry[] {
		if (lane.state !== 'open') return [];
		const { files, sharing, sql } = this.host;
		const entries = new Map<string, Entry>();
		for (const file of filesIn(sql, lane.folder)) {
			if (sharing.level(reader, file) === 'hidden') continue;
			const path = relativeTo(files.shownPath(reader, file), lane.folder);
			entries.set(path.toLowerCase(), { path, key: path.toLowerCase(), file, taken: null });
		}
		for (const taken of sql.all<TakenRow>('SELECT path_key, path, base_file_id, base_version, base_hash, removed FROM lane_files WHERE lane_id = ?', lane.lane_id)) {
			const entry = entries.get(taken.path_key);
			if (entry) entry.taken = taken;
			// (An access may not see the place any more, and the file that was there somewhere else.)
			else if (taken.removed && !(reader.agent && sharing.lanes.sees(`${lane.folder}/${taken.path}`, reader.agent) === 'hidden')) {
				const removes: Entry = { path: taken.path, key: taken.path_key, file: null, taken };
				if (this.baseOf(reader, lane, removes)) entries.set(taken.path_key, removes);
			}
		}
		return [...entries.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
	}

	/**
	 * What the base has for an entry now: the file at its path, or else the one it was taken from, wherever in the base it
	 * was renamed to. One moved out of the base, or hidden from the reader, is as good as deleted.
	 */
	private baseOf(reader: Reader, lane: LaneRow, entry: Entry): BaseSide | null {
		const original = entry.taken ? getFile(this.host.sql, entry.taken.base_file_id) : null;
		const lives = original && !original.deleted && this.host.sharing.level(reader, original) !== 'hidden' ? original : null;
		const at = this.shown(reader, `${lane.base}/${entry.path}`);
		if (at) return { row: at, is: at.file_id === lives?.file_id ? 'taken' : entry.taken && !lives ? 'replaced' : 'other' };
		if (!lives || !inFolder(lives.path, lane.base) || this.inALane(lives.path)) return null;
		return { row: lives, is: 'taken' };
	}

	/** One entry compared with the base as it is now, and what merging it would do. */
	private compare(reader: Reader, lane: LaneRow, entry: Entry): Compared {
		const base = this.baseOf(reader, lane, entry);
		const path = base?.row.path ?? `${lane.base}/${entry.path}`;
		// What is at a place an agent may not see isn't said: merging into it is refused, as it would be with nothing there.
		const mayKnow = !reader.agent || agentSees(path, reader.agent) !== 'hidden';
		const ours = entry.file && this.content(getFile(this.host.sql, entry.file.file_id)!);
		const theirs = base && { path, content: this.content(base.row), is: base.is };
		// A lane inside the base isn't part of the base: nothing is merged into one.
		const judged: Verdict = mayKnow && this.inALane(path)
			? { state: 'conflict' }
			: judge({ path, lane: ours, base: theirs, taken: this.takenOf(lane.lane_id, entry.taken), byLine: !(mayKnow && inExactFolder(this.host.sql, path)) });
		// `FolderState.beforeWrite` refuses it too; said here, so nobody is offered a merge or a choice that can't be made.
		const blocked = mayKnow && !base && !!ours?.note && inExactFolder(this.host.sql, path) && !inExactFolder(this.host.sql, entry.file!.path);
		const verdict: Verdict = blocked && judged.state === 'ready' ? { state: 'conflict' } : judged;
		const file: LaneFile = { path: entry.path, change: this.changeOf(entry, base), state: verdict.state, version: versionOf(ours, theirs, verdict) };
		return { base, verdict, file: blocked && verdict.state === 'conflict' ? { ...file, blocked: 'exact-folder' } : file };
	}

	private changeOf(entry: Entry, base: BaseSide | null): LaneFile['change'] {
		if (!entry.file) return 'deleted';
		return entry.taken || base ? 'changed' : 'new';
	}

	private content(row: FileRow): Content {
		return row.kind === 'note' ? { note: true, text: this.host.segments.text(row.file_id) } : { note: false, hash: row.hash };
	}

	/** A live note's text, for showing; null for any other file. */
	private noteText(fileId: string): string | null {
		if (getFile(this.host.sql, fileId)?.kind !== 'note') return null;
		const text = this.host.segments.textUpTo(fileId, LIMITS.noteTextsNoteMax);
		if (text === null) throw new SyncError('too-large');
		return text;
	}

	/** The live shared file a reader sees at a path, as `Files.taken` finds it (a clash shows as `Plan (Basia).md`). */
	private shown(reader: Reader, path: string): FileRow | null {
		const { files, sharing, sql } = this.host;
		const plain = withoutOwner(path);
		for (const at of plain === null ? [path] : [path, plain]) {
			const rows = sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0', pathKey(at, 'vault', reader.person));
			const row = rows.find((r) => sharing.level(reader, r) !== 'hidden' && files.shownPath(reader, r).toLowerCase() === path.toLowerCase());
			if (row) return row;
		}
		return null;
	}

	// ── What was taken ──

	private takenRow(laneId: string, key: string): TakenRow | null {
		return this.host.sql.all<TakenRow>('SELECT path_key, path, base_file_id, base_version, base_hash, removed FROM lane_files WHERE lane_id = ? AND path_key = ?', laneId, key)[0] ?? null;
	}

	private takenOf(laneId: string, row: TakenRow | null): Taken | null {
		return row && { hash: row.base_hash, text: this.takenText(laneId, row.path_key) };
	}

	private takenText(laneId: string, key: string): string | null {
		const parts = this.host.sql.all<{ data: Uint8Array | ArrayBuffer }>('SELECT data FROM lane_texts WHERE lane_id = ? AND path_key = ? ORDER BY part', laneId, key).map((r) => bytes(r.data));
		if (!parts.length) return null;
		const all = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
		let at = 0;
		for (const part of parts) {
			all.set(part, at);
			at += part.length;
		}
		// The note's text exactly: a BOM it starts with is part of it.
		return new TextDecoder('utf-8', { ignoreBOM: true }).decode(all);
	}

	private remember(laneId: string, path: string, base: FileRow, content: Content, removed: boolean): void {
		const { sql } = this.host;
		const key = path.toLowerCase();
		sql.tx(() => {
			this.forgetTaken(laneId, key);
			sql.run(
				'INSERT INTO lane_files (lane_id, path_key, path, base_file_id, base_version, base_hash, removed) VALUES (?, ?, ?, ?, ?, ?, ?)',
				laneId,
				key,
				path,
				base.file_id,
				base.version,
				contentKey(content),
				removed ? 1 : 0
			);
			// Only a copy is ever merged line by line: for a file the lane removes, the hash says whether it changed.
			if (removed || !content.note || content.text.length > TEXT_MAX) return;
			const data = utf8.encode(content.text);
			for (let part = 0; part === 0 || part * TEXT_PART < data.length; part++)
				sql.run('INSERT INTO lane_texts (lane_id, path_key, part, data) VALUES (?, ?, ?, ?)', laneId, key, part, data.slice(part * TEXT_PART, (part + 1) * TEXT_PART));
		});
	}

	/** Forgets what one file of a lane was taken from, or (no `key`) all of them. */
	private forgetTaken(laneId: string, key?: string): void {
		for (const table of ['lane_files', 'lane_texts']) {
			if (key === undefined) this.host.sql.run(`DELETE FROM ${table} WHERE lane_id = ?`, laneId);
			else this.host.sql.run(`DELETE FROM ${table} WHERE lane_id = ? AND path_key = ?`, laneId, key);
		}
	}

	// ── Lanes themselves ──

	private row(laneId: string): LaneRow | null {
		return this.host.sql.all<LaneRow>('SELECT * FROM lanes WHERE lane_id = ?', laneId)[0] ?? null;
	}

	private openLanes(): LaneRow[] {
		return this.host.sql.all<LaneRow>("SELECT * FROM lanes WHERE state = 'open'");
	}

	private inALane(path: string): boolean {
		return this.openLanes().some((lane) => inFolder(path, lane.folder));
	}

	/**
	 * Where a new lane's files go: `Lanes/<name> <random>` in the base, so that the lanes of every chat lie together beside what
	 * they change. An agent that may not write there (it reads the base, and its `Lanes` wasn't given to it) gets it in the
	 * first folder it may edit. With `in`, right in that hidden folder of the base, and nowhere else. Never a folder that holds
	 * files: they'd be the lane's changes. Nor one the caller names: what was in it would stand for something in the base from
	 * then on. The random part, always there, keeps the name from saying whether the plain one was taken, by files the caller
	 * may not see.
	 * @param before - the folder this lane had when it was merged: it may hold files that came late
	 */
	private folderFor(reader: Reader, req: LaneOpenRequest, others: LaneRow[], before: string | null): string {
		const free = (folder: string) =>
			!inFolder(req.base, folder) &&
			!others.some((lane) => overlap(folder, lane.folder) || inFolder(lane.base, folder)) &&
			((before !== null && foldPath(folder) === foldPath(before)) || !filesIn(this.host.sql, folder, 1).length);
		const mayWrite = (folder: string) =>
			`${folder}/note.md`.length <= PATH_MAX && (reader.agent ? agentMayWrite(`${folder}/note.md`, reader.agent) : isVaultFolder(folder, this.host.configDir));

		const root = req.in === undefined ? null : `${req.base}/${req.in}`;
		if (before !== null && (root === null || inFolder(before, root)) && mayWrite(before) && free(before)) return before;
		const own = reader.agent ? firstEditFolder(reader.agent) : null;
		const place = (root === null ? [req.base, ...(own === null ? [] : [own])].map(lanesIn) : [root]).find((lanes) => mayWrite(`${lanes}/${req.name} xxxx`));
		if (place === undefined) throw new SyncError('forbidden');
		for (let n = 1; n <= FOLDER_TRIES; n++) {
			const folder = `${place}/${req.name} ${randomId(3)}`;
			if (free(folder)) return folder;
		}
		throw new SyncError('bad-request');
	}

	private isOwn(reader: Reader, lane: LaneRow): boolean {
		return lane.person_id === reader.person && (!reader.agent || lane.agent_id === reader.agent.agentId);
	}

	/**
	 * Whether a reader may know of a lane: its person always; anyone else when both folders' names are no news to them, an
	 * agent's own ones counting while its workspace still reaches them.
	 */
	private visible(reader: Reader, lane: LaneRow): boolean {
		const own = this.isOwn(reader, lane);
		if (own && !reader.agent) return true;
		return [lane.base, lane.folder].every((folder) => (own && agentReaches(folder, reader.agent!) !== 'hidden') || knowsFolder(this.host, reader, folder));
	}

	private seen(reader: Reader, laneId: string): LaneRow {
		const lane = this.row(laneId);
		if (!lane || !this.visible(reader, lane)) throw new SyncError('not-found');
		return lane;
	}

	/** A lane the caller may change. @throws not-found, or forbidden for one they only see */
	private own(reader: Reader, laneId: string): LaneRow {
		const lane = this.seen(reader, laneId);
		if (!this.isOwn(reader, lane)) throw new SyncError('forbidden');
		return lane;
	}

	private close(lane: LaneRow, state: 'merged' | 'discarded'): void {
		this.host.sql.tx(() => {
			this.host.sql.run('UPDATE lanes SET state = ?, closed = ? WHERE lane_id = ?', state, this.host.now(), lane.lane_id);
			this.forgetTaken(lane.lane_id);
			this.host.laneClosed(lane.folder);
		});
		this.host.nudge('agents', lane.person_id);
	}

	/** Drops closed lanes no longer listed. */
	private forgetOld(): void {
		const before = this.host.now() - CLOSED_KEPT_MS;
		this.host.sharing.lanes.keep(before);
		this.host.sql.run("DELETE FROM lanes WHERE state != 'open' AND closed <= ?", before);
	}

	/** `files` counts every file it holds or removes, one taken and not changed yet included: telling reads every text. */
	private view(reader: Reader, lane: LaneRow): Lane {
		const { sql } = this.host;
		const name = lane.agent_id
			? sql.all<{ name: string }>('SELECT name FROM agents WHERE agent_id = ?', lane.agent_id)[0]?.name
			: sql.all<{ name: string }>('SELECT name FROM people WHERE person_id = ?', lane.person_id)[0]?.name;
		return {
			laneId: lane.lane_id,
			name: lane.name,
			base: lane.base,
			folder: lane.folder,
			personId: lane.person_id,
			agentId: lane.agent_id,
			by: name ?? '',
			...(lane.agent_id && lane.chats && this.isOwn(reader, lane) ? { chats: this.host.people.agents.chatLabels(lane.agent_id, JSON.parse(lane.chats) as string[]) } : {}),
			created: lane.created,
			state: lane.state,
			files: this.entries(reader, lane).length
		};
	}

	/** A commit's result, or its refusal thrown. @returns the file's id */
	private must(result: ReturnType<VaultHost['commit']>[number]): string {
		if (!result.ok) throw new SyncError(result.code, undefined, result.current);
		return result.fileId;
	}
}

const nameOf = (path: string): string => foldPath(path.slice(path.lastIndexOf('/') + 1));

/** How many of two paths' last parts are the same. */
function sameEnd(a: string, b: string): number {
	const [one, other] = [a, b].map((path) => foldPath(path).split('/').reverse());
	const n = one.findIndex((part, i) => part !== other[i]);
	return n < 0 ? one.length : n;
}

/** What a request says of each path, found in any letter case. */
const byKey = <T>(given: Record<string, T>): Map<string, T> => new Map(Object.entries(given).map(([path, value]) => [path.toLowerCase(), value]));

type FileLevel = keyof typeof LEVEL_ORDER;
/** What tells a file from another by its name and what it holds. */
type Held = Pick<FileRow, 'file_id' | 'path' | 'kind' | 'size' | 'hash' | 'deleted'>;
type Ready = Extract<Verdict, { state: 'ready' }>;

/** The facts the Worker once read from a whole file, from its row, for storing the same content again. */
function factsOf(row: FileRow): WorkerFacts | WorkerBaseFacts | null {
	const path = row.path.toLowerCase();
	// Never read: kept as that, which counts as private wherever it matters.
	if (path.endsWith('.md')) return { private: !!row.private, facts: row.facts ?? JSON.stringify({ error: 'unread' }) };
	return row.base_facts && row.base_hash === row.hash ? { base: row.base_facts } : null;
}

/** A new live note holding `text`, in segments when it's long, as a device makes one. @throws too-large */
function newNote(path: string, text: string, mtime: number): CommitOp {
	const pieces = layoutText(text, { target: LIMITS.segmentTarget, splitAt: LIMITS.segmentSplitAt, hardCap: LIMITS.segmentHardCap });
	if (!pieces) throw new SyncError('too-large');
	const updates = pieces.map((piece) => {
		const doc = new Y.Doc();
		textOf(doc).insert(0, piece);
		const update = toBase64(Y.encodeStateAsUpdate(doc));
		doc.destroy();
		return update;
	});
	return updates.length === 1 ? { op: 'note', path, update: updates[0], mtime } : { op: 'note', path, update: '', segments: updates, mtime };
}
