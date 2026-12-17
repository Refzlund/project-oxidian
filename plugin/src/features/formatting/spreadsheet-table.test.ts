import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { toHtmlTable, type HtmlParser } from '../sheets/clipboard'
import { cellStyleParts, readCellPart, splitRuleParts } from './cell-look'
import { parseStyleText, styleText } from './marks'
import { classRules, declarations, excelCode, isSpreadsheetHtml, readBorder, readSpreadsheetTable, styledTableMarkdown, type StyledTable } from './spreadsheet-table'
import type { TextStyle } from './extended'

const parser = new new Window().DOMParser() as unknown as HtmlParser

/** Writes a table with marks numbered in order of first use, as `StyleWriter` would; returns it and its rules. */
function write(table: StyledTable): { markdown: string; rules: string[] } {
	const ids = new Map<string, number>()
	const markdown = styledTableMarkdown(table, (style) => {
		const text = styleText(style)
		if (!ids.has(text)) ids.set(text, ids.size + 1)
		const id = ids.get(text)!
		return [`<o-${id}>`, `</o-${id}>`]
	})
	return { markdown, rules: [...ids].map(([text, id]) => `o-${id}: ${text}`) }
}

const sheetsCell = (style: string, text: string, attrs = '') => `<td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;${style}"${attrs}>${text}</td>`
const sheetsHtml = (rows: string[]) =>
	'<meta charset="utf-8"><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style>' +
	'<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none"><tbody>' +
	rows.map((r) => `<tr style="height:21px;">${r}</tr>`).join('') +
	'</tbody></table>'
const json = (value: object) => JSON.stringify(value).replace(/"/g, '&quot;')

describe('cell parts of a rule', () => {
	test('each part reads, and writes back the same', () => {
		const text = 'red; fill yellow/40; border bottom thick #ff0000; align right; valign top; number "#,##0.00;[Red]-#,##0.00"; merge 2x3'
		const { style, unknown } = parseStyleText(text)
		expect(unknown).toEqual([])
		expect(style.cell).toEqual({
			fill: 'yellow/40',
			border: { bottom: { line: 'thick', color: '#ff0000' } },
			align: 'right',
			valign: 'top',
			number: '#,##0.00;[Red]-#,##0.00',
			merge: { cols: 2, rows: 3 }
		})
		expect(styleText(style)).toBe(text)
	})

	test('four equal sides are written as `border all`; others side by side', () => {
		const all = parseStyleText('border all thin').style
		expect(cellStyleParts(all)).toEqual(['border all thin'])
		const some = parseStyleText('border top thin; border left dashed blue').style
		expect(cellStyleParts(some)).toEqual(['border top thin', 'border left dashed blue'])
	})

	test('a quoted code keeps its spaces, quotes and semicolons', () => {
		const { style } = parseStyleText('number "0.00  \\"kr\\";-0"')
		expect(style.cell?.number).toBe('0.00  "kr";-0')
		expect(styleText(style)).toBe('number "0.00  \\"kr\\";-0"')
	})

	test('rules split at `;` outside quotes only', () => {
		expect(splitRuleParts('fill red; number "0;-0" ; ; align left')).toEqual(['fill red', 'number "0;-0"', 'align left'])
	})

	test('parts that are not quite right are kept as unknown, and change nothing', () => {
		for (const part of ['fill', 'fill none', 'fill red blue', 'border middle thin', 'border top wavy', 'border top thin notacolour', 'align justify', 'valign bottomish', 'number 0.00', 'number "a-->b"', 'merge 1x1', 'merge 0x2', 'merge 2x2000']) {
			const { style, unknown } = parseStyleText(part)
			expect(unknown).toEqual([part])
			expect(style.cell).toBeUndefined()
		}
	})

	test('`centre` reads as centre alignment and `×` as a merge', () => {
		const style: TextStyle = {}
		expect(readCellPart(style, 'align', 'centre')).toBe(true)
		expect(readCellPart(style, 'merge', '3×1')).toBe(true)
		expect(style.cell).toEqual({ align: 'center', merge: { cols: 3, rows: 1 } })
	})
})

describe('CSS read from clipboard HTML', () => {
	test('declarations keep `;` inside quotes, and the values their case', () => {
		const css = declarations('mso-number-format:"\\#\\,\\#\\#0\\.00\\;\\[Red\\]";Color : Red ;background:#FFFF00')
		expect(css.get('mso-number-format')).toBe('"\\#\\,\\#\\#0\\.00\\;\\[Red\\]"')
		expect(css.get('color')).toBe('Red')
		expect(css.get('background')).toBe('#FFFF00')
	})

	test('Excel class rules are read, element rules are not', () => {
		const rules = classRules('<!--td {border:none; color:black}\n.xl65\n\t{mso-number-format:Percent;\n\tbackground:yellow;}\ntd.xl66, .xl67 {font-weight:700}-->')
		expect([...rules.keys()]).toEqual(['xl65', 'xl66', 'xl67'])
		expect(rules.get('xl65')?.get('background')).toBe('yellow')
	})

	test('Excel number formats unescaped, its names looked up', () => {
		expect(excelCode('"\\#\\,\\#\\#0\\.00\\ \\"kr\\""')).toBe('#,##0.00 "kr"')
		expect(excelCode('Percent')).toBe('0.00%')
		expect(excelCode('General')).toBeUndefined()
		expect(excelCode('"Short Date"')).toBe('yyyy-mm-dd')
	})

	test('border widths become lines; black, transparent and none are not colours', () => {
		expect(readBorder('1px solid #000000')).toEqual({ line: 'thin' })
		expect(readBorder('.5pt solid windowtext')).toEqual({ line: 'thin' })
		expect(readBorder('2px solid #ff0000')).toEqual({ line: 'medium', color: '#ff0000' })
		expect(readBorder('2.0pt solid red')).toEqual({ line: 'thick', color: '#ff0000' })
		expect(readBorder('1px dashed rgb(0, 0, 255)')).toEqual({ line: 'dashed', color: '#0000ff' })
		expect(readBorder('1px solid transparent')).toBeNull()
		expect(readBorder('none')).toBeNull()
	})
})

describe('which HTML is a spreadsheet', () => {
	test('Sheets, Excel, LibreOffice and Oxidian are; a web page table is not', () => {
		expect(isSpreadsheetHtml(sheetsHtml(['<td>a</td>']))).toBe(true)
		expect(isSpreadsheetHtml('<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table><tr><td>a</td></tr></table>')).toBe(true)
		expect(isSpreadsheetHtml('<meta name="generator" content="LibreOffice 7.6"><table><tr><td>a</td></tr></table>')).toBe(true)
		expect(isSpreadsheetHtml(`<table><tr><td data-oxidian-cell="${json({})}">a</td></tr></table>`)).toBe(true)
		expect(isSpreadsheetHtml('<table><tr><td>a</td></tr></table>')).toBe(false)
		expect(isSpreadsheetHtml('<p>google-sheets-html-origin</p>')).toBe(false)
	})
})

describe('reading Google Sheets cells', () => {
	const html = sheetsHtml([
		sheetsCell('font-weight:bold;', 'Item') + sheetsCell('font-weight:bold;', 'Amount'),
		sheetsCell('background-color:#ffff00;border-bottom:2px solid #ff0000;color:#000000;', 'Rent', ` data-sheets-value="${json({ 1: 2, 2: 'Rent' })}"`) +
			sheetsCell('text-align:right;', '1,234.50 kr', ` data-sheets-value="${json({ 1: 3, 3: 1234.5 })}" data-sheets-numberformat="${json({ 1: 2, 2: '#,##0.00 "kr"', 3: 1 })}"`),
		sheetsCell('color:#0000ff;font-style:italic;', 'Food') + sheetsCell('', '50', ` data-sheets-value="${json({ 1: 3, 3: 50 })}"`)
	])

	test('the table: emphasis as Markdown, numbers as typed with their format, the right column aligned in the alignment row', () => {
		const { markdown, rules } = write(readSpreadsheetTable(html, parser)!)
		expect(markdown).toBe(
			['| **Item** | <o-1>**Amount**</o-1> |', '| --- | --: |', '| <o-2>Rent</o-2> | <o-3>1234.5</o-3> |', '| <o-4>*Food*</o-4> | 50 |'].join('\n')
		)
		expect(rules).toEqual(['o-1: align left', 'o-2: fill #ffff00; border bottom medium #ff0000', 'o-3: number "#,##0.00 \\"kr\\""', 'o-4: #0000ff'])
	})

	test('defaults written on every cell (black text, bottom alignment, the gridlines) give no look', () => {
		const table = readSpreadsheetTable(sheetsHtml([sheetsCell('color:#000000;background-color:#ffffff;', 'plain')]), parser)!
		expect(table.rows[0][0]).toEqual({ text: 'plain' })
	})

	test('merged cells: one cell spanning, the cells it covers left empty', () => {
		const merged = sheetsHtml([
			'<td colspan="2" rowspan="2" style="background-color:#00ff00;">big</td><td>c</td>',
			'<td>f</td>',
			'<td>g</td><td>h</td><td>i</td>'
		])
		const { markdown, rules } = write(readSpreadsheetTable(merged, parser)!)
		expect(markdown).toBe(['| <o-1>big</o-1> |  | c |', '| --- | --- | --- |', '|  |  | f |', '| g | h | i |'].join('\n'))
		expect(rules).toEqual(['o-1: fill #00ff00; merge 2x2'])
	})

	test('a date keeps the text as shown: its value is a serial number other apps would show', () => {
		const table = readSpreadsheetTable(sheetsHtml([sheetsCell('', '2026-12-11', ` data-sheets-value="${json({ 1: 3, 3: 46367 })}" data-sheets-numberformat="${json({ 1: 5, 2: 'yyyy-mm-dd', 3: 1 })}"`)]), parser)!
		expect(table.rows[0][0].text).toBe('2026-12-11')
		expect(table.rows[0][0].style?.cell?.number).toBeUndefined()
	})

	test('a number without a format keeps the text as shown, so float noise never shows', () => {
		const table = readSpreadsheetTable(sheetsHtml([sheetsCell('', '0.3', ` data-sheets-value="${json({ 1: 3, 3: 0.1 + 0.2 })}"`)]), parser)!
		expect(table.rows[0][0].text).toBe('0.3')
	})

	test('a format that shows the number as typed anyway is left out', () => {
		const table = readSpreadsheetTable(sheetsHtml([sheetsCell('', '7', ` data-sheets-value="${json({ 1: 3, 3: 7 })}" data-sheets-numberformat="${json({ 1: 2, 2: '0', 3: 1 })}"`)]), parser)!
		expect(table.rows[0][0].style?.cell?.number).toBeUndefined()
	})

	test('text that looks like a mark is escaped, so it stays text', () => {
		const { markdown } = write(readSpreadsheetTable(sheetsHtml(['<td>&lt;o-1&gt;x&lt;/o-1&gt;</td>']), parser)!)
		expect(markdown.split('\n')[0]).toBe('| \\<o-1>x\\</o-1> |')
	})

	test('text that looks like a comment anchor is escaped too, so it never anchors a thread', () => {
		const { markdown } = write(readSpreadsheetTable(sheetsHtml(['<td>&lt;oc-k3a9x2m1&gt;x&lt;/oc-k3a9x2m1&gt;</td>']), parser)!)
		expect(markdown.split('\n')[0]).toBe('| \\<oc-k3a9x2m1>x\\</oc-k3a9x2m1> |')
	})

	test("a cell's comment anchors are written around all of it, outside its mark; a malformed id is left out", () => {
		const table: StyledTable = { rows: [[{ text: 'a', style: { color: 'red' }, anchors: ['k3a9x2m1', 'zz00aa11'] }, { text: 'b', anchors: ['not an id'] }]], align: [undefined, undefined] }
		expect(write(table).markdown.split('\n')[0]).toBe('| <oc-k3a9x2m1><oc-zz00aa11><o-1>a</o-1></oc-zz00aa11></oc-k3a9x2m1> | b |')
	})
})

describe('reading Excel cells', () => {
	test('looks from its style block, values from `x:num`, named colours and pt borders', () => {
		const html =
			'<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style><!--td {border:none; color:windowtext;}\n' +
			'.xl65 {background:yellow; mso-pattern:black none; font-weight:700; border-bottom:2.0pt solid red;}\n' +
			'.xl66 {mso-number-format:"\\#\\,\\#\\#0\\.00"; text-align:center;}\n--></style></head><body><table>' +
			'<tr><td class=xl65>Total</td><td class=xl66 x:num="1234.5">1,234.50</td></tr></table></body></html>'
		const { markdown, rules } = write(readSpreadsheetTable(html, parser)!)
		// (A one-row table's alignment goes in its alignment row: there's no body to say otherwise.)
		expect(markdown).toBe(['| <o-1>**Total**</o-1> | <o-2>1234.5</o-2> |', '| --- | :-: |'].join('\n'))
		expect(rules).toEqual(['o-1: fill #ffff00; border bottom thick #ff0000', 'o-2: number "#,##0.00"'])
	})
})

describe('reading an Oxidian sheet’s cells', () => {
	test('`data-oxidian-cell` wins, keeping theme colours and the number as typed (alone in its column, a number lines up right in the alignment row)', () => {
		const cell = json({ style: { fill: 'red', color: 'blue', bold: true, border: { top: { style: 'double', color: 'green' } } }, value: 0.25, code: '0%' })
		const html = `<table><tr><td data-oxidian-cell="${cell}" style="background-color:#ff0000">25%</td></tr></table>`
		const { markdown, rules } = write(readSpreadsheetTable(html, parser)!)
		expect(markdown.split('\n').slice(0, 2)).toEqual(['| <o-1>**0.25**</o-1> |', '| --: |'])
		expect(rules).toEqual(['o-1: blue; fill red; border top double green; number "0%"'])
	})

	test('a `data-oxidian-cell` that isn’t JSON is read from the HTML instead', () => {
		const html = '<table><tr><td data-oxidian-cell="{oops" style="background-color:#ff0000">x</td></tr></table>'
		expect(readSpreadsheetTable(html, parser)!.rows[0][0].style).toEqual({ cell: { fill: '#ff0000' } })
	})
})

describe('reading LibreOffice cells', () => {
	test('`sdval` is the value and `sdnum`’s third part its format', () => {
		const html = '<meta name="generator" content="LibreOffice 7.6"><table><tr><td sdval="1234.5" sdnum="1033;0;#,##0.00">1,234.50</td><td sdval="3" sdnum="1033;0;General">3</td></tr></table>'
		const { markdown, rules } = write(readSpreadsheetTable(html, parser)!)
		expect(markdown.split('\n').slice(0, 2)).toEqual(['| <o-1>1234.5</o-1> | 3 |', '| --: | --: |'])
		expect(rules).toEqual(['o-1: number "#,##0.00"'])
	})
})

describe('cells copied from an Oxidian sheet, end to end', () => {
	test('what the sheet puts on the clipboard (`toHtmlTable`) pastes with its looks, number and merge', () => {
		const html = toHtmlTable(
			[
				['Item', 'Amount'],
				['Rent', '1,234.50'],
				['Total', '']
			],
			[],
			[
				[undefined, undefined],
				[{ style: { fill: 'yellow', border: { bottom: { style: 'thick', color: 'red' } } } }, { value: 1234.5, code: '#,##0.00', style: { align: 'right' } }],
				[{ colspan: 2, style: { color: 'blue', align: 'center' } }, { covered: true }]
			]
		)
		expect(isSpreadsheetHtml(html)).toBe(true)
		const { markdown, rules } = write(readSpreadsheetTable(html, parser)!)
		// (The amounts' column is right-aligned in the alignment row; its header keeps lining up left.)
		expect(markdown).toBe(['| Item | <o-1>Amount</o-1> |', '| --- | --: |', '| <o-2>Rent</o-2> | <o-3>1234.5</o-3> |', '| <o-4>Total</o-4> |  |'].join('\n'))
		expect(rules).toEqual(['o-1: align left', 'o-2: fill yellow; border bottom thick red', 'o-3: number "#,##0.00"', 'o-4: blue; align center; merge 2x1'])
	})
})

describe('cells copied from an Oxidian sheet with `#hex` colours', () => {
	// Mutant killed: a hex colour's opacity lost between the copy's JSON and the note's rule.
	test('a fill and text colour with opacities paste into a note as they were', () => {
		const html = toHtmlTable([['a'], ['x']], [], [[undefined], [{ style: { fill: '#ef4444/40', color: '#3b82f6/60' } }]])
		expect(write(readSpreadsheetTable(html, parser)!).rules).toEqual(['o-1: #3b82f6/60; fill #ef4444/40'])
	})
})

describe('what the reader refuses', () => {
	test('a `data-oxidian-cell` from anywhere can’t write into the section: parts that don’t read are dropped', () => {
		const cell = json({ style: { color: 'x\n-->\nVISIBLE', align: 'weird', fill: 'red', border: { top: { style: 'wavy', color: 'x y' } } } })
		const style = readSpreadsheetTable(`<table><tr><td data-oxidian-cell="${cell}">a</td></tr></table>`, parser)!.rows[0][0].style
		expect(style).toEqual({ cell: { fill: 'red' } })
		expect(styleText(style!)).not.toContain('-->')
	})

	test('HTML with more than the table around it (an email, a web page) is not read as cells', () => {
		expect(readSpreadsheetTable('<google-sheets-html-origin><p>Hi Bob,</p><table><tr><td>a</td></tr></table>', parser)).toBeNull()
		expect(readSpreadsheetTable('<style>td{}</style><!--StartFragment--><table><tr><td>a</td></tr></table>\n', parser)).not.toBeNull()
	})

	test('text Sheets stored as text (`00123`) isn’t lined up as a number', () => {
		const table = readSpreadsheetTable(sheetsHtml([sheetsCell('', '00123', ` data-sheets-value="${json({ 1: 2, 2: '00123' })}"`) + sheetsCell('', '7')]), parser)!
		expect(table.rows[0][0].style).toBeUndefined()
		expect(table.align).toEqual([undefined, 'right'])
	})
})

describe('details the reader keeps', () => {
	test('a formatted number drops float noise from its value as typed', () => {
		const table = readSpreadsheetTable(sheetsHtml([sheetsCell('', '0.30', ` data-sheets-value="${json({ 1: 3, 3: 0.1 + 0.2 })}" data-sheets-numberformat="${json({ 1: 2, 2: '0.00', 3: 1 })}"`)]), parser)!
		expect(table.rows[0][0].text).toBe('0.3')
		expect(table.rows[0][0].style?.cell?.number).toBe('0.00')
	})

	test('top and middle alignment are kept; bottom, every source’s default, is not', () => {
		const table = readSpreadsheetTable(sheetsHtml([sheetsCell('vertical-align:top;', 'a') + sheetsCell('vertical-align:middle;', 'b') + sheetsCell('', 'c')]), parser)!
		expect(table.rows[0].map((c) => c.style?.cell?.valign)).toEqual(['top', 'middle', undefined])
	})

	test('LibreOffice’s `Standard` format is no format', () => {
		const html = '<meta name="generator" content="LibreOffice"><table><tr><td sdval="2" sdnum="1033;0;Standard">2</td></tr></table>'
		expect(readSpreadsheetTable(html, parser)!.rows[0][0].style?.cell?.number).toBeUndefined()
	})

	test('Excel recognised by its ProgId alone', () => {
		expect(isSpreadsheetHtml('<meta name=ProgId content=Excel.Sheet><table><tr><td>a</td></tr></table>')).toBe(true)
	})

	test('an unclosed quote in a hand-written rule doesn’t swallow the parts after it', () => {
		expect(splitRuleParts('red; font "Comic; underline')).toEqual(['red', 'font "Comic', 'underline'])
	})
})

describe('Excel’s spill-over and odd clipboard data', () => {
	test('`mso-ignore: colspan` (text spilling over empty cells) is no merge', () => {
		const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table><tr><td colspan=3 style="mso-ignore:colspan;background:yellow">Quarterly report</td></tr><tr><td>a</td><td>b</td><td>c</td></tr></table></html>'
		const table = readSpreadsheetTable(html, parser)!
		expect(table.rows[0][0].style).toEqual({ cell: { fill: '#ffff00' } })
		expect(table.rows[1].map((c) => c.text)).toEqual(['a', 'b', 'c'])
	})

	test('a `data-oxidian-cell` number code that isn’t text is ignored, not a crash', () => {
		const cell = json({ value: 1, code: 5 })
		expect(readSpreadsheetTable(`<table><tr><td data-oxidian-cell="${cell}">1</td></tr></table>`, parser)!.rows[0][0].style?.cell?.number).toBeUndefined()
	})

	test('Excel’s `x:str` text that looks like a number isn’t lined up as one', () => {
		const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table><tr><td x:str>00123</td></tr></table></html>'
		expect(readSpreadsheetTable(html, parser)!.rows[0][0].style).toBeUndefined()
	})
})

describe('columns with an empty body', () => {
	test('a column whose body is empty lines up as its header does, with no marks for it', async () => {
		const { withColumnAlignment } = await import('./spreadsheet-table')
		const t = withColumnAlignment([
			[{ text: 'a', style: { cell: { align: 'center' } } }, { text: 'b', style: { cell: { align: 'right' } } }],
			[{ text: 'x', style: { cell: { align: 'center' } } }, { text: '' }]
		])
		expect(t.align).toEqual(['center', 'right'])
		expect(t.rows.flat().map((c) => c.style)).toEqual([undefined, undefined, undefined, undefined])
	})

	test('a table of only a header keeps its alignment', async () => {
		const { withColumnAlignment } = await import('./spreadsheet-table')
		const t = withColumnAlignment([[{ text: 'a', style: { cell: { align: 'center' } } }, { text: 'b' }]])
		expect(t.align).toEqual(['center', undefined])
		expect(t.rows[0][0].style).toBeUndefined()
	})
})
