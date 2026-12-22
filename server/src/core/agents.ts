import { agentFolderLevel } from '@oxidian/access';
import {
	LIMITS,
	randomId,
	SyncError,
	type Agent,
	type AgentChange,
	type AgentChanges,
	type AgentCreateRequest,
	type AgentEditRequest,
	type AgentFolder,
	type AgentLogEntry,
	type AgentMachine,
	type AgentSelf,
	type AgentWork,
	type Principal
} from '@oxidian/protocol';
import type { Reader } from './access';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   Agents and their machines
	──────────────────────────────
	A workspace (`agents`) belongs to a person; the machines that joined it with its key are in `agent_machines`. Who a
	machine is, and what it may do, is worked out here from those two rows on every call, so ending a workspace, making a
	new key or changing its folders holds from the next request on, whatever token a machine still has.

	→ KEY: machines are NOT in `devices`. A server rolled back to before agents finds no device for their tokens and refuses
	  them (`unauthorized`), where a row in `devices` of a kind it doesn't know would be a full device of the person's.
	→ KEY: an agent is never an admin, whoever it works for (`reader`), and never the owner it writes as when sharing is
	  worked out (`editorOf` in access.ts): what it changes can make a file stricter for others, never looser.
	→ The secret never reaches this file: the Worker makes it and sends its SHA-256 (http/agents.ts).
*/

interface AgentRow {
	agent_id: string;
	person_id: string;
	name: string;
	color: string;
	/** JSON, `AgentFolder[]`. */
	folders: string;
	include_private: number;
	/** SHA-256 of the key's secret, lower-case hex. The secret is 256 random bits, so it needs no salt or slow hash. */
	secret_hash: string;
	key_made: number;
	created: number;
	expires: number;
	ended: number | null;
	/** When its person last looked at its changes. */
	seen_at: number;
	/** Its deletes aren't counted by the brake until then (its person allowed them), or null. */
	deletes_free_until: number | null;
}

interface MachineRow {
	device_id: string;
	agent_id: string;
	name: string;
	created: number;
	last_seen: number;
	build: string | null;
	country: string | null;
}

/** What a machine says about itself when it signs in; `country` is what the platform saw. */
export interface MachineInfo {
	machine?: string;
	/** Not a machine but single requests with the key (MCP, the plain tools): they share one row, whose id is fixed. */
	tools?: boolean;
	name: string;
	build?: string;
	country?: string;
}

/** Colours given to workspaces made without one, in turn: apart from each other, and readable on light and dark. */
const COLORS = ['#e8590c', '#0c8599', '#5f3dc4', '#2b8a3e', '#c2255c', '#1864ab', '#a61e4d', '#846358'] as const;

/** Ended workspaces stay listed, with what they made, this long. */
const ENDED_KEPT_MS = 30 * 86_400_000;
/** A machine's `last_seen` is written at most this often. */
const SEEN_WRITE_MS = 60_000;
/** Entries kept in one workspace's log; the oldest go first. */
const LOG_MAX = 200;
const DAY_MS = 86_400_000;

/** The folder a file is in; '' at the top of the vault. */
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Workspaces, their machines, what they changed, and what is written down about them. */
export class Agents {
	constructor(
		private readonly sql: Sql,
		private readonly now: () => number
	) {}

	// ── For the person ──

	/**
	 * @description Makes a workspace for the caller. Its folders may name anything, seen or not: what it may do there is
	 *   never more than the caller may (`Sharing.level`).
	 * @param secretHash - SHA-256 of the key's secret, as the Worker made it
	 * @throws forbidden for an agent (the RPC list refuses it first); conflict past `LIMITS.agentsMax`
	 */
	create(reader: Reader, req: AgentCreateRequest, secretHash: string): Agent {
		if (reader.agent) throw new SyncError('forbidden');
		const now = this.now();
		const mine = this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM agents WHERE person_id = ? AND ended IS NULL AND expires > ?', reader.person, now)[0].n;
		if (mine >= LIMITS.agentsMax) throw new SyncError('conflict');
		const id = randomId(9);
		const color = req.color?.toLowerCase() ?? COLORS[this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM agents')[0].n % COLORS.length];
		this.sql.tx(() => {
			this.sql.run(
				`INSERT INTO agents (agent_id, person_id, name, color, folders, include_private, secret_hash, key_made, created, expires, seen_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				id,
				reader.person,
				req.name,
				color,
				JSON.stringify(req.folders),
				req.includePrivate ? 1 : 0,
				secretHash,
				now,
				now,
				now + req.days * DAY_MS,
				now
			);
			this.log(id, 'made');
		});
		return this.view(this.row(id)!);
	}

	/**
	 * The caller's workspaces, newest first, ended ones for 30 days. An admin also gets other people's, to end one if they
	 * must, but not the folders it was given or what it changed: those can name things the admin may not see.
	 */
	list(reader: Reader): Agent[] {
		const since = this.now() - ENDED_KEPT_MS;
		return this.sql
			.all<AgentRow>('SELECT * FROM agents WHERE (person_id = ? OR ? = 1) AND COALESCE(ended, expires) > ? ORDER BY created DESC', reader.person, reader.admin ? 1 : 0, since)
			.map((row) => {
				const agent = this.view(row);
				return row.person_id === reader.person ? agent : { ...agent, folders: [], working: [], unseen: 0 };
			});
	}

	/**
	 * Changes a workspace; what isn't named stays. Its person only.
	 * @returns the workspace, and whether what it may see changed (its machines are then told: `Files.rescope`)
	 */
	edit(reader: Reader, agentId: string, req: AgentEditRequest): { agent: Agent; rescoped: boolean } {
		const row = this.own(reader, agentId);
		if (row.ended !== null) throw new SyncError('agent-ended');
		const folders = req.folders ? JSON.stringify(req.folders) : row.folders;
		const include = req.includePrivate === undefined ? row.include_private : req.includePrivate ? 1 : 0;
		this.sql.tx(() => {
			this.sql.run(
				'UPDATE agents SET name = ?, color = ?, folders = ?, include_private = ?, expires = ? WHERE agent_id = ?',
				req.name ?? row.name,
				req.color?.toLowerCase() ?? row.color,
				folders,
				include,
				req.days === undefined ? row.expires : this.now() + req.days * DAY_MS,
				agentId
			);
			this.log(agentId, 'edited');
		});
		return { agent: this.view(this.row(agentId)!), rescoped: folders !== row.folders || include !== row.include_private };
	}

	/** Replaces the key: the old one, and every machine joined with it, stops at once. Its person only. */
	rotate(reader: Reader, agentId: string, secretHash: string): Agent {
		const row = this.own(reader, agentId);
		if (row.ended !== null) throw new SyncError('agent-ended');
		this.sql.tx(() => {
			this.sql.run('UPDATE agents SET secret_hash = ?, key_made = ? WHERE agent_id = ?', secretHash, this.now(), agentId);
			this.dropMachines(agentId);
			this.log(agentId, 'new-key');
		});
		return this.view(this.row(agentId)!);
	}

	/** Ends a workspace for good: its person, or an admin. Ending it twice is fine. */
	end(reader: Reader, agentId: string): void {
		const row = this.row(agentId);
		if (reader.agent || !row || (row.person_id !== reader.person && !reader.admin)) throw new SyncError('not-found');
		if (row.ended === null) this.finish(agentId);
	}

	/** Ends every workspace of a person being removed. */
	endOf(personId: string): void {
		for (const { agent_id } of this.sql.all<{ agent_id: string }>('SELECT agent_id FROM agents WHERE person_id = ? AND ended IS NULL', personId)) this.finish(agent_id);
	}

	private finish(agentId: string): void {
		this.sql.tx(() => {
			this.sql.run('UPDATE agents SET ended = ? WHERE agent_id = ?', this.now(), agentId);
			this.dropMachines(agentId);
			this.log(agentId, 'ended');
		});
	}

	/** Its machines go, with the claims they held and the uploads they had under way. */
	private dropMachines(agentId: string): void {
		this.sql.run('DELETE FROM agent_machines WHERE agent_id = ?', agentId);
		this.sql.run('DELETE FROM claims WHERE agent_id = ?', agentId);
		this.sql.run('DELETE FROM agent_chunks WHERE agent_id = ?', agentId);
	}

	/** What a workspace changed, newest first, `LIMITS.agentPage` at a time. Its person only. */
	changes(reader: Reader, agentId: string, before = Number.MAX_SAFE_INTEGER): AgentChanges {
		const row = this.own(reader, agentId);
		const rows = this.sql.all<{ file_id: string; action: AgentChange['action']; path: string; from_path: string | null; first_at: number; last_at: number }>(
			'SELECT * FROM agent_files WHERE agent_id = ? AND last_at < ? ORDER BY last_at DESC LIMIT ?',
			agentId,
			before,
			LIMITS.agentPage
		);
		const changes = rows.map((r) => {
			const change: AgentChange = { fileId: r.file_id, path: r.path, action: r.action, first: r.first_at, last: r.last_at };
			if (r.from_path !== null) change.from = r.from_path;
			return change;
		});
		return { seen: row.seen_at, changes, ...(rows.length === LIMITS.agentPage ? { next: rows[rows.length - 1].last_at } : {}) };
	}

	/** Its person has looked at its changes up to `at`. */
	seen(reader: Reader, agentId: string, at: number): void {
		this.own(reader, agentId);
		this.sql.run('UPDATE agents SET seen_at = MAX(seen_at, ?) WHERE agent_id = ?', Math.min(at, this.now()), agentId);
	}

	/** What was written down about a workspace, newest first. Its person only. */
	entries(reader: Reader, agentId: string): AgentLogEntry[] {
		this.own(reader, agentId);
		return this.sql
			.all<{ at: number; kind: AgentLogEntry['kind']; detail: string | null }>('SELECT at, kind, detail FROM agent_log WHERE agent_id = ? ORDER BY id DESC', agentId)
			.map((r) => (r.detail === null ? { at: r.at, kind: r.kind } : { at: r.at, kind: r.kind, detail: r.detail }));
	}

	/** Writes one line in a workspace's log. `detail` never holds the key, or a path the person may not see. */
	log(agentId: string, kind: AgentLogEntry['kind'], detail?: string): void {
		this.sql.run('INSERT INTO agent_log (agent_id, at, kind, detail) VALUES (?, ?, ?, ?)', agentId, this.now(), kind, detail ?? null);
		this.sql.run('DELETE FROM agent_log WHERE agent_id = ? AND id NOT IN (SELECT id FROM agent_log WHERE agent_id = ? ORDER BY id DESC LIMIT ?)', agentId, agentId, LOG_MAX);
	}

	// ── For its machines ──

	/**
	 * @description A machine showing the workspace's key: one that joined before (`info.machine`) carries on as itself; any
	 *   other joins as a new one, which is written in the log. Past `LIMITS.agentMachinesMax` the one unseen longest goes.
	 * @param secretHash - SHA-256 of the secret it sent. Compared by the database: how long that takes tells nothing about
	 *   the secret, since whoever is guessing can't choose the hash of what they send.
	 * @throws unauthorized for an unknown workspace or a wrong key (one answer for both); agent-ended only with the right key
	 */
	signIn(agentId: string, secretHash: string, info: MachineInfo): { person: string; device: string; agent: AgentSelf } {
		const row = this.sql.all<AgentRow>('SELECT * FROM agents WHERE agent_id = ? AND secret_hash = ?', agentId, secretHash)[0];
		if (!row) throw new SyncError('unauthorized');
		if (!this.works(row)) throw new SyncError('agent-ended');
		const id = info.tools ? `tools-${agentId}` : info.machine;
		const known = id ? this.machine(id) : null;
		const device = known?.agent_id === agentId ? this.again(known, info) : this.join(agentId, info, info.tools ? id! : randomId(9));
		return { person: row.person_id, device, agent: this.self(row) };
	}

	private again(machine: MachineRow, info: MachineInfo): string {
		const now = this.now();
		if (now - machine.last_seen >= SEEN_WRITE_MS || (info.build ?? null) !== machine.build || info.name !== machine.name)
			this.sql.run(
				'UPDATE agent_machines SET last_seen = ?, name = ?, build = ?, country = ? WHERE device_id = ?',
				now,
				info.name,
				info.build ?? null,
				info.country ?? null,
				machine.device_id
			);
		return machine.device_id;
	}

	private join(agentId: string, info: MachineInfo, id: string): string {
		const now = this.now();
		this.sql.tx(() => {
			this.sql.run(
				'INSERT INTO agent_machines (device_id, agent_id, name, created, last_seen, build, country) VALUES (?, ?, ?, ?, ?, ?, ?)',
				id,
				agentId,
				info.name,
				now,
				now,
				info.build ?? null,
				info.country ?? null
			);
			this.sql.run(
				'DELETE FROM agent_machines WHERE agent_id = ? AND device_id NOT IN (SELECT device_id FROM agent_machines WHERE agent_id = ? ORDER BY last_seen DESC, rowid DESC LIMIT ?)',
				agentId,
				agentId,
				LIMITS.agentMachinesMax
			);
			this.sql.run('DELETE FROM claims WHERE agent_id = ? AND device_id NOT IN (SELECT device_id FROM agent_machines WHERE agent_id = ?)', agentId, agentId);
			this.log(agentId, 'joined', info.country ? `${info.name} (${info.country})` : info.name);
		});
		return id;
	}

	/** Whether a signed-in caller is an agent's machine. Says nothing about whether it may still do anything. */
	isMachine(deviceId: string): boolean {
		return this.sql.all('SELECT 1 FROM agent_machines WHERE device_id = ?', deviceId).length > 0;
	}

	/**
	 * @description Who a machine reads and writes as: its workspace's person, never as an admin, within the workspace's
	 *   folders. Null for a caller that isn't an agent's machine (its workspace ended, or has a new key: `unauthorized`
	 *   then, and signing in again says which).
	 * @throws agent-ended once it ran out or its person was removed
	 */
	reader(principal: Principal): Reader | null {
		const row = this.sql.all<AgentRow>('SELECT a.* FROM agent_machines m JOIN agents a ON a.agent_id = m.agent_id WHERE m.device_id = ?', principal.device)[0];
		if (!row || row.person_id !== principal.person) return null;
		if (!this.works(row)) throw new SyncError('agent-ended');
		return { person: row.person_id, admin: false, agent: { agentId: row.agent_id, folders: JSON.parse(row.folders) as AgentFolder[], includePrivate: !!row.include_private } };
	}

	/** What a machine is told about its workspace. */
	selfOf(deviceId: string): AgentSelf {
		const machine = this.machine(deviceId);
		if (!machine) throw new SyncError('unauthorized');
		return this.self(this.row(machine.agent_id)!);
	}

	/** A machine's own name, as it said it. */
	machineName(deviceId: string): string {
		return this.machine(deviceId)?.name ?? '';
	}

	/** The machine leaves by itself (`oxidian leave`); it can join again with the key. */
	leave(deviceId: string): void {
		this.sql.run('DELETE FROM claims WHERE device_id = ?', deviceId);
		this.sql.run('DELETE FROM agent_machines WHERE device_id = ?', deviceId);
	}

	/** The workspaces of a person that work now, for telling their machines that what they may see changed. */
	workingOf(personId: string): { agentId: string; folders: AgentFolder[]; includePrivate: boolean }[] {
		return this.sql
			.all<AgentRow>('SELECT * FROM agents WHERE person_id = ? AND ended IS NULL AND expires > ?', personId, this.now())
			.map((row) => ({ agentId: row.agent_id, folders: JSON.parse(row.folders) as AgentFolder[], includePrivate: !!row.include_private }));
	}

	// ── What it changed ──

	/**
	 * @description Notes that a workspace changed a file, for its person's list of what it produced and for `touched`. A
	 *   file it made stays `new` however often it's changed after; the time is written at most every
	 *   `LIMITS.agentChangeEveryMs`, so an agent typing in one note costs a row every half minute.
	 * @param from - 'moved': the path it was at
	 */
	changed(agentId: string, fileId: string, action: AgentChange['action'], path: string, from: string | null = null): void {
		const now = this.now();
		const had = this.sql.all<{ action: AgentChange['action']; path: string; last_at: number }>('SELECT action, path, last_at FROM agent_files WHERE agent_id = ? AND file_id = ?', agentId, fileId)[0];
		const next = had?.action === 'new' && action !== 'deleted' ? 'new' : action;
		if (had && had.action === next && had.path === path && now - had.last_at < LIMITS.agentChangeEveryMs) return;
		this.sql.run(
			`INSERT INTO agent_files (agent_id, file_id, action, path, from_path, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (agent_id, file_id) DO UPDATE SET action = excluded.action, path = excluded.path, from_path = excluded.from_path, last_at = excluded.last_at`,
			agentId,
			fileId,
			next,
			path,
			next === 'moved' ? from : null,
			now,
			now
		);
	}

	/**
	 * Whether a workspace has made or changed a file. It then goes on seeing it where the file alone no longer says it may
	 * (its frontmatter can't be read, or no note embeds the picture any more): both would otherwise take an agent's own
	 * half-finished work off its disk. Never past an explicit Private (`Sharing.keptPrivate`).
	 */
	touched(agentId: string, fileId: string): boolean {
		return this.sql.all('SELECT 1 FROM agent_files WHERE agent_id = ? AND file_id = ?', agentId, fileId).length > 0;
	}

	// ── Rows ──

	private works(row: AgentRow): boolean {
		if (row.ended !== null || row.expires <= this.now()) return false;
		return this.sql.all<{ removed: number }>('SELECT removed FROM people WHERE person_id = ?', row.person_id)[0]?.removed === 0;
	}

	private row(agentId: string): AgentRow | null {
		return this.sql.all<AgentRow>('SELECT * FROM agents WHERE agent_id = ?', agentId)[0] ?? null;
	}

	private machine(deviceId: string): MachineRow | null {
		return this.sql.all<MachineRow>('SELECT * FROM agent_machines WHERE device_id = ?', deviceId)[0] ?? null;
	}

	/** One of the caller's own workspaces. Anyone else's, an admin's caller included, is as if it didn't exist. */
	private own(reader: Reader, agentId: string): AgentRow {
		const row = this.row(agentId);
		if (reader.agent || !row || row.person_id !== reader.person) throw new SyncError('not-found');
		return row;
	}

	private self(row: AgentRow): AgentSelf {
		const personName = this.sql.all<{ name: string }>('SELECT name FROM people WHERE person_id = ?', row.person_id)[0]?.name ?? '';
		return {
			agentId: row.agent_id,
			name: row.name,
			color: row.color,
			personName,
			folders: JSON.parse(row.folders) as AgentFolder[],
			includePrivate: !!row.include_private,
			expires: row.expires
		};
	}

	private view(row: AgentRow): Agent {
		const machines = this.sql.all<MachineRow>('SELECT * FROM agent_machines WHERE agent_id = ? ORDER BY last_seen DESC', row.agent_id).map((m) => {
			const machine: AgentMachine = { deviceId: m.device_id, name: m.name, created: m.created, lastSeen: m.last_seen };
			if (m.build) machine.build = m.build;
			if (m.country) machine.country = m.country;
			return machine;
		});
		return {
			agentId: row.agent_id,
			personId: row.person_id,
			name: row.name,
			color: row.color,
			folders: JSON.parse(row.folders) as AgentFolder[],
			includePrivate: !!row.include_private,
			created: row.created,
			keyMade: row.key_made,
			expires: row.expires,
			ended: row.ended,
			machines,
			working: this.working(row.agent_id),
			unseen: this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM agent_files WHERE agent_id = ? AND last_at > ?', row.agent_id, row.seen_at)[0].n,
			deletesHeldUntil: null,
			limitedUntil: null
		};
	}

	/** The folders it changed something in just now, the latest first. */
	private working(agentId: string): AgentWork[] {
		const at = new Map<string, number>();
		for (const r of this.sql.all<{ path: string; last_at: number }>(
			'SELECT path, last_at FROM agent_files WHERE agent_id = ? AND last_at > ? ORDER BY last_at DESC LIMIT 200',
			agentId,
			this.now() - LIMITS.agentWorkingMs
		)) {
			const folder = folderOf(r.path);
			if (!at.has(folder)) at.set(folder, r.last_at);
		}
		return [...at].map(([folder, last]) => ({ folder, at: last }));
	}
}

/** The first of a workspace's folders it may edit, for where a lane's files go when it names none; null when it has none. */
export function firstEditFolder(folders: readonly AgentFolder[]): string | null {
	return folders.find((f) => f.level === 'edit' && agentFolderLevel(f.path, folders) === 'edit')?.path ?? null;
}
