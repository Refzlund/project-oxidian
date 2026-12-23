import { chatName, LIMITS, type AgentChange, type AgentChangeBy, type AgentChat, type AgentChatLabel, type AgentChatSaid, type Principal } from '@oxidian/protocol';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   The chats behind a workspace
	──────────────────────────────
	Any number of chats use one workspace. Which of them changed a file is kept as far as it can be known: what a machine said
	of the chats in its folder when it signed in (`AgentSessionRequest.chats`), or what a request with the key alone says of
	itself (`RequestChat`).

	→ KEY: a label, and never a right. Whoever holds the key can say any chat, so nothing here may be asked where it's decided
	  what a caller may see or change.
	→ KEY: which chats changed a file is in the file's own row (`agent_files.by_chats`), which is written with each change
	  anyway: telling chats apart costs no row more. Only a chat itself is one, written when it's new and every ten minutes.
*/

/** The chat one request says it is from (http/agents.ts `withChat`). */
export interface RequestChat extends AgentChatSaid {
	kind: AgentChat['kind'];
}

/** A caller, with the chat its request named. Set by the Worker, for a call to the vault: never in a token or on a socket. */
export type RequestPrincipal = Principal & { chat?: RequestChat };

/** The machine a chat was heard from. */
interface HeardFrom {
	agent_id: string;
	device_id: string;
	name: string;
}

interface ChatRow {
	chat_id: string;
	kind: AgentChat['kind'];
	name: string | null;
	device_id: string;
	machine: string;
	first_at: number;
	last_at: number;
}

/** When a chat was last heard of is written at most this often. */
const HEARD_WRITE_MS = 10 * 60_000;
/** Chats, or groups of them, kept for one file: the latest. */
const BY_MAX = 20;
/** Chats kept of one access from one day to the next, the latest: a client that connects anew for each call makes one each time. */
const KEPT_MAX = 2000;

/** A list of chats as it's kept and compared: each once, in one order. */
export const chatList = (ids: readonly string[]): string[] => [...new Set(ids)].sort();

/**
 * @description Puts a change to a file down to the chats it's from.
 * @param had - who changed the file before, the latest first
 * @param chats - as `chatList` gives them; several: one of them, and it isn't known which
 * @returns the new list; null when it would say nothing new: the same chats did the same less than
 *   `LIMITS.agentChangeEveryMs` ago
 */
export function putDown(had: readonly AgentChangeBy[], chats: readonly string[], action: AgentChange['action'], now: number): AgentChangeBy[] | null {
	const theirs = had.find((by) => by.chats.join() === chats.join());
	const next = theirs?.action === 'new' && action !== 'deleted' ? 'new' : action;
	if (theirs?.action === next && now - theirs.last < LIMITS.agentChangeEveryMs) return null;
	return [{ chats: [...chats], action: next, last: now }, ...had.filter((by) => by !== theirs)].slice(0, BY_MAX);
}

/** The chats that used each workspace (`agent_chats`). */
export class AgentChats {
	constructor(
		private readonly sql: Sql,
		private readonly now: () => number
	) {}

	/**
	 * Notes that chats were heard of, on a machine. One heard of less than ten minutes ago on the same machine, under the same
	 * name, is left as it is.
	 */
	heard(from: HeardFrom, chats: readonly RequestChat[]): void {
		const now = this.now();
		for (const chat of chats) {
			const had = this.sql.all<ChatRow>('SELECT * FROM agent_chats WHERE agent_id = ? AND chat_id = ?', from.agent_id, chat.id)[0];
			const name = chat.name ?? had?.name ?? null;
			// Its host's name is a stranger's text too, and stands beside the chat's.
			const machine = chatName(from.name) ?? '';
			if (had && had.name === name && had.device_id === from.device_id && had.machine === machine && now - had.last_at < HEARD_WRITE_MS) continue;
			this.sql.run(
				`INSERT INTO agent_chats (agent_id, chat_id, kind, name, device_id, machine, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT (agent_id, chat_id) DO UPDATE SET kind = excluded.kind, name = excluded.name, device_id = excluded.device_id, machine = excluded.machine, last_at = excluded.last_at`,
				from.agent_id,
				chat.id,
				chat.kind,
				name,
				from.device_id,
				machine,
				now,
				now
			);
		}
	}

	/**
	 * A workspace's chats, the latest first, with how many files each changed or may have. A machine whose program named none is
	 * among them once it changed something: until then it's one of the machines, and no more is known.
	 * @param seenAt - when its person last looked at what it changed
	 */
	list(agentId: string, seenAt: number): AgentChat[] {
		const counts = new Map(
			this.sql
				.all<{ chat: string; files: number; unseen: number }>(
					`SELECT c.value AS chat, COUNT(DISTINCT f.file_id) AS files,
					 COUNT(DISTINCT CASE WHEN json_extract(b.value, '$.last') > ? THEN f.file_id END) AS unseen
					 FROM agent_files f, json_each(f.by_chats) b, json_each(b.value, '$.chats') c WHERE f.agent_id = ? GROUP BY c.value`,
					seenAt,
					agentId
				)
				.map((row) => [row.chat, row])
		);
		// (Some more than are listed, as machines among them may be left out.)
		const rows = this.sql.all<ChatRow>('SELECT * FROM agent_chats WHERE agent_id = ? ORDER BY last_at DESC, chat_id LIMIT ?', agentId, 2 * LIMITS.agentPage);
		return rows.filter((row) => row.chat_id !== row.device_id || counts.has(row.chat_id)).slice(0, LIMITS.agentPage).map((row) => {
			const { files = 0, unseen = 0 } = counts.get(row.chat_id) ?? {};
			return {
				id: row.chat_id,
				kind: row.kind,
				...(row.name === null ? {} : { name: row.name }),
				deviceId: row.device_id,
				machine: row.machine,
				first: row.first_at,
				last: row.last_at,
				files,
				unseen
			};
		});
	}

	/** Chats of a workspace, named as far as they are still known. */
	labels(agentId: string, ids: readonly string[]): AgentChatLabel[] {
		return ids.map((id) => {
			const row = this.sql.all<ChatRow>('SELECT * FROM agent_chats WHERE agent_id = ? AND chat_id = ?', agentId, id)[0];
			return row ? { id, kind: row.kind, ...(row.name === null ? {} : { name: row.name }), machine: row.machine } : { id };
		});
	}

	/** Files of a workspace nobody can say the chat of: changed before that was kept. */
	unknown(agentId: string): number {
		return this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM agent_files WHERE agent_id = ? AND by_chats IS NULL', agentId)[0].n;
	}

	/** The daily clean-up: chats not heard of since `before`, and of each access all but the latest. What they changed stays, under their ids. */
	forget(before: number): void {
		this.sql.run('DELETE FROM agent_chats WHERE last_at < ?', before);
		this.sql.run('DELETE FROM agent_chats WHERE rowid IN (SELECT id FROM (SELECT rowid AS id, ROW_NUMBER() OVER (PARTITION BY agent_id ORDER BY last_at DESC) AS n FROM agent_chats) WHERE n > ?)', KEPT_MAX);
	}
}
