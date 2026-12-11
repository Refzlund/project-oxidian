/*
	──────────────────────────────
	   From the field's maths to the note's text
	──────────────────────────────
	What a maths field writes into the note. Pure: no editor, no MathLive.

	→ KEY: an unfilled box is an empty group in the note (`\frac{}{x}`), which every LaTeX renderer
	  reads as nothing, and an empty cell in a matrix. MathLive's own `\placeholder{}` never reaches the
	  note: other apps can't read it.
	→ GOTCHA: MathLive draws an empty group as NOTHING, not as a box (measured: `\frac{}{x}`,
	  `\sqrt{}`, `x^{}` and empty matrix cells show no box). So the note's empty groups and cells are
	  given back to the field as `\placeholder{}` (`withPlaceholders`), and the field's placeholders
	  are taken out again on the way back (`withoutPlaceholders`): a round trip changes nothing.
	→ GOTCHA: MathLive's own `latex-without-placeholders` format is NOT used: it drops a group a
	  placeholder was alone in (`{\placeholder{}}^{14}C` → `^{14}C`). Its `latex` format is used, and
	  `\placeholder{}` taken out here. Neither keeps a formula as written: the first edit rewrites the
	  whole formula from MathLive's model (spaces go; comments, definitions and colours are lost), hence
	  `isRefused` and `lostTokens` below.
	→ GOTCHA: an inline formula can't be empty: `$$` opens display maths. While its field is empty the
	  note holds `${}$` (an empty group, which every renderer reads as nothing), and leaving the field
	  removes the formula.
*/

/*
	──────────────────────────────
	   What a field can carry
	──────────────────────────────
	MathLive rewrites a formula from its own model on the first edit, so whatever its model doesn't
	hold is lost from the note: `%` comments, `\newcommand{\R}{…}` (becomes `\newcommand{…}`), `\def`,
	colours (`\color{red}{x}` → `{x}`), `\href`'s address. Such a formula gets no field (Obsidian's own
	drawing and its LaTeX stay). Measured on MathLive 0.111.4 (`maths-editor.test.ts`).
*/

/** Commands that define or comment, which MathLive can't keep through an edit (and `%`, unescaped). */
const refused = /(?<!\\)%|\\(?:newcommand|renewcommand|providecommand|def|gdef|edef|xdef|let|DeclareMathOperator)(?![a-zA-Z])/

/**
 * @description Whether a formula holds something no maths field may ever take over: a comment or a definition.
 * @param latex - the formula's LaTeX
 */
export const isRefused = (latex: string): boolean => refused.test(latex)

/**
 * @description The tokens of a piece of LaTeX that must survive a rewrite, counted: each command (`\frac`,
 * `\{`), each empty group (an empty box), and each other character except spaces and braces (MathLive
 * may add or drop grouping braces and spaces without changing the maths).
 * @param latex - the LaTeX
 * @returns each token with how often it occurs
 */
export function latexTokens(latex: string): Map<string, number> {
	const counts = new Map<string, number>()
	const add = (token: string) => counts.set(token, (counts.get(token) ?? 0) + 1)
	for (let i = 0; i < latex.length; i++) {
		const c = latex[i]
		if (c === '\\') {
			const command = /^\\(?:[a-zA-Z]+|[\s\S])?/.exec(latex.slice(i))![0]
			add(command)
			i += command.length - 1
		} else if (c === '{' && latex[i + 1] === '}') {
			add('{}')
			i++
		} else if (c !== '{' && c !== '}' && !/\s/.test(c)) {
			add(c)
		}
	}
	return counts
}

/**
 * @description The tokens of `source` that a rewrite lost (fewer of them in `rewritten`).
 * @param source - the LaTeX the note holds
 * @param rewritten - the same maths as MathLive writes it from its model
 * @returns the lost tokens, in the order they first occur in `source`; empty when nothing is lost
 */
export function lostTokens(source: string, rewritten: string): string[] {
	const kept = latexTokens(rewritten)
	return [...latexTokens(source)].filter(([token, count]) => (kept.get(token) ?? 0) < count).map(([token]) => token)
}

/** `\placeholder{}` as MathLive writes it, optionally with an id (`\placeholder[id]{}`). */
const placeholder = /\\placeholder(?:\[[^\]]*\])?\{\}/g

/**
 * @description Takes MathLive's placeholders out of a field's LaTeX, keeping the groups they were in.
 * @param latex - the field's value in its `latex` format
 * @returns the LaTeX for the note (`\frac{\placeholder{}}{x}` → `\frac{}{x}`)
 */
export function withoutPlaceholders(latex: string): string {
	return latex.replace(placeholder, '')
}

/**
 * @description Puts a placeholder into every empty group and every empty matrix cell, so the field draws
 * a box there. The reverse of `withoutPlaceholders` for everything it writes.
 * @param latex - LaTeX from the note
 * @returns the LaTeX for the field
 */
export function withPlaceholders(latex: string): string {
	let result = ''
	let depthOfEnvironment = 0
	let cellStart = -1
	for (let i = 0; i < latex.length; i++) {
		const c = latex[i]
		if (c === '\\') {
			// A `\` ending the text (being typed in Source mode) is a command of its own.
			const command = /^\\(?:[a-zA-Z]+|[\s\S])?/.exec(latex.slice(i))![0]
			if (command === '\\begin') depthOfEnvironment++
			if (command === '\\end') {
				result = fillCell(result, cellStart)
				depthOfEnvironment--
			}
			if (command === '\\\\' && depthOfEnvironment > 0) result = fillCell(result, cellStart)
			result += command
			i += command.length - 1
			// A cell starts after `\begin{…}`'s argument, after `&` and after `\\`.
			if (command === '\\\\') cellStart = result.length
			if (command === '\\begin') {
				const argument = /^\{[^}]*\}/.exec(latex.slice(i + 1))?.[0] ?? ''
				result += argument
				i += argument.length
				cellStart = result.length
			}
			continue
		}
		if (c === '&' && depthOfEnvironment > 0) {
			result = fillCell(result, cellStart)
			result += c
			cellStart = result.length
			continue
		}
		if (c === '{' && latex[i + 1] === '}') {
			result += '{\\placeholder{}}'
			i++
			continue
		}
		result += c
	}
	return result
}

/** An empty matrix cell (only spaces since `cellStart`) gets a placeholder. */
function fillCell(result: string, cellStart: number): string {
	if (cellStart < 0 || result.slice(cellStart).trim() !== '') return result
	return `${result}\\placeholder{}`
}

/** What an emptied inline formula holds while its field is open (see the file note). */
export const emptyInline = '{}'

/** One replacement in the note. */
export interface TextChange {
	from: number
	to: number
	insert: string
}

/**
 * @description The smallest single replacement that turns `before` into `after`: their common start and end
 * are kept, so an edit in a long formula is a small change (small undo steps, small sync diffs, and other
 * people's cursors in the formula stay put).
 * @param before - the text now in the note
 * @param after - the text it should become
 * @param offset - where `before` starts in the note
 * @returns the change in note positions, or null when the texts are equal
 */
export function minimalChange(before: string, after: string, offset: number): TextChange | null {
	if (before === after) return null
	let start = 0
	const shorter = Math.min(before.length, after.length)
	while (start < shorter && before[start] === after[start]) start++
	let end = 0
	while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
	return { from: offset + start, to: offset + before.length - end, insert: after.slice(start, after.length - end) }
}

/**
 * @description What a field's maths is written as in the note.
 * @param latex - the field's value in MathLive's `latex` format (placeholders and all)
 * @param display - whether the formula is display maths (`$$…$$`), which may be empty
 * @returns the text for between the delimiters
 */
export function writtenLatex(latex: string, display: boolean): string {
	const written = withoutPlaceholders(latex)
	if (display) return written
	if (written.trim() === '') return emptyInline
	// Obsidian reads `$` followed by a space as no maths, and a `$` after a space as no closing one, so
	// inline maths may neither start nor end with a space; a control space (`\ `) at the end is kept whole.
	return written.trimStart().replace(/(\\?)\s+$/, (_, backslash: string) => (backslash ? '\\ {}' : ''))
}

/**
 * @description What a field shows for the note's text between a formula's delimiters: the reverse of
 * `writtenLatex`, with a box in every empty group and matrix cell.
 * @param text - the LaTeX in the note
 * @returns the LaTeX to give the field
 */
export function fieldLatex(text: string): string {
	return text.trim() === emptyInline ? '' : withPlaceholders(text)
}
