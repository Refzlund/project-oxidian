import { describe, expect, test } from 'bun:test'
import type { NumberFormat } from './model'
import { importFormula, textInput, typedInput } from './xlsx-input'
import { colorToHex, formatFromCode, hexToColor, readColor, readNumberFormat, readPalette, writeNumberFormat } from './xlsx-styles'
import { vibrantColors } from '../../shared/color-tabs'
import { escapeXml, parseXml, textOf, attr, child } from './xlsx-xml'

describe('the XML reader', () => {
	test('elements lose their prefix, attributes keep it, entities and CDATA are read', () => {
		const root = parseXml('<?xml version="1.0"?><!-- c --><x:a r:id="rId1" b=\'2 &amp; 3\'><x:t>1 &lt; 2 &#x263A;</x:t><![CDATA[<raw>]]><e/></x:a>')
		expect(root.name).toBe('a')
		expect(attr(root, 'id')).toBe('rId1')
		expect(attr(root, 'b')).toBe('2 & 3')
		expect(textOf(child(root, 't'))).toBe('1 < 2 ☺')
		expect(textOf(root)).toBe('1 < 2 ☺<raw>')
		expect(child(root, 'e')).toEqual({ name: 'e', attrs: {}, children: [] })
	})

	test('a `>` inside an attribute value doesn’t end the tag', () => {
		expect(attr(parseXml('<f ref="a>b">x</f>'), 'ref')).toBe('a>b')
	})

	test('escaping drops characters XML can’t hold', () => {
		expect(escapeXml('a<b & "c"\u0001')).toBe('a&lt;b &amp; &quot;c&quot;')
	})
})

describe('number formats', () => {
	test('custom codes map to our kinds', () => {
		const cases: [string, NumberFormat | undefined][] = [
			['General', undefined],
			['yyyy\\-mm\\-dd;@', { kind: 'date' }],
			['[$-409]mmmm d, yyyy', { kind: 'date' }],
			['h:mm AM/PM', { kind: 'time' }],
			['mm:ss', { kind: 'time' }],
			['dd/mm/yyyy hh:mm', { kind: 'datetime' }],
			['[h]:mm:ss', { kind: 'duration' }],
			['0.000%', { kind: 'percent', decimals: 3 }],
			['0.0E+00', { kind: 'scientific', decimals: 1 }],
			['#,##0.0_);[Red](#,##0.0)', { kind: 'number', decimals: 1, grouping: true }],
			['0', { kind: 'number', decimals: 0, grouping: false }],
			['[$€-2]\\ #,##0.00', { kind: 'currency', currency: 'EUR', decimals: 2 }],
			['"$"#,##0', { kind: 'currency', currency: 'USD', decimals: 0 }],
			['#,##0.00 [$DKK]', { kind: 'currency', currency: 'DKK', decimals: 2 }],
			['[$kr.-406] #,##0.00', { kind: 'currency', currency: 'DKK', decimals: 2 }],
			['0.00 "days"', { kind: 'number', decimals: 2, grouping: false }],
			['@', { kind: 'text' }]
		]
		for (const [code, format] of cases) expect([code, formatFromCode(code)]).toEqual([code, format])
	})

	test('every kind is written and read back as itself', () => {
		const formats: NumberFormat[] = [
			{ kind: 'number', decimals: 0, grouping: false },
			{ kind: 'number', decimals: 2, grouping: true },
			{ kind: 'number', decimals: 4, grouping: true },
			{ kind: 'number', decimals: 1, grouping: false },
			{ kind: 'percent', decimals: 0 },
			{ kind: 'percent', decimals: 3 },
			{ kind: 'scientific', decimals: 2 },
			{ kind: 'scientific', decimals: 4 },
			{ kind: 'currency', currency: 'USD', decimals: 2 },
			{ kind: 'currency', currency: 'DKK', decimals: 0, grouping: false },
			{ kind: 'date' },
			{ kind: 'time' },
			{ kind: 'datetime' },
			{ kind: 'duration' },
			{ kind: 'text' }
		]
		for (const format of formats) {
			const written = writeNumberFormat(format)!
			const read = 'id' in written ? readNumberFormat(written.id, new Map()) : readNumberFormat(164, new Map([[164, written.code]]))
			expect(read).toEqual(format)
		}
		expect(writeNumberFormat(undefined)).toBeUndefined()
		expect(writeNumberFormat({ kind: 'automatic' })).toBeUndefined()
	})

	test('a workbook’s own code is a kind only when the kind writes it back; any other code is kept as custom', () => {
		const cases: [string, NumberFormat | undefined][] = [
			['General', undefined],
			['0.000%', { kind: 'percent', decimals: 3 }],
			['0.0E+00', { kind: 'scientific', decimals: 1 }],
			['0.00', { kind: 'number', decimals: 2, grouping: false }],
			['#,##0.0', { kind: 'number', decimals: 1, grouping: true }],
			['@', { kind: 'text' }],
			['[h]:mm:ss', { kind: 'duration' }],
			// Sections, colours, literals, conditions, text with @, fractions, a date layout: kept.
			['#,##0.0_);[Red](#,##0.0)', { kind: 'custom', code: '#,##0.0_);[Red](#,##0.0)' }],
			['0.00 "days"', { kind: 'custom', code: '0.00 "days"' }],
			['[>=1000]0.0,"K";0', { kind: 'custom', code: '[>=1000]0.0,"K";0' }],
			['"Ref: "@', { kind: 'custom', code: '"Ref: "@' }],
			['# ?/?', { kind: 'custom', code: '# ?/?' }],
			['yyyy-mm-dd', { kind: 'custom', code: 'yyyy-mm-dd' }],
			['"$"#,##0', { kind: 'custom', code: '"$"#,##0' }],
			// Our reader can't parse Buddhist years (`b`): the nearest kind, so the cell still shows a date.
			['bbbb-mm-dd', { kind: 'date' }]
		]
		for (const [code, format] of cases) expect([code, readNumberFormat(164, new Map([[164, code]]))]).toEqual([code, format])
	})

	test('built-in formats our kinds would show differently come in as their codes', () => {
		expect(readNumberFormat(12, new Map())).toEqual({ kind: 'custom', code: '# ?/?' })
		expect(readNumberFormat(38, new Map())).toEqual({ kind: 'custom', code: '#,##0 ;[Red](#,##0)' })
		expect(readNumberFormat(48, new Map())).toEqual({ kind: 'custom', code: '##0.0E+0' })
		expect(readNumberFormat(4, new Map())).toEqual({ kind: 'number', decimals: 2, grouping: true })
	})

	test('custom codes are written verbatim; one that doesn’t parse goes out as General', () => {
		expect(writeNumberFormat({ kind: 'custom', code: '#,##0.00;[Red]-#,##0.00' })).toEqual({ code: '#,##0.00;[Red]-#,##0.00' })
		expect(writeNumberFormat({ kind: 'custom', code: '0 kg' })).toBeUndefined()
		expect(writeNumberFormat({ kind: 'custom' })).toBeUndefined()
	})
})

describe('colours', () => {
	test('theme colour names go out as fixed hexes and come back as names; other colours stay hex', () => {
		for (const name of ['red', 'accent', 'muted', 'blue']) {
			expect(hexToColor(colorToHex(name, 'text')!, 'text')).toBe(name)
			expect(hexToColor(colorToHex(name, 'fill')!, 'fill')).toBe(name)
		}
		expect(hexToColor(colorToHex('default', 'fill')!, 'fill')).toBe('default')
		expect(colorToHex('default', 'text')).toBeUndefined()
		expect(colorToHex('#ABC', 'text')).toBe('#aabbcc')
		expect(hexToColor('#123456', 'fill')).toBe('#123456')
	})

	// Guards the Vibrant colours' values: one equal to a theme colour's hex would come back from Excel as that
	// theme colour, and a solid fill as a faint tint.
	test('the colour pickers’ Vibrant colours go out and come back as themselves', () => {
		for (const { hex } of vibrantColors) {
			expect(hexToColor(colorToHex(hex, 'text')!, 'text')).toBe(hex)
			expect(hexToColor(colorToHex(hex, 'fill')!, 'fill')).toBe(hex)
		}
	})

	test('a faded colour goes out as it looks over white (Excel cells have no transparency)', () => {
		expect(colorToHex('#ff0000/50', 'text')).toBe('#ff8080')
		expect(colorToHex('red/100', 'text')).toBe(colorToHex('red', 'text'))
		expect(colorToHex('#000000/20', 'fill')).toBe('#cccccc')
		// Faded default text is a grey, not "automatic" (which would show it at full strength).
		expect(colorToHex('default/60', 'text')).toBe('#666666')
		expect(colorToHex('none', 'fill')).toBeUndefined()
	})

	test('theme, indexed, tinted and automatic colours resolve to hex', () => {
		const palette = readPalette(undefined, parseXml('<styleSheet><colors><indexedColors><rgbColor rgb="FF112233"/></indexedColors></colors></styleSheet>'))
		const color = (xml: string) => readColor(parseXml(xml), palette)
		expect(color('<color theme="1"/>')).toBe('#000000')
		expect(color('<color theme="4"/>')).toBe('#4472c4')
		expect(color('<color theme="0" tint="-0.5"/>')).toBe('#808080')
		expect(color('<color indexed="0"/>')).toBe('#112233')
		expect(color('<color indexed="10"/>')).toBe('#ff0000')
		expect(color('<color indexed="64"/>')).toBe('#000000')
		expect(color('<color rgb="FF00B050"/>')).toBe('#00b050')
		expect(color('<color auto="1"/>')).toBeUndefined()
		// An ARGB alpha keeps its opacity, to the nearest whole percent; 00 is solid (Excel ignores it, openpyxl writes it).
		expect([color('<color rgb="80FF0000"/>'), color('<color rgb="40FFFFFF" tint="-0.5"/>'), color('<color rgb="FEFF0000"/>'), color('<color rgb="00FF0000"/>')]).toEqual(['#ff0000/50', '#808080/25', '#ff0000', '#ff0000'])
		expect([hexToColor('#ff0000/50', 'text'), hexToColor('#123456/25', 'fill')]).toEqual([hexToColor('#ff0000', 'text') + '/50', '#123456/25'])
	})
})

describe('values as typed input', () => {
	test('a value with a format typing implies is written the way it would be typed', () => {
		expect(typedInput(46366, { kind: 'date' })).toEqual({ input: '2026-12-10' })
		expect(typedInput(0.125, { kind: 'percent', decimals: 1 })).toEqual({ input: '12.5%' })
		expect(typedInput(-1234.5, { kind: 'currency', currency: 'USD', decimals: 2 })).toEqual({ input: '-$1,234.50' })
		expect(typedInput(0.5, { kind: 'time' })).toEqual({ input: '12:00:00' })
	})

	test('otherwise the plain number with its format stored', () => {
		expect(typedInput(1234.5, { kind: 'number', decimals: 2, grouping: false })).toEqual({ input: '1234.5', format: { kind: 'number', decimals: 2, grouping: false } })
		expect(typedInput(46366.1234567, { kind: 'datetime' })).toEqual({ input: '46366.1234567', format: { kind: 'datetime' } })
		expect(typedInput(-0, undefined)).toEqual({ input: '0' })
	})

	test('text that would read as something else gets a leading quote', () => {
		expect(['12', 'TRUE', '=A1', "'x", '2026-12-10', ' 12 ', 'plain'].map(textInput)).toEqual(["'12", "'TRUE", "'=A1", "''x", "'2026-12-10", "' 12 ", 'plain'])
		expect(typedInput(false, undefined)).toEqual({ input: 'FALSE' })
		expect(typedInput({ error: '#N/A' }, undefined)).toEqual({ input: '=#N/A' })
	})

	test('text that would ask for an answer gets a leading quote, so a CSV can’t bring a calculation in', () => {
		const asking = ['2 + 3 =', 'SUM(1,2) =', '-2^2 =', '150 + 20% =', '$a + 1 =']
		expect(asking.map(textInput)).toEqual(asking.map((text) => `'${text}`))
	})
})

describe('importing formulas', () => {
	test('formulas the engine can calculate come in, Excel’s prefixes dropped', () => {
		const names = new Set(['prices'])
		expect(importFormula('_xlfn._xlws.SORT(A1:A9)', names)).toBe('=SORT(A1:A9)')
		expect(importFormula('SUM(Prices)*2', names)).toBe('=SUM(Prices)*2')
		expect(importFormula('"_xlfn.X"&A1', names)).toBe('="_xlfn.X"&A1')
	})

	test('formulas it can’t calculate stay out', () => {
		const names = new Set<string>()
		for (const formula of ['Table1[Price]', 'A1#', '@A1', '[1]Sheet1!A1', '_xlfn.STDEV.S(A1:A3)', 'Rate*2', 'SUM(']) expect([formula, importFormula(formula, names)]).toEqual([formula, null])
	})
})

describe('the XML reader on hostile input', () => {
	test('a 40,000-character tag without attributes reads in linear time', () => {
		const text = `<a ${'x'.repeat(40_000)}>t</a>`
		const started = performance.now()
		expect(textOf(parseXml(text))).toBe('t')
		expect(performance.now() - started).toBeLessThan(200)
	})

	test('stray closing tags under a deep stack cost nothing each', () => {
		const text = `${'<a>'.repeat(20_000)}${'</b>'.repeat(20_000)}`
		const started = performance.now()
		expect(parseXml(text).name).toBe('a')
		expect(performance.now() - started).toBeLessThan(200)
	})

	test('entity names that are object properties stay as written', () => {
		expect(textOf(parseXml('<a>&constructor;&toString;&amp;</a>'))).toBe('&constructor;&toString;&')
		expect(attr(parseXml('<a __proto__="x" b="y"/>'), '__proto__')).toBe('x')
	})
})
