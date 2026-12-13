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
	  Every `{`, not only a pair's: two pieces of words written side by side (a custom format's `{text}{title}`)
	  can't then make one. An assignment's or a bold equation's `=` is written `\=` (`escapeStatements`).
	→ KEY: `noteJson` is for a JSON line in a note (a companion's block): `<` before `%` (and before `!--`, a
	  comment's start) is written `\u003c`, the same JSON value.
	→ KEY: `plainLine` is for one line of metadata (a label, an alias, a title): line breaks of every kind
	  (a lone `\r` is one to Obsidian's editor), other control characters and direction controls go, so it can't
	  end the line, the link label or the table cell it's written into, or show one thing and say another.
*/

/**
 * The `=` after a variable's name and any spaces (`$total =`, `\$a=`), where Oxidian's note variables read an
 * assignment: a plain one starting a line, a bold one (`**$x = 3**`) and one in braces (`variables/scan.ts`
 * `plainAssignment` and `boldAssignmentHead`, `variables/brace.ts` `assignment`). Group 1 is what comes before
 * the `=`. Built from the variables' own name pattern, so a name they read is a name this finds.
 * → NOTE: every such `=`, also one before `>` or `=` (`$a => b`, `$a == b`), which the plain and brace patterns
 *   refuse and the bold one doesn't: an escape too many shows nothing, one too few assigns.
 */
const assignmentEquals = new RegExp(String.raw`(\$${variableNameSource}[ \t]*)=`, 'gu')

/**
 * Text with each `=` after a variable's name written `\=` (see `assignmentEquals`), so Oxidian's note variables
 * read no assignment in it and Markdown still shows `=`. Any other `=` stays plain (`a = b`).
 * @param text - Markdown text, its `$` written `\$` or not (the variables read both)
 * @example escapeAssignments('\\$total = 0, a = b') === '\\$total \\= 0, a = b'
 */
export function escapeAssignments(text: string): string {
	return text.replace(assignmentEquals, '$1\\=')
}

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
	return text.replace(/[^\n]+/g, (line) => {
		const at = [...new Set(equationEquals(line))].sort((a, b) => a - b)
		let written = ''
		let from = 0
		for (const equals of at) {
			written += `${line.slice(from, equals)}\\=`
			from = equals + 1
		}
		return written + line.slice(from)
	})
}

/**
 * Text holding no statement Oxidian's note variables would read (`escapeAssignments`, `escapeEquations`): what
 * the PDF's words and metadata are written as wherever bold can wrap them.
 */
export const escapeStatements = (text: string) => escapeEquations(escapeAssignments(text))

/**
 * A numeric citation in a PDF's words (`[12]`, `[3, 5–7]`) that can't become anything but text: no `!`, `^`,
 * `[` or `]` before it (an embed, an inline footnote, a wikilink) and no `(`, `[`, `:` or `]` after it (a link,
 * a reference, a link's definition). `escapeQuoted` leaves it as written, so a search for `[12]` finds it.
 */
const citation = /(?<![\\!^[\]])\[\d+(?:\s*[,–-]\s*\d+)*\](?![([:\]])/

/** A square bracket to escape, or a whole citation (`citation`) to leave as it is. */
const bracketOrCitation = new RegExp(`(${citation.source})|[[\\]]`, 'g')

/**
 * Words from a PDF made safe to write into a note as Markdown: they read as written, and can't embed, link,
 * load, hide, typeset or work anything out. Escapes backslashes, square brackets (and the `!` of an embed) but
 * for a numeric citation's (`[12]`, which stays searchable), backticks, `$`, `{` (so no `{{…}}` is a note
 * variable's), the `=` of an assignment or an equation (so nothing gives a variable a value: `escapeStatements`),
 * `%%`, `<` before a tag name, `<%` (Templater's opener, as `<\%`), and `#` before a tag. `unescapeQuoted` undoes
 * it.
 * @example escapeQuoted('see ![](https://x/t.png) [12]') === 'see \\!\\[\\](https://x/t.png) [12]'
 */
export function escapeQuoted(text: string): string {
	const escaped = text
		.replace(/\\/g, '\\\\')
		.replace(/!(?=\[)/g, '\\!')
		.replace(bracketOrCitation, (found, cited: string | undefined) => cited ?? `\\${found}`)
		.replace(/([`${])/g, '\\$1')
		.replace(/%%/g, '\\%\\%')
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
 * Markdown (a spreadsheet cell that draws its text as written), so no backslashes show.
 * @example unescapeQuoted(escapeQuoted(words)) === words
 */
export function unescapeQuoted(text: string): string {
	return text.replace(/\\([\\!\[\]`$%<#{=])/g, '$1')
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
