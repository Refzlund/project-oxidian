/*
	The JSON lines a comment conversation is stored as, one per line inside a note's hidden
	`<!-- oxidian-comments … -->` section. See Docs/Comments (design).md → The lines.

	→ GOTCHA: `<` and `>` are written as `\u003c` / `\u003e`, so a line can never contain `-->` (which would
	  end the HTML comment around it) or `<!--` / a section marker. Always write lines with `serializeLine`.
	→ Fields this version doesn't know are kept on the parsed object and written back, so a newer device's
	  additions survive an older device rewriting the line.
*/

/** The kinds of line a comments section holds. */
export const lineTypes = ['thread', 'message', 'resolve', 'reopen'] as const;

/** One of `lineTypes`. */
export type LineType = (typeof lineTypes)[number];

/** Fields every comment line carries. Unknown fields are kept alongside them. */
export interface LineBase {
	/** 8 characters from `[a-z0-9]`, unique to this line (or to this message, across its edits). */
	id: string;
	/** The author's sync person id, or `local` without sync. */
	by: string;
	/** The author's name when they wrote the line; shown when they have left the sync server. */
	name: string;
	/** When the line was written: UTC ISO 8601. */
	at: string;
	[field: string]: unknown;
}

/** Starts a thread; its id is the thread id hosts anchor to. */
export interface ThreadLine extends LineBase {
	type: 'thread';
}

/** One message in a thread. Editing rewrites this line with the same id. */
export interface MessageLine extends LineBase {
	type: 'message';
	/** The thread's id. */
	thread: string;
	/** Markdown text, mentions included. */
	text: string;
	/** When the text was last edited (UTC ISO 8601); absent if never. `at` stays the time it was sent. */
	edited?: string;
}

/** Marks a thread resolved, until a later `reopen`. */
export interface ResolveLine extends LineBase {
	type: 'resolve';
	thread: string;
}

/** Reopens a resolved thread. */
export interface ReopenLine extends LineBase {
	type: 'reopen';
	thread: string;
}

/** Any comment line. */
export type CommentLine = ThreadLine | MessageLine | ResolveLine | ReopenLine;

const typeSet: ReadonlySet<string> = new Set(lineTypes);
const isString = (value: unknown): value is string => typeof value === 'string';

/**
 * Reads one line of a comments section.
 * @param raw - the line's text, with or without its line ending
 * @returns the line, or null for anything that isn't a well-formed comment line (junk, a broken edit, a
 *   blank line), which readers skip and leave in place
 */
export function parseLine(raw: string): CommentLine | null {
	const trimmed = raw.trim();
	if (!trimmed.startsWith('{')) return null;

	let value: unknown;
	try {
		value = JSON.parse(trimmed);
	} catch (error) {
		// A half-typed or damaged line is an expected input: it is skipped, not fatal.
		if (error instanceof SyntaxError) return null;
		throw error;
	}

	if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
	const line = value as Record<string, unknown>;
	if (!isString(line.type) || !typeSet.has(line.type)) return null;
	if (!isString(line.id) || !isString(line.by) || !isString(line.name) || !isString(line.at)) return null;
	if (line.type !== 'thread' && !isString(line.thread)) return null;
	if (line.type === 'message' && !isString(line.text)) return null;
	if (line.edited !== undefined && !isString(line.edited)) return null;
	return line as CommentLine;
}

/**
 * Writes a line as one line of JSON, without a line ending, with `<` and `>` escaped so `-->` and `<!--`
 * can't appear in it.
 * @example serializeLine({ id: 'k3a9x2m1', type: 'thread', by: 'p', name: 'A', at: '…' })
 */
export function serializeLine(line: CommentLine): string {
	// Outside strings JSON never contains `<` or `>`, so escaping every one only touches string contents.
	return JSON.stringify(line).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

const idAlphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * A new random id: 8 characters from `[a-z0-9]`, like drawing element ids.
 * @param random - fills a byte array with random bytes; `crypto.getRandomValues` unless a test passes its own
 */
export function newId(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
	let id = '';
	// 252 = 7 × 36: bytes at or above it are dropped so every character is equally likely.
	while (id.length < 8) {
		for (const byte of random(new Uint8Array(16))) {
			if (byte < 252 && id.length < 8) id += idAlphabet[byte % 36];
		}
	}
	return id;
}
