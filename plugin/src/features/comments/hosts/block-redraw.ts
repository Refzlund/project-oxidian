/*
	──────────────────────────────
	   A block drawn anew after its comment
	──────────────────────────────
	A drawing's or spreadsheet's block in a note writes its new comment's pin or cell into the note at once,
	with the thread's first lines (one undo step: `writeNoteComments`'s `anchor`). Live Preview then draws the
	block anew, which removes the one being edited in place, its card with it. The block says beforehand what
	its text will be; the block drawn with that text takes the note (`takeRedraw`) and goes on where the other
	left off: editing in place, the thread's card open to reply.

	→ GOTCHA: the old block is destroyed DURING the write (Live Preview redraws as the editor's change lands), so
	  the note is left before writing, never after.
	→ NOTE: an unclaimed note expires, so a block drawn much later with the same text (the note reopened)
	  doesn't start editing by itself. Expired notes are dropped when the next is left: one never taken (its
	  block never drawn anew, as when a hover preview closes) doesn't stay for the session.
*/

/** How long a block's note waits for the block drawn anew. */
const WAIT_MS = 10_000

/** What the block drawn anew resumes: the thread whose card opens (null: a deleted thread, editing only). */
export interface Redraw {
	thread: string | null
}

/** Per note path and block text: what the block drawn with it resumes, and until when. */
const waiting = new Map<string, Redraw & { until: number }>()

/** The key of a block: its note and its text between the fences (as the code block processor passes it). */
const keyOf = (path: string, source: string) => `${path}\n${source.trim()}`

/**
 * @description Leaves a note for the block about to be drawn anew in the note at `path` with the text `source`.
 * @param now - the clock, in ms
 */
export function expectRedraw(path: string, source: string, redraw: Redraw, now = Date.now()): void {
	for (const [key, left] of waiting) if (left.until < now) waiting.delete(key)
	waiting.set(keyOf(path, source), { ...redraw, until: now + WAIT_MS })
}

/** Takes back a note whose write failed (no block will be drawn anew with that text). */
export function forgetRedraw(path: string, source: string): void {
	waiting.delete(keyOf(path, source))
}

/** How many notes are left now, expired ones included until the next is left (tests). */
export function redrawsLeft(): number {
	return waiting.size
}

/**
 * @description The note left for a block just drawn with `source` in the note at `path`, taken (once), or null.
 * @param now - the clock, in ms
 */
export function takeRedraw(path: string, source: string, now = Date.now()): Redraw | null {
	const key = keyOf(path, source)
	const found = waiting.get(key)
	if (!found) return null
	waiting.delete(key)
	return found.until >= now ? { thread: found.thread } : null
}
