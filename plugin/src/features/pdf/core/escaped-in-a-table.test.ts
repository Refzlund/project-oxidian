import { describe, expect, test } from 'bun:test'
import { escapeTableCell } from '../../sheets/clipboard'
import { scan } from '../../variables/scan'
import { escapeInline, pdfToMarkdown, type TextItem } from '../convert/markdown'
import { fillCopyFormat, footnoteMarkdown, passageTarget, quoteMarkdown, type QuoteSource } from '../view/quote-text'
import { notesMarkdown } from '../view/sidebar/markdown'
import type { SidebarNote } from '../view/sidebar/source'
import type { PdfSelectionPart } from '../view/text-selection'
import { companionTextSection, emptyCompanion } from './companion'
import { escapeQuoted, joinEscaped, type WrittenPiece } from './markdown-escape'
import type { Companion } from './types'

/*
	A PDF's words, escaped wherever Oxidian writes them, are often written AGAIN by a writer that knows nothing
	of the escape: pasted into a sheet as plain text (*Copy all as Markdown*, a callout pasted into the cell
	editor), each line is an ordinary cell, and `next`'s table writer (`sheets/clipboard.ts` `escapeTableCell`)
	doubles a backslash before `\ | $ % < !`. A `\<img` once came out `\\<img`: an escaped backslash, then a live
	tag. Here every sink's output is read three ways, as written, through that writer line by line, and with every
	backslash doubled, and none may hold an opener: a tag, Templater's `<%`, `{{` (on the page or for the
	scanner), an embed's `![`, a comment's `%%`, a code fence, and (but for the doubled reading) a code span or
	maths.
	→ NOTE: a writer doubling EVERY backslash brings back a backtick's code span and a `$`'s maths: their
	  escapes stay backslashes because the table writer leaves a backtick alone and escapes a `$` itself.
	  Nothing in Oxidian doubles every backslash; that reading only shows the two-character openers hold.
*/

/** One character of Markdown as a parser reads it: what it shows, and whether it can still be syntax. */
interface ReadChar {
	char: string
	/** False for an escaped character or one a character reference names: Markdown takes those as text. */
	syntax: boolean
}

/** The characters the named references in these texts stand for. */
const named: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', lbrace: '{', lcub: '{' }

/** A character reference at the start of a text: group 1 a decimal code, 2 a hex code, 3 a name. */
const reference = /^&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([A-Za-z][A-Za-z\d]*));/

/** One line of Markdown, read left to right as CommonMark reads it: backslash escapes and references are text. */
function readLine(line: string): ReadChar[] {
	const read: ReadChar[] = []
	for (let at = 0; at < line.length; ) {
		const escaped = line[at] === '\\' && /[!-/:-@[-`{-~]/.test(line[at + 1] ?? '')
		if (escaped) {
			read.push({ char: line[at + 1], syntax: false })
			at += 2
			continue
		}
		const found = line[at] === '&' ? reference.exec(line.slice(at)) : null
		const char = found ? (found[3] ? named[found[3]] : String.fromCodePoint(Number.parseInt(found[1] ?? found[2], found[1] ? 10 : 16))) : undefined
		if (found && char !== undefined) {
			read.push({ char, syntax: false })
			at += found[0].length
			continue
		}
		read.push({ char: line[at], syntax: true })
		at++
	}
	return read
}

/**
 * The openers `markdown` holds, as a reader would act on them; empty when it holds none.
 * @param options.single - whether a code span's backtick and maths' dollar sign count (not when every backslash is doubled)
 * @param options.scanner - whether to ask the variables' scanner too (slow over thousands of texts)
 */
function openersIn(markdown: string, { single, scanner = true }: { single: boolean; scanner?: boolean }): string[] {
	const found: string[] = []
	// (Templater reads the text as written, backslashes and references included.)
	if (markdown.includes('<%')) found.push('<%')
	if (scanner && scan(markdown).references.length) found.push('{{ for the scanner')
	for (const line of markdown.split('\n')) {
		const read = readLine(line)
		if (read.map((r) => r.char).join('').includes('{{')) found.push(`{{ on the page: ${line}`)
		for (let i = 0; i + 1 < read.length; i++) {
			const [first, second] = [read[i], read[i + 1]]
			if (!first.syntax || !second.syntax) continue
			if (first.char === '<' && /[A-Za-z/!?]/.test(second.char)) found.push(`a tag: ${line}`)
			if (first.char === '!' && second.char === '[') found.push(`an embed: ${line}`)
			if (first.char === '%' && second.char === '%') found.push(`a comment: ${line}`)
		}
		if (single && read.some((r) => r.syntax && (r.char === '`' || r.char === '$'))) found.push(`code or maths: ${line}`)
		// A fence: three backticks or tildes that are syntax, starting the line (after quote markers and spaces).
		const lead = /^(?:\s{0,3}>)*\s{0,3}/.exec(line)?.[0].length ?? 0
		const fence = read.slice(lead, lead + 3)
		if (fence.length === 3 && fence.every((r) => r.syntax && r.char === fence[0].char && (r.char === '`' || r.char === '~'))) found.push(`a fence: ${line}`)
	}
	return found
}

/** Each way the written Markdown is read again: as written, by the table writer line by line, every backslash doubled. */
const readings: { name: string; apply: (markdown: string) => string; single: boolean }[] = [
	{ name: 'as written', apply: (markdown) => markdown, single: true },
	{ name: 'through the table writer', apply: (markdown) => markdown.split('\n').map(escapeTableCell).join('\n'), single: true },
	{ name: 'every backslash doubled', apply: (markdown) => markdown.replaceAll('\\', '\\\\'), single: false }
]

// Inert text shaped as each reader acts on it (nothing here is rendered, loaded or run; every host is example.invalid).
const hostile = [
	'Results <img src="https://example.invalid/i.png"> shown',
	'<!-- hide --> and <?php x ?> and </div>',
	'<%* /* VERIFY-lt-escape */ %> and <% tp.date.now() %> and <%% and <',
	'see ![](https://example.invalid/e.png) and ![[Secret]] and ![12]',
	'{{$total}} {{Budget:A6}} {{$total|64}} {{=CHAR(60)&"img src=https://example.invalid/r.png>"}}',
	'&#123;&lbrace;$total}} and &lt;img src=https://example.invalid/x.png> and &#60;b>',
	'%%hidden%% and ~~struck~~',
	'```js',
	'~~~',
	'\\<img src=https://example.invalid/b.png> and \\![](https://example.invalid/c.png) and \\{{=1}} and \\%%',
	'`$= dv.page()` and $x^2$',
	'ends <',
	'ends !',
	'ends %',
	'ends ~',
	'ends &',
	'{'
]

const part: PdfSelectionPart = { page: 3, selection: [12, 0, 14, 30], start: 100, end: 160, quads: [[72, 697, 400, 712]], quote: { exact: 'x', prefix: '', suffix: '' } }
const source: QuoteSource = { linkpath: 'Physics.pdf', template: '{author}, *{title}*, p. {page}', file: 'Physics.pdf', title: 'Physics', author: 'David Halliday' }
const target = passageTarget(part, 'q1')
/** A note in the sidebar, the PDF's own comment unless `fields` say otherwise. */
const note = (fields: Partial<SidebarNote>): SidebarNote => ({ id: 'n', kind: 'comment', page: 1, top: 0, text: '', origin: 'pdf', target: { page: 1, annotation: '1R' }, ...fields })
/** A text item on one line, at `x`. */
const item = (str: string, x = 72): TextItem => ({ str, transform: [10, 0, 0, 10, x, 700], width: str.length * 5, height: 10, fontName: 'R', hasEOL: false })
// Custom formats: a field beside another, beside the format's own Markdown, inside a table row, after a bare opener.
const formats = ['{text}', '{text}{title}', '**{author}** {text}', '{text}[[{file}]]', '| {text} | {title} |', '{title}{author}', '<{title}>', '50%{text}', '~~{text}']

/** Every place Oxidian writes a PDF's words into a note, each with `words` as the PDF's. */
const sinks: { name: string; write: (words: string) => string[] }[] = [
	{ name: 'escapeQuoted', write: (words) => [escapeQuoted(words)] },
	{ name: 'Copy quote', write: (words) => [quoteMarkdown({ parts: [part], text: words }, target, source)] },
	{ name: 'Copy as footnote', write: (words) => [footnoteMarkdown({ parts: [part], text: words }, target, source)] },
	{
		name: 'custom formats',
		write: (words) => formats.map((format) => fillCopyFormat(format, { text: words, link: '', source: words, page: 3, file: 'P.pdf', title: words, author: words }))
	},
	{
		name: 'Copy all as Markdown',
		write: (words) => {
			const ours = [note({ kind: 'highlight', origin: 'oxidian', text: words, target: { page: 1, id: 'h1' } })]
			return [notesMarkdown({ ours, pdf: [note({ text: words, author: words })] }, { linkpath: 'P.pdf', sourceLabel: () => 'p. 1' })]
		}
	},
	{
		name: 'the companion',
		write: (words) => {
			const quote = { id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: words, prefix: '', suffix: '' } }
			const companion: Companion = { ...emptyCompanion(), annotations: [quote as Companion['annotations'][number]] }
			// (Without the section's own start and end comments, which are Oxidian's.)
			return [companionTextSection(companion).split('\n').slice(1, -1).join('\n')]
		}
	},
	{ name: 'escapeInline', write: (words) => [escapeInline(words)] },
	{
		name: 'PDF to Markdown',
		write: (words) => {
			const after = 72 + words.length * 5
			const link = { rect: [after, 697, after + 20, 709] as [number, number, number, number], url: 'https://example.invalid/l' }
			return [pdfToMarkdown([{ items: [item(words)] }]), pdfToMarkdown([{ items: [item(words), item('here', after)], links: [link] }])]
		}
	}
]

describe("a PDF's words, written again by a table cell's writer, still hold no opener", () => {
	test('the premise: the old `\\<` comes back to life through the table writer, and the reading sees it', () => {
		expect(openersIn('Results \\<img src=x>', { single: true })).toEqual([])
		expect(openersIn(escapeTableCell('Results \\<img src=x>'), { single: true })).toEqual(['a tag: Results \\\\<img src=x>'])
		expect(openersIn('&lt;img &#33;[x](y) \\%\\% <\\%', { single: true })).toEqual([])
		expect(openersIn('```\n<%\n![x](y)\n%%\n&#123;{', { single: true })).toHaveLength(6)
	})

	for (const sink of sinks) {
		test(`${sink.name}, read every way`, () => {
			const live: string[] = []
			for (const words of hostile) {
				for (const written of sink.write(words)) {
					for (const reading of readings) {
						for (const opener of openersIn(reading.apply(written), { single: reading.single })) live.push(`${JSON.stringify(words)} ${reading.name}: ${opener}`)
					}
				}
			}
			expect(live).toEqual([])
		})
	}

	test("a formula that strips what isn't ASCII (a stock cleanup of PDF text) leaves the page no `{{`", () => {
		const nonAscii = /[^\x00-\x7f]/g
		const braced = ['{{$total}}', 'x{{{=1}}}', '{', '{\u200c{', '\ufb01{{$a}}\u00e9']
		for (const words of braced) {
			for (const written of [escapeQuoted(words), escapeInline(words), joinEscaped([{ text: escapeQuoted(words), fromPdf: true }, { text: escapeQuoted(words), fromPdf: true }])]) {
				const shown = readLine(written.replace(nonAscii, '')).map((r) => r.char).join('')
				expect(shown).not.toContain('{{')
			}
		}
	})

	test("pieces of the PDF's words joined with what a custom format writes between them, read every way", () => {
		const tokens = ['<', 'img', '!', '[', '%', '~', '{', '&', '#123;', 'lt;', '\\', '`']
		const pieces = ['', ...tokens, ...tokens.flatMap((first) => tokens.map((second) => first + second))]
		const pdf = (words: string): WrittenPiece => ({ text: escapeQuoted(words), fromPdf: true })
		const own = (text: string): WrittenPiece => ({ text, fromPdf: false })
		const live: string[] = []
		for (const first of pieces) {
			for (const second of tokens) {
				for (const format of ['', '[x](y)', '%', '~~', '<', '&', '!', 'lt;']) {
					for (const line of [[pdf(first), own(format), pdf(second)], [own(format), pdf(first)]]) {
						const written = joinEscaped(line)
						for (const reading of readings) {
							// (Not the scanner here: no brace pair is in these pieces, and it reads thousands of lines slowly.)
							const opened = openersIn(reading.apply(written), { single: false, scanner: false })
							for (const opener of opened) live.push(`${JSON.stringify(line.map((p) => p.text))} ${reading.name}: ${opener}`)
						}
					}
				}
			}
		}
		expect(live.slice(0, 10)).toEqual([])
	})
})
