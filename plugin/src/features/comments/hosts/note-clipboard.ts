import type { CommentLine } from '@oxidian/comments/lines'
import { appendLines, findSections, newSectionEdit, readLines, type Edit } from '@oxidian/comments/section'
import { holdsCut } from '../../../shared/held-work'

/*
	──────────────────────────────
	   Comments through the clipboard
	──────────────────────────────
	What happens to comment anchors when commented text is copied, cut, dragged and pasted in notes
	(Docs/Comments (design).md → Copying, cutting and deleting). Pure state and text functions; the editor
	wiring is in `formatting/format-section.ts`, next to the formatting marks' own clipboard handling.

	→ KEY: CodeMirror passes copy, cut and drag through one output filter, so the editor's own `copy`, `cut` and
	  `dragstart` events set `clipboardKind` first.
	→ Cut: the clipboard keeps the tags and remembers the threads' lines; the FIRST paste keeps the tags and, in
	  another note, adds those lines to its section (same ids). The note cut from keeps its lines: its thread is
	  detached until the cut is undone. Copy: the clipboard holds the text without tags. Any other paste (a
	  copy's, a cut's second, text from elsewhere) arrives without tags, so a thread is never anchored twice.
	→ A drag inside one note is CodeMirror's move (`move.drop`) and carries its tags along untouched.
*/

/** How text last left a note's editor. */
export type ClipboardKind = 'copy' | 'cut' | 'drag'

/** What the last cut carried: the clipboard's text and the lines of the threads anchored in it. */
interface CutThreads {
	/** The cut text, with `\n` line breaks. */
	text: string
	/** Every line of each thread with a tag in the text, from the note cut from. */
	lines: CommentLine[]
}

let kind: ClipboardKind | null = null
let lastCut: CutThreads | null = null
holdsCut('comments on words that were cut', () => lastCut)

/** How text is leaving an editor just now, until `clipboardText` has been asked for it; null: it isn't. */
export const leavingAs = (): ClipboardKind | null => kind

/** The editor's `copy`, `cut` or `dragstart` event, just before CodeMirror's own handler reads the selection. */
export function clipboardStarting(next: ClipboardKind): void {
	kind = next
}

const hasAnchorTag = /<\/?oc-[a-z0-9]{8}>/
const namingTag = /<\/?oc-([a-z0-9]{8})>/g

/** `text` with every comment anchor's tags taken out (formatting marks and escaped tags stay). */
export const withoutAnchors = (text: string): string => text.replace(/(\\?)<\/?oc-[a-z0-9]{8}>/g, (tag, escaped: string) => (escaped ? tag : ''))

/**
 * The thread ids `text` holds a tag of, in order. A closing tag alone counts: a cut from inside commented text
 * to past it holds only the closer, which the paste opens again (`keepMarksWhole`).
 */
export const threadsIn = (text: string): string[] => [...new Set([...text.matchAll(namingTag)].map((m) => m[1]))]

/** The lines of each of `threads` in a note's text. */
function linesOf(noteText: string, threads: readonly string[]): CommentLine[] {
	const wanted = new Set(threads)
	return readLines(noteText).filter((line) => wanted.has(line.type === 'thread' ? line.id : (line as { thread?: string }).thread ?? ''))
}

/**
 * @description The text a copy, cut or drag puts on the clipboard: a copy's without anchors; a cut's and a drag's
 *   as they are (a drag inside the note moves its tags). A cut also remembers its threads' lines for the paste.
 * @param text - the text CodeMirror is about to put on the clipboard
 * @param noteText - the whole note it comes from
 */
export function clipboardText(text: string, noteText: string): string {
	const how = kind
	kind = null
	if (how === 'copy') return withoutAnchors(text)
	if (how === 'cut') {
		const threads = threadsIn(text)
		lastCut = threads.length ? { text: text.replace(/\r\n/g, '\n'), lines: linesOf(noteText, threads) } : null
	}
	return text
}

/** What a paste inserts: its text, the section edit that comes with it, and why its comments were left out. */
export interface PastePlan {
	text: string
	/** The section edit, in the note's positions before the paste, or null. */
	section: Edit | null
	/** Why a cut's threads weren't brought along (the note refuses comment lines), or null. */
	refused: string | null
}

/**
 * @description What a paste (or a drop from elsewhere) inserts, and the section edit that comes with it: the
 *   first paste of a cut keeps its tags and adds the lines of threads the note doesn't have yet; any other
 *   paste loses its anchors. Pasted text without anchors is left alone. When the note refuses comment lines
 *   (`refusal`: read-only, an unclosed code block at its end, the build gate), a cut's first paste that would
 *   bring lines arrives without its tags and without lines, and the cut stays pending for a paste elsewhere.
 * @param pasted - the inserted text
 * @param noteText - the note pasted into, before the paste
 * @param refusal - why the note can't take comment lines now, or null; asked only when lines would be written
 */
export function pastePlan(pasted: string, noteText: string, refusal: () => string | null = () => null): PastePlan {
	if (!hasAnchorTag.test(pasted)) return { text: pasted, section: null, refused: null }
	const missing = missingCutLines(pasted, noteText)
	if (!missing) return { text: withoutAnchors(pasted), section: null, refused: null }
	const refused = missing.length ? refusal() : null
	if (refused) return { text: withoutAnchors(pasted), section: null, refused }
	lastCut = null
	return { text: pasted, section: missing.length ? appendLines(noteText, missing) : null, refused: null }
}

/** The pending cut's lines `noteText` lacks when `pasted` is that cut's text; null when it isn't. */
function missingCutLines(pasted: string, noteText: string): CommentLine[] | null {
	const cut = lastCut
	const normal = pasted.replace(/\r\n/g, '\n')
	if (!cut || (normal !== cut.text && normal !== `${cut.text}\n`)) return null
	const have = new Set(readLines(noteText).map((line) => line.id))
	return cut.lines.filter((line) => !have.has(line.id))
}

/**
 * @description The empty comments section to write (outside undo) BEFORE a paste is applied, when the paste is
 *   a cut's first and will bring thread lines into a note that has no section yet; null otherwise. The paste's
 *   own undo step then holds only the tags and the lines inside that section, so undoing it after a reply
 *   leaves the reply in a section that still reads.
 * @param pasted - the text about to be pasted
 * @param noteText - the note it goes into, now
 */
export function sectionBeforePaste(pasted: string, noteText: string): Edit | null {
	if (!hasAnchorTag.test(pasted) || findSections(noteText).length) return null
	return missingCutLines(pasted, noteText)?.length ? newSectionEdit(noteText, []) : null
}

/** For tests: forgets the last cut and the pending kind. */
export function resetClipboard(): void {
	kind = null
	lastCut = null
}
