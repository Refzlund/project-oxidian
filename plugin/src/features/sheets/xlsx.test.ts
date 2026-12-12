import { describe, expect, test } from 'bun:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { effectiveFormat } from './display'
import { Workbook } from './engine/workbook'
import { emptySpreadsheet, type CellData, type Spreadsheet } from './model'
import { readXlsx } from './xlsx-read'
import { writeXlsx } from './xlsx-write'
import { parseXml, child, children, attr } from './xlsx-xml'

/** A spreadsheet using every feature the xlsx round trip keeps, written the way the plugin writes it. */
function richSpreadsheet(): Spreadsheet {
	const spreadsheet = emptySpreadsheet()
	spreadsheet.sheets = [
		{
			sheet: 's1',
			name: 'Budget',
			order: 0,
			color: 'green',
			cols: { '0': 120, '2': 75 },
			rows: { '0': 30, '4': 21 },
			frozenRows: 1,
			frozenCols: 1,
			hiddenRows: [7],
			hiddenCols: [5],
			merges: ['D1:E2'],
			filter: { range: 'A1:C4', columns: {} }
		},
		{ sheet: 's2', name: 'Data 2', order: 1 }
	]
	spreadsheet.names = [{ name: 'Totals', range: 'Budget!B1:B3' }]
	const cell = (sheet: string, address: string, rest: Partial<CellData>): CellData => ({ sheet, cell: address, ...rest })
	spreadsheet.cells = [
		cell('s1', 'A1', { input: 'Item', style: { bold: true, italic: true, underline: true, strike: true, color: 'red', fill: 'yellow', align: 'center', valign: 'middle', wrap: true } }),
		cell('s1', 'B1', { input: '12' }),
		cell('s1', 'C1', { input: '=B1*2', style: { border: { bottom: { style: 'double', color: 'blue' }, left: { style: 'thin' } } } }),
		cell('s1', 'D1', { input: 'merged', style: { fill: '#123abc', color: '#fedcba' } }),
		cell('s1', 'A2', { input: '12%' }),
		cell('s1', 'B2', { input: '2026-12-10' }),
		cell('s1', 'C2', { input: '2026-12-10 13:45:30' }),
		cell('s1', 'A3', { input: '$1,234.50' }),
		cell('s1', 'B3', { input: '1,234.50' }),
		cell('s1', 'C3', { input: "'0042" }),
		cell('s1', 'A4', { input: 'TRUE' }),
		cell('s1', 'B4', { input: '=1/0' }),
		cell('s1', 'D3', { input: '=SEQUENCE(2, 2)' }),
		cell('s1', 'A5', { input: '1234.5678', format: { kind: 'number', decimals: 3, grouping: true } }),
		cell('s1', 'B5', { input: '50.0%' }),
		cell('s1', 'C5', { input: '99', format: { kind: 'currency', currency: 'DKK', decimals: 2 } }),
		cell('s1', 'A6', { input: '45000', format: { kind: 'scientific', decimals: 3 } }),
		cell('s1', 'B6', { input: '30:00:00' }),
		cell('s1', 'C6', { input: '0.5', format: { kind: 'number', decimals: 1, grouping: false } }),
		cell('s1', 'D6', { input: 'say "hi" & <bye>' }),
		cell('s1', 'A7', { input: '=XLOOKUP(B1, B1:B3, A1:A3)' }),
		cell('s1', 'B7', { input: "=SUM('Data 2'!A1:A2)" }),
		cell('s1', 'C7', { input: '=TODAY()' }),
		cell('s1', 'A8', { input: '=Totals' }),
		// Custom codes go out verbatim and come back as themselves (dates and durations still typed).
		cell('s1', 'A9', { input: '-1234.5', format: { kind: 'custom', code: '#,##0.00;[Red]-#,##0.00' } }),
		cell('s1', 'B9', { input: '2026-12-10', format: { kind: 'custom', code: 'dddd d mmmm' } }),
		cell('s1', 'C9', { input: 'ten', format: { kind: 'custom', code: '@" units"' } }),
		cell('s1', 'D9', { input: '0.375', format: { kind: 'custom', code: '# ?/8' } }),
		cell('s1', 'A10', { input: '36:00:00', format: { kind: 'custom', code: '[h]:mm' } }),
		cell('s1', 'B10', { input: '5', format: { kind: 'custom', code: '"kr "#,##0;;"–"' } }),
		cell('s2', 'A1', { input: '5' }),
		cell('s2', 'A2', { input: '  spaced  ' })
	]
	return spreadsheet
}

/** The spreadsheet written to xlsx with its calculated values, and read back. */
function roundTrip(spreadsheet: Spreadsheet) {
	const written = writeXlsx(spreadsheet, new Workbook(spreadsheet, undefined, { now: () => new Date(Date.UTC(2026, 11, 10)) }))
	return { written, read: readXlsx(written.bytes) }
}

/** Cells in a fixed order, for comparing. */
const sorted = (cells: CellData[]) => [...cells].sort((a, b) => (a.sheet + a.cell < b.sheet + b.cell ? -1 : 1))

describe('xlsx round trip', () => {
	test('a spreadsheet comes back as it was written: values, formulas, formats, styles and layout', () => {
		const original = richSpreadsheet()
		const { written, read } = roundTrip(original)
		expect(written.report).toEqual([])
		expect(read.report).toEqual([])
		expect(read.spreadsheet.sheets).toEqual(original.sheets)
		expect(read.spreadsheet.names).toEqual(original.names)
		expect(sorted(read.spreadsheet.cells)).toEqual(sorted(original.cells))
	})

	test('the values calculate the same after the round trip', () => {
		const original = richSpreadsheet()
		const now = { now: () => new Date(Date.UTC(2026, 11, 10)) }
		const before = new Workbook(original, undefined, now)
		const after = new Workbook(roundTrip(original).read.spreadsheet, undefined, now)
		for (let row = 0; row < 8; row++) for (let col = 0; col < 5; col++) expect(after.value('s1', row, col)).toEqual(before.value('s1', row, col))
	})

	test('formulas Excel can’t calculate go out as values, and the report names them', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '=$tax * 2' },
			{ sheet: 's1', cell: 'A2', input: '=COUNTUNIQUE(B1:B3)' },
			{ sheet: 's1', cell: 'A3', input: '=SUM(B2:B)' },
			{ sheet: 's1', cell: 'B1', input: '4' },
			{ sheet: 's1', cell: 'B2', input: '4' }
		]
		const values = new Workbook(spreadsheet, { variable: (name) => (name === 'tax' ? 0.25 : undefined), reference: () => null })
		const written = writeXlsx(spreadsheet, values)
		expect(written.report).toEqual(['“Sheet 1”: 3 formulas Excel can’t calculate went in as their values (A1, A2, A3).'])
		const back = readXlsx(written.bytes).spreadsheet.cells
		expect(back.find((c) => c.cell === 'A1')?.input).toBe('0.5')
		expect(back.find((c) => c.cell === 'A2')?.input).toBe('1')
		expect(back.find((c) => c.cell === 'A3')?.input).toBe('4')
	})

	test('sheet names Excel can’t hold are changed, and formulas follow', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.sheets = [
			{ sheet: 's1', name: 'Q1: plan', order: 0 },
			{ sheet: 's2', name: 'Sum', order: 1 }
		]
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '3' },
			{ sheet: 's2', cell: 'A1', input: "='Q1: plan'!A1 + 1" }
		]
		const { written, read } = roundTrip(spreadsheet)
		expect(written.report).toEqual(['The sheet “Q1: plan” is called “Q1- plan” in Excel (Excel allows 31 characters, no [ ] : * ? / \\ and not “History”); formulas naming it follow, text inside INDIRECT doesn’t.'])
		expect(read.spreadsheet.sheets.map((s) => s.name)).toEqual(['Q1- plan', 'Sum'])
		expect(read.spreadsheet.cells.find((c) => c.sheet === 's2')?.input).toBe("='Q1- plan'!A1 + 1")
	})

	test('charts and filter conditions are reported as left out', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.sheets[0].filter = { range: 'A1:A3', columns: { '0': { hidden: ['x'] } } }
		spreadsheet.charts = [{ chart: 'c1', sheet: 's1', anchor: { cell: 'C1', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'bar', data: { range: 'A1:A3' } } as never }]
		expect(roundTrip(spreadsheet).written.report).toEqual(['“Sheet 1”: the filter’s conditions aren’t written; its range is.', 'Charts aren’t written to Excel files; their data is.'])
	})
})

describe('the written package', () => {
	test('has every part a minimal workbook needs, each declared in the content types', () => {
		const { written } = roundTrip(richSpreadsheet())
		const files = unzipSync(written.bytes)
		const parts = Object.keys(files)
		for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) {
			expect(parts).toContain(part)
		}
		const types = parseXml(strFromU8(files['[Content_Types].xml']))
		const overrides = children(types, 'Override').map((o) => attr(o, 'PartName'))
		for (const part of parts.filter((p) => p.endsWith('.xml') && p !== '[Content_Types].xml')) expect(overrides).toContain(`/${part}`)
		// Each part is well-formed enough to read back to its root.
		for (const part of parts) expect(parseXml(strFromU8(files[part])).name).not.toBe('#document')
	})

	test('a spill is an array formula over the cells it fills, each with its value', () => {
		const files = unzipSync(roundTrip(richSpreadsheet()).written.bytes)
		const sheet = parseXml(strFromU8(files['xl/worksheets/sheet1.xml']))
		const cells = children(child(sheet, 'sheetData'), 'row').flatMap((row) => children(row, 'c'))
		const anchor = cells.find((c) => attr(c, 'r') === 'D3')!
		expect(attr(child(anchor, 'f'), 't')).toBe('array')
		expect(attr(child(anchor, 'f'), 'ref')).toBe('D3:E4')
		const filled = cells.find((c) => attr(c, 'r') === 'E4')!
		expect(child(filled, 'f')).toBeUndefined()
		expect(child(filled, 'v')?.children).toEqual(['4'])
	})

	test('complex-number formulas: Excel 2013’s carry the prefix, those Excel lacks (and EXACTLY) go out as values', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: spreadsheet.sheets[0].sheet, cell: 'A1', input: '=IMSUM("3+4i", "1-i")' },
			{ sheet: spreadsheet.sheets[0].sheet, cell: 'A2', input: '=IMSINH("1+i")' },
			{ sheet: spreadsheet.sheets[0].sheet, cell: 'A3', input: '=IMLOG("8", 2)' },
			{ sheet: spreadsheet.sheets[0].sheet, cell: 'A4', input: '=EXACTLY(1/3)' }
		]
		const sheet = strFromU8(unzipSync(roundTrip(spreadsheet).written.bytes)['xl/worksheets/sheet1.xml'])
		expect(sheet).toContain('<f>IMSUM(&quot;3+4i&quot;, &quot;1-i&quot;)</f><v>4+3i</v>')
		expect(sheet).toContain('<f>_xlfn.IMSINH(&quot;1+i&quot;)</f>')
		expect(sheet).not.toContain('IMLOG')
		expect(sheet).not.toContain('EXACTLY')
	})

	test('matrix formulas: MUNIT carries Excel 2013’s prefix, the maths names Excel lacks go out as values', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: spreadsheet.sheets[0].sheet, cell: 'A1', input: '=MUNIT(2)' },
			{ sheet: spreadsheet.sheets[0].sheet, cell: 'D1', input: '=MDETERM({1,2;3,4})' },
			{ sheet: spreadsheet.sheets[0].sheet, cell: 'D2', input: '=DET({1,2;3,4})' },
			{ sheet: spreadsheet.sheets[0].sheet, cell: 'D3', input: '=EIGENVALUES({2,0;0,3})' }
		]
		const sheet = strFromU8(unzipSync(roundTrip(spreadsheet).written.bytes)['xl/worksheets/sheet1.xml'])
		expect(sheet).toContain('_xlfn.MUNIT(2)')
		expect(sheet).toContain('MDETERM({1,2;3,4})')
		expect(sheet).not.toContain('DET({')
		expect(sheet).not.toContain('EIGENVALUES')
	})

	test('newer functions carry Excel’s prefix', () => {
		const files = unzipSync(roundTrip(richSpreadsheet()).written.bytes)
		const sheet = strFromU8(files['xl/worksheets/sheet1.xml'])
		expect(sheet).toContain('<f>_xlfn.XLOOKUP(B1, B1:B3, A1:A3)</f>')
		expect(sheet).toContain('_xlfn.SEQUENCE(2, 2)')
	})
})

// ─── A workbook as Excel writes it ────────────────────────────────────────────────────────

const main = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const relType = (type: string) => `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}`

/** The parts of a small workbook written the way Excel 365 writes one, every one by hand. */
function excelParts(overrides: Record<string, string> = {}): Record<string, string> {
	return {
		'[Content_Types].xml':
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
		'_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="${relType('extended-properties')}" Target="docProps/app.xml"/><Relationship Id="rId1" Type="${relType('officeDocument')}" Target="xl/workbook.xml"/></Relationships>`,
		'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook ${main} xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x15"><fileVersion appName="xl" lastEdited="7" lowestEdited="7" rupBuild="27425"/><workbookPr defaultThemeVersion="166925"/><bookViews><workbookView xWindow="-110" yWindow="-110" windowWidth="25820" windowHeight="15500" activeTab="0"/></bookViews><sheets><sheet name="Sales #1" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="3" state="hidden" r:id="rId2"/><sheet name="Chart1" sheetId="4" r:id="rId6"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'Sales #1'!$A$1:$C$5</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">'Sales #1'!$A$1:$F$20</definedName><definedName name="Prices">'Sales #1'!$B$2:$B$5</definedName><definedName name="Rate">0.25</definedName></definedNames><calcPr calcId="191029"/></workbook>`,
		'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="${relType('theme')}" Target="theme/theme1.xml"/><Relationship Id="rId2" Type="${relType('worksheet')}" Target="worksheets/sheet2.xml"/><Relationship Id="rId1" Type="${relType('worksheet')}" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="rId6" Type="${relType('chartsheet')}" Target="chartsheets/sheet1.xml"/><Relationship Id="rId5" Type="${relType('sharedStrings')}" Target="sharedStrings.xml"/><Relationship Id="rId4" Type="${relType('styles')}" Target="styles.xml"/></Relationships>`,
		'xl/theme/theme1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="0E2841"/></a:dk2><a:lt2><a:srgbClr val="E8E8E8"/></a:lt2><a:accent1><a:srgbClr val="156082"/></a:accent1><a:accent2><a:srgbClr val="E97132"/></a:accent2><a:accent3><a:srgbClr val="196B24"/></a:accent3><a:accent4><a:srgbClr val="0F9ED5"/></a:accent4><a:accent5><a:srgbClr val="A02B93"/></a:accent5><a:accent6><a:srgbClr val="4EA72E"/></a:accent6><a:hlink><a:srgbClr val="467886"/></a:hlink><a:folHlink><a:srgbClr val="96607D"/></a:folHlink></a:clrScheme></a:themeElements></a:theme>`,
		'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet ${main}><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd;@"/><numFmt numFmtId="165" formatCode="#,##0.00\\ &quot;kr.&quot;"/><numFmt numFmtId="166" formatCode="[$€-2]\\ #,##0.00"/></numFmts><fonts count="3"><font><sz val="11"/><color theme="1"/><name val="Aptos Narrow"/><family val="2"/><scheme val="minor"/></font><font><b/><sz val="11"/><color theme="0"/><name val="Aptos Narrow"/><family val="2"/><scheme val="minor"/></font><font><i/><u val="double"/><sz val="11"/><color rgb="FFFF0000"/><name val="Aptos Narrow"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor theme="4"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.79998168889431442"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="medium"><color indexed="64"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="14" fontId="2" fillId="3" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
		'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst ${main} count="7" uniqueCount="6"><si><t>Product</t></si><si><t>Price</t></si><si><t>Sold</t></si><si><r><rPr><b/><sz val="11"/></rPr><t>Rich</t></r><r><t xml:space="preserve"> text</t></r><rPh sb="0" eb="1"><t>ignored</t></rPh></si><si><t>Line_x000D_break</t></si><si><t>12</t></si></sst>`,
		'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet ${main}><sheetPr filterMode="1"><tabColor rgb="FF00B050"/></sheetPr><dimension ref="A1:F6"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="B2" sqref="B2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="14.5" x14ac:dyDescent="0.35" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"/><cols><col min="1" max="1" width="18.81640625" customWidth="1"/><col min="2" max="3" width="10.6328125" customWidth="1"/><col min="5" max="5" width="8.7265625" hidden="1"/><col min="7" max="16384" width="8.7265625" style="1"/></cols><sheetData><row r="1" spans="1:6" ht="22.5" customHeight="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>1</v></c><c r="C1" s="1" t="s"><v>2</v></c><c r="D1" s="1" t="s"><v>3</v></c></row><row r="2" spans="1:6"><c r="A2" t="inlineStr"><is><t>Apples</t></is></c><c r="B2" s="3"><v>12.5</v></c><c r="C2"><v>3</v></c><c r="D2"><f>B2*C2</f><v>37.5</v></c><c r="E2" s="2"><v>46366</v></c><c r="F2"><f>_xlfn.SEQUENCE(2)</f><v>1</v></c></row><row r="3" spans="1:6" hidden="1"><c r="A3" t="s"><v>4</v></c><c r="B3" s="4"><v>8</v></c><c r="C3"><v>4</v></c><c r="D3"><f t="shared" ref="D3:D5" si="0">B3*C3</f><v>32</v></c><c r="E3" s="5"><v>46367</v></c><c r="F3"><v>2</v></c></row><row r="4" spans="1:6"><c r="A4" t="s"><v>5</v></c><c r="B4"><v>2</v></c><c r="C4"><v>5</v></c><c r="D4"><f t="shared" si="0"/><v>10</v></c><c r="E4" t="b"><v>1</v></c><c r="F4" t="e"><f>1/0</f><v>#DIV/0!</v></c></row><row r="5" spans="1:6"><c r="A5" t="str"><f>A2&amp;"!"</f><v>Apples!</v></c><c r="B5"><v>1</v></c><c r="C5" s="6"><v>0.125</v></c><c r="D5"><f t="shared" si="0"/><v>0.125</v></c><c r="E5" s="7"><v>46366.572916666664</v></c><c r="F5"><f>Table1[[#This Row],[Price]]*2</f><v>2</v></c></row><row r="6"><c r="A6"><f t="array" ref="A6:B7">TRANSPOSE(SEQUENCE(2))</f><v>1</v></c><c r="B6"><v>2</v></c><c r="C6"><f>SUM(Prices)</f><v>23.5</v></c><c r="D6"><f>Rate*2</f><v>0.5</v></c></row><row r="7"><c r="A7"><v>99</v></c><c r="B7"><v>99</v></c></row></sheetData><autoFilter ref="A1:C5"><filterColumn colId="0"><filters><filter val="Apples"/></filters></filterColumn></autoFilter><mergeCells count="1"><mergeCell ref="D1:E1"/></mergeCells><conditionalFormatting sqref="C2:C5"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>3</formula></cfRule></conditionalFormatting><hyperlinks><hyperlink ref="A2" r:id="rId1"/></hyperlinks><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`,
		'xl/worksheets/sheet2.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet ${main}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>note</t></is></c><c t="n"><v>7</v></c><c r="D1"><f>'Sales #1'!C2*2</f><v>6</v></c></row></sheetData></worksheet>`,
		...overrides
	}
}

/** The parts zipped into an `.xlsx`. */
const zip = (parts: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(parts).map(([path, text]) => [path, strToU8(text)])))

describe('reading a workbook Excel wrote', () => {
	const { spreadsheet, report } = readXlsx(zip(excelParts()))
	const cell = (sheet: string, address: string) => spreadsheet.cells.find((c) => c.sheet === sheet && c.cell === address)

	test('worksheets come in tab order; chart sheets are left out; names are made ours', () => {
		expect(spreadsheet.sheets.map((s) => [s.sheet, s.name, s.order])).toEqual([
			['s1', 'Sales -1', 0],
			['s2', 'Notes', 1]
		])
		expect(spreadsheet.names).toEqual([{ name: 'Prices', range: "'Sales -1'!B2:B5" }])
	})

	test('values: shared, rich and inline strings, numbers, booleans, errors, and text that reads as a number', () => {
		expect(cell('s1', 'A1')?.input).toBe('Product')
		expect(cell('s1', 'D1')?.input).toBe('Rich text')
		expect(cell('s1', 'A2')?.input).toBe('Apples')
		expect(cell('s1', 'A3')?.input).toBe('Line\rbreak')
		expect(cell('s1', 'A4')?.input).toBe("'12")
		expect(cell('s1', 'C2')?.input).toBe('3')
		expect(cell('s1', 'E4')?.input).toBe('TRUE')
		// A cell without an address follows the one before it.
		expect(cell('s2', 'B1')?.input).toBe('7')
	})

	test('formulas: plain, shared ones expanded per cell, prefixes dropped, array formulas spilling', () => {
		expect(cell('s1', 'D2')?.input).toBe('=B2*C2')
		expect(cell('s1', 'D3')?.input).toBe('=B3*C3')
		expect(cell('s1', 'D4')?.input).toBe('=B4*C4')
		expect(cell('s1', 'D5')?.input).toBe('=B5*C5')
		expect(cell('s1', 'F2')?.input).toBe('=SEQUENCE(2)')
		expect(cell('s1', 'F4')?.input).toBe('=1/0')
		expect(cell('s1', 'A5')?.input).toBe('=A2&"!"')
		expect(cell('s1', 'A6')?.input).toBe('=TRANSPOSE(SEQUENCE(2))')
		// The array formula's other cells are its result, not inputs.
		expect(cell('s1', 'B6')).toBeUndefined()
		expect(cell('s1', 'A7')).toBeUndefined()
		expect(cell('s1', 'C6')?.input).toBe('=SUM(Prices)')
		// Renamed sheets are followed into formulas.
		expect(cell('s2', 'D1')?.input).toBe("='Sales -1'!C2*2")
		// The spilled value under F2 is the formula's own result, which the file keeps as a plain value.
		expect(cell('s1', 'F3')?.input).toBe('2')
	})

	test('formulas the engine can’t calculate come in as their values and are reported', () => {
		expect(cell('s1', 'F5')?.input).toBe('2')
		expect(cell('s1', 'D6')?.input).toBe('0.5')
		expect(report).toContain('“Sales -1”: 2 formulas the engine can’t calculate came in as their values (F5, D6).')
	})

	test('number formats: dates come in typed, built-in formats map to kinds, a workbook’s own codes stay as they are', () => {
		// The file's own codes show exactly as in Excel; a date in one is still typed as a date.
		expect(cell('s1', 'E2')).toEqual({ sheet: 's1', cell: 'E2', input: '2026-12-10', format: { kind: 'custom', code: 'yyyy\\-mm\\-dd;@' } })
		expect(cell('s1', 'B2')).toEqual({ sheet: 's1', cell: 'B2', input: '12.5', format: { kind: 'custom', code: '#,##0.00\\ "kr."' } })
		expect(cell('s1', 'B3')).toEqual({ sheet: 's1', cell: 'B3', input: '8', format: { kind: 'custom', code: '[$€-2]\\ #,##0.00' } })
		expect(cell('s1', 'C5')?.input).toBe('12.50%')
		expect(cell('s1', 'E5')?.input).toBe('2026-12-10 13:45:00')
	})

	test('styles: fonts, theme fills with tints, borders and alignment', () => {
		expect(cell('s1', 'A1')?.style).toEqual({ bold: true, color: '#ffffff', fill: '#156082', border: { bottom: { style: 'medium' } }, align: 'center', valign: 'middle', wrap: true })
		const { fill, ...font } = cell('s1', 'E3')?.style ?? {}
		expect(font).toEqual({ italic: true, underline: true, color: '#ff0000' })
		// Excel shows accent 1 lighter 80 % as #c1e4f5; its own HLS arithmetic rounds a channel differently.
		const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
		channels(String(fill)).forEach((value, i) => expect(Math.abs(value - channels('#c1e4f5')[i])).toBeLessThanOrEqual(1))
	})

	test('layout: widths, heights, hidden lines, frozen panes, tab colour, merges and the filter’s range', () => {
		const sheet = spreadsheet.sheets[0]
		expect(sheet.cols).toEqual({ '0': 137, '1': 79, '2': 79 })
		expect(sheet.hiddenCols).toEqual([4])
		expect(sheet.rows).toEqual({ '0': 30 })
		expect(sheet.hiddenRows).toEqual([2])
		expect([sheet.frozenRows, sheet.frozenCols]).toEqual([1, 1])
		expect(sheet.color).toBe('#00b050')
		expect(sheet.merges).toEqual(['D1:E1'])
		expect(sheet.filter).toEqual({ range: 'A1:C5', columns: {} })
	})

	test('the report names everything else left behind', () => {
		expect(report).toEqual([
			'The sheet “Sales #1” is called “Sales -1” here (sheet names can’t hold | # ^ [ ] or \\); formulas naming it follow, text inside INDIRECT doesn’t.',
			'Names that aren’t one range on the workbook were left out: Rate.',
			'“Sales -1”: 2 formulas the engine can’t calculate came in as their values (F5, D6).',
			'“Sales -1”: Conditional formatting, links on cells (their text came along) and filter conditions (the filter’s range came along) didn’t come along.',
			'“Notes” was a hidden sheet; it shows here like the others.',
			'“Chart1” is a chart sheet or another kind of sheet, and was left out.',
			// TRANSPOSE(SEQUENCE(2)) is one row here, but Excel filled A6:B7 with it.
			'“Sales -1”: array formulas whose results here don’t fill the cells they filled in Excel, so the rest of those cells are empty (A6:B7).'
		])
	})

	test('1904 date system dates and ISO date cells come in as the right days', () => {
		const parts = excelParts({
			'xl/workbook.xml': excelParts()['xl/workbook.xml'].replace('<workbookPr ', '<workbookPr date1904="1" '),
			'xl/worksheets/sheet1.xml': `<worksheet ${main}><sheetData><row r="1"><c r="A1" s="2"><v>44904</v></c><c r="B1" t="d" s="2"><v>2026-12-10T00:00:00</v></c><c r="C1"><v>44904</v></c></row></sheetData></worksheet>`
		})
		const cells = readXlsx(zip(parts)).spreadsheet.cells.filter((c) => c.sheet === 's1')
		expect(cells.map((c) => c.input)).toEqual(['2026-12-10', '2026-12-10', '44904'])
	})

	test('a file that isn’t a workbook fails with a message saying so', () => {
		expect(() => readXlsx(strToU8('name,age\nAda,36'))).toThrow('isn’t a valid Excel (.xlsx) file')
		expect(() => readXlsx(zip({ 'readme.txt': 'hi' }))).toThrow('has no workbook')
	})
})

describe('fixes from review', () => {
	/** A workbook whose first sheet is `sheet`, with the fixture's styles (s="2" is a date format). */
	const withSheet = (sheet: string, extra: Record<string, string> = {}) => zip(excelParts({ 'xl/worksheets/sheet1.xml': `<worksheet ${main}><sheetData>${sheet}</sheetData></worksheet>`, ...extra }))

	test('a date followed through a chain of references deeper than the format lookup keeps its look', () => {
		// A1 reads A2, which reads A3 … down to A7, the date; every cell shows as a date in the file.
		const rows = ['<row r="1"><c r="A1" s="2"><f>A2</f><v>46366</v></c></row>']
		for (let r = 2; r <= 6; r++) rows.push(`<row r="${r}"><c r="A${r}" s="2"><f>A${r + 1}</f><v>46366</v></c></row>`)
		rows.push('<row r="7"><c r="A7" s="2"><v>46366</v></c></row>')
		const { spreadsheet } = readXlsx(withSheet(rows.join('')))
		const cells = new Map(spreadsheet.cells.filter((c) => c.sheet === 's1').map((c) => [c.cell, c]))
		const cellOf = (row: number, col: number) => cells.get(`${String.fromCharCode(65 + col)}${row + 1}`)
		for (let r = 1; r <= 7; r++) expect([r, effectiveFormat(cells.get(`A${r}`), cellOf)]).toEqual([r, { kind: 'custom', code: 'yyyy\\-mm\\-dd;@' }])
	})

	test('error values come in as errors, so ISNA sees them', () => {
		const { spreadsheet } = readXlsx(withSheet('<row r="1"><c r="A1" t="e"><v>#N/A</v></c><c r="B1" t="e"><v>#SPILL!</v></c><c r="C1"><f>ISNA(A1)</f><v>1</v></c></row>'))
		expect(spreadsheet.cells.filter((c) => c.sheet === 's1').map((c) => c.input)).toEqual(['=#N/A', '=#REF!', '=ISNA(A1)'])
		expect(new Workbook(spreadsheet).value('s1', 0, 2)).toBe(true)
	})

	test('sheets renamed into each other’s old names are renamed once, on reading and on writing', () => {
		const parts = excelParts({
			'xl/workbook.xml': excelParts()['xl/workbook.xml'].replace('<sheet name="Sales #1"', '<sheet name="A#B"').replace('<sheet name="Notes"', '<sheet name="A-B"'),
			'xl/worksheets/sheet1.xml': `<worksheet ${main}><sheetData><row r="1"><c r="A1"><f>'A#B'!B1+'A-B'!B1</f><v>0</v></c></row></sheetData></worksheet>`
		})
		const { spreadsheet } = readXlsx(zip(parts))
		expect(spreadsheet.sheets.map((s) => s.name)).toEqual(['A-B', 'A-B 2'])
		expect(spreadsheet.cells.find((c) => c.cell === 'A1' && c.sheet === 's1')?.input).toBe("='A-B'!B1+'A-B 2'!B1")

		const ours = emptySpreadsheet()
		ours.sheets = [
			{ sheet: 's1', name: 'A/B', order: 0 },
			{ sheet: 's2', name: 'A-B', order: 1 }
		]
		ours.cells = [{ sheet: 's1', cell: 'A1', input: "='A/B'!B1+'A-B'!B1" }]
		const sheet = strFromU8(unzipSync(writeXlsx(ours, new Workbook(ours)).bytes)['xl/worksheets/sheet1.xml'])
		expect(sheet).toContain("<f>'A-B'!B1+'A-B 2'!B1</f>")
	})

	test('text that looks like Excel’s _xHHHH_ escapes, and control characters, survive a round trip', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: 'a_x0041_b' },
			{ sheet: 's1', cell: 'A2', input: 'bell\u0007' },
			{ sheet: 's1', cell: 'A3', input: '="_x0041_"&"\u0001"' }
		]
		const back = readXlsx(writeXlsx(spreadsheet, new Workbook(spreadsheet)).bytes).spreadsheet
		expect(back.cells.map((c) => c.input)).toEqual(['a_x0041_b', 'bell\u0007', '="_x0041_"&"\u0001"'])
	})

	test('only XML parts are unpacked, within a size budget', () => {
		const parts = excelParts()
		const xmlBytes = Object.values(parts).reduce((sum, text) => sum + strToU8(text).length, 0)
		const files = { ...Object.fromEntries(Object.entries(parts).map(([path, text]) => [path, strToU8(text)])), 'xl/media/image1.png': new Uint8Array(500_000) }
		const bytes = zipSync(files)
		expect(readXlsx(bytes, { maxBytes: xmlBytes, maxCells: 1000 }).spreadsheet.sheets.length).toBe(2)
		expect(() => readXlsx(bytes, { maxBytes: xmlBytes - 1, maxCells: 1000 })).toThrow('too large to import')
	})

	test('a workbook with more cells than the limit is refused with a clear message', () => {
		expect(() => readXlsx(zip(excelParts()), { maxBytes: 1_000_000, maxCells: 5 })).toThrow('This file is too large to import')
	})
})

describe('fixes from the second review', () => {
	const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${relType(type)}" Target="${target}"/>`
	/** The smallest workbook: one sheet holding `sheetData`, and no styles, theme or strings. */
	const minimal = (sheetData: string, workbookExtra = '') =>
		zip({
			'_rels/.rels': `<Relationships>${rel('rId1', 'officeDocument', 'xl/workbook.xml')}</Relationships>`,
			'xl/workbook.xml': `<workbook ${main}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets>${workbookExtra}</workbook>`,
			'xl/_rels/workbook.xml.rels': `<Relationships>${rel('rId1', 'worksheet', 'worksheets/sheet1.xml')}</Relationships>`,
			'xl/worksheets/sheet1.xml': `<worksheet ${main}><sheetData>${sheetData}</sheetData></worksheet>`
		})

	test('more cells than the limit stop the import, even when the XML is small enough', () => {
		const cells = Array.from({ length: 6 }, (_, i) => `<c r="A${i + 1}"><v>1</v></c>`).join('')
		expect(() => readXlsx(minimal(`<row r="1">${cells}</row>`), { maxBytes: 1_000_000, maxCells: 5 })).toThrow('more than 5 cells')
		expect(readXlsx(minimal(`<row r="1">${cells}</row>`), { maxBytes: 1_000_000, maxCells: 6 }).spreadsheet.cells.length).toBe(6)
	})

	test('a flood of elements that aren’t cells stops the import before it becomes millions of objects', () => {
		const flood = '<x/>'.repeat(5000)
		expect(() => readXlsx(minimal(`<row r="1">${flood}</row>`), { maxBytes: 1_000_000, maxCells: 100 })).toThrow('more than 1,000 pieces of XML')
		expect(readXlsx(minimal(`<row r="1">${flood}</row>`), { maxBytes: 1_000_000, maxCells: 1000 }).spreadsheet.cells).toEqual([])
	})

	test('an array formula covering more cells than the budget comes in as its value and is reported', () => {
		const sheet = '<row r="1"><c r="A1"><f t="array" ref="A1:Z1000">SEQUENCE(2)</f><v>1</v></c></row>'
		const { spreadsheet, report } = readXlsx(minimal(sheet), { maxBytes: 1_000_000, maxCells: 1000 })
		expect(spreadsheet.cells.map((c) => c.input)).toEqual(['1'])
		expect(report).toEqual(['“S”: a formula the engine can’t calculate came in as its value (A1).'])
		// Within the budget it stays a formula.
		expect(readXlsx(minimal(sheet), { maxBytes: 1_000_000, maxCells: 30_000 }).spreadsheet.cells[0].input).toBe('=SEQUENCE(2)')
	})

	test('a workbook name finds its sheet whatever the capitals', () => {
		const names = `<definedNames><definedName name="Top">s!$A$1</definedName></definedNames>`
		expect(readXlsx(minimal('', names)).spreadsheet.names).toEqual([{ name: 'Top', range: 'S!A1' }])
	})

	test('a sheet called History gets another name in Excel', () => {
		const ours = emptySpreadsheet()
		ours.sheets[0].name = 'history'
		const { report } = writeXlsx(ours, new Workbook(ours))
		expect(report[0]).toContain('is called “history 2” in Excel')
	})
})

describe('fixes from the third review', () => {
	const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${relType(type)}" Target="${target}"/>`
	/** A workbook listing `sheets` (name attributes), the first of them a worksheet holding `worksheet`. */
	const workbookWith = (sheets: string[], worksheet: string) =>
		zip({
			'_rels/.rels': `<Relationships>${rel('rId1', 'officeDocument', 'xl/workbook.xml')}</Relationships>`,
			'xl/workbook.xml': `<workbook ${main}><sheets>${sheets.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
			'xl/_rels/workbook.xml.rels': `<Relationships>${rel('rId1', 'worksheet', 'worksheets/sheet1.xml')}</Relationships>`,
			'xl/worksheets/sheet1.xml': `<worksheet ${main}>${worksheet}</worksheet>`
		})

	test('repeated overlapping column ranges list each column once, within the budget', () => {
		const cols = '<col min="1" max="1001" hidden="1" width="20" customWidth="1"/>'.repeat(400)
		const started = performance.now()
		const sheet = readXlsx(workbookWith(['S'], `<cols>${cols}</cols><sheetData><row r="1" hidden="1"/><row r="1" hidden="1"/></sheetData>`)).spreadsheet.sheets[0]
		expect(performance.now() - started).toBeLessThan(500)
		expect(sheet.hiddenCols?.length).toBe(1001)
		expect(Object.keys(sheet.cols ?? {}).length).toBe(1001)
		expect(sheet.hiddenRows).toEqual([0])
		// The budget stops ranges past it.
		expect(readXlsx(workbookWith(['S'], `<cols>${cols}</cols>`), { maxBytes: 1_000_000, maxCells: 1500 }).spreadsheet.sheets[0].hiddenCols?.length).toBe(1001)
		expect(readXlsx(workbookWith(['S'], `<cols>${cols}</cols>`), { maxBytes: 1_000_000, maxCells: 500 }).spreadsheet.sheets[0].hiddenCols).toBeUndefined()
	})

	test('thousands of sheets with one name are renamed in linear time', () => {
		const started = performance.now()
		const { spreadsheet } = readXlsx(workbookWith(Array.from({ length: 4000 }, () => 'A'), '<sheetData/>'))
		expect(performance.now() - started).toBeLessThan(500)
		expect(spreadsheet.sheets[0].name).toBe('A')

		const ours = emptySpreadsheet()
		ours.sheets = Array.from({ length: 4000 }, (_, i) => ({ sheet: `s${i}`, name: `${'x'.repeat(31)}${i}`, order: i }))
		const writeStarted = performance.now()
		const { report } = writeXlsx(ours, new Workbook(ours))
		expect(performance.now() - writeStarted).toBeLessThan(1500)
		expect(report[3999]).toContain(`is called “${'x'.repeat(26)} 4000” in Excel`)
	})

	test('a name cut to 31 characters doesn’t end with a quote', () => {
		const ours = emptySpreadsheet()
		ours.sheets[0].name = `${'x'.repeat(30)}'y`
		const { report } = writeXlsx(ours, new Workbook(ours))
		expect(report[0]).toContain(`is called “${'x'.repeat(30)}” in Excel`)
	})
})
