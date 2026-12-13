import { newId, type CommentLine } from './lines';
import type { MakeId } from './ops';

/**
 * Copies threads under new ids, for copy and paste or duplicate in drawings and sheets: every line of each
 * thread (thread line, messages, resolves and reopens) is copied with a new id and pointed at the new thread.
 * Authors and times are kept, since it is the same conversation. A message repeated by offline edits keeps
 * one new id across its copies, so the copy folds the same way as the original.
 * @param threadIds - the threads to copy; lines of other threads are ignored
 * @returns `ids`, old thread id → new thread id, for the host to re-point the copied anchors; and the new
 *   lines to add
 */
export function duplicateThreads(lines: readonly CommentLine[], threadIds: Iterable<string>, makeId: MakeId = newId): { ids: Map<string, string>; lines: CommentLine[] } {
	const wanted = new Set(threadIds);
	const ids = new Map<string, string>();
	const lineIds = new Map<string, string>();
	const renamed = (map: Map<string, string>, id: string) => {
		let found = map.get(id);
		if (!found) map.set(id, (found = makeId()));
		return found;
	};

	const copies: CommentLine[] = [];
	for (const line of lines) {
		const threadId = line.type === 'thread' ? line.id : line.thread;
		if (!wanted.has(threadId)) continue;
		const thread = renamed(ids, threadId);
		if (line.type === 'thread') copies.push({ ...line, id: thread });
		else copies.push({ ...line, id: renamed(lineIds, line.id), thread });
	}
	return { ids, lines: copies };
}
