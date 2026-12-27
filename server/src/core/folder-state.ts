import { agentMayWrite, agentReaches, type AgentReach } from '@oxidian/access';
import { adminOnly, chosenHidden, classifyPath, foldPath, scopeOf, syncs } from '@oxidian/paths';
import { LIMITS, SyncError, type Claim, type FoldersState, type Principal } from '@oxidian/protocol';
import type { Reader } from './access';
import { getFile, pathKey, type FileRow } from './rows';
import type { Sql } from './sql';
import type { VaultHost, WriteKind } from './vault-host';

/*
	──────────────────────────────
	   Exact folders and claims
	──────────────────────────────
	Two things a folder can be, for work that must not be merged: EXACT, every file in it kept byte for byte (tables
	`exact_folders`), and CLAIMED, one agent machine at a time writing there (`claims`). See `FoldersState` and `Claim` in
	`protocol/agents.ts` for what each means to a device.

	→ KEY: a folder's name can be private. What `state` lists, and the claim a refusal carries, name a folder only to someone
	  who sees a file in it, whose own agent holds it, or who named the folder themselves (`knowsFolder`, `asked`).
	→ KEY: claims are never kept in memory: agents.ts deletes a dropped machine's rows itself.
*/

// ── Folders of the vault, as the services here ask about them ──

/** The few columns of a file that say who sees it and where. */
export type PlacedFile = Pick<FileRow, 'file_id' | 'path' | 'path_key' | 'scope' | 'owner'>;

/** Whether a path is a folder or anything below it, as agents' access compares them (`foldPath`). */
export function inFolder(path: string, folder: string): boolean {
	const key = foldPath(path);
	const over = foldPath(folder);
	return key === over || key.startsWith(over + '/');
}

/** Whether one of two folders holds the other, or they are one. */
export const overlap = (a: string, b: string): boolean => inFolder(a, b) || inFolder(b, a);

/**
 * A path below a folder, seen from that folder.
 * → Cut by parts, not by the folder's length: two spellings of one name can differ in length (`İ` and `i̇`).
 */
export const relativeTo = (path: string, folder: string): string => path.split('/').slice(folder.split('/').length).join('/');

/**
 * The live shared files below a folder, whoever may see them. Matched on `path_key`, which JavaScript lower-cased:
 * SQLite folds only ASCII. `max`: stop after this many.
 */
export function filesIn(sql: Sql, folder: string, max = -1): PlacedFile[] {
	const key = pathKey(folder, 'vault', '');
	// Every key that starts with `<folder>/`: up to the same text with its '/' raised by one.
	return sql.all<PlacedFile>("SELECT file_id, path, path_key, scope, owner FROM files WHERE deleted = 0 AND scope = 'vault' AND path_key >= ? AND path_key < ? ORDER BY path_key LIMIT ?", key + '/', key + '0', max);
}

/** Whether a reader sees at least one file below a folder. */
export const seesFilesIn = (host: VaultHost, reader: Reader, folder: string): boolean => filesIn(host.sql, folder).some((row) => host.sharing.level(reader, row) !== 'hidden');

/** Whether a folder's name is no news to a reader: they see a file in it, or it holds a folder their workspace names. */
export function knowsFolder(host: VaultHost, reader: Reader, folder: string): boolean {
	const { agent } = reader;
	if (agent?.folders.some((f) => f.path !== '' && inFolder(f.path, folder) && agentReaches(f.path, agent) !== 'hidden')) return true;
	return seesFilesIn(host, reader, folder);
}

/** Whether a folder holds ordinary shared files: not Obsidian's settings, the trash or another hidden folder at the top. */
export function isVaultFolder(folder: string, configDir: string): boolean {
	const cls = classifyPath(`${folder}/file.txt`, { configDir });
	return syncs(cls) && scopeOf(cls) === 'vault' && !adminOnly(cls) && !inFolder(folder, configDir) && !folder.startsWith('.');
}

/** Every folder a path is in, the top one first: `A/B/c.md` → `A`, `A/B`. */
export function foldersOver(path: string): string[] {
	const parts = path.split('/');
	return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** Whether a path is in an exact folder, for services with no `FolderState` at hand (it asks the database each time). */
export const inExactFolder = (sql: Sql, path: string): boolean => foldersOver(foldPath(path)).some((key) => sql.all('SELECT 1 FROM exact_folders WHERE folder_key = ?', key).length > 0);

interface ClaimRow {
	folder_key: string;
	path: string;
	agent_id: string;
	device_id: string;
	since: number;
	heard: number;
	/** From the workspace that holds it. */
	name: string;
	color: string;
	person_id: string;
}

/** A claim's `heard` is written at most this often. */
const HEARD_WRITE_MS = 60_000;
/** `exact_folders.at` of one that has its name from somebody else than who made it exact: that is told as any folder's is. */
const RENAMED = 0;
/** Folders remembered in `asked` before it starts over. */
const ASKED_MAX = 1000;

/** The vault's exact folders and claims. */
export class FolderState {
	/** Exact folders by `foldPath`, read once and dropped when one changes: every new note asks. */
	private exact: ReadonlyMap<string, string> | null = null;
	/**
	 * Exact folders a caller tried to make a note in, spelled as they spelled it: `state` then lists it to them, also when
	 * they see no file there, so their device learns why the note was refused. Memory only: another try brings it back.
	 */
	private readonly asked = new Map<string, string>();
	/** Old places of renamed exact folders that still held files then; each is dropped once it holds none (`state`). */
	private readonly leaving = new Set<string>();
	/** When each machine's claims were last renewed by `heard`, so its other calls ask the database nothing. */
	private readonly heardAt = new Map<string, number>();

	constructor(private readonly host: VaultHost) {}

	/** The exact folders and claims in folders the caller may see something of. */
	state(p: Principal): FoldersState {
		const reader = this.host.people.authorize(p);
		this.dropLeft();
		const set = this.host.sql.all<{ folder_key: string; path: string; by_person: string; at: number }>('SELECT folder_key, path, by_person, at FROM exact_folders ORDER BY folder_key');
		const exact = set.flatMap((row) => {
			// (A hidden one is marked for what an agent of theirs was given, not by its name.)
			const named = !reader.agent && row.by_person === reader.person && row.at !== RENAMED && !row.path.includes('/.');
			if (named || knowsFolder(this.host, reader, row.path)) return [row.path];
			const asked = this.asked.get(askedKey(reader, row.folder_key));
			return asked === undefined ? [] : [asked];
		});
		const claims = this.claims().filter((c) => c.device_id === p.device || (!reader.agent && c.person_id === reader.person) || knowsFolder(this.host, reader, c.path));
		return { exact, claims: claims.map((c) => this.view(c, p.device, reader)) };
	}

	/**
	 * Turns exact files on or off for a folder. On: an admin, or whoever owns every shared file they see in it (one hidden
	 * from them isn't told of). Off: an admin, or whoever turned it on. Told to every device.
	 * @throws forbidden, as above; bad-request for a folder inside the settings folder. Turning off what the caller doesn't
	 *   know to be exact does nothing, as for a folder that isn't
	 */
	setExact(p: Principal, path: string, on: boolean): void {
		const reader = this.host.people.authorize(p);
		if (reader.agent) throw new SyncError('forbidden');
		if (!isVaultFolder(path, this.host.configDir)) throw new SyncError('bad-request');
		const { sql } = this.host;
		const key = foldPath(path);
		const was = sql.all<{ path: string; by_person: string }>('SELECT path, by_person FROM exact_folders WHERE folder_key = ?', key)[0];
		if (on) {
			if (!this.mayMark(reader, path)) throw new SyncError('forbidden');
			this.markExact(path, reader.person);
		} else {
			if (!was) return;
			if (!reader.admin && was.by_person !== reader.person) {
				if (this.asked.has(askedKey(reader, key)) || knowsFolder(this.host, reader, was.path)) throw new SyncError('forbidden');
				return;
			}
			sql.run('DELETE FROM exact_folders WHERE folder_key = ?', key);
		}
		this.leaving.delete(key);
		this.exact = null;
		this.host.nudge('folders');
	}

	/** Whether a person may make a folder exact: an admin, or whoever owns every shared file they see in it. */
	private mayMark(reader: Reader, folder: string): boolean {
		return reader.admin || !filesIn(this.host.sql, folder).some((row) => row.owner !== reader.person && this.host.sharing.level(reader, row) !== 'hidden');
	}

	/**
	 * @description Makes the hidden folders exact that a person chose for one of their agents to be so (`AgentHidden.hiddenExact`), of
	 *   those these files are in. Asked before a file is made there, by them or by an agent of theirs, so that the first one is kept
	 *   exact already, and for every file there is once they choose it. From then on it's an exact folder like any other, for everybody,
	 *   until they take it back or the access is over (`unmarkChosen`). One they may not make exact (`mayMark`: others have files
	 *   there, and they are no admin) stays as it is, and so does one of others they don't know of, though their agent's folders cover it.
	 * @param paths - absent: of every file
	 */
	markChosen(personId: string, paths?: readonly string[]): void {
		if (paths && !paths.some((path) => path.includes('/.'))) return;
		const { sql, people, configDir } = this.host;
		const given = people.agents.exactHidden().flatMap(({ person, agent }) => (person === personId ? [agent] : []));
		const person = given.length ? people.readerFor(personId) : null;
		if (!person) return;
		const files = paths ?? sql.all<{ path: string }>("SELECT path FROM files WHERE deleted = 0 AND scope = 'vault' AND path LIKE '%/.%'").map((row) => row.path);
		let marked = false;
		const unknown = new Set<string>();
		for (const path of files)
			for (const agent of given) {
				const folder = chosenHidden(path, agent.hidden);
				if (folder === null || unknown.has(folder) || agentReaches(folder, agent) === 'hidden' || this.isExact(`${folder}/x`) || !isVaultFolder(folder, configDir) || !this.mayMark(person, folder)) continue;
				// (Where they make a file themselves, they know the place.)
				if (!paths && !knowsFolder(this.host, person, folder)) {
					unknown.add(folder);
					continue;
				}
				this.markExact(folder, personId);
				this.exact = null;
				marked = true;
			}
		if (marked) this.host.nudge('folders');
	}

	/**
	 * @description Undoes `markChosen` for what a person no longer chose, or chose for an agent that is over: Obsidian shows no hidden
	 *   folder, so there is no menu to turn one off in. One that another agent works in and was given to be kept exact stays, anybody's
	 *   who knows the folder: it's that one's person's from then on, and goes with it. What is a whole file already goes on being one.
	 * @param was - what the agent had been given until now
	 */
	unmarkChosen(personId: string, was: AgentReach): void {
		const { sql, people } = this.host;
		const exact = people.agents.exactHidden();
		let changed = false;
		for (const { folder_key, path } of sql.all<{ folder_key: string; path: string }>('SELECT folder_key, path FROM exact_folders WHERE by_person = ?', personId)) {
			if (chosenHidden(path, was.hidden) !== path) continue;
			const still = exact.filter(({ agent }) => chosenHidden(path, agent.hidden) === path && agentReaches(path, agent) !== 'hidden');
			if (still.some(({ person }) => person === personId)) continue;
			const next = still.find(({ person }) => {
				const reader = people.readerFor(person);
				return !!reader && knowsFolder(this.host, reader, path);
			});
			if (next) sql.run('UPDATE exact_folders SET by_person = ? WHERE folder_key = ?', next.person, folder_key);
			else sql.run('DELETE FROM exact_folders WHERE folder_key = ?', folder_key);
			changed = true;
		}
		if (!changed) return;
		this.exact = null;
		this.host.nudge('folders');
	}

	/** A lane is over: the hidden folders in its own one that `markChosen` made exact, and that are left empty, are so no more. */
	laneClosed(folder: string): void {
		const { sql } = this.host;
		const empty = sql.all<{ folder_key: string; path: string }>('SELECT folder_key, path FROM exact_folders').filter(({ path }) => inFolder(path, folder) && path.includes('/.') && !filesIn(sql, path, 1).length);
		for (const { folder_key } of empty) sql.run('DELETE FROM exact_folders WHERE folder_key = ?', folder_key);
		if (!empty.length) return;
		this.exact = null;
		this.host.nudge('folders');
	}

	/** Whether a path is in an exact folder, however it's spelled (`foldPath`). */
	isExact(path: string): boolean {
		return this.exactOver(path) !== null;
	}

	/**
	 * Takes a folder for the calling machine, or renews its claim. A machine that holds a folder above it keeps that one
	 * (which is what it's answered); one that holds folders below it has them replaced by this one.
	 * @throws forbidden for a folder it may not edit; claimed (detail: the `Claim` in the way) while another machine holds
	 *   it, or a folder above or below it
	 */
	claim(p: Principal, folder: string): Claim {
		const { sql, people } = this.host;
		const reader = people.authorize(p);
		// One it sees files in has the name a person chose, whatever an agent's own names are held to.
		const known = seesFilesIn(this.host, reader, folder) ? [folder] : [];
		if (!reader.agent || !agentMayWrite(folder, reader.agent, known)) throw new SyncError('forbidden');
		const near = this.claims().filter((c) => overlap(c.path, folder));
		const other = near.find((c) => c.device_id !== p.device);
		if (other) {
			// One below what was asked for may be in a folder the caller doesn't know: it hears of its own folder instead.
			const told = inFolder(folder, other.path) || knowsFolder(this.host, reader, other.path);
			throw new SyncError('claimed', undefined, this.view(told ? other : { ...other, path: folder }, p.device, reader));
		}

		const now = this.host.now();
		const held = near.find((c) => inFolder(folder, c.path));
		if (held) {
			const heard = now - held.heard >= HEARD_WRITE_MS ? now : held.heard;
			if (heard !== held.heard) sql.run('UPDATE claims SET heard = ? WHERE folder_key = ?', now, held.folder_key);
			return this.view({ ...held, heard }, p.device, reader);
		}
		sql.tx(() => {
			for (const below of near) sql.run('DELETE FROM claims WHERE folder_key = ?', below.folder_key);
			sql.run('INSERT INTO claims (folder_key, path, agent_id, device_id, since, heard) VALUES (?, ?, ?, ?, ?, ?)', foldPath(folder), folder, reader.agent!.agentId, p.device, now, now);
		});
		this.host.nudge('folders');
		return this.view(this.claims().find((c) => c.folder_key === foldPath(folder))!, p.device, reader);
	}

	/**
	 * Gives a claim back: the machine that holds it, the person its workspace works for, or an admin. Fine when there is none.
	 * @throws forbidden for a claim the caller knows of that isn't theirs; one they don't know of is as good as none
	 */
	release(p: Principal, folder: string): void {
		const reader = this.host.people.authorize(p);
		const claim = this.claims().find((c) => c.folder_key === foldPath(folder));
		if (!claim) return;
		if (reader.agent ? claim.device_id !== p.device : claim.person_id !== reader.person && !reader.admin) {
			if (knowsFolder(this.host, reader, claim.path)) throw new SyncError('forbidden');
			return;
		}
		this.host.sql.run('DELETE FROM claims WHERE folder_key = ?', claim.folder_key);
		this.host.nudge('folders');
	}

	/**
	 * Asked before every write, by every route (`Files.beforeWrite`, and the vault's live edits).
	 * @param device - the caller's device or machine id, null for a change the server makes itself
	 * @throws claimed, when another machine holds the folder and the caller is an agent (people always may); bad-request
	 *   for a live note made in an exact folder (`note`): the device then learns the folder is exact and sends the file whole;
	 *   exact-folder for one moved into such a folder from outside it (`move`, with its `fileId`)
	 */
	beforeWrite(reader: Reader, device: string | null, path: string, kind: WriteKind, fileId?: string): void {
		if (kind === 'note' && !this.copying) {
			const over = this.exactOver(path);
			if (over !== null) {
				if (this.asked.size >= ASKED_MAX) this.asked.clear();
				this.asked.set(askedKey(reader, foldPath(over)), over);
				throw new SyncError('bad-request');
			}
		}
		if (kind === 'move' && fileId && this.isExact(path)) {
			const row = getFile(this.host.sql, fileId);
			if (row?.kind === 'note' && !this.isExact(row.path)) throw new SyncError('exact-folder');
		}
		if (!reader.agent) return;
		// Its folder is above the path the caller named, so its name tells them nothing.
		const claim = this.claims().find((c) => inFolder(path, c.path));
		if (claim && claim.device_id !== device && !this.inLaneBelow(path, claim.path)) throw new SyncError('claimed', undefined, this.view(claim, device, reader));
	}

	/**
	 * Whether a path is in an open lane somewhere below a folder. A lane lies in its base without being part of it, so a claim
	 * on the base keeps nobody from working in their lane: merging it there is what the claim holds off.
	 */
	private inLaneBelow(path: string, folder: string): boolean {
		return this.host.sql.all<{ folder: string }>("SELECT folder FROM lanes WHERE state = 'open'").some((lane) => inFolder(path, lane.folder) && holdsLane(folder, lane.folder));
	}

	/** Whether `copied` is at work. */
	private copying = false;

	/**
	 * Lets a live note be made in an exact folder: for a lane inside it that takes a live note, one that was there before the folder
	 * was made exact, or one of a base outside it. As a whole file, the copy couldn't be merged back into the note.
	 */
	copied<T>(make: () => T): T {
		this.copying = true;
		try {
			return make();
		} finally {
			this.copying = false;
		}
	}

	/**
	 * A person renamed a folder: what is set on it or below it follows. Called after the renames of its files that came in
	 * the same commit; more may follow in the next ones.
	 * - Exact folders: the new place is exact, and the old one stays so while files are left there (more to come, or ones
	 *   this person couldn't move, seen by them or not): no file stops being exact by a rename of others.
	 * - Claims of this person's agents, and this person's open lanes (their base and their folder).
	 * → KEY: any person may send any two names here, so what follows without asking whose it is may only make a folder
	 *   stricter. A lane pointed at another folder would merge that folder's files.
	 * @param person - who renamed it; absent: only what is anyone's to move (exact folders)
	 */
	folderMoved(from: string, to: string, person?: string): void {
		const { sql, configDir } = this.host;
		if (from === to) return;
		const moved = (path: string) => [to, relativeTo(path, from)].filter(Boolean).join('/');
		let changed = false;
		sql.tx(() => {
			for (const row of sql.all<{ folder_key: string; path: string; by_person: string; at: number }>('SELECT * FROM exact_folders')) {
				if (!inFolder(row.path, from)) continue;
				changed = true;
				if (filesIn(sql, row.path, 1).length) this.leaving.add(row.folder_key);
				else sql.run('DELETE FROM exact_folders WHERE folder_key = ?', row.folder_key);
				const target = moved(row.path);
				if (!isVaultFolder(target, configDir)) continue;
				// (One they rename themselves has its name from them again.)
				this.markExact(target, row.by_person, person === row.by_person && (row.at !== RENAMED || row.folder_key === foldPath(from)));
				this.leaving.delete(foldPath(target));
			}
			if (person === undefined) return;
			for (const claim of this.claims()) {
				if (claim.person_id !== person || !inFolder(claim.path, from)) continue;
				const target = moved(claim.path);
				if (this.claims().some((c) => c.device_id !== claim.device_id && overlap(c.path, target))) continue;
				changed = true;
				sql.run('DELETE FROM claims WHERE folder_key = ?', claim.folder_key);
				sql.run('INSERT OR REPLACE INTO claims (folder_key, path, agent_id, device_id, since, heard) VALUES (?, ?, ?, ?, ?, ?)', foldPath(target), target, claim.agent_id, claim.device_id, claim.since, claim.heard);
			}
			for (const column of ['base', 'folder'] as const) {
				for (const lane of sql.all<{ lane_id: string; path: string }>(`SELECT lane_id, ${column} AS path FROM lanes WHERE person_id = ? AND state = 'open'`, person)) {
					if (!inFolder(lane.path, from)) continue;
					const target = moved(lane.path);
					// Every rename refused: the files, and so the lane, are still at the old place.
					if (filesIn(sql, lane.path, 1).length && !filesIn(sql, target, 1).length) continue;
					sql.run(`UPDATE lanes SET ${column} = ? WHERE lane_id = ?`, target, lane.lane_id);
					this.host.sharing.lanes.changed();
				}
			}
		});
		this.exact = null;
		if (changed) this.host.nudge('folders');
	}

	/** An agent's machine was heard from: its claims last from now (written at most once a minute). */
	heard(device: string): void {
		const now = this.host.now();
		if (now - (this.heardAt.get(device) ?? -Infinity) < HEARD_WRITE_MS) return;
		this.heardAt.set(device, now);
		// Not one that ran out: its folder was free since, whether or not anyone noticed.
		this.host.sql.run('UPDATE claims SET heard = ? WHERE device_id = ? AND heard > ? AND heard <= ?', now, device, now - LIMITS.claimMs, now - HEARD_WRITE_MS);
	}

	/** The outermost exact folder over a path, spelled as the path spells it; null when there is none. */
	private exactOver(path: string): string | null {
		this.exact ??= new Map(this.host.sql.all<{ folder_key: string; path: string }>('SELECT folder_key, path FROM exact_folders').map((r) => [r.folder_key, r.path]));
		if (!this.exact.size) return null;
		return foldersOver(path).find((folder) => this.exact!.has(foldPath(folder))) ?? null;
	}

	/** Already so: whose it is to turn off stays as it was. */
	private markExact(path: string, person: string, isNamed = true): void {
		this.host.sql.run(
			`INSERT INTO exact_folders (folder_key, path, by_person, at) VALUES (?, ?, ?, ?)
			 ON CONFLICT (folder_key) DO UPDATE SET path = excluded.path, at = CASE WHEN by_person = excluded.by_person AND excluded.at != ${RENAMED} THEN excluded.at ELSE at END`,
			foldPath(path),
			path,
			person,
			isNamed ? this.host.now() : RENAMED
		);
	}

	/** Drops the old places of renamed exact folders that hold nothing any more. */
	private dropLeft(): void {
		for (const key of this.leaving) {
			// By its path as it is spelled: files are listed by that, not by how folders are compared.
			const path = this.host.sql.all<{ path: string }>('SELECT path FROM exact_folders WHERE folder_key = ?', key)[0]?.path;
			if (path !== undefined && filesIn(this.host.sql, path, 1).length) continue;
			this.leaving.delete(key);
			this.host.sql.run('DELETE FROM exact_folders WHERE folder_key = ?', key);
			this.exact = null;
		}
	}

	/** The claims that hold now. Ones whose machine hasn't been heard from are removed as they're met. */
	private claims(): ClaimRow[] {
		const rows = this.host.sql.all<ClaimRow>('SELECT c.*, a.name, a.color, a.person_id FROM claims c JOIN agents a ON a.agent_id = c.agent_id ORDER BY c.folder_key');
		const cutoff = this.host.now() - LIMITS.claimMs;
		const over = rows.filter((c) => c.heard <= cutoff);
		if (!over.length) return rows;
		for (const c of over) this.host.sql.run('DELETE FROM claims WHERE folder_key = ? AND heard <= ?', c.folder_key, cutoff);
		this.host.nudge('folders');
		return rows.filter((c) => c.heard > cutoff);
	}

	private view(c: ClaimRow, device: string | null, { agent }: Reader): Claim {
		const lanes = agent ? this.host.sql.all<{ folder: string }>("SELECT folder FROM lanes WHERE state = 'open' AND agent_id = ?", agent.agentId).map((lane) => lane.folder).filter((folder) => holdsLane(c.path, folder)) : [];
		return {
			folder: c.path,
			agentId: c.agent_id,
			name: c.name,
			color: c.color,
			machine: this.host.people.agents.machineName(c.device_id),
			mine: c.device_id === device,
			since: c.since,
			until: c.heard + LIMITS.claimMs,
			...(lanes.length ? { lanes } : {})
		};
	}
}

/** Whether a lane lies somewhere below a folder, rather than being it or holding it. */
const holdsLane = (folder: string, lane: string): boolean => inFolder(lane, folder) && !inFolder(folder, lane);

const askedKey = (reader: Reader, folderKey: string): string => `${reader.agent ? `agent:${reader.agent.agentId}` : reader.person}\u0000${folderKey}`;
