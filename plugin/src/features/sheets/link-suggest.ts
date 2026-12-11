/*
	──────────────────────────────
	   Note links while typing
	──────────────────────────────
	Typing `[[` in a cell (or the formula bar) lists the vault's notes, as in a Markdown note: what's typed
	after `[[` narrows the list, and the one picked is written in Obsidian's own link text, closed with `]]`.
	The pure parts live here; the list of files comes from the host (`SheetHost.linkTargets`).

	→ NOTE: only the link's target is suggested. After `#` (a heading), `^` (a block) or `|` (the shown
	  text) nothing is offered, so typing those is left alone rather than half-helped.
*/

import { isFormulaText } from './formula-editing'

/** A file a link can point at. */
export interface LinkTarget {
	/** What goes between `[[` and `]]`: Obsidian's shortest unambiguous link text from this note. */
	linktext: string
	/** The file's path in the vault, shown under the name when it says more. */
	path: string
	/** The file's name without its extension: what's matched first. */
	basename: string
}

/** The `[[…` being typed at the caret: where its text starts (just after `[[`) and what's typed so far. */
export interface LinkQuery {
	start: number
	query: string
}

/**
 * The link being typed at the caret, or null when the caret isn't inside an unclosed `[[` on its line.
 * Null too once a `#`, `^` or `|` is typed (a heading, a block or the shown text: not suggested), and in
 * a formula, where `[[` means nothing.
 *
 * → KEY: only an UNCLOSED link counts (no `]]` after the caret on its line). A finished link the caret
 *   was merely clicked into must not open the list, or Enter (finish the cell) would pick a note instead.
 *
 * @example linkQueryAt('See [[Bud', 9) // { start: 6, query: 'Bud' }
 */
export function linkQueryAt(text: string, caret: number): LinkQuery | null {
	if (isFormulaText(text)) return null
	const before = text.slice(0, caret)
	const open = before.lastIndexOf('[[')
	if (open === -1) return null
	const query = before.slice(open + 2)
	if (/\]\]|[\n#^|]/.test(query) || query.includes('[[')) return null
	const restOfLine = text.slice(caret).split('\n', 1)[0]
	const nextOpen = restOfLine.indexOf('[[')
	if (restOfLine.slice(0, nextOpen === -1 ? undefined : nextOpen).includes(']]')) return null
	return { start: open + 2, query }
}

/**
 * The targets matching what's typed, best first, at most `limit`: names starting with it, then names
 * containing it, then paths containing it; shorter names first within each. Case doesn't matter. With
 * nothing typed yet, the first `limit` by name.
 */
export function rankLinkTargets(query: string, targets: readonly LinkTarget[], limit = 8): LinkTarget[] {
	const q = query.trim().toLowerCase()
	const scored: { target: LinkTarget; score: number }[] = []
	for (const target of targets) {
		const name = target.basename.toLowerCase()
		const score = !q || name.startsWith(q) ? 0 : name.includes(q) ? 1 : target.path.toLowerCase().includes(q) ? 2 : -1
		if (score >= 0) scored.push({ target, score })
	}
	scored.sort((a, b) => a.score - b.score || a.target.basename.length - b.target.basename.length || a.target.basename.localeCompare(b.target.basename))
	return scored.slice(0, limit).map((s) => s.target)
}

/**
 * Writes a picked link over what was typed after `[[`, closed with `]]`; the caret goes after it. Text
 * after the caret stays: the link being typed is unclosed (`linkQueryAt`), so what follows is the cell's.
 *
 * @example completeLink('See [[Bud', 9, 'Budget 2026') // { text: 'See [[Budget 2026]]', caret: 19 }
 */
export function completeLink(text: string, caret: number, linktext: string): { text: string; caret: number } {
	const at = linkQueryAt(text, caret)
	if (!at) return { text, caret }
	const next = `${text.slice(0, at.start)}${linktext}]]${text.slice(caret)}`
	return { text: next, caret: at.start + linktext.length + 2 }
}

/** The bits of Obsidian's `App` the file list reads. */
interface LinkApp {
	vault: { getFiles(): { path: string; basename: string; extension: string }[] }
	metadataCache: { fileToLinktext(file: never, sourcePath: string, omitMdExtension?: boolean): string }
}

/**
 * Every file in the vault as a link target from the note at `sourcePath`, in Obsidian's own link text
 * (the shortest that's unambiguous, no `.md`), as its `[[` suggestions in notes offer them.
 *
 * → NOTE: `linktext` is worked out only when read, so ranking a big vault on each keystroke asks
 *   Obsidian for the few shown, not every file.
 */
export function vaultLinkTargets(app: LinkApp, sourcePath: string): LinkTarget[] {
	return app.vault.getFiles().map((file) => ({
		get linktext() {
			return app.metadataCache.fileToLinktext(file as never, sourcePath, true)
		},
		path: file.path,
		basename: file.basename
	}))
}
