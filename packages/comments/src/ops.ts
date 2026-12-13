import { newId, type CommentLine, type MessageLine, type ReopenLine, type ResolveLine, type ThreadLine } from './lines';

/*
	What each comment action writes. Pure: every function returns the lines to add, or the ids of the lines
	to remove, and `section.ts` turns those into edits of the note's text. Nothing here rewrites a section.

	→ Only editing and deleting your OWN message touch an existing line; everything else adds one. That is
	  what lets people comment at once without ever changing the same line.
*/

/** Who is writing: the sync person id (`local` without sync) and their current display name. */
export interface Author {
	by: string;
	name: string;
}

/** Makes ids for new lines; `newId` unless a test passes its own. */
export type MakeId = () => string;

/** A time for a line: an ISO 8601 string is kept as is, a Date is written in UTC. */
const iso = (now: Date | string) => (typeof now === 'string' ? now : now.toISOString());

/**
 * Starts a thread with its first message: the two lines written together when the first message is sent.
 * @param text - the first message's Markdown text
 * @returns the new thread's id (for the host's anchor) and the lines to add, thread line first
 */
export function startThread(author: Author, text: string, now: Date | string, makeId: MakeId = newId): { threadId: string; lines: [ThreadLine, MessageLine] } {
	const at = iso(now);
	const thread: ThreadLine = { id: makeId(), type: 'thread', by: author.by, name: author.name, at };
	const message: MessageLine = { id: makeId(), type: 'message', thread: thread.id, by: author.by, name: author.name, at, text };
	return { threadId: thread.id, lines: [thread, message] };
}

/** A reply in a thread: the one line to add. */
export function reply(author: Author, threadId: string, text: string, now: Date | string, makeId: MakeId = newId): MessageLine {
	return { id: makeId(), type: 'message', thread: threadId, by: author.by, name: author.name, at: iso(now), text };
}

/** Resolves a thread: the one line to add. */
export function resolve(author: Author, threadId: string, now: Date | string, makeId: MakeId = newId): ResolveLine {
	return { id: makeId(), type: 'resolve', thread: threadId, by: author.by, name: author.name, at: iso(now) };
}

/** Reopens a resolved thread: the one line to add. */
export function reopen(author: Author, threadId: string, now: Date | string, makeId: MakeId = newId): ReopenLine {
	return { id: makeId(), type: 'reopen', thread: threadId, by: author.by, name: author.name, at: iso(now) };
}

/**
 * Fails loudly when someone tries to change a message that isn't theirs: the UI only offers Edit and Delete
 * on your own messages, so reaching this is a bug, not a user mistake.
 * @throws Error when `line` was written by someone other than `author`
 */
function assertOwn(line: MessageLine, author: Author, action: string): void {
	if (line.by !== author.by) throw new Error(`comments: cannot ${action} message ${line.id}, written by ${line.by}, as ${author.by}`);
}

/**
 * Edits your own message: the line that replaces it (same id, same `at`, so it keeps its place). `edited`
 * records when, which is how folding picks the later of two offline edits. Unknown fields are kept.
 * @throws Error when the message isn't the author's
 */
export function editOwn(line: MessageLine, author: Author, text: string, now: Date | string): MessageLine {
	assertOwn(line, author, 'edit');
	return { ...line, text, edited: iso(now) };
}

/**
 * Deletes your own message: the id of the line to remove (every line with that id, if offline edits left two).
 * @throws Error when the message isn't the author's
 */
export function deleteOwn(line: MessageLine, author: Author): string[] {
	assertOwn(line, author, 'delete');
	return [line.id];
}

/**
 * Deletes a whole thread: the ids of every line that belongs to it (the thread line, its messages, and its
 * resolves and reopens). A reply written elsewhere at the same moment isn't among them, so it brings the
 * thread back when it arrives.
 */
export function deleteThread(lines: readonly CommentLine[], threadId: string): string[] {
	const ids = new Set<string>();
	for (const line of lines) {
		const belongs = line.type === 'thread' ? line.id === threadId : line.thread === threadId;
		if (belongs) ids.add(line.id);
	}
	return [...ids];
}
