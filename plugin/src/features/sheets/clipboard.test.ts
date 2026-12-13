import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { escapeQuoted } from '../pdf/core/markdown-escape'
import {
	escapeTableCell,
	parseColor,
	parseHtmlTable,
	parseHtmlTableCells,
	parseMarkdownTable,
	parseTsv,
	toHtmlTable,
	toMarkdownTable,
	toTsv,
	unescapeTableCell,
	type HtmlParser
} from './clipboard'

const parser = new new Window().DOMParser() as unknown as HtmlParser

describe('tab-separated text', () => {
	test('rows and cells, with a trailing line end ignored', () => {
		expect(parseTsv('a\tb\r\n1\t2\r\n')).toEqual([
			['a', 'b'],
			['1', '2']
		])
		expect(parseTsv('a\t\tc')).toEqual([['a', '', 'c']])
		expect(parseTsv('')).toEqual([])
	})

	test('quoted cells keep tabs, line breaks and quotes', () => {
		expect(parseTsv('"two\nlines"\t"a\tb"\t"say ""hi"""')).toEqual([['two\nlines', 'a\tb', 'say "hi"']])
	})

	test('a stray quote from plain text is just a quote', () => {
		expect(parseTsv('5" screen\tok')).toEqual([['5" screen', 'ok']])
		expect(parseTsv('"open\tquote\nnext')).toEqual([
			['"open', 'quote'],
			['next']
		])
	})

	test('written the way Sheets copies, and read back the same', () => {
		const rows = [
			['plain', 'two\nlines', 'tab\there'],
			['say "hi"', '', '3.5']
		]
		const text = toTsv(rows)
		expect(text).toBe('plain\t"two\nlines"\t"tab\there"\n"say ""hi"""\t\t3.5')
		expect(parseTsv(text)).toEqual(rows)
	})
})

describe('HTML tables', () => {
	test('a Google Sheets copy', () => {
		const html =
			'<meta charset="utf-8"><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}--></style>' +
			'<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none">' +
			'<colgroup><col width="100"/><col width="100"/></colgroup><tbody>' +
			'<tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;color:#000000;">Name</td>' +
			'<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-align:right;background-color:#ffff00;">12.5</td></tr>' +
			'<tr style="height:21px;"><td style="color:#ff0000;font-style:italic;">a<br>b</td><td></td></tr>' +
			'</tbody></table></google-sheets-html-origin>'
		expect(parseHtmlTableCells(html, parser)).toEqual([
			[{ text: 'Name', style: { bold: true } }, { text: '12.5', style: { fill: '#ffff00' } }],
			[{ text: 'a\nb', style: { italic: true, color: '#ff0000' } }, { text: '' }]
		])
	})

	test('an Excel-like copy: whitespace from the HTML source collapses, tags give bold and strike', () => {
		const html = `<html><body><table>
			<tr>
				<td>  first
					cell  </td>
				<td><b>all bold</b></td>
				<td><b>half</b> bold</td>
				<td><s>gone</s></td>
			</tr>
		</table></body></html>`
		expect(parseHtmlTableCells(html, parser)).toEqual([
			[{ text: 'first cell' }, { text: 'all bold', style: { bold: true } }, { text: 'half bold' }, { text: 'gone', style: { strike: true } }]
		])
	})

	test('an inline style wins over the tag, as in Google Docs copies', () => {
		const html = '<b style="font-weight:normal"><table><tr><td>x</td></tr></table></b>'
		expect(parseHtmlTableCells(html, parser)).toEqual([[{ text: 'x' }]])
	})

	test('white-space: pre keeps spaces and line breaks', () => {
		const html = '<table><tr><td style="white-space:pre-wrap">a  b\nc</td></tr></table>'
		expect(parseHtmlTable(html, parser)).toEqual([['a  b\nc']])
	})

	test('merged cells take one cell and leave the rest empty', () => {
		const html = '<table><tr><td colspan="2">wide</td><td rowspan="2">tall</td></tr><tr><td>a</td><td>b</td></tr></table>'
		expect(parseHtmlTable(html, parser)).toEqual([
			['wide', '', 'tall'],
			['a', 'b', '']
		])
	})

	test('a huge colspan is capped', () => {
		const rows = parseHtmlTable('<table><tr><td colspan="999999999">x</td></tr></table>', parser)!
		expect(rows[0]).toHaveLength(1000)
	})

	test('a table nested in a cell belongs to the cell', () => {
		const html = '<table><tr><td>outer<table><tr><td>inner</td></tr></table></td><td>2</td></tr></table>'
		expect(parseHtmlTable(html, parser)).toEqual([['outer\ninner', '2']])
	})

	test('no table: null', () => {
		expect(parseHtmlTable('<p>just text</p>', parser)).toBeNull()
	})

	test('written as a table with line breaks, and read back the same', () => {
		const rows = [
			['a & b', '<tag>'],
			['two\nlines', '"q"']
		]
		const html = toHtmlTable(rows)
		expect(html).toBe('<table data-oxidian-sheet><thead><tr><th style="font-weight: normal">a &amp; b</th><th style="font-weight: normal">&lt;tag&gt;</th></tr></thead><tbody><tr><td>two<br>lines</td><td>&quot;q&quot;</td></tr></tbody></table>')
		expect(parseHtmlTable(html, parser)).toEqual(rows)
	})

	test('the first row is a header row (a note pastes it as the Markdown table’s header), not pasted bold', () => {
		const cells = parseHtmlTableCells(toHtmlTable([['Month', 'Cost'], ['Jan', '300']]), parser)!
		expect(cells[0].map((c) => c.text)).toEqual(['Month', 'Cost'])
		expect(cells[0].some((c) => c.style?.bold)).toBe(false)
		expect(toHtmlTable([['Month', 'Cost']])).toContain('<thead>')
	})

	test('colours', () => {
		expect(parseColor('#ABC')).toBe('#aabbcc')
		expect(parseColor('rgb(255, 0, 16)')).toBe('#ff0010')
		expect(parseColor('rgba(0,0,0,0)')).toBeNull()
		expect(parseColor('white')).toBe('#ffffff')
		expect(parseColor('papayawhip')).toBeNull()
		// A see-through colour keeps its opacity, to the nearest whole percent; 99.5% and up is solid.
		expect([parseColor('rgba(255, 0, 0, 0.5)'), parseColor('rgb(0 128 255 / 25%)'), parseColor('rgba(0,0,0,0.333)'), parseColor('rgba(1,2,3,0.996)'), parseColor('rgba(1,2,3,0.004)')]).toEqual(['#ff0000/50', '#0080ff/25', '#000000/33', '#010203', null])
	})
})

describe('Markdown tables', () => {
	test('a GFM table with alignments', () => {
		expect(parseMarkdownTable('| Name | Amount | Note |\n| :--- | ---: | :-: |\n| Rent | 500 | monthly |\n| Food | 200 | |')).toEqual({
			rows: [
				['Name', 'Amount', 'Note'],
				['Rent', '500', 'monthly'],
				['Food', '200', '']
			],
			align: ['left', 'right', 'center']
		})
	})

	test('outer pipes are optional; rows are padded or cut to the header', () => {
		expect(parseMarkdownTable('a | b\n--|--\n1\n1 | 2 | 3')?.rows).toEqual([
			['a', 'b'],
			['1', ''],
			['1', '2']
		])
	})

	test('escaped pipes, links with aliases, maths escapes and line breaks', () => {
		const table = parseMarkdownTable('| x |\n| - |\n| a \\| b |\n| [[Note\\|alias]] |\n| \\$5 |\n| one<br>two |\n| `code` |')!
		expect(table.rows.map((r) => r[0])).toEqual(['x', 'a | b', '[[Note|alias]]', '$5', 'one\ntwo', '`code`'])
	})

	test('blank lines around it are fine, CRLF too', () => {
		expect(parseMarkdownTable('\n\n| a |\r\n| --- |\r\n| 1 |\n\n')?.rows).toEqual([['a'], ['1']])
	})

	test('not a table: null', () => {
		expect(parseMarkdownTable('just text')).toBeNull()
		expect(parseMarkdownTable('a\tb\n1\t2')).toBeNull()
		expect(parseMarkdownTable('| a | b |\n| 1 | 2 |')).toBeNull()
		expect(parseMarkdownTable('| a | b |\n| --- |')).toBeNull()
		expect(parseMarkdownTable('| a |\n| --- |\n| 1 |\n\nAfter the table')).toBeNull()
		expect(parseMarkdownTable('Heading\n---')).toBeNull()
	})

	test('written with the first row as header, and read back the same', () => {
		const rows = [
			['Item', 'Price'],
			['a | b', '$5'],
			['two\nlines', '']
		]
		const text = toMarkdownTable(rows, [undefined, 'right'])
		expect(text).toBe('| Item | Price |\n| --- | --: |\n| a \\| b | \\$5 |\n| two<br>lines |  |')
		expect(parseMarkdownTable(text)).toEqual({ rows, align: [undefined, 'right'] })
		expect(toMarkdownTable([])).toBe('')
	})

	test('ragged rows are padded', () => {
		expect(toMarkdownTable([['a'], ['1', '2']])).toBe('| a |  |\n| --- | --- |\n| 1 | 2 |')
	})
})

describe('escaping a table cell', () => {
	test('what would break a table or an Obsidian note is escaped', () => {
		expect(escapeTableCell('a|b')).toBe('a\\|b')
		expect(escapeTableCell('$5 to $10')).toBe('\\$5 to \\$10')
		expect(escapeTableCell('50%% off')).toBe('50%\\% off')
		expect(escapeTableCell('<!-- x -->')).toBe('<\\!-- x -->')
		expect(escapeTableCell('a\r\nb\nc')).toBe('a<br>b<br>c')
		expect(escapeTableCell('literal <br> tag')).toBe('literal \\<br> tag')
		expect(escapeTableCell('**bold** [[link]] C:\\dir 50% <b>!')).toBe('**bold** [[link]] C:\\dir 50% <b>!')
	})

	test('the escaped text never holds a comment start, %% or an unescaped pipe', () => {
		const tricky = ['%%%', '<!--', '\\<!--', '\\|', '\\\\|', '\\$', '%\\%%']
		for (const text of tricky) {
			const escaped = escapeTableCell(text)
			expect(escaped).not.toContain('<!--')
			expect(escaped).not.toContain('%%')
			expect(escaped).not.toMatch(/(^|[^\\])(\\\\)*\|/)
		}
	})

	test('unescaping gives back exactly the text', () => {
		const texts = ['a|b', '\\\\', 'x\\', '%%%', '\\%%', '<!-- c -->', '\\<!--', '<br>', '\\<br>', '\\\\<br>', 'x\\\ny', '$5', 'a\nb', 'C:\\dir\\file', '`a|b`', '!<!--', '\\<b>', '\\\\<b>', 'a\\\\|b']
		for (const text of texts) expect({ text, back: unescapeTableCell(escapeTableCell(text)) }).toEqual({ text, back: text })
	})

	test('a `|` or `$` the text escapes already is written as it is, and read back unescaped: the same Markdown', () => {
		expect([escapeTableCell('\\|'), escapeTableCell('\\$5')]).toEqual(['\\|', '\\$5'])
		expect([unescapeTableCell('\\|'), unescapeTableCell('\\$5')]).toEqual(['|', '$5'])
	})

	test('escaped text keeps its escapes: a backslash is doubled only before a <br>', () => {
		// (Doubling the backslash of `\<img` would write a backslash and then live HTML.)
		expect(escapeTableCell('Results \\<img src="x"> shown')).toBe('Results \\<img src="x"> shown')
		expect(escapeTableCell('\\{\u200c\\{$x}} \\&#123; <\\% \\[sic\\] \\#tag \\`code\\`')).toBe('\\{\u200c\\{\\$x}} \\&#123; <\\% \\[sic\\] \\#tag \\`code\\`')
		expect(escapeTableCell('a \\$5 and \\\\$6')).toBe('a \\$5 and \\\\\\$6')
	})

	test('words escaped as a PDF quote’s are written with no live tag, `{{`, `<%`, `%%`, `<!--` or bare pipe', () => {
		const hostile = ['Results <img src="https://example.invalid/e.png"> shown', 'a {{$x}} and <%* tp.x %> and %% hid', '<!-- c --> |pipe| `code` ![](https://example.invalid/i.png)', 'C:\\dir\\<b>bold</b> \\\\<i>']
		for (const words of hostile) {
			const cell = escapeTableCell(escapeQuoted(words))
			expect({ words, live: [...cell.matchAll(/(?<!\\)((?:\\\\)*)<([A-Za-z/!?%][^\s>]*)/g)].map((m) => m[2]) }).toEqual({ words, live: [] })
			expect(cell).not.toMatch(/\{\{|<%|%%|<!--/)
			expect(cell).not.toMatch(/(^|[^\\])(\\\\)*\|/)
		}
	})
})

