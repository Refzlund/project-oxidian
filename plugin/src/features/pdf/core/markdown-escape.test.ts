import { describe, expect, test } from 'bun:test'
import { findBraces } from '../../variables/brace'
import { scan } from '../../variables/scan'
import { escapeQuoted, noteJson, plainLine, unescapeQuoted } from './markdown-escape'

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
		expect(escapeQuoted('<% x %>')).toBe('<\\% x %>')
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
		expect(escapeQuoted('{{=1}}')).toBe('\\{\\{=1}}')
		expect(unescapeQuoted(written)).toBe(words)
	})

	test('two pieces of words written side by side make no `{{` either', () => {
		expect(findBraces(escapeQuoted('ends {') + escapeQuoted('{=1}}'))).toEqual([])
	})
})

describe("Oxidian's own note variables read no assignment without braces in a PDF's words", () => {
	// Inert lines shaped as the scanner reads an assignment (nothing here works anything out): plain, starting a
	// line (in a quote, or a list item), bold, and with no spaces.
	const hostile = ['$total = 0', '- $total = 0', 'see **$total = 0** here', 'see __$total = 0__ here', '$a=1', '$a\t=  1']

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
