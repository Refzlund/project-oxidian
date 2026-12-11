/** A syntax-tree node: its name (Obsidian's token classes joined by `_`) and where it is. */
export interface TokenNode {
	name: string
	from: number
	to: number
}

/** Where a formula is, from its opening `$`/`$$` to just after its closing one. */
export interface Formula {
	from: number
	to: number
}

/**
 * The formulas in the syntax tree's nodes (in document order): a `formatting-math-begin` token paired
 * with the next `formatting-math-end`, ignoring tokens in code blocks. This follows the core of how
 * Obsidian's own Live Preview maths pairs them; Obsidian also skips a few regions this doesn't know about,
 * where at worst a MathLive box is kept that Obsidian wouldn't draw.
 */
export function formulasIn(nodes: Iterable<TokenNode>): Formula[] {
	const formulas: Formula[] = []
	let start = -1
	for (const node of nodes) {
		if (node.name.includes('hmd-codeblock')) continue
		if (node.name.includes('formatting-math-begin')) {
			start = node.from
		} else if (start !== -1 && node.name.includes('formatting-math-end')) {
			formulas.push({ from: start, to: node.to })
			start = -1
		}
	}
	return formulas
}

/** Formulas indexed for quick lookups. */
export interface FormulaIndex {
	formulas: readonly Formula[]
	/** `from:to` of every formula. */
	spans: Set<string>
	ends: Set<number>
}

export function indexFormulas(formulas: readonly Formula[]): FormulaIndex {
	return {
		formulas,
		spans: new Set(formulas.map((f) => `${f.from}:${f.to}`)),
		ends: new Set(formulas.map((f) => f.to))
	}
}

/**
 * Whether to keep one of MathLive's decorations at `from`–`to`. A replacement must cover exactly one
 * formula (`$…$` or `$$…$$`, delimiters included). A zero-width widget (MathLive's editor under a `$$`
 * block that shares its lines with other text) must sit right after one. Anything past `parsedTo`, where
 * Obsidian hasn't parsed the note yet, is left to MathLive.
 */
export function keepsDecoration(from: number, to: number, index: FormulaIndex, parsedTo: number): boolean {
	if (to > parsedTo) return true
	if (from === to) return index.ends.has(from)
	return index.spans.has(`${from}:${to}`)
}

/**
 * The formulas that overlap a dropped decoration: MathLive swallowed them into a wrong box, so now
 * nothing of MathLive's shows them. Both lists are in document order, and MathLive's decorations don't
 * overlap each other.
 */
export function formulasLosingBox(formulas: readonly Formula[], dropped: readonly Formula[]): Formula[] {
	const result: Formula[] = []
	let j = 0
	for (const f of formulas) {
		while (j < dropped.length && dropped[j].to <= f.from) j++
		if (j === dropped.length) break
		if (dropped[j].from < f.to) result.push(f)
	}
	return result
}
