import { agentMayWrite, agentReaches, type AgentReach } from '@oxidian/access';
import { foldPath, hiddenChoiceProblem } from '@oxidian/paths';
import {
	AGENT_COLORS,
	AGENTS_MAY_GET_CLOSED,
	LIMITS,
	NO_END,
	randomId,
	stricter,
	SyncError,
	type Agent,
	type AgentChange,
	type AgentChangeBy,
	type AgentChanges,
	type AgentChatLabel,
	type AgentChatSaid,
	type AgentCreateRequest,
	type AgentEditRequest,
	type AgentFolder,
	type AgentLogEntry,
	type AgentMachine,
	type AgentSelf,
	type AgentUse,
	type AgentWork
} from '@oxidian/protocol';
import type { Reader } from './access';
import { AgentChats, chatList, putDown, type RequestPrincipal } from './agent-chats';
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
	/** JSON, `StoredFolder[]`. */
	folders: string;
	include_private: number;
	/** SHA-256 of the key's secret, lower-case hex. The secret is 256 random bits, so it needs no salt or slow hash. */
	secret_hash: string;
	key_made: number;
	created: number;
	/** `NO_END` for one without an end. */
	expires: number;
	ended: number | null;
	/** When its person last looked at its changes. */
	seen_at: number;
	/** Its deletes aren't counted by the brake until then (its person allowed them), or null. */
	deletes_free_until: number | null;
	/** The day (UTC) its requests were last counted in, and how many were by then (`Agents.countCall`). */
	calls_day: number;
	day_calls: number;
	/** The device its person made it on; null from before that was kept. */
	made_on: string | null;
	/** The hidden folders its person chose (JSON, `AgentHidden.hidden`); null: none. */
	hidden: string | null;
	hidden_exact: number;
}

/**
 * A workspace's folder as its row keeps it. `kept`: not one its person gave it, but a place a folder hidden from it also has
 * because of a rename (`Agents.moveFolder`), always `hidden`: `mine`, where it was before its person renamed it; `theirs`,
 * where someone else renamed it to.
 */
type StoredFolder = AgentFolder & { kept?: 'mine' | 'theirs' };

interface MachineRow {
	device_id: string;
	agent_id: string;
	name: string;
	created: number;
	last_seen: number;
	build: string | null;
	country: string | null;
	/** The chats at work in its folder, as it said when it last signed in (JSON, a `chatList`); null when it never said. */
	chats: string | null;
	/** Its program can keep hidden folders (`AgentSessionRequest.hidden`). */
	hidden: number;
}

/** Requests of a workspace in one day. */
interface Calls {
	day: number;
	today: number;
	/** Of those, what its row doesn't say yet. */
	unsaved: number;
}

/** What a machine says about itself when it signs in; `country` is what the platform saw. */
export interface MachineInfo {
	machine?: string;
	/** Not a machine but single requests with the key (MCP, the plain tools): they share one row, whose id is fixed. */
	tools?: boolean;
	name: string;
	build?: string;
	country?: string;
	/** The chats at work in its folder, and whether someone is who gave no id (`AgentSessionRequest`). Not for `tools`: each request says. */
	chats?: readonly AgentChatSaid[];
	unnamed?: boolean;
	/** Its program can keep the hidden folders the workspace was given. `tools` always can: they put nothing on a disk. */
	hidden?: boolean;
}

/** Ended workspaces stay listed, with what they made, this long. */
const ENDED_KEPT_MS = 30 * 86_400_000;
/** A machine's `last_seen` is written at most this often. */
const SEEN_WRITE_MS = 60_000;
/**
 * Entries kept in one workspace's log; the oldest go first. Machines joining are counted apart: anyone with the key can
 * write those, and must not push out what it was refused.
 */
const LOG_MAX = 200;
const JOINED_MAX = 50;
const DAY_MS = 86_400_000;
/** What the brake on deletes counts over. */
const HOUR_MS = 3_600_000;
/** SQL: whether the file of an `agent_files` row `f` is in the folder of a lane its workspace opened (lanes.ts). */
const IN_ITS_LANE = "EXISTS (SELECT 1 FROM lanes l WHERE l.agent_id = f.agent_id AND lower(substr(f.path, 1, length(l.folder) + 1)) = lower(l.folder || '/'))";
/** SQL: whether a chat is among those that changed the file of an `agent_files` row. */
const BY_CHAT = "EXISTS (SELECT 1 FROM json_each(by_chats) b, json_each(b.value, '$.chats') c WHERE c.value = ?)";
/** Requests of a workspace that are counted in memory before they are written. */
const CALLS_SAVED_EVERY = 100;
/** What a message over a socket counts for: Cloudflare bills twenty as one request. */
export const MESSAGE_SHARE = 1 / 20;
/**
 * The rest are written this long after its last one (do.vault.ts): the vault may be put to sleep from ten seconds after it,
 * which forgets what is only in memory.
 */
export const CALLS_SAVED_AFTER_MS = 2_000;
/** What was refused is written at most this often, after the first of an hour. */
const REFUSED_WRITE_MS = 60_000;

/** The folder a file is in; '' at the top of the vault. */
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
/** A folder as folders are compared: no slash at its end, any letter case, accents however they are stored. */
const folderKey = (path: string): string => foldPath(path.replace(/\/+$/, ''));
const foldersOf = (row: Pick<AgentRow, 'folders'>): StoredFolder[] => JSON.parse(row.folders) as StoredFolder[];
const hiddenOf = (row: Pick<AgentRow, 'hidden'>): string[] => (row.hidden === null ? [] : (JSON.parse(row.hidden) as string[]));
const reachOf = (row: Pick<AgentRow, 'folders' | 'hidden'>): AgentReach => ({ folders: foldersOf(row), hidden: hiddenOf(row) });

/** A workspace that is over: whose it was, and what it had been given when its hidden folders were kept exact (`FolderState.unmarkChosen`). */
export interface Over {
	personId: string;
	exact: AgentReach | null;
}
const overOf = (row: AgentRow): Over => ({ personId: row.person_id, exact: row.hidden_exact ? reachOf(row) : null });
/** Chosen hidden folders as a row keeps them: each once. */
const storedHidden = (hidden: readonly string[]): string | null => (hidden.length ? JSON.stringify([...new Map(hidden.map((folder) => [foldPath(folder), folder])).values()]) : null);
/** When a workspace ends that is given these days from now; null: never. */
const endOf = (days: number | null, now: number): number => (days === null ? NO_END : now + days * DAY_MS);
/** The chats what a machine writes is put down to: as it said, or the machine itself (`AgentChat.kind` `unnamed`). */
const chatsAt = (machine: Pick<MachineRow, 'device_id' | 'chats'>): string[] => (machine.chats === null ? [machine.device_id] : (JSON.parse(machine.chats) as string[]));
/**
 * A workspace's folders as its person sees them, and gives them back changed: those they gave it, then the `kept` ones, latest
 * first, as far as a list they can save still holds them.
 */
function shownFolders(row: Pick<AgentRow, 'folders'>): AgentFolder[] {
	const folders = foldersOf(row);
	return [...folders.filter((f) => !f.kept), ...folders.filter((f) => f.kept).reverse()].slice(0, LIMITS.agentFoldersMax).map(({ path, level }) => ({ path, level }));
}

/** Workspaces, their machines, what they changed, and what is written down about them. */
export class Agents {
	/** The chats that use each. */
	private readonly chats: AgentChats;
	/** Requests of each workspace, read from the rows once (`callsNow`). */
	private calls: Map<string, Calls> | null = null;
	/** What each workspace was refused and isn't in its log yet, and when that was last written. */
	private readonly refusals = new Map<string, { n: number; written: number }>();
	/** Workspaces whose delete was just refused by the brake (`logBrakes`). */
	private readonly braked = new Set<string>();
	/** `AGENTS_MAY_GET_CLOSED`, for tests of what stands behind it to turn on. Asked where a file's level is worked out (`Sharing`). */
	closedToo = AGENTS_MAY_GET_CLOSED;

	constructor(
		private readonly sql: Sql,
		private readonly now: () => number
	) {
		this.chats = new AgentChats(sql, now);
	}

	// ── For the person ──

	/**
	 * @description Makes a workspace for the caller. Its folders may name anything, seen or not: what it may do there is
	 *   never more than the caller may (`Sharing.level`).
	 * @param secretHash - SHA-256 of the key's secret, as the Worker made it
	 * @param device - the caller's, which is shown the key
	 * @throws forbidden for an agent (the RPC list refuses it first); no-private; bad-request for a hidden folder no agent may have
	 */
	create(reader: Reader, req: AgentCreateRequest, secretHash: string, device: string): Agent {
		if (reader.agent) throw new SyncError('forbidden');
		this.mayBe(req);
		const now = this.now();
		const id = randomId(9);
		const color = req.color?.toLowerCase() ?? AGENT_COLORS[this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM agents')[0].n % AGENT_COLORS.length];
		this.sql.tx(() => {
			this.sql.run(
				`INSERT INTO agents (agent_id, person_id, name, color, folders, include_private, secret_hash, key_made, created, expires, seen_at, made_on, hidden, hidden_exact)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				id,
				reader.person,
				req.name,
				color,
				JSON.stringify(strictestEach(req.folders)),
				req.includePrivate ? 1 : 0,
				secretHash,
				now,
				now,
				endOf(req.days, now),
				now,
				device,
				storedHidden(req.hidden),
				req.hiddenExact ? 1 : 0
			);
			this.log(id, 'made');
		});
		return this.view(this.row(id)!);
	}

	/**
	 * The caller's workspaces, newest first, ended ones for 30 days. An admin also gets other people's, to end one if they
	 * must, but not the folders it was given, what it changed, or which chats use it and how much: those can name things the
	 * admin may not see.
	 */
	list(reader: Reader): Agent[] {
		const since = this.now() - ENDED_KEPT_MS;
		return this.sql
			.all<AgentRow>('SELECT * FROM agents WHERE (person_id = ? OR ? = 1) AND COALESCE(ended, expires) > ? ORDER BY created DESC', reader.person, reader.admin ? 1 : 0, since)
			.map((row) => {
				const agent = this.view(row);
				if (row.person_id === reader.person) return agent;
				const { requestsToday: _requests, hidden: _hidden, hiddenExact: _exact, ...rest } = agent;
				return { ...rest, folders: [], working: [], unseen: 0, machines: agent.machines.map(({ chats: _, ...machine }) => machine) };
			});
	}

	/**
	 * Changes a workspace; what isn't named stays. Its person only.
	 * @returns the workspace; `rescoped`: what it may see changed (its machines are then told: `Files.rescope`); `exact`: what it was given
	 *   until now, when its hidden folders were kept exact (`FolderState.unmarkChosen`)
	 * @throws no-private, agent-ended; bad-request for a hidden folder no agent may have
	 */
	edit(reader: Reader, agentId: string, req: AgentEditRequest): { agent: Agent; rescoped: boolean; exact: AgentReach | null } {
		const row = this.own(reader, agentId);
		if (row.ended !== null) throw new SyncError('agent-ended');
		// One chosen before no agent might have it any more comes back with the whole list: it's dropped, rather than the list refused.
		const had = new Set(hiddenOf(row).map(foldPath));
		const chosen = req.hidden?.filter((folder) => !had.has(foldPath(folder)) || hiddenChoiceProblem(folder) === null);
		this.mayBe({ ...req, hidden: chosen });
		const folders = req.folders ? JSON.stringify(strictestEach([...req.folders, ...unshown(row, req.folders)])) : row.folders;
		const include = req.includePrivate === undefined ? row.include_private : req.includePrivate ? 1 : 0;
		const hidden = chosen === undefined ? row.hidden : storedHidden(chosen);
		this.sql.tx(() => {
			this.sql.run(
				'UPDATE agents SET name = ?, color = ?, folders = ?, include_private = ?, expires = ?, hidden = ?, hidden_exact = ? WHERE agent_id = ?',
				req.name ?? row.name,
				req.color?.toLowerCase() ?? row.color,
				folders,
				include,
				req.days === undefined ? row.expires : endOf(req.days, this.now()),
				hidden,
				req.hiddenExact === undefined ? row.hidden_exact : req.hiddenExact ? 1 : 0,
				agentId
			);
			// A claim on a folder it may no longer edit would keep other agents out of it.
			const claims = this.sql.all<{ folder_key: string }>('SELECT folder_key FROM claims WHERE agent_id = ?', agentId);
			for (const { folder_key } of claims) if (!agentMayWrite(folder_key, reachOf({ folders, hidden }))) this.sql.run('DELETE FROM claims WHERE folder_key = ?', folder_key);
			this.log(agentId, 'edited');
		});
		// Given more time after it ran out: nobody told its machines what left its folders meanwhile.
		const back = row.expires <= this.now();
		return {
			agent: this.view(this.row(agentId)!),
			rescoped: back || folders !== row.folders || include !== row.include_private || hidden !== row.hidden,
			exact: row.hidden_exact ? reachOf(row) : null
		};
	}

	/**
	 * @description A person renamed a folder: their workspaces' folders at or below it are at the new place from now on,
	 *   before any of its files is. A place they may read or change is only the new one: what the rename leaves behind (a file
	 *   of someone else's, one that was refused) is theirs no more, nor is what anyone puts there later, where nobody would see
	 *   that they still had it. A `hidden` one is at both for good (`StoredFolder.kept`): that opens nothing, and a plugin set to
	 *   the old name, or a device that was offline, may make the next secret there. A hidden folder chosen by its place follows them too.
	 * @param personId - who renamed it. Of another person's workspaces only the `hidden` folders follow: anything else would
	 *   point an agent at a folder its person never gave it.
	 * @param other - for those: whether it is a real rename, so that nobody shuts another person's agents out by naming folders,
	 *   and whether a person has files in a folder
	 * @returns the workspaces whose folders changed
	 */
	moveFolder(personId: string, from: string, to: string, other: { moves: () => boolean; holds: (owner: string, folder: string) => boolean }): string[] {
		const changed: string[] = [];
		// One that ran out too: given more time, it must not go by the names its folders had.
		for (const row of this.sql.all<AgentRow>('SELECT * FROM agents WHERE ended IS NULL')) {
			const folders = foldersOf(row);
			const next = row.person_id === personId ? renamedByOwner(folders, from, to) : other.moves() ? renamedByOther(folders, from, to, (folder) => other.holds(row.person_id, folder)) : folders;
			const text = JSON.stringify(strictestEach(next));
			const hidden = row.person_id === personId ? storedHidden(renamedPlaces(hiddenOf(row), from, to)) : row.hidden;
			if (text === row.folders && hidden === row.hidden) continue;
			this.sql.run('UPDATE agents SET folders = ?, hidden = ? WHERE agent_id = ?', text, hidden, row.agent_id);
			changed.push(row.agent_id);
		}
		return changed;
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
	end(reader: Reader, agentId: string): Over {
		const row = this.row(agentId);
		if (reader.agent || !row || (row.person_id !== reader.person && !reader.admin)) throw new SyncError('not-found');
		if (row.ended === null) this.finish(agentId);
		return overOf(row);
	}

	/** Ends every workspace of a person being removed. */
	endOf(personId: string): Over[] {
		const rows = this.sql.all<AgentRow>('SELECT * FROM agents WHERE person_id = ? AND ended IS NULL', personId);
		for (const { agent_id } of rows) this.finish(agent_id);
		return rows.map(overOf);
	}

	private finish(agentId: string): void {
		this.sql.tx(() => {
			this.sql.run('UPDATE agents SET ended = ? WHERE agent_id = ?', this.now(), agentId);
			this.dropMachines(agentId);
			this.closeLanes(agentId);
			this.log(agentId, 'ended');
		});
	}

	/** Its open lanes are given up (lanes.ts): their files stay, as ordinary ones. */
	private closeLanes(agentId: string): void {
		for (const table of ['lane_files', 'lane_texts']) this.sql.run(`DELETE FROM ${table} WHERE lane_id IN (SELECT lane_id FROM lanes WHERE agent_id = ?)`, agentId);
		this.sql.run("UPDATE lanes SET state = 'discarded', closed = ? WHERE agent_id = ? AND state = 'open'", this.now(), agentId);
	}

	/** Its machines go, with the claims they held and the uploads they had under way. */
	private dropMachines(agentId: string): void {
		this.sql.run('DELETE FROM agent_machines WHERE agent_id = ?', agentId);
		this.sql.run('DELETE FROM claims WHERE agent_id = ?', agentId);
		this.sql.run('DELETE FROM agent_chunks WHERE agent_id = ?', agentId);
	}

	/**
	 * What a workspace changed, newest first, `LIMITS.agentPage` at a time and the rest of its last moment: files changed
	 * together have one time, and the next page starts before it. Its person only.
	 * @param chat - only what this chat changed or may have; '': only what nobody can say the chat of
	 */
	changes(reader: Reader, agentId: string, before = Number.MAX_SAFE_INTEGER, chat?: string): AgentChanges {
		const row = this.own(reader, agentId);
		type ChangeRow = { file_id: string; action: AgentChange['action']; path: string; from_path: string | null; first_at: number; last_at: number; by_chats: string | null };
		const wanted = chat === undefined ? '1' : chat === '' ? 'by_chats IS NULL' : BY_CHAT;
		const from = `SELECT * FROM agent_files WHERE ${wanted} AND agent_id = ?`;
		const params = chat ? [chat, agentId] : [agentId];
		const rows = this.sql.all<ChangeRow>(`${from} AND last_at < ? ORDER BY last_at DESC LIMIT ?`, ...params, before, LIMITS.agentPage);
		const more = rows.length === LIMITS.agentPage;
		const last = rows[rows.length - 1]?.last_at;
		const whole = more ? [...rows.filter((r) => r.last_at > last), ...this.sql.all<ChangeRow>(`${from} AND last_at = ?`, ...params, last)] : rows;
		const changes = whole.map((r) => {
			const change: AgentChange = { fileId: r.file_id, path: r.path, action: r.action, first: r.first_at, last: r.last_at };
			if (r.from_path !== null) change.from = r.from_path;
			if (r.by_chats !== null) change.by = JSON.parse(r.by_chats) as AgentChangeBy[];
			return change;
		});
		return { seen: row.seen_at, changes, ...(more ? { next: last } : {}) };
	}

	/** The chats and the machines that use a workspace. Its person only. */
	use(reader: Reader, agentId: string): AgentUse {
		const row = this.own(reader, agentId);
		return { chats: this.chats.list(agentId, row.seen_at), machines: this.machinesOf(agentId, LIMITS.agentPage), unknown: this.chats.unknown(agentId) };
	}

	/** Its person has looked at its changes up to `at`. */
	seen(reader: Reader, agentId: string, at: number): void {
		this.own(reader, agentId);
		this.sql.run('UPDATE agents SET seen_at = MAX(seen_at, ?) WHERE agent_id = ?', Math.min(at, this.now()), agentId);
	}

	/** What was written down about a workspace, newest first. Its person only. */
	entries(reader: Reader, agentId: string): AgentLogEntry[] {
		this.own(reader, agentId);
		this.writeRefused(agentId);
		return this.sql
			.all<{ at: number; kind: AgentLogEntry['kind']; detail: string | null }>('SELECT at, kind, detail FROM agent_log WHERE agent_id = ? ORDER BY id DESC', agentId)
			.map((r) => (r.detail === null ? { at: r.at, kind: r.kind } : { at: r.at, kind: r.kind, detail: r.detail }));
	}

	/** Writes one line in a workspace's log. `detail` never holds the key, or a path the person may not see. */
	log(agentId: string, kind: AgentLogEntry['kind'], detail?: string): void {
		this.sql.run('INSERT INTO agent_log (agent_id, at, kind, detail) VALUES (?, ?, ?, ?)', agentId, this.now(), kind, detail ?? null);
		const joined = kind === 'joined' ? 1 : 0;
		this.sql.run(
			`DELETE FROM agent_log WHERE agent_id = ? AND (kind = 'joined') = ?
			 AND id NOT IN (SELECT id FROM agent_log WHERE agent_id = ? AND (kind = 'joined') = ? ORDER BY id DESC LIMIT ?)`,
			agentId,
			joined,
			agentId,
			joined,
			joined ? JOINED_MAX : LOG_MAX
		);
	}

	/** `log`, unless its newest entry of that kind and detail is no older than `since`. Returns whether it wrote one. */
	private logOnce(agentId: string, kind: AgentLogEntry['kind'], since: number, detail?: string): boolean {
		if (this.sql.all('SELECT 1 FROM agent_log WHERE agent_id = ? AND kind = ? AND detail IS ? AND at >= ? LIMIT 1', agentId, kind, detail ?? null, since).length) return false;
		this.log(agentId, kind, detail);
		return true;
	}

	/** Its change was refused as no more of what it replaces can be kept (`history-full`). Written once an hour; returns whether it was. */
	historyFull(agentId: string): boolean {
		return this.logOnce(agentId, 'limited', this.now() - HOUR_MS, 'history');
	}

	// ── How much it asks ──

	/**
	 * Counts a call or message of a workspace, all its machines together, in this day (UTC, as Cloudflare counts): for its
	 * person, who sees by it that an agent in a loop uses up what their server may do. Nothing is refused by it.
	 * @param share - of a request: a call is one, a message `MESSAGE_SHARE`
	 */
	countCall(agentId: string, share = 1): void {
		const calls = this.callsNow(agentId);
		calls.today += share;
		calls.unsaved += share;
		if (calls.unsaved >= CALLS_SAVED_EVERY) this.saveCallsOf(agentId, calls);
	}

	/** A workspace's requests, from its row when the vault just woke, begun again when the day did. */
	private callsNow(agentId: string): Calls {
		const day = Math.floor(this.now() / DAY_MS);
		this.calls ??= new Map(
			this.sql.all<AgentRow>('SELECT * FROM agents WHERE calls_day = ?', day).map((r) => [r.agent_id, { day, today: r.day_calls, unsaved: 0 }])
		);
		let calls = this.calls.get(agentId);
		if (calls?.day !== day) this.calls.set(agentId, (calls = { day, today: 0, unsaved: 0 }));
		return calls;
	}

	private saveCallsOf(agentId: string, calls: Calls): void {
		this.sql.run('UPDATE agents SET calls_day = ?, day_calls = ? WHERE agent_id = ?', calls.day, calls.today, agentId);
		calls.unsaved = 0;
	}

	/** Whether there are requests a sleep would forget (`saveCalls`). */
	callsUnsaved(): boolean {
		return [...(this.calls?.values() ?? [])].some((calls) => calls.unsaved > 0);
	}

	/** Writes how many requests each workspace made, where its row doesn't say. */
	saveCalls(): void {
		for (const [agentId, calls] of this.calls ?? []) if (calls.unsaved > 0) this.saveCallsOf(agentId, calls);
	}

	// ── Running out ──

	/** Up to when workspaces that ran out have been seen to (`ranOut`). */
	private lookedAt = 0;

	/** When the next workspace runs out by itself; null when none will: `NO_END` is nothing to set an alarm for. */
	nextExpiry(): number | null {
		return this.sql.all<{ t: number | null }>('SELECT MIN(expires) AS t FROM agents WHERE ended IS NULL AND expires > ? AND expires < ?', this.lookedAt, NO_END)[0]?.t ?? null;
	}

	/** Those that ran out since this was last asked: their machines' sockets are then closed. */
	ranOut(): Over[] {
		const next = this.nextExpiry();
		if (next === null || next > this.now()) return [];
		const since = this.lookedAt;
		this.lookedAt = this.now();
		return this.sql.all<AgentRow>('SELECT * FROM agents WHERE ended IS NULL AND expires > ? AND expires <= ?', since, this.lookedAt).map(overOf);
	}

	// ── What it is refused ──

	/**
	 * Notes that a workspace was refused something outside what it may do. Its log gets one entry an hour, saying how
	 * often: the first at once, more at most once a minute, all of them when its person reads the log.
	 */
	refused(agentId: string, times = 1): void {
		const had = this.refusals.get(agentId) ?? { n: 0, written: -Infinity };
		had.n += times;
		this.refusals.set(agentId, had);
		if (this.now() - had.written >= REFUSED_WRITE_MS) this.writeRefused(agentId);
	}

	private writeRefused(agentId: string): void {
		const had = this.refusals.get(agentId);
		if (!had?.n) return;
		const last = this.sql.all<{ id: number; detail: string | null }>(
			"SELECT id, detail FROM agent_log WHERE agent_id = ? AND kind = 'refused' AND at > ? ORDER BY id DESC LIMIT 1",
			agentId,
			this.now() - HOUR_MS
		)[0];
		if (last) this.sql.run('UPDATE agent_log SET detail = ? WHERE id = ?', String(Number(last.detail ?? 0) + had.n), last.id);
		else this.log(agentId, 'refused', String(had.n));
		this.refusals.set(agentId, { n: 0, written: this.now() });
	}

	/**
	 * @description Asked before a workspace deletes a file.
	 * @throws delete-brake once it deleted `LIMITS.agentDeletesHour` files in an hour, until the oldest of them is an hour
	 *   ago or its person allows more. A file it made itself, within the hour before or in one of its lanes (whose files go
	 *   as they're merged), is no loss: deleting that one neither counts nor is refused, so an agent cleans up after itself.
	 */
	mayDelete(agentId: string, fileId: string | null): void {
		const row = this.row(agentId);
		if (!row || this.deletesHeldUntil(row) === null) return;
		if (fileId && this.sql.all(`SELECT 1 FROM agent_files f WHERE agent_id = ? AND file_id = ? AND made = 1 AND (? - first_at < ? OR ${IN_ITS_LANE})`, agentId, fileId, this.now(), HOUR_MS).length) return;
		this.braked.add(agentId);
		throw new SyncError('delete-brake');
	}

	/**
	 * Writes down whose deletes the brake just refused, once an hour. Apart from `mayDelete`, whose refusal undoes the
	 * transaction it was asked in, a log line written there included. Returns the persons to tell.
	 */
	logBrakes(): string[] {
		const told: string[] = [];
		for (const agentId of this.braked) if (this.logOnce(agentId, 'deletes-held', this.now() - HOUR_MS)) told.push(this.row(agentId)!.person_id);
		this.braked.clear();
		return told;
	}

	/** Its person lets a workspace delete again: nothing it deletes in the next hour counts. */
	allowDeletes(reader: Reader, agentId: string): void {
		if (this.own(reader, agentId).ended !== null) throw new SyncError('agent-ended');
		this.sql.run('UPDATE agents SET deletes_free_until = ? WHERE agent_id = ?', this.now() + HOUR_MS, agentId);
	}

	/** Until when a workspace's deletes are refused: an hour after the oldest of its last `LIMITS.agentDeletesHour`; null when they aren't. */
	private deletesHeldUntil(row: AgentRow): number | null {
		const since = Math.max(this.now() - HOUR_MS, row.deletes_free_until ?? 0);
		const oldest = this.sql.all<{ last_at: number }>(
			`SELECT last_at FROM agent_files f WHERE agent_id = ? AND action = 'deleted' AND last_at > ?
			 AND NOT (made = 1 AND (last_at - first_at < ? OR ${IN_ITS_LANE})) ORDER BY last_at DESC LIMIT 1 OFFSET ?`,
			row.agent_id,
			since,
			HOUR_MS,
			LIMITS.agentDeletesHour - 1
		)[0];
		return oldest ? oldest.last_at + HOUR_MS : null;
	}

	// ── Content it brought itself ──

	/** A workspace uploaded a chunk: for a day it may put it in a file, though it can read it nowhere (`Files.missing`). */
	uploaded(agentId: string, hash: string): void {
		this.sql.run('INSERT OR REPLACE INTO agent_chunks (agent_id, hash, at) VALUES (?, ?, ?)', agentId, hash, this.now());
	}

	hasUploaded(agentId: string, hash: string): boolean {
		return this.sql.all('SELECT 1 FROM agent_chunks WHERE agent_id = ? AND hash = ?', agentId, hash).length > 0;
	}

	/**
	 * The daily clean-up: uploads a day old, in a file by now or never to be, and machines and chats not heard of for
	 * `LIMITS.agentForgetMs`. Any number may join, and most never come back.
	 * → A machine that does come back joins anew with its key, under a new id, and its program takes over what it had not sent
	 *   yet (`Ports.formerDevice`). Not under its old id: for the ten minutes a token lasts, "New key" would then let one of a
	 *   machine it had shut out in again.
	 */
	forgetOld(): void {
		const now = this.now();
		this.sql.run('DELETE FROM agent_chunks WHERE at < ?', now - DAY_MS);
		this.sql.run('DELETE FROM claims WHERE device_id IN (SELECT device_id FROM agent_machines WHERE last_seen < ?)', now - LIMITS.agentForgetMs);
		this.sql.run('DELETE FROM agent_machines WHERE last_seen < ?', now - LIMITS.agentForgetMs);
		this.chats.forget(now - LIMITS.agentForgetMs);
	}

	// ── For its machines ──

	/**
	 * @description A machine showing the workspace's key: one that joined before (`info.machine`) carries on as itself; any
	 *   other joins as a new one, which is written in the log. Any number may.
	 * @param secretHash - SHA-256 of the secret it sent. Compared by the database: how long that takes tells nothing about
	 *   the secret, since whoever is guessing can't choose the hash of what they send.
	 * @returns `rescoped`: what it may see changed, as its program was changed for one that can keep hidden folders
	 * @throws unauthorized for an unknown workspace or a wrong key (one answer for both); agent-ended, only with the right key
	 */
	signIn(agentId: string, secretHash: string, info: MachineInfo): { person: string; device: string; agent: AgentSelf; rescoped: boolean } {
		const row = this.sql.all<AgentRow>('SELECT * FROM agents WHERE agent_id = ? AND secret_hash = ?', agentId, secretHash)[0];
		if (!row) throw new SyncError('unauthorized');
		if (!this.works(row)) throw new SyncError('agent-ended');
		this.countCall(agentId);
		// Named after the key too: whoever remembers this machine for an old key (http/key-cache.ts) never gets the new one's.
		const id = info.tools ? `tools-${agentId}-${secretHash.slice(0, 12)}` : info.machine;
		const known = id ? this.machine(id) : null;
		const machine = known?.agent_id === agentId ? known : null;
		const device = machine?.device_id ?? (info.tools ? id! : randomId(9));
		const chats = info.tools ? null : this.chatsSaid(agentId, device, info);
		if (machine) this.again(machine, info, chats);
		else this.join(agentId, info, device, chats);
		const hidden = keepsHidden(info);
		return { person: row.person_id, device, agent: this.self(row, hidden), rescoped: !!machine && row.hidden !== null && !!machine.hidden !== hidden };
	}

	/**
	 * Writes down the chats a machine says are at work in its folder.
	 * @returns what its row keeps: their ids, with the machine's own when someone there gave none, or nobody did
	 */
	private chatsSaid(agentId: string, device: string, info: MachineInfo): string {
		const chats = (info.chats ?? []).map((chat) => ({ ...chat, kind: 'chat' as const }));
		const all = chats.length && !info.unnamed ? chats : [...chats, { id: device, kind: 'unnamed' as const }];
		this.chats.heard({ agent_id: agentId, device_id: device, name: info.name }, all);
		return JSON.stringify(chatList(all.map((chat) => chat.id)));
	}

	private again(machine: MachineRow, info: MachineInfo, chats: string | null): void {
		const now = this.now();
		if (now - machine.last_seen < SEEN_WRITE_MS && (info.build ?? null) === machine.build && info.name === machine.name && chats === machine.chats && keepsHidden(info) === !!machine.hidden) return;
		this.sql.run(
			'UPDATE agent_machines SET last_seen = ?, name = ?, build = ?, country = ?, chats = ?, hidden = ? WHERE device_id = ?',
			now,
			info.name,
			info.build ?? null,
			info.country ?? null,
			chats,
			keepsHidden(info) ? 1 : 0,
			machine.device_id
		);
	}

	private join(agentId: string, info: MachineInfo, id: string, chats: string | null): void {
		const now = this.now();
		this.sql.tx(() => {
			this.sql.run(
				'INSERT INTO agent_machines (device_id, agent_id, name, created, last_seen, build, country, chats, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
				id,
				agentId,
				info.name,
				now,
				now,
				info.build ?? null,
				info.country ?? null,
				chats,
				keepsHidden(info) ? 1 : 0
			);
			this.log(agentId, 'joined', info.country ? `${info.name} (${info.country})` : info.name);
		});
	}

	/**
	 * Notes the chat a request is from, where nobody did when its machine signed in: the one it names, or its machine as
	 * nobody's in particular.
	 */
	heardFrom(principal: RequestPrincipal): void {
		const machine = this.machine(principal.device);
		if (!machine) return;
		if (principal.chat) this.chats.heard(machine, [principal.chat]);
		else if (machine.chats === null) this.chats.heard(machine, [{ id: machine.device_id, kind: 'unnamed' }]);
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
	reader(principal: RequestPrincipal): Reader | null {
		const machine = this.machine(principal.device);
		const row = machine && this.row(machine.agent_id);
		if (!row || row.person_id !== principal.person) return null;
		if (!this.works(row)) throw new SyncError('agent-ended');
		const { agent, ...reader } = this.readerOf(row);
		return { ...reader, agent: { ...agent, ...(machine.hidden ? {} : { hidden: [] }), chats: principal.chat ? [principal.chat.id] : chatsAt(machine) } };
	}

	/** What a machine is told about its workspace. */
	selfOf(deviceId: string): AgentSelf {
		const machine = this.machine(deviceId);
		if (!machine) throw new SyncError('unauthorized');
		return this.self(this.row(machine.agent_id)!, !!machine.hidden);
	}

	/** How a workspace is shown to people: the name and colour its person gave it. */
	shownAs(agentId: string): { name: string; color: string } {
		const row = this.row(agentId);
		return { name: row?.name ?? '', color: row?.color ?? AGENT_COLORS[0] };
	}

	/** Chats of a workspace, for showing whose something is. */
	chatLabels(agentId: string, ids: readonly string[]): AgentChatLabel[] {
		return this.chats.labels(agentId, ids);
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

	/**
	 * Every workspace that isn't ended, each as the reader its machines are, one that ran out too: for keeping something from
	 * them, which has to hold when its person gives it more time.
	 */
	notEnded(): AgentReader[] {
		return this.sql.all<AgentRow>('SELECT * FROM agents WHERE ended IS NULL').map((row) => this.readerOf(row));
	}

	/** Every workspace that works now, each as the reader its machines are: for telling them that what they may see changed. */
	working(): AgentReader[] {
		return this.sql
			.all<AgentRow>('SELECT a.* FROM agents a JOIN people p ON p.person_id = a.person_id WHERE a.ended IS NULL AND a.expires > ? AND p.removed = 0', this.now())
			.map((row) => this.readerOf(row));
	}

	/** An agent of a workspace, as a reader. */
	private readerOf(row: AgentRow): AgentReader {
		return { person: row.person_id, admin: false, agent: { agentId: row.agent_id, ...reachOf(row), includePrivate: this.seesPrivate(row) } };
	}

	/** Whether a workspace sees its person's Private notes: chosen for it, and allowed at all. */
	private seesPrivate(row: AgentRow): boolean {
		return this.closedToo && !!row.include_private;
	}

	/** @throws no-private or bad-request when it asks for what no workspace may have */
	private mayBe({ includePrivate, hidden = [] }: Pick<AgentEditRequest, 'includePrivate' | 'hidden'>): void {
		if (includePrivate && !this.closedToo) throw new SyncError('no-private');
		if (hidden.some((folder) => hiddenChoiceProblem(folder) !== null)) throw new SyncError('bad-request');
	}

	/** What everybody's workspaces that work now were given, of those whose hidden folders are to be kept exact (`AgentHidden.hiddenExact`), and whose each is. */
	exactHidden(): { person: string; agent: AgentReach }[] {
		return this.sql.all<AgentRow>('SELECT * FROM agents WHERE hidden_exact = 1 AND hidden IS NOT NULL').filter((row) => this.works(row)).map((row) => ({ person: row.person_id, agent: reachOf(row) }));
	}

	// ── What it changed ──

	/**
	 * @description Notes that a workspace changed a file, for its person's list of what it produced and for `touched`. A
	 *   file it made stays `new` however often it's changed after; the time is written at most every
	 *   `LIMITS.agentChangeEveryMs`, so an agent typing in one note costs a row every half minute.
	 * @param agent - the workspace, and the chats the change is from (`AgentChangeBy.chats`)
	 * @param from - 'moved': the path it was at
	 */
	changed({ agentId, chats = [] }: NonNullable<Reader['agent']>, fileId: string, action: AgentChange['action'], path: string, from: string | null = null): void {
		const now = this.now();
		type Had = { action: AgentChange['action']; path: string; by_chats: string | null };
		const had = this.sql.all<Had>('SELECT action, path, by_chats FROM agent_files WHERE agent_id = ? AND file_id = ?', agentId, fileId)[0];
		const next = had?.action === 'new' && action !== 'deleted' ? 'new' : action;
		const byThen = JSON.parse(had?.by_chats ?? '[]') as AgentChangeBy[];
		const by = putDown(byThen, chats, action, now);
		if (had && had.action === next && had.path === path && !by) return;
		this.sql.run(
			`INSERT INTO agent_files (agent_id, file_id, action, path, from_path, first_at, last_at, made, by_chats) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (agent_id, file_id) DO UPDATE SET action = excluded.action, path = excluded.path, from_path = excluded.from_path, last_at = excluded.last_at,
			 by_chats = excluded.by_chats`,
			agentId,
			fileId,
			next,
			path,
			next === 'moved' ? from : null,
			now,
			now,
			next === 'new' ? 1 : 0,
			JSON.stringify(by ?? byThen)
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

	/** Whether a workspace made a file itself. */
	made(agentId: string, fileId: string): boolean {
		return this.sql.all('SELECT 1 FROM agent_files WHERE agent_id = ? AND file_id = ? AND made = 1', agentId, fileId).length > 0;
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

	/**
	 * What a machine may know of its own workspace. The folders kept from it aren't in it, nor a hidden one chosen by a place that it
	 * doesn't reach (any more: its person moved the folder it's in): their names are among what it may not see, and what it asks
	 * for there is refused as anything else outside its folders is.
	 * @param hidden - its program can keep hidden folders; one that can't isn't told of any
	 */
	private self(row: AgentRow, hidden: boolean): AgentSelf {
		const personName = this.sql.all<{ name: string }>('SELECT name FROM people WHERE person_id = ?', row.person_id)[0]?.name ?? '';
		return {
			agentId: row.agent_id,
			name: row.name,
			color: row.color,
			personName,
			folders: shownFolders(row).filter((f) => f.level !== 'hidden'),
			includePrivate: this.seesPrivate(row),
			...(hidden ? { hidden: hiddenOf(row).filter((entry) => !entry.includes('/') || agentReaches(entry, reachOf(row)) !== 'hidden'), hiddenExact: !!row.hidden_exact } : {}),
			expires: row.expires
		};
	}

	/** The machines that joined a workspace, the latest there first. */
	private machinesOf(agentId: string, most: number): AgentMachine[] {
		return this.sql.all<MachineRow>('SELECT * FROM agent_machines WHERE agent_id = ? ORDER BY last_seen DESC, rowid DESC LIMIT ?', agentId, most).map((m) => {
			const machine: AgentMachine = { deviceId: m.device_id, name: m.name, created: m.created, lastSeen: m.last_seen };
			if (m.build) machine.build = m.build;
			if (m.country) machine.country = m.country;
			if (m.chats !== null) machine.chats = chatsAt(m);
			return machine;
		});
	}

	private view(row: AgentRow): Agent {
		return {
			agentId: row.agent_id,
			personId: row.person_id,
			name: row.name,
			color: row.color,
			folders: shownFolders(row),
			includePrivate: this.seesPrivate(row),
			hidden: hiddenOf(row),
			hiddenExact: !!row.hidden_exact,
			created: row.created,
			keyMade: row.key_made,
			expires: row.expires,
			ended: row.ended,
			machines: this.machinesOf(row.agent_id, LIMITS.agentMachinesListed),
			working: this.workingIn(row.agent_id),
			unseen: this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM agent_files WHERE agent_id = ? AND last_at > ?', row.agent_id, row.seen_at)[0].n,
			deletesHeldUntil: this.works(row) ? this.deletesHeldUntil(row) : null,
			requestsToday: Math.ceil(this.callsNow(row.agent_id).today),
			...(row.made_on ? { madeOn: row.made_on } : {})
		};
	}

	/** When the next folder one of a person's workspaces is working in stops counting as that; null when there is none. */
	workStops(personId: string): number | null {
		const stops = this.sql
			.all<{ agent_id: string }>('SELECT agent_id FROM agents WHERE person_id = ?', personId)
			.flatMap(({ agent_id }) => this.workingIn(agent_id).map((work) => work.at + LIMITS.agentWorkingMs));
		return stops.length ? Math.min(...stops) : null;
	}

	/** The folders it changed something in just now, the latest first. */
	private workingIn(agentId: string): AgentWork[] {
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

/** An agent as a reader: `agent` is always there. */
export type AgentReader = Reader & { agent: NonNullable<Reader['agent']> };

/** Of a workspace's folders, those at or below a renamed one, and where they are then. */
function moving(folders: readonly StoredFolder[], from: string, to: string): { at: StoredFolder[]; there: (f: StoredFolder) => StoredFolder } {
	const key = folderKey(from);
	const depth = key.split('/').length;
	return {
		at: folders.filter((f) => folderKey(f.path) === key || folderKey(f.path).startsWith(key + '/')),
		there: (f) => ({ ...f, path: [to.replace(/\/+$/, ''), ...f.path.split('/').slice(depth)].join('/') })
	};
}

/** Whether what signs in can keep hidden folders. */
const keepsHidden = (info: MachineInfo): boolean => !!info.tools || !!info.hidden;

/**
 * Hidden folders chosen by their place, once their person renamed a folder at or above them. One whose new name isn't hidden, or is
 * one no agent may have, is chosen no more, and so is one at the top of the vault: by its name alone it would be every folder of
 * that name. Those chosen by name are where a folder has that name.
 */
function renamedPlaces(hidden: readonly string[], from: string, to: string): string[] {
	const { at, there } = moving(hidden.filter((path) => path.includes('/')).map((path) => ({ path, level: 'read' })), from, to);
	const moved = new Map(at.map((f) => [f.path, there(f).path]));
	return hidden.flatMap((path) => {
		const place = moved.get(path) ?? path;
		return place.includes('/') === path.includes('/') && hiddenChoiceProblem(place) === null ? [place] : [];
	});
}

/** `Agents.moveFolder` by the workspace's own person: each folder is at its new place, and a hidden one at its old one too. */
function renamedByOwner(folders: readonly StoredFolder[], from: string, to: string): StoredFolder[] {
	const { at, there } = moving(folders, from, to);
	// Only the letter case changed: the same place, spelled anew.
	const left = folderKey(from) === folderKey(to) ? [] : at.filter((f) => f.level === 'hidden');
	return [...at.map(there), ...folders.filter((f) => !at.includes(f)), ...left.map((f): StoredFolder => ({ ...f, kept: 'mine' }))];
}

/**
 * `Agents.moveFolder` by someone else: what is hidden is so at the new place too. Of the places such a rename gave before,
 * those that hold nothing of the workspace's person's any more go, and there are never more of them than a list may have.
 */
function renamedByOther(folders: readonly StoredFolder[], from: string, to: string, holds: (folder: string) => boolean): StoredFolder[] {
	const { at, there } = moving(folders, from, to);
	const hidden = at.filter((f) => f.level === 'hidden');
	if (!hidden.length) return [...folders];
	const now = folders.filter((f) => f.kept !== 'theirs' || holds(f.path));
	const room = Math.max(0, LIMITS.agentFoldersMax - now.filter((f) => f.kept === 'theirs').length);
	return [...now, ...hidden.slice(0, room).map((f): StoredFolder => ({ ...there(f), kept: 'theirs' }))];
}

/**
 * The folders kept hidden from a workspace that its person wasn't shown when they gave it these (`shownFolders`): they can't
 * have meant to open them, unless they name one themselves.
 */
function unshown(row: AgentRow, given: readonly AgentFolder[]): StoredFolder[] {
	const known = new Set([...shownFolders(row), ...given].map((f) => folderKey(f.path)));
	return foldersOf(row).filter((f) => f.kept && !known.has(folderKey(f.path)));
}

/**
 * Folders listed once each. Of two for one place (in another letter case, or a folder moved onto another) the stricter level
 * stands, but one its person gave always stands over one only `kept`: they see the name in the list, and gave it as it is.
 */
function strictestEach(folders: readonly StoredFolder[]): StoredFolder[] {
	const byKey = new Map<string, StoredFolder>();
	for (const f of folders) {
		const had = byKey.get(folderKey(f.path));
		if (!had) byKey.set(folderKey(f.path), f);
		else if (!had.kept === !f.kept) byKey.set(folderKey(f.path), { ...had, level: stricter(had.level, f.level) });
		else if (had.kept) byKey.set(folderKey(f.path), f);
	}
	return [...byKey.values()];
}

/** The first of a workspace's folders it may edit, for where a lane's files go when it names none; null when it has none. */
export function firstEditFolder(reach: AgentReach): string | null {
	return reach.folders.find((f) => f.level === 'edit' && agentReaches(f.path, reach) === 'edit')?.path ?? null;
}
