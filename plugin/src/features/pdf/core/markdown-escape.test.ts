import { describe, expect, test } from 'bun:test'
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
