import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import type { PickerSection } from '../../shared/visual-picker'
import { parseRange } from './address'
import { restyleBorders, setBorders } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { BorderSide, CellStyle, NumberFormat, Spreadsheet } from './model'
import { withDecimals } from './commands'
import { formatCodePreview, localeMarksHint } from './format-code-modal'
import { alignSections, borderEdges, borderSections, colorSections, customSample, decimalSample, formatChoices, formatSample, formatSections, tabColorSections, type StyleTarget } from './style-pickers'
import { offeredCodes } from './style-menus'
import { fillCss } from '../../shared/colors'
import { fakeColorHost } from '../../shared/color-tabs-fixture'
import { cellCss } from './display'

/** A target over one cell's look, recording what the pickers asked for. */
function fakeTarget(style: CellStyle = {}, format?: NumberFormat) {
	const calls: unknown[][] = []
	const target: StyleTarget = {
		style: () => style,
		format: () => format,
		setStyle: (patch) => {
			calls.push(['setStyle', patch])
			style = { ...style, ...patch }
		},
		setBorders: (which, side) => void calls.push(['setBorders', which, side]),
		restyleBorders: (side) => void calls.push(['restyleBorders', side]),
		setFormat: (f) => void calls.push(['setFormat', f]),
		setDecimals: (n) => void calls.push(['setDecimals', n])
	}
	return { target, calls }
}

/** A section's options by label. */
const labels = (s: PickerSection<unknown>) => s.options.map((o) => o.label)
/** Picks the option labelled `label`. */
const pick = (s: PickerSection<unknown>, label: string) => s.pick(s.options.find((o) => o.label === label)!.value)
/** The labels of the options shown as chosen. */
const on = (s: PickerSection<unknown>) => s.options.filter((o) => s.isOn(o.value)).map((o) => o.label)

describe('the border picker', () => {
	test('each position glyph draws the lines it borders', () => {
		expect(borderEdges('all').sort()).toEqual(['bottom', 'innerH', 'innerV', 'left', 'right', 'top'])
		expect(borderEdges('outer').sort()).toEqual(['bottom', 'left', 'right', 'top'])
		expect(borderEdges('inner').sort()).toEqual(['innerH', 'innerV'])
		expect(borderEdges('top')).toEqual(['top'])
		expect(borderEdges('none')).toEqual([])
	})

	test('a colour and line become the pen for the next borders, and redraw the borders already there', () => {
		const { target, calls } = fakeTarget()
		let pen: BorderSide = { style: 'thin' }
		const sections = () => borderSections(target, { get: () => pen, set: (side) => (pen = side) })
		const [positions, lines, colours] = sections()
		pick(colours, 'Red borders')
		pick(lines, 'Dashed line')
		pick(positions, 'Outer borders')
		// Each pick also redraws the selection's borders (placed first, then coloured: Arthur's way).
		expect(calls).toEqual([
			['restyleBorders', { style: 'thin', color: 'red' }],
			['restyleBorders', { style: 'dashed', color: 'red' }],
			['setBorders', 'outer', { style: 'dashed', color: 'red' }]
		])
		expect(on(sections()[1])).toEqual(['Dashed line'])
		expect(on(sections()[2])).toEqual(['Red borders'])
		// The default colour leaves no colour key, as borders were stored before colours.
		pick(sections()[2], 'Default colour')
		expect(pen).toEqual({ style: 'dashed' })
		expect(Object.keys(pen)).toEqual(['style'])
	})

	test('positions are actions: none shows as chosen', () => {
		const { target } = fakeTarget({ border: { top: { style: 'thin' } } })
		const [positions] = borderSections(target, { get: () => ({ style: 'thin' }), set() {} })
		expect(labels(positions)).toEqual(['All borders', 'Outer borders', 'Inner borders', 'No borders', 'Top border', 'Bottom border', 'Left border', 'Right border'])
		expect(on(positions)).toEqual([])
	})

	describe('glyphs', () => {
		const realDocument = globalThis.document
		beforeEach(() => {
			globalThis.document = new Window().document as unknown as Document
		})
		afterEach(() => {
			globalThis.document = realDocument
		})

		test('the bordered lines are drawn in the pen’s colour and line; the others faint', () => {
			const { target } = fakeTarget()
			const [positions] = borderSections(target, { get: () => ({ style: 'thick', color: 'red' }), set() {} })
			const g = document.createElementNS('http://www.w3.org/2000/svg', 'g') as SVGGElement
			positions.options.find((o) => o.label === 'Top border')!.draw(g, 45, 34)
			const lines = [...g.querySelectorAll('line')]
			const drawn = lines.filter((l) => !l.classList.contains('oxidian-picker-faint'))
			expect(drawn.length).toBe(1)
			expect(drawn[0].getAttribute('style')).toBe('stroke: var(--color-red)')
			expect(drawn[0].getAttribute('stroke-width')).toBe('3.5')
			// The top edge: both ends at the glyph's top.
			expect(drawn[0].getAttribute('y1')).toBe(drawn[0].getAttribute('y2'))
			expect(Number(drawn[0].getAttribute('y1'))).toBeLessThan(17)
			expect(lines.length - drawn.length).toBe(5)
		})
	})
})

describe('borders on cells', () => {
	const range = (text: string) => parseRange(text)!

	test('are drawn with the pen given', () => {
		const s = setBorders(spreadsheetWith({ A1: '1' }), 's1', [range('A1:B1')], 'bottom', { style: 'dashed', color: 'blue' })
		expect(s.cells.find((c) => c.cell === 'B1')?.style?.border).toEqual({ bottom: { style: 'dashed', color: 'blue' } })
	})

	test('a border’s colour is kept through the file and a merge; files without one read as before', () => {
		const coloured: Spreadsheet = setBorders(spreadsheetWith({ A1: '1' }), 's1', [parseRange('A1')!], 'top', { style: 'double', color: 'red' })
		const back = parseSheet(serializeSheet(coloured))
		expect(back.cells.find((c) => c.cell === 'A1')?.style?.border).toEqual({ top: { style: 'double', color: 'red' } })
		const plain = setBorders(spreadsheetWith({ A1: '1' }), 's1', [parseRange('A1')!], 'top')
		expect(serializeSheet(plain)).toContain('"border":{"top":{"style":"thin"}}')
		// Another device recoloured it while this one typed elsewhere: both are kept.
		const theirs = setBorders(plain, 's1', [parseRange('A1')!], 'top', { style: 'thin', color: 'blue' })
		const ours = structuredClone(plain)
		ours.cells.push({ sheet: 's1', cell: 'B2', input: 'x' })
		const { spreadsheet } = mergeSheets(plain, ours, theirs)
		expect(spreadsheet.cells.find((c) => c.cell === 'A1')?.style?.border).toEqual({ top: { style: 'thin', color: 'blue' } })
		expect(spreadsheet.cells.find((c) => c.cell === 'B2')?.input).toBe('x')
	})
})

describe('the colour pickers', () => {
	test('fill: “No fill” is chosen when there is none, and picking it takes the fill away', () => {
		const { target, calls } = fakeTarget()
		const [swatches] = colorSections(target, 'fill')
		expect(labels(swatches)[0]).toBe('No fill')
		expect(on(swatches)).toEqual(['No fill'])
		pick(swatches, 'Red')
		expect(on(colorSections(target, 'fill')[0])).toEqual(['Red'])
		pick(swatches, 'No fill')
		expect(calls).toEqual([
			['setStyle', { fill: 'red' }],
			['setStyle', { fill: undefined }]
		])
	})

	test('text colour starts with the default, and offers every theme colour once', () => {
		const { target } = fakeTarget({ color: 'accent' })
		const [swatches] = colorSections(target, 'color')
		expect(labels(swatches)).toEqual(['Default', 'Muted', 'Accent', 'Red', 'Orange', 'Yellow', 'Green', 'Cyan', 'Blue', 'Purple', 'Pink'])
		expect(on(swatches)).toEqual(['Accent'])
	})
})

describe('the alignment picker', () => {
	test('a 3 × 3 grid: each place sets both alignments (bottom stored as the default)', () => {
		const { target, calls } = fakeTarget()
		const [grid] = alignSections(target)
		expect(labels(grid)).toEqual(['Top left', 'Top centre', 'Top right', 'Middle left', 'Middle centre', 'Middle right', 'Bottom left', 'Bottom centre', 'Bottom right'])
		pick(grid, 'Top right')
		expect(on(alignSections(target)[0])).toEqual(['Top right'])
		pick(grid, 'Bottom centre')
		expect(calls).toEqual([
			['setStyle', { align: 'right', valign: 'top' }],
			['setStyle', { align: 'center', valign: undefined }]
		])
	})

	test('picking the chosen place again goes back to automatic horizontal alignment', () => {
		const { target, calls } = fakeTarget({ align: 'left', valign: 'middle' })
		pick(alignSections(target)[0], 'Middle left')
		expect(calls).toEqual([['setStyle', { align: undefined, valign: 'middle' }]])
	})
})

describe('the number format picker', () => {
	test('each format’s tile shows a sample of it', () => {
		const samples = formatChoices('USD').map((c) => [c.label, formatSample(c)])
		expect(Object.fromEntries(samples)).toMatchObject({
			Number: '1,234.50',
			Percent: '12.34%',
			Scientific: '1.23E+03',
			'Currency (USD)': '$1,234.50',
			'Plain text': 'Abc'
		})
	})

	test('the current kind is chosen; picking sets that format', () => {
		const { target, calls } = fakeTarget({}, { kind: 'percent', decimals: 1 })
		const [formats, decimals] = formatSections(target, 'USD')
		expect(on(formats)).toEqual(['Percent'])
		expect(on(decimals)).toEqual(['1 decimal'])
		pick(formats, 'Number')
		pick(decimals, '3 decimals')
		expect(calls).toEqual([
			['setFormat', { kind: 'number', decimals: 2 }],
			['setDecimals', 3]
		])
	})

	test('a decimals tile shows a sample in the cell’s own kind of format', () => {
		expect(decimalSample({ kind: 'percent', decimals: 2 }, 1)).toBe('12.3%')
		expect(decimalSample({ kind: 'currency', currency: 'USD', decimals: 2 }, 0)).toBe('$1')
		expect(decimalSample(undefined, 2)).toBe('1.23')
		expect(decimalSample({ kind: 'date' }, 3)).toBe('1.235')
	})
})

describe('custom formats in the picker', () => {
	/** The picker's custom formats offering `codes`, counting how often the editor was asked for. */
	const custom = (codes: string[]) => {
		const edits: number[] = []
		return { edits, custom: { codes: () => codes, edit: () => void edits.push(1) } }
	}

	test('"Custom…" opens the editor; it is on for a custom code not offered as a tile', () => {
		const { target, calls } = fakeTarget({}, { kind: 'custom', code: '0.0" kg"' })
		const { edits, custom: formats } = custom([])
		const [tiles] = formatSections(target, 'USD', formats)
		expect(labels(tiles).at(-1)).toBe('Custom format…')
		expect(on(tiles)).toEqual(['Custom format…'])
		pick(tiles, 'Custom format…')
		expect(edits).toEqual([1])
		expect(calls).toEqual([])
	})

	test('without an editor (no host to ask), there is no "Custom…" tile', () => {
		const [tiles] = formatSections(fakeTarget().target, 'USD')
		expect(labels(tiles)).not.toContain('Custom format…')
	})

	test('offered codes are tiles of their own: the current one on, picking one applies it', () => {
		const { target, calls } = fakeTarget({}, { kind: 'custom', code: '#,##0.00;[Red]-#,##0.00' })
		const sections = formatSections(target, 'USD', custom(['#,##0.00;[Red]-#,##0.00', 'yyyy-mm-dd']).custom)
		const codes = sections[2]
		expect(codes.title).toBe('Custom formats')
		expect(on(codes)).toEqual(['Custom format #,##0.00;[Red]-#,##0.00'])
		// Offered as a tile, it isn't "Custom…" as well.
		expect(on(sections[0])).toEqual([])
		pick(codes, 'Custom format yyyy-mm-dd')
		expect(calls).toEqual([['setFormat', { kind: 'custom', code: 'yyyy-mm-dd' }]])
	})

	test('a code’s tile shows a sample in its kind: a date for a date code, text for a text one', () => {
		expect(customSample('yyyy-mm-dd')).toBe(46366.6)
		expect(customSample('[h]:mm')).toBe(1.09375)
		expect(customSample('@" units"')).toBe('Abc')
		expect(customSample('#,##0')).toBe(1234.5)
	})

	test('the codes offered: this session’s recent ones first, then the spreadsheet’s, no repeats, at most six', () => {
		expect(offeredCodes(['#,##0', 'yyyy'], withCodes(['0.0%', 'yyyy', '0.0%', 'a', 'b', 'c', 'd']))).toEqual(['#,##0', 'yyyy', '0.0%', 'a', 'b', 'c'])
		expect(offeredCodes([], withCodes([]))).toEqual([])
	})

	test('decimals: a custom code gets them written in, and its tiles show its own code', () => {
		const code: NumberFormat = { kind: 'custom', code: '"kr "#,##0.00' }
		expect(withDecimals(code, 5, (n) => n + 1)).toEqual({ kind: 'custom', code: '"kr "#,##0.000' })
		expect(withDecimals(code, 5, () => 0)).toEqual({ kind: 'custom', code: '"kr "#,##0' })
		// A date code has no decimals to change.
		expect(withDecimals({ kind: 'custom', code: 'yyyy' }, 5, (n) => n + 1)).toEqual({ kind: 'custom', code: 'yyyy' })
		expect(withDecimals(undefined, 1.25, (n) => n + 1)).toEqual({ kind: 'number', decimals: 3 })
		expect(decimalSample(code, 1)).toBe('kr 1.2')
		const [, decimals] = formatSections(fakeTarget({}, code).target, 'USD')
		expect(on(decimals)).toEqual(['2 decimals'])
	})

	test('the editor previews the cell and the samples, coloured, or says what is wrong', () => {
		const shown = formatCodePreview('#,##0.00;[Red]-#,##0.00', 42, 'en-US')
		expect(shown.error).toBeNull()
		expect(shown.rows).toEqual([
			{ label: 'This cell', text: '42.00' },
			{ label: '1234.5', text: '1,234.50' },
			{ label: '-1234.5', text: '-1,234.50', color: 'red' },
			{ label: '0', text: '0.00' },
			{ label: '"text"', text: 'text' }
		])
		expect(formatCodePreview('0 kg', null)).toEqual({ error: 'Put text in quotes: "kg".', rows: [] })
		expect(formatCodePreview('@" units"', null, 'en-US').rows.map((r) => r.text)).toEqual(['1234.5', '-1234.5', '0', 'text units'])
	})

	test('a code typed with Danish marks is flagged with the fix, on a Danish device only', () => {
		const hint = localeMarksHint('#.##0,00', 'da-DK')
		expect(hint?.code).toBe('#,##0.00')
		// The message shows what the typed code really does there.
		expect(hint?.message).toContain('1234,500,00')
		expect(localeMarksHint('0,00', 'de-DE')?.code).toBe('0.00')
		expect(localeMarksHint('#.##0,00', 'en-US')).toBeNull()
		expect(localeMarksHint('#,##0.00', 'da-DK')).toBeNull()
		expect(localeMarksHint('dd.mm.yyyy', 'da-DK')).toBeNull()
	})
})

/** A spreadsheet whose cells use these custom codes, in order. */
function withCodes(codes: string[]): Spreadsheet {
	const sheet = spreadsheetWith({})
	sheet.cells = codes.map((code, i) => ({ sheet: 's1', cell: `A${i + 1}`, input: '1', format: { kind: 'custom', code } }))
	return sheet
}

describe('colour opacity in the spreadsheet pickers', () => {
	test('text colour: a level fades the colour; a new colour keeps the opacity; the swatch stays ringed', () => {
		const { target, calls } = fakeTarget({ color: 'red' })
		const sections = () => colorSections(target, 'color')
		pick(sections()[1], '40% opacity')
		expect(calls.at(-1)).toEqual(['setStyle', { color: 'red/40' }])
		expect(on(sections()[0])).toEqual(['Red'])
		expect(on(sections()[1])).toEqual(['40% opacity'])
		pick(sections()[0], 'Blue')
		expect(calls.at(-1)).toEqual(['setStyle', { color: 'blue/40' }])
		// Back to full opacity: written without a suffix, as before transparency existed.
		pick(sections()[1], '100% opacity')
		expect(calls.at(-1)).toEqual(['setStyle', { color: 'blue' }])
	})

	test('default text can be faded, and fully opaque default is no colour of its own', () => {
		const { target, calls } = fakeTarget({})
		pick(colorSections(target, 'color')[1], '60% opacity')
		expect(calls.at(-1)).toEqual(['setStyle', { color: 'default/60' }])
		pick(colorSections(target, 'color')[1], '100% opacity')
		expect(calls.at(-1)).toEqual(['setStyle', { color: undefined }])
	})

	test('fill: no opacity row without a fill; with one, the level fades it', () => {
		expect(colorSections(fakeTarget({}).target, 'fill')).toHaveLength(1)
		const { target, calls } = fakeTarget({ fill: 'green' })
		pick(colorSections(target, 'fill')[1], '20% opacity')
		expect(calls.at(-1)).toEqual(['setStyle', { fill: 'green/20' }])
	})

	test('borders: the opacity is part of the pen, kept across colour picks', () => {
		const { target, calls } = fakeTarget()
		let pen: BorderSide = { style: 'thin' }
		const sections = () => borderSections(target, { get: () => pen, set: (side) => (pen = side) })
		pick(sections()[2], 'Red borders')
		pick(sections()[3], '60% opacity')
		pick(sections()[2], 'Blue borders')
		pick(sections()[0], 'Outer borders')
		expect(calls.at(-1)).toEqual(['setBorders', 'outer', { style: 'thin', color: 'blue/60' }])
		expect(calls.filter((c) => c[0] === 'restyleBorders').map((c) => c[1])).toEqual([
			{ style: 'thin', color: 'red' },
			{ style: 'thin', color: 'red/60' },
			{ style: 'thin', color: 'blue/60' }
		])
		pick(sections()[3], '100% opacity')
		expect(pen).toEqual({ style: 'thin', color: 'blue' })
	})

	test('tab colour: swatches, then an opacity row once there is a colour; a new colour keeps it', () => {
		let color: string | undefined
		const sections = () => tabColorSections(() => color, (next) => (color = next))
		expect(sections()).toHaveLength(1)
		expect(on(sections()[0])).toEqual(['None'])
		pick(sections()[0], 'Green')
		expect(color).toBe('green')
		pick(sections()[1], '40% opacity')
		expect(color).toBe('green/40')
		expect(on(sections()[0])).toEqual(['Green'])
		pick(sections()[0], 'Red')
		expect(color).toBe('red/40')
		pick(sections()[1], '100% opacity')
		expect(color).toBe('red')
		pick(sections()[0], 'None')
		expect(color).toBeUndefined()
	})
})

describe('redrawing borders already there', () => {
	const range = (a: string) => parseRange(a)!

	test('a new pen redraws the sides that have one, and leaves cells without borders alone', () => {
		let s = setBorders(spreadsheetWith({ A1: '1', C1: '3' }), 's1', [range('A1:B1')], 'outer')
		s = restyleBorders(s, 's1', [range('A1:C1')], { style: 'thick', color: 'orange/60' })
		const border = (a: string) => s.cells.find((c) => c.cell === a)?.style?.border
		const pen: BorderSide = { style: 'thick', color: 'orange/60' }
		expect(border('A1')).toEqual({ top: pen, bottom: pen, left: pen })
		expect(border('B1')).toEqual({ top: pen, bottom: pen, right: pen })
		expect(border('C1')).toBeUndefined()
	})

	test('a selection without borders, or already in that pen, is left as it was (no empty undo step)', () => {
		const plain = spreadsheetWith({ A1: '1' })
		expect(restyleBorders(plain, 's1', [range('A1:B2')], { style: 'thick' })).toBe(plain)
		const bordered = setBorders(plain, 's1', [range('A1')], 'all', { style: 'thick', color: 'red' })
		expect(restyleBorders(bordered, 's1', [range('A1')], { style: 'thick', color: 'red' })).toBe(bordered)
	})
})

describe('the colour tabs in the spreadsheet pickers', () => {
	// Mutants killed: Vibrant offering theme names (drawn as a faint tint); the hex drawn as a tint.
	test('a Vibrant fill is stored as its hex and drawn solid, the text on it readable', () => {
		const { host } = fakeColorHost()
		const { target, calls } = fakeTarget()
		const sections = () => colorSections(target, 'fill', host)
		pick(sections()[0], 'Vibrant')
		expect(labels(sections()[1]).slice(0, 4)).toEqual(['No fill', 'Red', 'Orange', 'Amber'])
		pick(sections()[1], 'Red')
		expect(calls.at(-1)).toEqual(['setStyle', { fill: '#ef4444' }])
		expect(on(sections()[1])).toEqual(['Red'])
		expect(fillCss('#ef4444')).toBe('#ef4444')
		expect(cellCss({ fill: '#ef4444' })).toBe('color: #000000; --oxidian-fill-ink: 1; background-image: linear-gradient(#ef4444, #ef4444)')
	})

	// Mutant killed: a colour from another tab dropping the opacity chosen.
	test('a colour from another tab keeps the opacity chosen', () => {
		const { host } = fakeColorHost()
		const { target, calls } = fakeTarget({ fill: 'red/40' })
		const sections = () => colorSections(target, 'fill', host)
		expect(on(sections()[1])).toEqual(['Red'])
		pick(sections()[0], 'Vibrant')
		pick(sections()[1], 'Blue')
		expect(calls.at(-1)).toEqual(['setStyle', { fill: '#3b82f6/40' }])
	})

	// Mutant killed: the opacity row taken from the swatches (a colour in no tab could not be faded).
	test('a hex colour in none of the tab’s swatches rings none, and its opacity row still fades it', () => {
		const { host } = fakeColorHost()
		const { target, calls } = fakeTarget({ fill: '#123456/60' })
		const [, swatches, opacity] = colorSections(target, 'fill', host)
		expect(on(swatches)).toEqual([])
		expect(on(opacity)).toEqual(['60% opacity'])
		pick(opacity, '20% opacity')
		expect(calls.at(-1)).toEqual(['setStyle', { fill: '#123456/20' }])
	})

	// Mutants killed: no opacity row for "No fill" (the picker grew when a fill was picked); one that picks.
	test('fill: with “No fill” the opacity row is there, dimmed, saying why, and picking it does nothing; with a fill it fades it', () => {
		const { host } = fakeColorHost()
		const { target, calls } = fakeTarget()
		const sections = () => colorSections(target, 'fill', host)
		const idle = sections()[2]
		expect([idle.title, idle.disabled, labels(idle)[0], on(idle)]).toEqual(['Opacity (needs a fill)', true, '100% opacity', []])
		pick(idle, '40% opacity')
		expect(calls).toEqual([])
		pick(sections()[1], 'Green')
		expect(sections()[2].disabled).toBeUndefined()
		pick(sections()[2], '40% opacity')
		expect(calls.at(-1)).toEqual(['setStyle', { fill: 'green/40' }])
	})

	// Mutant killed: the opacity row dropped for "Default" text (the default text colour can be faded).
	test('text colour: in tabs too, and the opacity row works on the default colour', () => {
		const { host } = fakeColorHost({ tab: 'vibrant' })
		const { target, calls } = fakeTarget()
		const sections = () => colorSections(target, 'color', host)
		expect(labels(sections()[1])[0]).toBe('Default')
		expect(sections()[2].disabled).toBeUndefined()
		pick(sections()[1], 'Violet')
		pick(sections()[2], '60% opacity')
		expect(calls).toEqual([
			['setStyle', { color: '#8b5cf6' }],
			['setStyle', { color: '#8b5cf6/60' }]
		])
	})

	// Mutant killed: the colour picked in the system's picker not applied with the opacity chosen.
	test('My Palette: a colour added is applied to the selection with the opacity chosen', async () => {
		const fake = fakeColorHost({ tab: 'palette' })
		const { target, calls } = fakeTarget({ color: 'red/60' })
		const done = pick(colorSections(target, 'color', fake.host)[1], 'Add colour…')
		fake.answer('#abcdef')
		await done
		expect(fake.state.palette).toEqual(['#abcdef'])
		expect(calls).toEqual([['setStyle', { color: '#abcdef/60' }]])
	})

	// Mutant killed: the colour taken with the pipette applied without the opacity chosen (opaque).
	test('My Palette: a colour taken from the screen is applied to the selection with the opacity chosen', async () => {
		;(globalThis as { EyeDropper?: unknown }).EyeDropper = class {
			open = async () => ({ sRGBHex: '#123456' })
		}
		try {
			const fake = fakeColorHost({ tab: 'palette' })
			const { target, calls } = fakeTarget({ fill: 'red/40' })
			pick(colorSections(target, 'fill', fake.host)[1], 'Pick a colour from the screen')
			await new Promise((resolve) => setTimeout(resolve, 0))
			expect(fake.state.palette).toEqual(['#123456'])
			expect(calls).toEqual([['setStyle', { fill: '#123456/40' }]])
		} finally {
			delete (globalThis as { EyeDropper?: unknown }).EyeDropper
		}
	})

	// Mutants killed: no opacity row at "None"; a vibrant tab colour stored as a name.
	test('tab colour: in tabs, the opacity row dimmed at “None”; a colour keeps the opacity chosen', () => {
		const { host } = fakeColorHost({ tab: 'vibrant' })
		let color: string | undefined = 'red/40'
		const sections = () => tabColorSections(() => color, (next) => (color = next), host)
		pick(sections()[1], 'Teal')
		expect(color).toBe('#14b8a6/40')
		pick(sections()[1], 'None')
		expect(color).toBeUndefined()
		expect([sections()[2].title, sections()[2].disabled]).toEqual(['Opacity (needs a colour)', true])
	})

	// Mutants killed: the border colour without tabs; its labels not saying "borders"; the pen's opacity lost.
	test('borders: the colours in tabs, a Vibrant one the pen’s hex, keeping the pen’s opacity', () => {
		const { host } = fakeColorHost({ tab: 'vibrant' })
		const { target, calls } = fakeTarget()
		let pen: BorderSide = { style: 'thin', color: 'red/60' }
		const sections = () => borderSections(target, { get: () => pen, set: (side) => (pen = side) }, host)
		const [, , tabs, swatches, opacity] = sections()
		expect(labels(tabs)).toEqual(['Vibrant', 'Faded', 'My Palette'])
		expect(labels(swatches).slice(0, 3)).toEqual(['Default colour', 'Red borders', 'Orange borders'])
		expect(labels(opacity)[0]).toBe('100% opacity')
		pick(swatches, 'Pink borders')
		expect(pen).toEqual({ style: 'thin', color: '#ec4899/60' })
		expect(calls).toEqual([['restyleBorders', { style: 'thin', color: '#ec4899/60' }]])
	})

	// Mutant killed: the pickers given tabs without a host (the table style bar, which has none, would change).
	test('without a colour host the pickers are as before: the theme’s colours, no tabs', () => {
		const { target } = fakeTarget()
		expect(colorSections(target, 'fill').map((s) => s.tabs ?? false)).toEqual([false])
		expect(labels(colorSections(target, 'color')[0])).toEqual(['Default', 'Muted', 'Accent', 'Red', 'Orange', 'Yellow', 'Green', 'Cyan', 'Blue', 'Purple', 'Pink'])
	})
})
