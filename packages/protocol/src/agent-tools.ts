/*
	──────────────────────────────
	        Agent tools
	──────────────────────────────
	What an agent that can't install anything may do, one small call each: the same tools over MCP (`POST mcp`,
	streamable HTTP) and as plain requests (`POST agent-tools/<tool>` with the arguments as JSON). Both take the workspace
	key as `authorization: Bearer oxw1.…` (or a session token), and both answer with the types below.

	→ Which chat a request is from (`AgentChatSaid`, a label and never a right) is said by the request itself, as all of them
	  share one machine: in the header `CHAT_HEADER`, for a client that can send one; otherwise, over the MCP versions that open
	  with `initialize`, by the session id the server gives out there (`mcp-<random>`, with what the client calls itself), which
	  the client sends back each time. Since 2026-07-28 MCP has no sessions: without the header only the program's name is known.
	→ KEY: every tool goes through the same access check as syncing (`Sharing.level` with the workspace's folders): a path
	  the workspace may not see is `not-found`, never `forbidden`, so nothing tells it the file is there.
	→ NOTE: only text. A picture or a PDF is listed but not read here; the program syncs those.
*/
import * as v from 'valibot';
import { LIMITS } from './limits';
import { VaultPathSchema } from './schemas';
import type { FileId, Level } from './types';

const folder = v.optional(v.union([v.literal(''), VaultPathSchema]), '');
const cursor = v.optional(v.pipe(v.string(), v.maxLength(4096)));
const text = v.pipe(v.string(), v.maxLength(LIMITS.agentWriteChars));

/** The header a client names its chat in, over MCP and with plain requests: the chat's own id, as `chatId` keeps it. */
export const CHAT_HEADER = 'oxidian-chat';

/** Each tool's arguments, by name. */
export const AGENT_TOOLS = {
	/** Names, folders and frontmatter, without fetching contents. */
	list: v.object({
		folder,
		/** Everything below the folder, not only what is directly in it. */
		deep: v.optional(v.boolean(), false),
		/** Each note's frontmatter too. */
		properties: v.optional(v.boolean(), false),
		after: cursor
	}),
	read: v.object({
		path: VaultPathSchema,
		/** First line wanted (1 is the first), and how many; an answer is cut at `LIMITS.agentReadChars`. */
		line: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 1),
		lines: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)))
	}),
	/** Notes and text files holding the words, any capitals, a page at a time. */
	search: v.object({ query: v.pipe(v.string(), v.trim(), v.minLength(2), v.maxLength(200)), folder, after: cursor }),
	/** Makes a file, or replaces its whole text (as a live edit in a note: open editors follow, history keeps the old). */
	write: v.object({
		path: VaultPathSchema,
		text,
		/** The `version` the caller read: refused with `changed` when it's another by now. null: only if it doesn't exist. */
		expect: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(64))))
	}),
	/** Replaces one exact piece of text; `all` every one. Refused with `conflict` when it's absent, or there twice. */
	edit: v.object({ path: VaultPathSchema, find: v.pipe(text, v.minLength(1)), replace: text, all: v.optional(v.boolean(), false) }),
	move: v.object({ from: VaultPathSchema, to: VaultPathSchema }),
	/**
	 * Kept 30 days under Recently deleted, as any delete; counted by the delete brake. `expect`: the `version` the caller read: refused with
	 * `changed` when it's another by now. Without it, a note that someone else has written in just now, or since the caller's machine last asked for the
	 * log, is refused so, once, unless the caller read all of it since. Not asked about: a file kept whole, and what was written with the same key (one
	 * device, whoever works with it).
	 */
	delete: v.object({ path: VaultPathSchema, expect: v.optional(v.pipe(v.string(), v.maxLength(64))) })
} as const;

export type AgentTool = keyof typeof AGENT_TOOLS;
export type AgentToolArgs<T extends AgentTool> = v.InferOutput<(typeof AGENT_TOOLS)[T]>;
/** As a caller writes them: what has a default may be left out. */
export type AgentToolInput<T extends AgentTool> = v.InferInput<(typeof AGENT_TOOLS)[T]>;

export interface AgentListEntry {
	path: string;
	kind: 'folder' | 'note' | 'file';
	/** What the workspace may do there (a folder: with a new file in it). */
	level: Exclude<Level, 'hidden'>;
	/** Files only: bytes (0 for a note: the server doesn't know it), and when its content last changed (ms). */
	size?: number;
	mtime?: number;
	/** A folder: the files anywhere below it that the workspace may see. */
	files?: number;
	/** A note's frontmatter, when asked for and readable. */
	properties?: Record<string, unknown>;
}

/** What each tool answers. */
export interface AgentToolAnswers {
	list: { entries: AgentListEntry[]; next?: string };
	/** `version`: SHA-256 of the whole text, for `write.expect`. `lines`: in the whole file. `more`: it was cut. */
	read: { path: string; fileId: FileId; version: string; text: string; line: number; lines: number; more: boolean };
	/** `next`: more files were left unread (a search reads a limited amount at a time): ask again with `after`. */
	search: { matches: { path: string; line: number; text: string }[]; next?: string };
	write: { path: string; fileId: FileId; version: string; made: boolean };
	edit: { path: string; fileId: FileId; version: string; replaced: number };
	move: { path: string; fileId: FileId };
	delete: { path: string; fileId: FileId };
}
