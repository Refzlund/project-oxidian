/*
	──────────────────────────────
	   The drawing's command palette
	──────────────────────────────
	Which commands the palette lists, in what order (`DrawingCommands.svelte`): with nothing typed, what applies to
	the selection, then what was used lately, then the rest A–Z; with something typed, the best fuzzy matches.

	→ A fuzzy match is every typed letter in the title, in order (spaces typed are ignored). It scores higher for
	  letters in a run, letters starting a word and the title's own first letter, and a little lower for each gap
	  between matched letters, so "al" ranks "Align left" over "Duplicate all".
	→ A run is worth as much as a word start and a gap costs, so a run beats jumping to a word start:
	  "line" in "Align line ends" ends on the "e" of "line", not on the "e" starting "ends".
	→ The score is the BEST placement of the letters, not the first found: "line" in "Align line ends" matches
	  the word "line", not the "li" of "Align" and the "ne" of "line".
*/

/** One command the palette can run. */
export interface DrawingCommand {
	/** Stable id, handed back to `run` and kept in the recently-used list. */
	id: string
	/** What the palette shows and the query is matched against. */
	title: string
	/** An Obsidian icon id (`lucide-group`), shown before the title. */
	icon?: string
	/** The command's shortcut as shown at the row's right (`Ctrl+]`). */
	shortcut?: string
	/** Applies to what's selected now: listed first with nothing typed, and ahead of an equal match. */
	relevant?: boolean
	/** Can't run now: listed, dimmed, and passed over by the arrow keys. */
	disabled?: boolean
}

/** Points for a matched letter. */
const letterScore = 1
/** Extra points for a letter right after the previous matched one (a run of the query in the title). */
const runBonus = 4
/** Extra points for a letter starting a word in the title. */
const wordStartBonus = 4
/** Extra points (on top of a word start's) for the title's first letter: what a command is called by, mostly. */
const titleStartBonus = 2
/** Points off for a matched letter that doesn't follow the previous one (a gap in the title). */
const gapPenalty = 1

/** Whether position `i` of `title` starts a word: its first letter, after a separator, or a capital after a small letter. */
function startsWord(title: string, i: number): boolean {
	if (i === 0) return true
	const before = title[i - 1]
	if (/[\s\-_/.:([]/.test(before)) return true
	return /[a-z]/.test(before) && /[A-Z]/.test(title[i])
}

/**
 * @description How well `query` fuzzily matches `title`: null when some typed letter isn't in the title in
 * order; otherwise a score, higher for a better match (see the top). Case and the query's spaces don't count;
 * an empty query matches everything with 0.
 * @example fuzzyScore('Align left', 'al') > fuzzyScore('Duplicate all', 'al')
 */
export function fuzzyScore(title: string, query: string): number | null {
	const wanted = query.replace(/\s+/g, '').toLowerCase()
	if (!wanted) return 0
	const lower = title.toLowerCase()
	const n = lower.length
	const bonus = Array.from({ length: n }, (_, i) => letterScore + (startsWord(title, i) ? wordStartBonus : 0) + (i === 0 ? titleStartBonus : 0))

	// best[j]: the best score with the query's letters so far placed, the last at title position j (-Infinity: can't).
	let best: number[] = Array.from({ length: n }, (_, j) => (lower[j] === wanted[0] ? bonus[j] : -Infinity))
	for (let q = 1; q < wanted.length; q++) {
		const next: number[] = new Array(n).fill(-Infinity)
		// The best placement of the previous letter anywhere before j - 1 (a gap), carried along as j moves.
		let beforeGap = -Infinity
		for (let j = 1; j < n; j++) {
			if (j >= 2) beforeGap = Math.max(beforeGap, best[j - 2])
			if (lower[j] !== wanted[q]) continue
			const fromRun = best[j - 1] + runBonus
			const from = Math.max(fromRun, beforeGap - gapPenalty)
			if (from > -Infinity) next[j] = from + bonus[j]
		}
		best = next
	}
	const top = Math.max(-Infinity, ...best)
	return top > -Infinity ? top : null
}

/**
 * @description The commands in the order the palette lists them.
 * With a blank query: those `relevant` to the selection first, then those in `recent` (most recent first),
 * then the rest; each group A–Z by title, except that a relevant command used lately comes before the other
 * relevant ones, most recent first.
 * With a query: only those `fuzzyScore` matches, best first; equal scores put a relevant command first, then a
 * more recently used one, then A–Z.
 * @param commands - every command there is
 * @param query - what's typed
 * @param recent - ids of the commands used lately, most recent first (ids of commands not listed are ignored)
 */
export function rankCommands(commands: readonly DrawingCommand[], query: string, recent: readonly string[]): DrawingCommand[] {
	const recency = (c: DrawingCommand) => {
		const at = recent.indexOf(c.id)
		return at < 0 ? Infinity : at
	}
	// (A command not used lately has recency Infinity: Infinity - Infinity is NaN, so compare, don't subtract.)
	const byRecency = (a: DrawingCommand, b: DrawingCommand) => (recency(a) === recency(b) ? 0 : recency(a) < recency(b) ? -1 : 1)
	const relevance = (c: DrawingCommand) => (c.relevant ? 0 : 1)
	const byTitle = (a: DrawingCommand, b: DrawingCommand) => a.title.localeCompare(b.title)

	if (!query.trim()) {
		const group = (c: DrawingCommand) => (c.relevant ? 0 : recency(c) < Infinity ? 1 : 2)
		return [...commands].sort((a, b) => group(a) - group(b) || byRecency(a, b) || byTitle(a, b))
	}

	const scored = commands.flatMap((command) => {
		const score = fuzzyScore(command.title, query)
		return score === null ? [] : [{ command, score }]
	})
	scored.sort(
		(a, b) =>
			b.score - a.score ||
			relevance(a.command) - relevance(b.command) ||
			byRecency(a.command, b.command) ||
			byTitle(a.command, b.command)
	)
	return scored.map((s) => s.command)
}

/**
 * @description The row the arrow keys move the highlight to: the next command that isn't disabled, in the
 * direction `step` (1 down, -1 up), wrapping round the list's ends; -1 when every command is disabled.
 * @param commands - the commands as listed
 * @param from - the highlighted row now; -1 for none (stepping down then starts at the top, up at the bottom)
 * @param step - 1 or -1
 */
export function stepHighlight(commands: readonly DrawingCommand[], from: number, step: 1 | -1): number {
	const n = commands.length
	if (!n) return -1
	let at = from < 0 ? (step > 0 ? -1 : n) : from
	for (let tried = 0; tried < n; tried++) {
		at = (at + step + n) % n
		if (!commands[at].disabled) return at
	}
	return -1
}
