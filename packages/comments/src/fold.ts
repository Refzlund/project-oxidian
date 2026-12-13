import type { CommentLine, MessageLine, ReopenLine, ResolveLine, ThreadLine } from './lines';

/*
	Folds a file's comment lines (from every comments section, in any order) into threads. See
	Docs/Comments (design).md → The lines.

	→ Deleting a message removes its line, so a deleted message simply isn't among the lines; there is no
	  tombstone. Editing rewrites the line under the same id, so two offline edits leave two lines with one
	  id, and the later edit wins.
*/

/** One conversation, as the UI shows it. */
export interface Thread {
	/** The thread id hosts anchor to. */
	id: string;
	/** Who started it. */
	by: string;
	/** Their name when they started it. */
	name: string;
	/** When it was started. */
	at: string;
	/** Whether the last `resolve`/`reopen` line (by `at`, then id) is a resolve. */
	resolved: boolean;
	/** Who resolved it, while it is resolved. */
	resolvedBy?: string;
	/** Its messages, oldest first (by `at`, then id), one per message id. */
	messages: MessageLine[];
}

/** Orders lines by `at`, then id, so every device sorts the same lines the same way. */
const byTimeThenId = (a: { at: string; id: string }, b: { at: string; id: string }) =>
	a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** The time a message line was written: its edit time, or when it was sent. */
const writtenAt = (line: MessageLine) => line.edited ?? line.at;

/**
 * Picks between two lines for the same message: the later write wins. Two writes at the same instant are
 * ordered by their JSON, so every device picks the same one.
 */
function laterVersion(a: MessageLine, b: MessageLine): MessageLine {
	const at = writtenAt(a);
	const bt = writtenAt(b);
	if (at !== bt) return at > bt ? a : b;
	return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
}

/** What one thread's lines gather into before it's folded. */
interface Gathered {
	thread?: ThreadLine;
	messages: Map<string, MessageLine>;
	states: (ResolveLine | ReopenLine)[];
}

/**
 * Folds comment lines into threads, ordered by when they were started (then id).
 *
 * - A thread line repeated (the same thread copied in twice) counts once: the earliest.
 * - Messages whose thread line is missing (the thread was deleted while someone replied) bring the thread
 *   back, started by its earliest message's author at that message's time, so no reply is lost silently.
 * - A thread with only resolve/reopen lines and neither a thread line nor messages is dropped: there is
 *   nothing to show.
 */
export function foldThreads(lines: readonly CommentLine[]): Thread[] {
	const gathered = new Map<string, Gathered>();
	const entry = (id: string) => {
		let found = gathered.get(id);
		if (!found) gathered.set(id, (found = { messages: new Map(), states: [] }));
		return found;
	};

	for (const line of lines) {
		if (line.type === 'thread') {
			const found = entry(line.id);
			if (!found.thread || byTimeThenId(line, found.thread) < 0) found.thread = line;
		} else if (line.type === 'message') {
			const messages = entry(line.thread).messages;
			const earlier = messages.get(line.id);
			messages.set(line.id, earlier ? laterVersion(earlier, line) : line);
		} else entry(line.thread).states.push(line);
	}

	const threads: Thread[] = [];
	for (const [id, { thread, messages, states }] of gathered) {
		const ordered = [...messages.values()].sort(byTimeThenId);
		const starter = thread ?? ordered[0];
		if (!starter) continue;

		const last = states.sort(byTimeThenId).at(-1);
		const resolved = last?.type === 'resolve';
		threads.push({
			id,
			by: starter.by,
			name: starter.name,
			at: starter.at,
			resolved,
			...(resolved ? { resolvedBy: last.by } : {}),
			messages: ordered
		});
	}
	return threads.sort(byTimeThenId);
}
