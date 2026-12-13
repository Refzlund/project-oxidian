import { boldSpan, parseEquation } from '../../variables/equation'
import { variableNameSource } from '../../variables/reference'

/*
	──────────────────────────────
	   A PDF's text, made safe
	──────────────────────────────
	A PDF's words and metadata (its title, author, page labels) are untrusted, and go into notes. Written as
	Markdown, a hidden `![](https://…)` in them would load a remote image whenever the note opens, `<iframe>`
	would embed a page, `[[…]]` would link into the vault, `%%` would hide what follows, and a code span could be
	code a plugin runs (Dataview's inline queries). So could `<%`: Templater runs `<% … %>` as JavaScript in a
	note as it's created, when its "Trigger Templater on new file creation" is on, and Oxidian creates notes
	holding a PDF's text (the companion note, *PDF to Markdown*). And so could `{{…}}`: Oxidian's own note
	variables work out every one a note shows: with the default settings `{{$a = "https://…/t.png"}} {{$a|64}}`
	shows a remote picture, and `{{$total = 0}}` changes what the note's own calculations say below it. So does
	an assignment without braces (`$total = 0` starting a line, or `**$total = 0**` anywhere) and a bold
	equation, which they solve for its variable (`**$total + 1 = 3**`). Helpers used wherever that text is
	written:

	→ KEY: `escapeQuoted` is for words written as Markdown text: they read as written and can't act. `<%` is
	  written `<\%`: Markdown shows `<%`, and Templater, whose parser has no escape character, sees no opener.
	  Every `{` is written `\{`: Markdown shows `{`, and the variables' scanner (`variables/brace.ts`
	  `readBraces`) finds no `{{` run to open one. Not `\{{`: the scanner reads that as text only for a
	  calculation, never for a reference (`{{$a|64}}`), and an odd run (`{{{`) puts the `\` before a lone `{`.
	  An assignment's or a bold equation's `=` is written `\=` (`escapeStatements`).
	→ GOTCHA: the scanner reads the note; Reading view reads the RENDERED page (`variables/page-braces.ts`),
	  where `\{\{` shows as `{{` again, and works out a `{{…}}` the note never wrote (with its end-of-note
	  value, as a hover preview or a sheet's cell has no place in the note). So the page must never show the
	  PDF's braces as one: a zero-width non-joiner (U+200C) goes between two of its `{` (`\{` U+200C `\{`
	  shows `{` U+200C `{`), and before or after one at the text's edge, so words written beside it (a custom
	  format's `{text}{title}`) can't make one either (`breakBraces`). And an `&` that could start an entity is
	  written `\&`: `&#123;&#123;` shows `{{` too. A `{` the page shows in another element (a link's text, a
	  line after a break) is no worry: one `{{…}}` split over elements is worked out only when the note writes it.
	→ KEY: `noteJson` is for a JSON line in a note (a companion's block): `<` before `%` (and before `!--`, a
	  comment's start) is written `\u003c`, the same JSON value.
	→ KEY: `plainLine` is for one line of metadata (a label, an alias, a title): line breaks of every kind
	  (a lone `\r` is one to Obsidian's editor), other control characters and direction controls go, so it can't
	  end the line, the link label or the table cell it's written into, or show one thing and say another.
*/

/**
 * The `=` after a variable's name and any spaces (`$total =`, `\$a=`), where Oxidian's note variables read an
 * assignment: a plain one starting a line, a bold one (`**$x = 3**`), a plain code block's line and one in braces
 * (`variables/scan.ts` `plainAssignment` and `boldAssignmentHead`, `variables/equation.ts` `assignmentLine`,
 * `variables/brace.ts` `assignment`; a test lists them). Group 1 is what comes before the `=`. Built from the
 * variables' own name pattern, so a name they read is a name this finds.
 * → NOTE: every such `=`, also one before `>` or `=` (`$a => b`, `$a == b`), which the plain and brace patterns
 *   refuse and the bold one doesn't: an escape too many shows nothing, one too few assigns.
 * → GOTCHA: the spaces are the widest reader's, `assignmentLine`'s `\s` (no-break, ideographic, a vertical tab,
 *   …) but for a line break, not the `[ \t]` of the others: a code block's line reads `$total<NBSP>= 0`.
 */
const assignmentEquals = new RegExp(String.raw`(\$${variableNameSource}[^\S\r\n]*)=`, 'gu')

/**
 * Text with each `=` after a variable's name written `\=` (see `assignmentEquals`), so Oxidian's note variables
 * read no assignment in it and Markdown still shows `=`. Any other `=` stays plain (`a = b`).
 * @param text - Markdown text, its `$` written `\$` or not (the variables read both)
 * @example escapeAssignments('\\$total = 0, a = b') === '\\$total \\= 0, a = b'
 */
export function escapeAssignments(text: string): string {
	return escapeEqualsAt(text, assignmentEqualsIn(text))
}

/** Where in `text` the `=` of each assignment is (see `assignmentEquals`), in order. */
const assignmentEqualsIn = (text: string) => [...text.matchAll(assignmentEquals)].map((m) => m.index + m[1].length)

/**
 * Where in one line the `=` of an equation Oxidian's note variables would solve is (`**$total + 1 = 3**`, or
 * `__…__`), by the scanner's own rules (`variables/equation.ts`): each bold span in the line that is one, and
 * the whole line when it would be one in bold, as a custom format can wrap a field (`**{text}**`).
 * → NOTE: a bold span a format opens in its own text and closes in a field's (`**p. {page}**`) isn't seen: only
 *   spans inside the text, and the text whole, are.
 * @returns offsets into `line`, one per equation (an equation has exactly one `=`)
 */
function equationEquals(line: string): number[] {
	const found = [...line.matchAll(boldSpan)].flatMap((m) => (parseEquation(m[2]) ? [m.index + m[1].length + m[2].indexOf('=')] : []))
	if (parseEquation(line)) found.push(line.indexOf('='))
	return found
}

/**
 * Text with the `=` of each equation Oxidian's note variables would solve written `\=` (see `equationEquals`), so
 * none gives a variable a value and Markdown still shows `=`. Any other `=` stays plain, bold or not (`**a = b**`).
 * @example escapeEquations('**\\$total + 1 = 3**, **a = b**') === '**\\$total + 1 \\= 3**, **a = b**'
 */
export function escapeEquations(text: string): string {
	return escapeEqualsAt(text, equationEqualsIn(text))
}

/** Where in `text` the `=` of each equation is (see `equationEquals`), line by line, in order. */
function equationEqualsIn(text: string): number[] {
	const found: number[] = []
	let lineStart = 0
	for (const line of text.split('\n')) {
		// (A whole line that is an equation has one `=`, which a bold span in it may name again.)
		for (const at of [...new Set(equationEquals(line))].sort((a, b) => a - b)) found.push(lineStart + at)
		lineStart += line.length + 1
	}
	return found
}

/**
 * Where in `text` each `=` is that an assignment or an equation Oxidian's note variables read would take
 * (`assignmentEquals`, `equationEquals`), in order: what `escapeStatements` escapes, and what a custom format
 * escapes of it where the PDF's fields are (`view/quote-text.ts` `fillCopyFormat`).
 */
export function statementEquals(text: string): number[] {
	return [...new Set([...assignmentEqualsIn(text), ...equationEqualsIn(text)])].sort((a, b) => a - b)
}

/**
 * `text` with the `=` at each of `offsets` written `\=`, which Markdown shows as `=`.
 * @param offsets - in order, each the offset of an `=` in `text`
 */
export function escapeEqualsAt(text: string, offsets: readonly number[]): string {
	let written = ''
	let from = 0
	for (const at of offsets) {
		written += `${text.slice(from, at)}\\=`
		from = at + 1
	}
	return written + text.slice(from)
}

/**
 * Text holding no statement Oxidian's note variables would read (`statementEquals`): what the PDF's words and
 * metadata are written as wherever bold can wrap them.
 */
export const escapeStatements = (text: string) => escapeEqualsAt(text, statementEquals(text))

/** A piece of text Oxidian writes into a note, already Markdown: from the PDF (already escaped) or not. */
export interface WrittenPiece {
	text: string
	/** Whether it is the PDF's (its words or metadata, `escapeQuoted`'d), so nothing it helps make may act. */
	fromPdf: boolean
}

/**
 * A piece from the PDF's last character when it is one that starts a two-character Markdown or Templater opener
 * `escapeQuoted` escapes whole (`![`, `%%`, `~~`, `<%`, `<tag`), or an entity (`&lbrace;`), and no backslash
 * escapes it (an even run of them before it is escaped backslashes): what follows it could finish the opener.
 * Group 1 what comes before the run, 2 the run, 3 the character.
 */
export const openEnd = /(^|[^\\])((?:\\\\)*)([<!%~&])$/

/**
 * A piece from the PDF's first character when it is one that FINISHES a two-character opener `escapeQuoted`
 * escapes whole (`<%`, `%%`, `<!--`, `~~`), so text written before it (a sheet's `"<"&A1`) could start one.
 * Group 1 the character. (A `#`, `[` or `{` there is escaped already.)
 */
export const openStart = /^([%!~])/

/** Text ending in an `&` no backslash escapes: the PDF's words after it could finish an entity (`lbrace;`). */
const bareAmpersandEnd = /(^|[^\\])(?:\\\\)*&$/

/**
 * Pieces joined into one text, so that what two pieces from the PDF make together, or one makes with what is
 * written around it, can't act either: the `=` of each assignment or equation the joined text holds is escaped
 * where it lies in a piece from the PDF (`statementEquals`; one the other pieces wrote stays theirs), and so is
 * each such piece's last `<`, `!`, `%`, `~` or `&` (`openEnd`). A piece from the PDF right after another's bare
 * `&` starts with a zero-width non-joiner, which no entity's name holds. Each piece alone was escaped already,
 * but the note variables read the line they make (`**$total` and `= 0**`; a comment and its author).
 * → KEY: wherever two of the PDF's strings meet on one line, join them here, never with `+`.
 * → NOTE: braces need nothing here: `escapeQuoted` already keeps a piece's edge `{` from any written beside it.
 * @example joinEscaped([{ text: '**\\$total', fromPdf: true }, { text: ' = 0**', fromPdf: true }]) === '**\\$total \\= 0**'
 */
export function joinEscaped(pieces: readonly WrittenPiece[]): string {
	let joined = ''
	/** Where each piece from the PDF sits in `joined`: from its first character to just after its last. */
	const fromPdf: { from: number; to: number }[] = []
	for (const piece of pieces) {
		if (!piece.fromPdf) {
			joined += piece.text
			continue
		}
		const afterAmpersand = bareAmpersandEnd.test(joined) ? nonJoiner : ''
		const text = afterAmpersand + piece.text.replace(openEnd, '$1$2\\$3')
		fromPdf.push({ from: joined.length, to: joined.length + text.length })
		joined += text
	}
	const inPdfPiece = (at: number) => fromPdf.some(({ from, to }) => at >= from && at < to)
	return escapeEqualsAt(joined, statementEquals(joined).filter(inPdfPiece))
}

/**
 * A numeric citation in a PDF's words (`[12]`, `[3, 5–7]`) that can't become anything but text: no `!`, `^`,
 * `[` or `]` before it (an embed, an inline footnote, a wikilink) and no `(`, `[`, `:` or `]` after it (a link,
 * a reference, a link's definition). `escapeQuoted` leaves it as written, so a search for `[12]` finds it.
 */
const citation = /(?<![\\!^[\]])\[\d+(?:\s*[,–-]\s*\d+)*\](?![([:\]])/

/** A square bracket to escape, or a whole citation (`citation`) to leave as it is. */
const bracketOrCitation = new RegExp(`(${citation.source})|[[\\]]`, 'g')

/** U+200C, the zero-width non-joiner: shows nothing, and keeps the PDF's `{` from showing as `{{` (see above). */
const nonJoiner = '\u200c'

/**
 * Each gap at a `{` that only zero-width non-joiners fill: right after a `{` followed by another or by the text's
 * end, and the text's start when a `{` follows. `breakBraces` writes one non-joiner more into each.
 */
const braceGap = /^(?=\u200c*\{)|(?<=\{)(?=\u200c*(?:\{|$))/g

/** The same gaps once each `{` is written `\{`, holding the one non-joiner `breakBraces` wrote: what `unescapeQuoted` drops. */
const writtenBraceGap = /^\u200c(?=\u200c*\\\{)|(?<=\\\{)\u200c(?=\u200c*(?:\\\{|$))/g

/**
 * Text whose `{` the page can't show beside another `{`: one zero-width non-joiner more between two `{` and at a
 * `{` on the text's edge (`braceGap`), where words written beside it could put one. One MORE, so a non-joiner of
 * the PDF's own there is kept, and `unescapeQuoted` gives it back.
 * @example breakBraces('{{$x}}') === '\u200c{\u200c{$x}}'
 */
export const breakBraces = (text: string) => text.replace(braceGap, nonJoiner)

/** An `&` that could start an entity (`&#123;`, `&lbrace;`), which the page would show as the character it names. */
export const entityStart = /&(?=[#A-Za-z])/g

/**
 * Words from a PDF made safe to write into a note as Markdown: they read as written, and can't embed, link,
 * load, hide, typeset or work anything out. Escapes backslashes, square brackets (and the `!` of an embed) but
 * for a numeric citation's (`[12]`, which stays searchable), backticks, `$`, `{` (so no `{{…}}` is a note
 * variable's, and the page shows none either: `breakBraces`, and `&` before an entity's name as `\&`), the `=`
 * of an assignment or an equation (so nothing gives a variable a value: `escapeStatements`), `%%`, `~~` (so
 * `~~~` opens no code block, which a plugin may run: Dataview JS, Execute Code), `<` before a tag name, `<%`
 * (Templater's opener, as `<\%`), and `#` before a tag. Its line breaks are `\n`: a lone `\r` is one to
 * Obsidian's editor, and the escapes go by lines as the note variables read them. `unescapeQuoted` undoes it.
 * @example escapeQuoted('see ![](https://x/t.png) [12]') === 'see \\!\\[\\](https://x/t.png) [12]'
 */
export function escapeQuoted(text: string): string {
	const escaped = breakBraces(text)
		.replace(/\r\n?/g, '\n')
		.replace(/\\/g, '\\\\')
		.replace(/!(?=\[)/g, '\\!')
		.replace(bracketOrCitation, (found, cited: string | undefined) => cited ?? `\\${found}`)
		.replace(/([`${])/g, '\\$1')
		.replace(entityStart, '\\&')
		.replace(/%%/g, '\\%\\%')
		.replace(/~~/g, '\\~\\~')
		.replace(/<%/g, '<\\%')
		.replace(/<(?=[A-Za-z/!?])/g, '\\<')
		.replace(/(^|\s)#(?=[^\s#])/g, '$1\\#')
	return escapeStatements(escaped)
}

/**
 * A value as JSON for a line inside a note: `<` before `!--` or `%` is written `\u003c` (which reads back as
 * the same value), so the line can't hold an HTML comment's start (it could end a section of the note early)
 * or Templater's `<%`, which it runs as code when the note is created.
 * @example noteJson({ text: '<% x %>' }) === '{"text":"\\u003c% x %>"}'
 */
export function noteJson(value: unknown): string {
	return JSON.stringify(value).replace(/<(?=!--|%)/g, '\\u003c')
}

/**
 * Words `escapeQuoted` escaped, as the PDF has them: for where they're shown as plain text, not read as
 * Markdown (a spreadsheet cell that draws its text as written), so no backslashes show, and none of the
 * zero-width non-joiners `breakBraces` wrote either.
 * @example unescapeQuoted(escapeQuoted(words)) === words // when its line breaks are `\n`
 */
export function unescapeQuoted(text: string): string {
	return text.replace(writtenBraceGap, '').replace(/\\([\\!\[\]`$%<#{=~&])/g, '$1')
}

/** Line breaks of every kind and the other control characters (C0, DEL, C1, U+2028/2029), with the spaces around them. */
const breaking = /\s*[\u0000-\u001f\u007f-\u009f\u2028\u2029]+\s*/g

/** Direction controls (marks, embeddings, overrides, isolates), which can make text show in another order. */
const direction = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * One line of a PDF's metadata as plain text: direction controls dropped, and each run of line breaks and other
 * control characters (with the spaces around it) one space. Its own spaces otherwise stay as they are.
 * @example plainLine('Title\r<img src=x>') === 'Title <img src=x>'
 */
export function plainLine(text: string): string {
	return text.replace(direction, '').replace(breaking, ' ')
}
