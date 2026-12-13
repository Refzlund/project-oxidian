import type { CommentLine } from '@oxidian/comments/lines'
import { appendLines, readLines, removeLines, type Edit } from '@oxidian/comments/section'
import type { AnchorChange } from '../comments/host'

/*
	──────────────────────────────
	   A thread's lines through its anchor's undo
	──────────────────────────────
	In a drawing or a sheet a thread's anchor (a pin, a cell's comment) is an edit of the drawing or the sheet,
	taken back by their own undo, while the thread's lines are in the note's comments section, which that undo
	never reaches (they are written outside every undo: `comments/hosts/note-comments.ts`, the views' `writeComments`). So the
	lines of a thread created or deleted HERE follow its anchor through undo and redo:

	- An undo or redo that takes the anchor away (undoing a new comment, redoing Delete thread) takes the
	  thread's lines away too, unless someone other than its starter wrote in it (a reply, a resolve): then it
	  stays, detached, keeping their words.
	- One that brings the anchor back (undoing Delete thread, redoing a new comment) puts back the lines it
	  took away, where they are missing.

	Both are written as their own writes, outside undo, after the undo step.

	→ KEY: so undoing a new comment leaves nothing behind, and undoing Delete thread brings back the pin AND its
	  messages (never an invisible pin whose thread has no lines).
	→ NOTE: only threads created or deleted through this host, in this session, follow, and only until their
	  anchor is taken away by anything else (`release`): a pin deleted alone, or gone with the shape it was on,
	  leaves its thread detached, and undoing or redoing that never touches the lines. A thread placed again
	  (its lines were there before) never follows.
*/

/** The lines of `thread` in `text`, the thread's own line first as in the file. */
const linesOf = (text: string, thread: string): CommentLine[] => readLines(text).filter((line) => (line.type === 'thread' ? line.id : line.thread) === thread)

/** Whether anyone but the thread's starter wrote any of `lines` (without its thread line, the starter is unknown: yes). */
function othersWrote(lines: readonly CommentLine[]): boolean {
	const starter = lines.find((line) => line.type === 'thread')?.by
	return starter === undefined || lines.some((line) => line.by !== starter)
}

/** One host's threads whose lines follow their anchor through its undo and redo (see above). */
export class ThreadUndo {
	/** The threads that follow, each with the lines last taken away from the file (empty while they're in it). */
	#tied = new Map<string, CommentLine[]>()

	/**
	 * @description A write changing a thread's anchor went through. A new thread (no lines before it) and a deleted
	 *   one follow their anchor from now on; a thread placed again doesn't.
	 * @param before - the file's text just before the write
	 */
	wrote(anchor: AnchorChange, before: string): void {
		const lines = linesOf(before, anchor.thread)
		if (anchor.kind === 'remove') this.#tied.set(anchor.thread, lines)
		else if (!lines.length) this.#tied.set(anchor.thread, [])
	}

	/** Whether any of `threads` follows its anchor here (a write may be owed when it moves). */
	follows(threads: readonly string[]): boolean {
		return threads.some((thread) => this.#tied.has(thread))
	}

	/** Whether any thread follows its anchor here at all (else nothing need be told). */
	get any(): boolean {
		return this.#tied.size > 0
	}

	/** Anything but an undo or redo (or this host's own write) took these threads' anchors away: they no longer follow. */
	release(threads: Iterable<string>): void {
		for (const thread of threads) this.#tied.delete(thread)
	}

	/**
	 * @description The section edits taking away the lines of the following threads among `threads`, whose
	 *   anchors an undo or redo took away; a thread someone else wrote in is left. Remembers what it takes, for
	 *   `putBack`.
	 * @param text - the file's text the edits are for
	 */
	takeAway(text: string, threads: readonly string[]): Edit[] {
		const ids: string[] = []
		for (const thread of threads) {
			if (!this.#tied.has(thread)) continue
			const lines = linesOf(text, thread)
			if (!lines.length || othersWrote(lines)) continue
			this.#tied.set(thread, lines)
			ids.push(...lines.map((line) => line.id))
		}
		return ids.length ? removeLines(text, ids) : []
	}

	/**
	 * @description The section edits putting back the lines `takeAway` (or a deletion) took from the following
	 *   threads among `threads`, whose anchors an undo or redo brought back: those missing from `text`.
	 */
	putBack(text: string, threads: readonly string[]): Edit[] {
		const present = new Set(readLines(text).map((line) => line.id))
		const missing = threads.flatMap((thread) => (this.#tied.get(thread) ?? []).filter((line) => !present.has(line.id)))
		return missing.length ? [appendLines(text, missing)] : []
	}
}
