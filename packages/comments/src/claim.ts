import { serializeLine, type CommentLine } from './lines';
import { findSections, type Edit } from './section';

/*
	Claiming comments written before joining a sync server (Docs/Comments (design).md → Who wrote it, and trust).
	Without sync a line's author is `local` and its name is whatever the device called the person. When the
	person joins a server, they may claim the `local` lines carrying their name, which puts their person id on
	them. Never done automatically: anyone could have typed that name, so the person chooses, after seeing the
	files.
*/

/** The author id lines written without sync carry. */
export const LOCAL_BY = 'local';

/** Whether `line` was written without sync under `name` (names compared as written, spaces around trimmed). */
const claimable = (line: CommentLine | null, name: string): line is CommentLine => line?.by === LOCAL_BY && line.name.trim() === name.trim();

/**
 * @description Every line (thread, message, resolve, reopen) in a note's comments sections written without sync
 *   under `name`.
 * @param text - the note's text
 * @param name - the person's display name
 */
export function localLinesBy(text: string, name: string): CommentLine[] {
	if (!name.trim()) return [];
	return findSections(text).flatMap((section) => section.lines.map((found) => found.line).filter((line) => claimable(line, name)));
}

/**
 * @description The edits that claim `name`'s `local` lines for `personId`: each such line is rewritten whole, in
 *   place (its line ending kept), with only `by` changed. Duplicate lines of one id (left by offline edits) are
 *   each rewritten, never merged; every other line is untouched.
 * @param text - the note's text
 * @param name - the person's display name, as the lines carry it
 * @param personId - their sync person id
 */
export function claimEdits(text: string, name: string, personId: string): Edit[] {
	if (!name.trim()) return [];
	const edits: Edit[] = [];
	for (const section of findSections(text)) {
		for (const { from, to, end, line } of section.lines) {
			if (!claimable(line, name)) continue;
			// (The whole line with its ending, as `replaceLine` writes: under Yjs, whole lines stay whole lines.)
			edits.push({ from, to: end, insert: serializeLine({ ...line, by: personId }) + text.slice(to, end) });
		}
	}
	return edits;
}
