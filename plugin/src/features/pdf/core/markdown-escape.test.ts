import { describe, expect, test } from 'bun:test'
import { findBraces } from '../../variables/brace'
import { scan } from '../../variables/scan'
import { shownByMarkdown } from '../../../testing/markdown-shown'
import { escapeQuoted, joinEscaped, noteJson, plainLine, unescapeQuoted, type WrittenPiece } from './markdown-escape'

/*
	A PDF's metadata as one plain line: every kind of line break (a lone `\r` is one to Obsidian's editor), the
	other control characters and the direction controls go, so it can't end the line, link label or table cell
	it's written into, or show one thing and say another.
*/

describe('plainLine', () => {
	test('a line break of any kind, with the spaces around it, is one space', () => {
		for (const brk of ['\r', '\n', '\r\n', '\u2028', '\u2029', '\u0085', '\u000b', '\u000c'])
			expect(plainLine(`T ${brk} <img src="https://example.invalid/b.png">`)).toBe('T <img src="https://example.invalid/b.png">')
	})

	test('other control characters are spaces; direction controls are dropped; its own spaces stay', () => {
		expect(plainLine('a\u0000b\u001bc\u007fd\u009fe')).toBe('a b c d e')
		expect(plainLine('Invoice \u202Efdp.exe\u202C and \u2066x\u2069 \u200Fy\u200E \u061Cz')).toBe('Invoice fdp.exe and x y z')
		expect(plainLine('Two  spaces stay')).toBe('Two  spaces stay')
		expect(plainLine('Physik für Anfänger — 2. Aufl.')).toBe('Physik für Anfänger — 2. Aufl.')
	})
})

describe('escapeQuoted (moved here with the other text made safe)', () => {
	test('round-trips through unescapeQuoted', () => {
		const words = 'see ![](https://example.invalid/p.png) `code` $x$ %%h%% <b> #tag [12]'
		expect(unescapeQuoted(escapeQuoted(words))).toBe(words)
	})
})

describe("Templater's opener, `<%`, which it runs as code in a note as it's created", () => {
	// An inert command shaped as Templater reads one (nothing here runs Templater).
	const command = '<%* /* VERIFY-templater */ %> and <% tp.date.now() %> and <%% and \\<%'

	test('words written as Markdown never hold it, and read back as they were', () => {
		expect(escapeQuoted(command)).not.toContain('<%')
		expect(escapeQuoted('<% x %>')).toBe('&lt;% x %>')
		expect(unescapeQuoted(escapeQuoted(command))).toBe(command)
	})

	test('a JSON line never holds it (nor a comment start), and parses back to the same value', () => {
		const value = { text: command, note: 'a <!-- b' }
		const line = noteJson(value)
		expect(line).not.toContain('<%')
		expect(line).not.toContain('<!--')
		expect(JSON.parse(line)).toEqual(value)
	})
})

describe("Oxidian's own note variables, which work out every `{{…}}` a note shows", () => {
	// Inert text shaped as the scanner reads it (nothing here works anything out): a formula building a tag's
	// text, an assignment and a reference showing its value as a picture, and an odd run of braces.
	const words = 'As shown {{=CHAR(60)&"img src=https://example.invalid/r.png>"}} and {{$a = "https://example.invalid/t.png"}} {{$a|64}}, {{{=1}}} in Fig. {2}'

	test('words written as Markdown hold no `{{` for the scanner, and read back as they were', () => {
		// The premise: as the PDF has them, the scanner finds all four.
		expect(findBraces(words)).toHaveLength(4)
		const written = escapeQuoted(words)
		expect(findBraces(written)).toEqual([])
		const found = scan(`> ${written}`)
		expect(found.references).toEqual([])
		expect(found.assignments).toEqual([])
		expect(found.escaped).toBeUndefined()
		// Nor does the page: Reading view, which reads it, finds none to work out.
		expect(findBraces(shownByMarkdown(`> ${written}`))).toEqual([])
		expect(escapeQuoted('{{=1}}')).toBe('&#8204;\\{&#8204;\\{=1}}')
		expect(shownByMarkdown(escapeQuoted('{{=1}}'))).toBe('\u200c{\u200c{=1}}')
		expect(unescapeQuoted(written)).toBe(words)
	})

	test('two pieces of words written side by side make no `{{` either, in the note or on the page', () => {
		const written = escapeQuoted('ends {') + escapeQuoted('{=1}}')
		expect(findBraces(written)).toEqual([])
		expect(findBraces(shownByMarkdown(written))).toEqual([])
	})
})

describe("the page shows no `{{` of a PDF's words, however they are written beside each other", () => {
	// Every word of up to four of these: braces, the PDF's own non-joiners, entities naming `{` and their pieces.
	const tokens = ['{', '\u200c', '&', '#123;', '#x7B;', 'lbrace;', '&lcub;', '\\', 'a']
	const wordsOf = (most: number): string[] => {
		let words = ['']
		const all = ['']
		for (let n = 1; n <= most; n++) {
			words = words.flatMap((word) => tokens.map((token) => word + token))
			all.push(...words)
		}
		return all
	}

	test('the premise: the page reads `{{` from braces side by side, from entities, and from the two mixed', () => {
		expect(shownByMarkdown('\\{\\{')).toBe('{{')
		expect(shownByMarkdown('&#123;&lbrace;')).toBe('{{')
		expect(shownByMarkdown('&#x7B;\\{')).toBe('{{')
		expect(shownByMarkdown('\\&#123;')).toBe('&#123;')
	})

	test('words alone: none on the page, and they read back as they were', () => {
		for (const words of wordsOf(4)) {
			const written = escapeQuoted(words)
			if (shownByMarkdown(written).includes('{{')) throw new Error(`the page shows {{ of ${JSON.stringify(words)}: ${JSON.stringify(written)}`)
			if (unescapeQuoted(written) !== words) throw new Error(`${JSON.stringify(words)} reads back as ${JSON.stringify(unescapeQuoted(written))}`)
		}
	})

	test('two pieces joined, with what a custom format writes between or around them', () => {
		const pdf = (words: string): WrittenPiece => ({ text: escapeQuoted(words), fromPdf: true })
		const own = (text: string): WrittenPiece => ({ text, fromPdf: false })
		const pieces = wordsOf(2)
		for (const first of pieces) {
			for (const second of pieces) {
				for (const format of ['', '{', '&', 'x{', 'x&', '#', 'lbrace;']) {
					for (const line of [[own(format), pdf(first)], [pdf(first), own(format), pdf(second)], [pdf(first), own(format)]]) {
						const joined = joinEscaped(line)
						if (shownByMarkdown(joined).includes('{{')) throw new Error(`the page shows {{ of ${JSON.stringify(line)}: ${JSON.stringify(joined)}`)
					}
				}
			}
		}
	})
})

describe("Oxidian's own note variables read no assignment without braces in a PDF's words", () => {
	// Inert lines shaped as the scanner reads an assignment (nothing here works anything out): plain, starting a
	// line (in a quote, or a list item), bold, and with no spaces; and plain lines in a row, which declare even
	// where Reading view pairs their `$` across the lines (since 2026-12-16, variables/blocks.test.ts).
	const hostile = ['$total = 0', '- $total = 0', 'see **$total = 0** here', 'see __$total = 0__ here', '$a=1', '$a\t=  1', '$a = 1\n$b = 2', '$a = 2\n$a^2+2=$']

	/** The assignments the variables read in `markdown`, as a quote's line and on a line of its own. */
	const assignmentsIn = (markdown: string) => [...scan(`> ${markdown}`).assignments, ...scan(markdown).assignments]

	test('the premise: the scanner reads each, its `$` escaped or not', () => {
		for (const line of hostile) {
			expect(assignmentsIn(line)).not.toEqual([])
			expect(assignmentsIn(line.replace(/\$/g, '\\$'))).not.toEqual([])
		}
	})

	test('escaped, none is an assignment or an equation, and each reads back as it was', () => {
		for (const line of hostile) {
			const written = escapeQuoted(line)
			expect(assignmentsIn(written)).toEqual([])
			expect(scan(written).equations).toEqual([])
			expect(unescapeQuoted(written)).toBe(line)
		}
		expect(escapeQuoted('$total = 0')).toBe('\\$total \\= 0')
		expect(escapeQuoted('$a=1')).toBe('\\$a\\=1')
	})

	test("the control: any other `=` stays plain, even after an escaped `$` that names nothing", () => {
		for (const line of ['a = b', 'x=3, y = 4', 'costs $5 = 4 €', 'E = mc^2', '==', 'a => b']) {
			expect(escapeQuoted(line)).not.toContain('\\=')
		}
	})
})

describe("Oxidian's own note variables solve no bold equation in a PDF's words", () => {
	// Inert lines shaped as the scanner reads a bold equation, which it solves for its variable (nothing here
	// solves anything): both markers, a variable on the right, and two in one line.
	const hostile = ['see **$total + 1 = 3** here', 'see __$total + 1 = 3__ here', '**2 = $rate * 4**', '**$a + 1 = 2** and __$b - 1 = 0__']

	/** The equations and assignments the variables read in `markdown`, as a quote's line. */
	const statementsIn = (markdown: string) => {
		const found = scan(`> ${markdown}`)
		return [...found.equations, ...found.assignments]
	}

	test('the premise: with only their `$` escaped, the scanner reads each as an equation', () => {
		for (const line of hostile) expect(scan(`> ${line.replace(/\$/g, '\\$')}`).equations).not.toEqual([])
	})

	test('escaped, none is an equation, and each reads back as it was', () => {
		for (const line of hostile) {
			const written = escapeQuoted(line)
			expect(statementsIn(written)).toEqual([])
			// Wrapped whole in bold, as a custom format can (`**{text}**`), it is none either.
			expect(statementsIn(`**${written}**`)).toEqual([])
			expect(unescapeQuoted(written)).toBe(line)
		}
		expect(escapeQuoted('**$total + 1 = 3**')).toBe('**\\$total + 1 \\= 3**')
		// A line the scanner would read as an equation only once wrapped in bold.
		expect(statementsIn(`**${escapeQuoted('$total + 1 = 3')}**`)).toEqual([])
	})

	test('the control: a bold span without a variable, or with one but no equation, keeps its plain `=`', () => {
		// (A comparison, and two `=`, are no equation by the scanner's rules.)
		for (const line of ['**a = b**', '__x + 1 = 3__', '**E = mc^2**', '**costs $5 = 4 €**', '**$a < 2 + 1 = 3**', '**$a + 1 = 2 = 3**', 'a = b']) {
			expect(escapeQuoted(line)).not.toContain('\\=')
		}
	})
})

describe("every reader of a `$name =` in the note variables is one the escape covers", () => {
	const variables = `${import.meta.dir}/../../variables`

	test('the census: the patterns in features/variables that read `$name` then `=` (a new one fails this)', async () => {
		const found: string[] = []
		for (const path of new Bun.Glob('**/*.ts').scanSync({ cwd: variables })) {
			// (`note-syntax/base` is a frozen copy for a differential test; nothing reads notes with it.)
			if (path.endsWith('.test.ts') || path.replace(/\\/g, '/').startsWith('note-syntax/base/')) continue
			const source = await Bun.file(`${variables}/${path}`).text()
			// A pattern's template literal, escaped backticks and all.
			// (`const`, `let` or `var`, a template plain or `String.raw`: only a constructor can splice the name pattern in.)
			for (const m of source.matchAll(/(?:const|let|var) (\w+) = new RegExp\(\s*(?:String\.raw)?`((?:\\[\s\S]|[^`\\])*)`/g)) {
				if (/\$\{variableNameSource\}\)?[^`]*=/.test(m[2])) found.push(`${path.replace(/\\/g, '/')}:${m[1]}`)
			}
		}
		// Readers of a note's assignments (plain, bold, a code block's line, braces), which the next test covers;
		// then patterns that read nothing into a variable: typing in the editor, and a warning drawn on the page.
		const readers = ['scan.ts:plainAssignment', 'scan.ts:boldAssignmentHead', 'equation.ts:assignmentLine', 'brace.ts:assignment']
		const others = ['escape.ts:plainAssignmentStart', 'function-context.ts:assignmentStart', 'function-context.ts:openCalculation']
		expect(found.sort()).toEqual([...readers, ...others].sort())
	})

	test('with any space the widest of them takes before `=` (every `\\s` but a line break), none reads an escaped one', () => {
		// The engine's own `\s`, so a space it adds is in the list.
		const spaces = Array.from({ length: 0x10000 }, (_, c) => String.fromCharCode(c)).filter((c) => /\s/.test(c) && c !== '\n' && c !== '\r')
		expect(spaces.length).toBeGreaterThan(20)
		for (const space of spaces) {
			// Inert lines shaped as each reader reads one (nothing here works anything out).
			const plain = `$total${space}= 0`
			const written = [escapeQuoted(plain), escapeQuoted(`see **${plain}** here`), `\`\`\`\n${escapeQuoted(plain)}\n\`\`\``, escapeQuoted(`{{${plain}}}`)]
			for (const markdown of written) expect(scan(markdown).assignments).toEqual([])
		}
		// The premise, for the widest reader: a code block's line with any of them assigns.
		for (const space of spaces) expect(scan(`\`\`\`\n\\$total${space}= 0\n\`\`\``).assignments).toHaveLength(1)
	})
})
