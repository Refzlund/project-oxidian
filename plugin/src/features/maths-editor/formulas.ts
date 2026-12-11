/*
	──────────────────────────────
	   Formulas, as Obsidian reads them
	──────────────────────────────
	Where the maths is in a note, read from the tokens of Obsidian's own Markdown parser, never from
	the text: pairing every `$` in the text (what the MathLive plugin did) let a stray `$` swallow
	whole paragraphs. Obsidian's parser marks the opening `$`/`$$` of each formula
	`formatting-math-begin` and the closing one `formatting-math-end`, after applying all its rules
	(code, escapes, the "no space before the closing `$`, no digit after it" rule, tables).

	→ KEY: this is exactly how Obsidian's own Live Preview pairs them (app.js of Obsidian 1.15.1:
	  `nt.has("formatting-math-begin")` … `nt.has("formatting-math-end")`, skipping `hmd-codeblock`),
	  so Oxidian's widget covers exactly the formulas Obsidian would draw.
*/

/** A syntax-tree node: its name (Obsidian's token classes, joined by `_`) and where it is. */
export interface TokenNode {
	name: string
	from: number
	to: number
}

/** One formula in a note. */
export interface Formula {
	/** Where its opening `$` or `$$` starts. */
	from: number
	/** Just after its closing `$` or `$$`. */
	to: number
	/** Where the LaTeX starts: after the opening delimiter. */
	innerFrom: number
	/** Where the LaTeX ends: at the closing delimiter. */
	innerTo: number
	/** Opened by `$$`: display maths (drawn in display style; a block when it has its lines to itself). */
	display: boolean
}

/** A node's token classes (`formatting_formatting-math_formatting-math-begin` → its three classes). */
const classesOf = (name: string) => new Set(name.split(/[_ ]/))

/**
 * @description The formulas among a syntax tree's nodes: each `formatting-math-begin` token paired with the
 * next `formatting-math-end`, ignoring tokens in code blocks (`hmd-codeblock`), as Obsidian's Live Preview
 * pairs them. A begin without an end (the note is still being typed, or parsing stopped) gives nothing.
 * @param nodes - the nodes in document order (`syntaxTree(state).iterate`)
 * @returns the formulas, in document order, never overlapping
 */
export function formulasIn(nodes: Iterable<TokenNode>): Formula[] {
	const formulas: Formula[] = []
	let open: { from: number; innerFrom: number; display: boolean } | null = null
	for (const node of nodes) {
		if (!node.name.includes('math') && !node.name.includes('codeblock')) continue
		const classes = classesOf(node.name)
		if (classes.has('hmd-codeblock')) continue
		if (classes.has('formatting-math-begin')) {
			open = { from: node.from, innerFrom: node.to, display: classes.has('math-block') }
		} else if (open && classes.has('formatting-math-end')) {
			formulas.push({ from: open.from, to: node.to, innerFrom: open.innerFrom, innerTo: node.from, display: open.display })
			open = null
		}
	}
	return formulas
}

/**
 * @description Where a formula's LaTeX is, without the line break a display formula's delimiters
 * usually sit on their own lines with (`$$⏎x⏎$$`): that is layout, not maths, and stays when the maths is rewritten.
 * @param formula - the formula
 * @param text - the note's text from `formula.innerFrom` to `formula.innerTo`
 * @returns the LaTeX's range in the note
 */
export function latexRange(formula: Formula, text: string): { from: number; to: number } {
	let from = formula.innerFrom
	let to = formula.innerTo
	if (formula.display && text.startsWith('\n')) from++
	if (formula.display && text.endsWith('\n') && to - 1 >= from) to--
	return { from, to }
}

/**
 * @description The formula that `pos` touches: inside it or at either edge.
 * @param formulas - formulas in document order
 * @param pos - a position in the note
 * @returns that formula, or null
 */
export function formulaAt(formulas: readonly Formula[], pos: number): Formula | null {
	let low = 0
	let high = formulas.length
	while (low < high) {
		const middle = (low + high) >> 1
		if (formulas[middle].to < pos) low = middle + 1
		else high = middle
	}
	const formula = formulas[low]
	return formula && formula.from <= pos && pos <= formula.to ? formula : null
}
