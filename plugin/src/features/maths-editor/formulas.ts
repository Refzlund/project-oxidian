/*
	──────────────────────────────
	   Formulas, as Obsidian reads them
	──────────────────────────────
	Where the maths is in a note, read from the tokens of Obsidian's own Markdown parser, never from
	the text: pairing every `$` in the text (what the MathLive plugin did) let a stray `$` swallow
	whole paragraphs. Obsidian's parser marks the opening `$`/`$$` of each formula
	`formatting-math-begin` and the closing one `formatting-math-end`, after applying all its rules
	(code, escapes, the "no space before the closing `$`, no digit after it" rule, tables).

	→ KEY: this is how Obsidian's own Live Preview pairs them (app.js of Obsidian 1.15.1:
	  `nt.has("formatting-math-begin")` … `nt.has("formatting-math-end")`, skipping `hmd-codeblock`).
	  Obsidian also leaves alone the maths inside a table or a callout, which it draws as one widget of
	  their own (app.js tracks `HyperMD-table-row` and `HyperMD-callout` lines and ignores maths tokens
	  inside them). Those lines don't reach the token names here, so `blockRanges` finds such blocks from
	  the text: the editor leaves a table's maths to Obsidian (a cell has an editor of its own), and edits
	  a callout's in a floating field (`live-preview.ts`).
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
	/**
	 * Drawn among the text even with its lines to itself, never as a block (`drawnRange`): what an editor's own
	 * formula source says of text that has no lines to give a block, a spreadsheet cell's (`formulaSource`). A
	 * note's formulas never say it.
	 */
	inText?: boolean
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
 * @description Where a formula's LaTeX is, without the layout of the lines a display formula's delimiters
 * usually sit on (`$$⏎x⏎$$`): the line break after the opening `$$` and the marks the next line starts
 * with, and the line break before the closing `$$` and the marks before it. That is layout, not maths,
 * and stays when the maths is rewritten.
 * @param formula - the formula
 * @param text - the note's text from `formula.innerFrom` to `formula.innerTo`
 * @param marks - what a line of the formula starts with that isn't maths: its blocks' marks, a quote's
 * `>` or a list item's indentation (`contexts.ts`, `blockMarks`); the LaTeX's own indentation is maths
 * @returns the LaTeX's range in the note
 */
export function latexRange(formula: Formula, text: string, marks = /^/): { from: number; to: number } {
	let from = formula.innerFrom
	let to = formula.innerTo
	if (!formula.display) return { from, to }
	if (text.startsWith('\n')) from += 1 + marks.exec(text.slice(1))![0].length
	const lastBreak = text.lastIndexOf('\n')
	const closingLine = text.slice(lastBreak + 1)
	// The closing `$$` on a line of its own, however indented.
	const closingIsLayout = lastBreak >= 0 && closingLine.replace(marks, '').trim() === ''
	if (closingIsLayout && to - closingLine.length - 1 >= from) to -= closingLine.length + 1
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

/** A stretch Obsidian's Live Preview draws as one widget of its own, with any maths inside it. */
export interface BlockRange {
	from: number
	to: number
	kind: 'table' | 'callout'
}

/** A table's delimiter row (`| --- | :-: |`): dashes with optional colons, between pipes. */
const delimiterRow = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/

/** A callout's first line: a quote whose text starts with `[!`. */
const calloutStart = /^ {0,3}>\s?\[!/

/**
 * @description The tables and callouts in a note, as Obsidian's Live Preview draws them: a table is a line
 * with a `|`, a delimiter row under it and the non-blank lines after; a callout is a quote whose first line
 * starts with `[!`, and the non-blank lines after it (its quoted lines and lazy continuation lines).
 * → NOTE: read from the text, so a few lines Obsidian wouldn't call a table or callout may be counted: their
 *   maths then stays Obsidian's, which is the safe side.
 * @param lines - the note's lines, in order
 * @returns the blocks, in order, each from its first line's start to its last line's end
 */
export function blockRanges(lines: Iterable<string>): BlockRange[] {
	const blocks: BlockRange[] = []
	let previous: { from: number; text: string } | null = null
	let open: BlockRange | null = null
	let pos = 0
	for (const text of lines) {
		const from = pos
		const to = pos + text.length
		pos = to + 1
		const blank = text.trim() === ''
		if (open) {
			if (!blank) {
				open.to = to
				previous = { from, text }
				continue
			}
			blocks.push(open)
			open = null
		}
		const trimmed = text.trim()
		if (calloutStart.test(text)) open = { from, to, kind: 'callout' }
		else if (previous && previous.text.includes('|') && trimmed.includes('|') && trimmed.includes('-') && delimiterRow.test(trimmed)) {
			open = { from: previous.from, to, kind: 'table' }
		}
		previous = blank ? null : { from, text }
	}
	if (open) blocks.push(open)
	return blocks
}
