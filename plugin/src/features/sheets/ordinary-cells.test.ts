import { describe, expect, test } from 'bun:test'
import { escapeTableCell, toHtmlTable, unescapeTableCell } from './clipboard'
import { spreadsheetWith } from './engine/workbook-fixture'
import { parseSheet, serializeSheet } from './format'
import { hasMarkdown } from './markdown-text'
import { withEscapedQuote } from './quote-words'

/*
	A cell that isn't a quote cell (it has no `source`) behaves exactly as on `next` (be1c61a): its Markdown
	decision, its table escape and the copy's HTML. Quote cells change only themselves (`quote-words.ts`).
	A seeded fuzz over strings made of the characters those rules turn on, against FROZEN copies of `next`'s
	functions. The one-off check against a `git archive be1c61a` snapshot ran 200,000 strings through every
	writer; this keeps a smaller run in the suite.
*/

/*
	──────────────────────────────
	   FROZEN: next (be1c61a)
	──────────────────────────────
	Copied from `clipboard.ts` and `markdown-text.ts` at be1c61a. Never update them: they stand for the behaviour
	a sheet without quotes must keep.
*/

/** `next`'s set of characters a backslash escapes in a table cell. */
const nextEscapedChars = new Set(['\\', '|', '$', '%', '<', '!'])

/** `next`'s `escapeTableCell`. */
function nextEscapeTableCell(text: string): string {
	let out = ''
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		const next = text[i + 1]
		if (ch === '\r' && next === '\n') continue
		if (ch === '\n' || ch === '\r') out += '<br>'
		else if (ch === '|' || ch === '$') out += `\\${ch}`
		else if (ch === '\\') out += next !== undefined && nextEscapedChars.has(next) ? '\\\\' : '\\'
		else if (ch === '%') out += text[i - 1] === '%' ? '\\%' : '%'
		else if (ch === '<') out += /^<br\s*\/?>/i.test(text.slice(i)) ? '\\<' : '<'
		else if (ch === '!') out += text[i - 1] === '<' && text.startsWith('--', i + 1) ? '\\!' : '!'
		else out += ch
	}
	return out
}

/** `next`'s `unescapeTableCell`. */
function nextUnescapeTableCell(cell: string): string {
	let out = ''
	for (let i = 0; i < cell.length; i++) {
		const ch = cell[i]
		const next = cell[i + 1]
		if (ch === '\\' && next !== undefined && nextEscapedChars.has(next)) {
			out += next
			i++
			continue
		}
		const br = ch === '<' ? /^<br\s*\/?>/i.exec(cell.slice(i)) : null
		if (br) {
			out += '\n'
			i += br[0].length - 1
			continue
		}
		out += ch
	}
	return out
}

/** `next`'s `hasMarkdown`. */
const nextHasMarkdown = (text: string) => /\[\[|\]\(|[*_~=`]{1,2}\S|(^|\s)#[^\s#]|\{\{|https?:\/\/|<[a-z]/i.test(text)

/** A small seeded generator (mulberry32), so a failure names the same string every run. */
function seeded(seed: number): () => number {
	let state = seed
	return () => {
		state = (state + 0x6d2b79f5) | 0
		let t = Math.imul(state ^ (state >>> 15), 1 | state)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** The characters the table escape, the Markdown decision and a quote's stored form turn on. */
const alphabet = ['\\', '\\', '|', '$', '%', '<', '!', '-', 'b', 'r', '>', '\n', '\r', 'a', ' ', '/', '_', '*', '[', ']', '#', '&', ';', 'l', 't', '=', "'", '{', '}', '`', '~']

/** `count` strings of 1 to 10 characters from `alphabet`. */
function strings(count: number, seed: number): string[] {
	const next = seeded(seed)
	return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(next() * 10) }, () => alphabet[Math.floor(next() * alphabet.length)]).join(''))
}

describe('a cell without a source is exactly as on next', () => {
	const texts = strings(5000, 20261213)

	test('its table escape, read back, and its Markdown decision', () => {
		const differ = texts.filter(
			(text) =>
				escapeTableCell(text) !== nextEscapeTableCell(text) ||
				unescapeTableCell(escapeTableCell(text)) !== nextUnescapeTableCell(nextEscapeTableCell(text)) ||
				hasMarkdown(text) !== nextHasMarkdown(text)
		)
		expect(differ).toEqual([])
	})

	test('reading its block line changes nothing (no quote rule touches it)', () => {
		for (const text of texts) {
			const sheet = spreadsheetWith({ A1: text })
			const [cell] = sheet.cells
			expect(withEscapedQuote(cell)).toBe(cell)
		}
		const sheet = spreadsheetWith(Object.fromEntries(texts.slice(0, 500).map((text, i) => [`A${i + 1}`, text])))
		expect(parseSheet(serializeSheet(sheet)).cells.map((cell) => cell.input)).toEqual(sheet.cells.map((cell) => cell.input))
	})

	test('its copy carries no quote marker', () => {
		const html = toHtmlTable([texts.slice(0, 50)])
		expect([html.startsWith('<table>'), html.includes('data-oxidian-quote')]).toEqual([true, false])
	})
})
