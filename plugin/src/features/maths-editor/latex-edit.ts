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
	  `isRefused` and `keepsTokens` below.
	→ KEY: a variable whose name is a word, `\mathit{budget}` in the note, is one box in the field:
	  `\oxidianName{budget}` (`nameBox`), a MathLive macro drawn as `\mathit`, which the arrow keys step
	  over and Backspace takes whole. It is `\mathit{…}` again in the note (`writtenLatex`). A single
	  letter (`\mathit{x}`) is just the letter, and a name with `_` stays as written.
	→ GOTCHA: an inline formula can't be empty: `$$` opens display maths. While its field is empty the
	  note holds `${}$` (an empty group, which every renderer reads as nothing), and leaving the field
	  removes the formula.
*/

/** The macro a word variable's box is in a field (`\oxidianName{budget}`); never in the note. */
export const nameBox = 'oxidianName'

/*
	──────────────────────────────
	   What a field can carry
	──────────────────────────────
	MathLive rewrites a formula from its own model on the first edit, so whatever its model doesn't
	hold is lost from the note: `%` comments, `\newcommand{\R}{…}` (becomes `\newcommand{…}`), `\def`,
	colours (`\color{red}{x}` → `{x}`), `\href`'s address, `\boldsymbol` (becomes `\mathbf`, upright
	where it was italic), `"` in text (becomes `''`). Such a formula gets no field (Obsidian's own
	drawing and its LaTeX stay). Measured on MathLive 0.111.4 (`maths-editor.test.ts`).

	→ NOTE: what is respelled without changing the drawing isn't a loss: spaces, grouping braces, and
	  primes (`f''` is written `f^{\doubleprime}`), which `latexTokens` reads as MathLive writes them.
*/

/**
 * Commands that define or comment, which MathLive can't keep through an edit (and `%`, unescaped), and a
 * name's box written in the note by hand, which an edit would write as `\mathit`.
 */
const refused = new RegExp(`(?<!\\\\)%|\\\\(?:newcommand|renewcommand|providecommand|def|gdef|edef|xdef|let|DeclareMathOperator|${nameBox})(?![a-zA-Z])`)

/**
 * @description Whether a formula holds something no maths field may ever take over: a comment, a
 * definition, or `\oxidianName` (the field's own box for a name).
 * @param latex - the formula's LaTeX
 */
export const isRefused = (latex: string): boolean => refused.test(latex)

/**
 * @description The tokens of a piece of LaTeX that must survive a rewrite, in order: each command (`\frac`,
 * `\{`), each empty group (an empty box), and each other character except spaces and braces (MathLive
 * may add or drop grouping braces and spaces without changing the maths). A run of primes is written as
 * MathLive writes it: `f'''` as `f^{\doubleprime\prime}`. A power and a subscript on one base come
 * subscript first, in whichever order they were written (`x^2_1` as `x_1^2`, as MathLive writes them).
 * @param latex - the LaTeX
 */
export function latexTokens(latex: string): string[] {
	const tokens: string[] = []
	for (let i = 0; i < latex.length; i++) {
		const c = latex[i]
		if (c === "'") {
			const primes = /^'+/.exec(latex.slice(i))![0].length
			tokens.push('^', '{', ...new Array<string>(Math.floor(primes / 2)).fill('\\doubleprime'), ...(primes % 2 ? ['\\prime'] : []), '}')
			i += primes - 1
		} else if (c === '\\') {
			const command = /^\\(?:[a-zA-Z]+|[\s\S])?/.exec(latex.slice(i))![0]
			tokens.push(command)
			i += command.length - 1
		} else if (c === '{' && latex[i + 1] === '}') {
			tokens.push('{}')
			i++
		} else if (!/\s/.test(c)) {
			tokens.push(c)
		}
	}
	return subscriptsFirst(tokens).filter((token) => token !== '{' && token !== '}')
}

/** Tokens with each power that a subscript follows moved after that subscript (`^ 2 _ 1` → `_ 1 ^ 2`). */
function subscriptsFirst(tokens: string[]): string[] {
	const ordered = [...tokens]
	for (let i = 0; i < ordered.length; i++) {
		if (ordered[i] !== '^') continue
		const powerEnd = argumentEnd(ordered, i + 1)
		if (ordered[powerEnd] !== '_') continue
		const subscriptEnd = argumentEnd(ordered, powerEnd + 1)
		ordered.splice(i, subscriptEnd - i, ...ordered.slice(powerEnd, subscriptEnd), ...ordered.slice(i, powerEnd))
	}
	return ordered
}

/** Where a script's argument starting at `at` ends (just after it): a group at its closing brace, else one token. */
function argumentEnd(tokens: readonly string[], at: number): number {
	if (tokens[at] !== '{') return at + 1
	let depth = 0
	for (let i = at; i < tokens.length; i++) {
		if (tokens[i] === '{') depth++
		else if (tokens[i] === '}' && --depth === 0) return i + 1
	}
	return tokens.length
}

/**
 * @description Whether a rewrite kept every token of `source` (`latexTokens`), in the same order: it may add
 * tokens between them, but not lose one or move one (`\tiny{x}+1` written `{x}\tiny+1` moves `\tiny`).
 * @param source - the LaTeX the note holds
 * @param rewritten - the same maths as MathLive writes it from its model
 */
export function keepsTokens(source: string, rewritten: string): boolean {
	const kept = latexTokens(rewritten)
	let at = 0
	for (const token of latexTokens(source)) {
		at = kept.indexOf(token, at)
		if (at === -1) return false
		at++
	}
	return true
}

/** `\placeholder{}` as MathLive writes it, optionally with an id (`\placeholder[id]{}`). */
const placeholder = /\\placeholder(?:\[[^\]]*\])?\{\}/g

/**
 * What may come just before a placeholder alone in a group: `{`, not escaped. (Not `[` of an optional argument:
 * a field doesn't keep `\sqrt[]{x}` as written, `runtime.carries`, so the box stays a group in it, `\sqrt[{}]{x}`.)
 */
const groupOpens = /(?<!\\)\{\s*$/
const groupCloses = /^\s*\}/
/** What may come just before and after a placeholder alone in a matrix cell. */
const cellOpens = /(?:&|\\\\|\\begin\{[^}]*\}(?:\{[^}]*\})?)\s*$/
const cellCloses = /^\s*(?:&|\\\\|\\end\{)/

/**
 * @description Takes MathLive's placeholders out of a field's LaTeX, leaving an empty group for each box:
 * the group it was alone in, an empty matrix cell, or else a new `{}`.
 * → GOTCHA: a box isn't always in a group of its own. MathLive writes `{\placeholder{}}` back as a bare
 *   `\placeholder{}` once an edit has rewritten the formula's top level (measured: `{}^{14}C` becomes
 *   `\placeholder{}^{14}C`), and removing it would take the box out of the note.
 * @param latex - the field's value in its `latex` format
 * @returns the LaTeX for the note (`\frac{\placeholder{}}{x}` → `\frac{}{x}`, `\placeholder{}^{14}C` → `{}^{14}C`,
 *   `\sqrt[\placeholder{}]{x}` → `\sqrt[{}]{x}`)
 */
export function withoutPlaceholders(latex: string): string {
	return latex.replace(placeholder, (box: string, at: number) => {
		const before = latex.slice(0, at)
		const after = latex.slice(at + box.length)
		const alone = (groupOpens.test(before) && groupCloses.test(after)) || (cellOpens.test(before) && cellCloses.test(after))
		return alone ? '' : '{}'
	})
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
 * MathLive's definition of a name's box (`nameBox`): drawn as the note's `\mathit`, its letters taken as
 * one (`captureSelection`: stepped over, deleted whole), and written as itself (`expand: false`), so
 * `writtenLatex` can find it.
 */
export const nameBoxMacro = { args: 1, def: '\\mathit{#1}', captureSelection: true, expand: false }

/** A word variable in the note: `\mathit{…}` around two or more letters and digits, starting with a letter. */
const wordVariable = /\\mathit\{([\p{L}][\p{L}\p{N}]+)\}/gu
/** A name's box in a field's LaTeX. */
const nameBoxLatex = new RegExp(`\\\\${nameBox}\\{([^{}]*)\\}`, 'g')

/**
 * @description The LaTeX of a name's box, for a word typed in a field that is a variable's name.
 * @param name - the variable's name, letters and digits
 * @example nameBoxOf('budget') // '\\oxidianName{budget}'
 */
export const nameBoxOf = (name: string): string => `\\${nameBox}{${name}}`

/**
 * @description The names of the boxes in a field's LaTeX, in order.
 * @param latex - a field's LaTeX, or a part of it
 * @example nameBoxNames('\\oxidianName{rate}\\,\\oxidianName{budget}') // ['rate', 'budget']
 */
export const nameBoxNames = (latex: string): string[] => Array.from(latex.matchAll(nameBoxLatex), (match) => match[1])

/**
 * A function's name written upright twice. MathLive (0.111) gives `\operatorname{SOLVE}` back so once it was
 * inserted with boxes (`#?`: a palette item), which the calculations don't read; typed, or set as the
 * field's value, it comes back as it went in.
 */
const uprightOperatorName = /\\operatorname\{\\mathrm\{([^{}]*)\}\}/g

/**
 * @description What a field's maths is written as in the note.
 * @param latex - the field's value in MathLive's `latex` format (placeholders, names' boxes and all)
 * @param display - whether the formula is display maths (`$$…$$`), which may be empty
 * @returns the text for between the delimiters
 */
export function writtenLatex(latex: string, display: boolean): string {
	const written = withoutPlaceholders(latex)
		.replace(nameBoxLatex, (_, name: string) => `\\mathit{${name}}`)
		.replace(uprightOperatorName, (_, name: string) => `\\operatorname{${name}}`)
	if (display) return written
	// Obsidian reads `$` followed by a space as no maths, and a `$` after a space as no closing one, so
	// inline maths may neither start nor end with a space.
	let text = written.trimStart()
	// Control spaces at the end (`\ `: an odd run of backslashes before the space; `\\` is a line break) go
	// whole, each of them, as they draw nothing there. Written `\ {}`, one came back as an extra box, and the
	// "No more flickering inline math" plugin took its ` {}` for its own padding and rewrote the note from
	// its start.
	for (;;) {
		const trimmed = text.replace(/\s+$/, '')
		if (trimmed === text) break
		text = /(?:^|[^\\])(?:\\\\)*\\$/.test(trimmed) ? trimmed.slice(0, -1) : trimmed
	}
	// Nothing left (spaces alone, control spaces too): the empty formula, which Obsidian still reads as maths.
	return text === '' ? emptyInline : text
}

/**
 * @description What a field shows for the note's text between a formula's delimiters: the reverse of
 * `writtenLatex`, with a box in every empty group and matrix cell, and each word variable a name's box.
 * @param text - the LaTeX in the note
 * @returns the LaTeX to give the field
 */
export function fieldLatex(text: string): string {
	return text.trim() === emptyInline ? '' : withPlaceholders(text).replace(wordVariable, (_, name: string) => nameBoxOf(name))
}
