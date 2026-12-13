import { describe, expect, test } from 'bun:test'
import { parseStyleText, styleText } from './marks'
import type { TextStyle } from './extended'
import { bordersFor, mergeEdits, mergeRefusal, readCell, restyleCells, setLook, wholeColumns, writeCell, type TableText } from './table-style'

/** Rules as a note's section would hold them. */
const rules = (...lines: string[]) => {
	const byId = new Map(lines.map((line) => {
		const [id, text] = line.split(/:\s*/, 2)
		return [Number(id.slice(2)), parseStyleText(text).style] as const
	}))
	return (id: number) => byId.get(id)
}

/** Hands out marks as a `StyleWriter` would: the same style the same number, new ones after `first`. */
function writer(known: (id: number) => TextStyle | undefined, first = 1) {
	const ids = new Map<string, number>()
	let next = first
	const created: string[] = []
	return {
		markersFor: (style: TextStyle): [string, string] => {
			const text = styleText(style)
			for (let id = 1; id < 100; id++) if (known(id) && styleText(known(id)!) === text) return [`<o-${id}>`, `</o-${id}>`]
			if (!ids.has(text)) {
				ids.set(text, next++)
				created.push(`o-${ids.get(text)}: ${text}`)
			}
			const id = ids.get(text)!
			return [`<o-${id}>`, `</o-${id}>`]
		},
		created
	}
}

/** A table written out as `TableText`, each cell's text where it is in the returned note. */
function table(rows: string[][], align: TableText['alignments'] = rows[0].map(() => null)): { note: string; table: TableText } {
	let note = ''
	const cells: TableText['cells'] = []
	const line = (row: string[]) => {
		const out: TableText['cells'][number] = []
		note += '|'
		for (const text of row) {
			note += ' '
			out.push({ text, from: note.length, to: note.length + text.length })
			note += `${text} |`
		}
		note += '\n'
		return out
	}
	cells.push(line(rows[0]))
	note += `| ${align.map((a) => (a ? { left: ':--', center: ':-:', right: '--:' }[a] : '---')).join(' | ')} |`
	note += '\n'
	for (const row of rows.slice(1)) cells.push(line(row))
	return { note: note.trimEnd(), table: { cells, alignments: align } }
}

/** The note with the edits made. */
const applied = (note: string, edits: { from: number; to: number; insert: string }[]) =>
	[...edits].sort((a, b) => b.from - a.from).reduce((text, e) => text.slice(0, e.from) + e.insert + text.slice(e.to), note)

describe('a cell’s content', () => {
	test('emphasis and the mark around all of it are read apart from the text', () => {
		const c = readCell('<o-3>~~**1234.5**~~</o-3>', rules('o-3: red; fill yellow'))
		expect(c).toEqual({ inner: '1234.5', bold: true, italic: false, strike: true, highlight: false, style: { color: 'red', cell: { fill: 'yellow' } }, anchors: [] })
	})

	test('a mark on part of the content is content, and `**a** and **b**` is not one bold stretch', () => {
		expect(readCell('<o-1>a</o-1> b', rules('o-1: red'))).toMatchObject({ inner: '<o-1>a</o-1> b', style: {} })
		expect(readCell('**a** and **b**', rules())).toMatchObject({ inner: '**a** and **b**', bold: false })
		expect(readCell('***x***', rules())).toMatchObject({ inner: 'x', bold: true, italic: true })
		expect(readCell('==x==', rules())).toMatchObject({ inner: 'x', highlight: true })
	})

	test('written back: emphasis as Markdown, the look as a mark, none for no look', () => {
		const w = writer(rules())
		expect(writeCell({ inner: 'x', bold: true, italic: true, strike: true, highlight: true, style: {}, anchors: [] }, w.markersFor)).toBe('==~~***x***~~==')
		expect(writeCell({ inner: 'x', bold: false, italic: false, strike: false, highlight: false, style: { cell: {} }, anchors: [] }, w.markersFor)).toBe('x')
		expect(writeCell({ inner: '', bold: true, italic: false, strike: false, highlight: false, style: { cell: { fill: 'red' } }, anchors: [] }, w.markersFor)).toBe('<o-1></o-1>')
	})

	test('comment anchors around all of it are kept apart, inside or outside the mark, and written back outermost', () => {
		const A = 'k3a9x2m1'
		const B = 'zz00aa11'
		const outside = readCell(`<oc-${A}><o-3>**12**</o-3></oc-${A}>`, rules('o-3: red'))
		expect(outside).toMatchObject({ inner: '12', bold: true, style: { color: 'red' }, anchors: [A] })
		const inside = readCell(`<oc-${A}><o-3><oc-${B}>12</oc-${B}></o-3></oc-${A}>`, rules('o-3: red'))
		expect(inside).toMatchObject({ inner: '12', style: { color: 'red' }, anchors: [A, B] })
		expect(writeCell(inside, writer(rules('o-3: red')).markersFor)).toBe(`<oc-${A}><oc-${B}><o-3>12</o-3></oc-${B}></oc-${A}>`)
		// An anchor on part of the content is content.
		expect(readCell(`<oc-${A}>a</oc-${A}> b`, rules())).toMatchObject({ inner: `<oc-${A}>a</oc-${A}> b`, anchors: [] })
	})
})

describe('styling cells', () => {
	test('a commented cell keeps its comment anchor through a restyle, outside the new mark', () => {
		const A = 'k3a9x2m1'
		const { note, table: t } = table([['a', 'b'], [`<oc-${A}>1</oc-${A}>`, '2']])
		const w = writer(rules())
		const edits = restyleCells(t, { minRow: 1, maxRow: 1, minCol: 0, maxCol: 0 }, (c) => setLook(c, 'fill', 'red'), rules(), w.markersFor)
		expect(applied(note, edits).split('\n')[2]).toBe(`| <oc-${A}><o-1>1</o-1></oc-${A}> | 2 |`)
	})

	test('bold on a selection goes into the Markdown; cells already the same aren’t touched', () => {
		const { note, table: t } = table([['a', 'b'], ['**1**', '2']])
		const w = writer(rules())
		const edits = restyleCells(t, { minRow: 1, maxRow: 1, minCol: 0, maxCol: 1 }, (c) => (c.bold = true), rules(), w.markersFor)
		expect(edits).toHaveLength(1)
		expect(applied(note, edits).split('\n')[2]).toBe('| **1** | **2** |')
	})

	test('a fill wraps the content in a mark, keeping its emphasis and an existing look', () => {
		const known = rules('o-1: red')
		const { note, table: t } = table([['h'], ['<o-1>**x**</o-1>']])
		const w = writer(known, 2)
		const edits = restyleCells(t, { minRow: 1, maxRow: 1, minCol: 0, maxCol: 0 }, (c) => setLook(c, 'fill', 'yellow'), known, w.markersFor)
		expect(applied(note, edits).split('\n')[2]).toBe('| <o-2>**x**</o-2> |')
		expect(w.created).toEqual(['o-2: red; fill yellow'])
	})

	test('a look taken back to nothing takes its mark away', () => {
		const known = rules('o-1: fill yellow')
		const { note, table: t } = table([['h'], ['<o-1>x</o-1>']])
		const edits = restyleCells(t, { minRow: 1, maxRow: 1, minCol: 0, maxCol: 0 }, (c) => setLook(c, 'fill', undefined), known, writer(known).markersFor)
		expect(applied(note, edits).split('\n')[2]).toBe('| x |')
	})

	test('borders as a spreadsheet draws them: round the selection, between its cells, or none', () => {
		const { table: t } = table([['h', 'h'], ['a', 'b'], ['c', 'd']])
		const b = { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 }
		const sides = (which: 'outer' | 'inner') => {
			const out: string[] = []
			restyleCells(t, b, (c, at) => {
				bordersFor(c, at, b, which, { line: 'thick' })
				out.push(Object.keys(c.style.cell?.border ?? {}).join(','))
			}, rules(), writer(rules()).markersFor)
			return out
		}
		expect(sides('outer')).toEqual(['top,left', 'top,right', 'bottom,left', 'right,bottom'])
		expect(sides('inner')).toEqual(['right,bottom', 'bottom,left', 'top,right', 'top,left'])
	})
})

describe('alignment', () => {
	test('a selection of whole columns runs from the header to the last row', () => {
		const { table: t } = table([['a', 'b'], ['1', '2']], ['left', null])
		expect(wholeColumns(t, { minRow: 0, maxRow: 1, minCol: 1, maxCol: 1 })).toBe(true)
		expect(wholeColumns(t, { minRow: 1, maxRow: 1, minCol: 1, maxCol: 1 })).toBe(false)
	})
})

describe('merging', () => {
	test('the selection becomes its top-left cell spanning it; the others are cleared', () => {
		const { note, table: t } = table([['h', 'h', 'h'], ['a', 'b', 'c'], ['d', 'e', 'f']])
		const w = writer(rules())
		const edits = mergeEdits(t, { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 }, rules(), w.markersFor)
		expect(applied(note, edits).split('\n').slice(2)).toEqual(['| <o-1>a</o-1> |  | c |', '|  |  | f |'])
		expect(w.created).toEqual(['o-1: merge 2x2'])
	})

	test('merging where a merge is unmerges it', () => {
		const known = rules('o-1: fill red; merge 2x1')
		const { note, table: t } = table([['h', 'h'], ['<o-1>a</o-1>', '']])
		const edits = mergeEdits(t, { minRow: 1, maxRow: 1, minCol: 0, maxCol: 1 }, known, writer(known, 2).markersFor)
		expect(applied(note, edits).split('\n')[2]).toBe('| <o-2>a</o-2> |  |')
	})

	test('a single cell, or the header with body rows, can’t be merged', () => {
		expect(mergeRefusal({ minRow: 1, maxRow: 1, minCol: 0, maxCol: 0 })).not.toBeNull()
		expect(mergeRefusal({ minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 })).not.toBeNull()
		expect(mergeRefusal({ minRow: 0, maxRow: 0, minCol: 0, maxCol: 1 })).toBeNull()
	})
})

describe('text colours with an opacity', () => {
	test('`red/50` reads as a colour and writes back the same', () => {
		const { style, unknown } = parseStyleText('red/50')
		expect(unknown).toEqual([])
		expect(styleText(style)).toBe('red/50')
		expect(parseStyleText('red/0').unknown).toEqual(['red/0'])
	})
})

describe('a styled cell read as data', () => {
	test('a chart reads `<o-3>1234.5</o-3>` as the number 1234.5; an escaped tag is text', async () => {
		const { readCell: chartCell } = await import('../charts/resolve-data')
		expect(chartCell('<o-3>1234.5</o-3>', undefined).value).toBe(1234.5)
		const { withoutMarkTags } = await import('./marks')
		expect(withoutMarkTags('\\<o-1>x\\</o-1>')).toBe('\\<o-1>x\\</o-1>')
	})
})

describe('reading emphasis, closely', () => {
	test('`***`, `__` and `_` read as Markdown does; spaces inside or an escaped closing marker are not emphasis', () => {
		expect(readCell('***x***', rules())).toMatchObject({ inner: 'x', bold: true, italic: true })
		expect(readCell('**x*', rules())).toMatchObject({ bold: false, italic: false })
		expect(readCell('__x__', rules())).toMatchObject({ inner: 'x', bold: true })
		expect(readCell('_x_', rules())).toMatchObject({ inner: 'x', italic: true })
		expect(readCell('** x **', rules())).toMatchObject({ inner: '** x **', bold: false })
		expect(readCell('*a\\*', rules())).toMatchObject({ inner: '*a\\*', italic: false })
	})

	test('made bold, bold inside goes: `**a** b` → `**a b**`; italic the same with single stars', () => {
		const w = writer(rules())
		expect(writeCell({ ...readCell('**a** b', rules()), bold: true }, w.markersFor)).toBe('**a b**')
		expect(writeCell({ ...readCell('*a* b', rules()), italic: true }, w.markersFor)).toBe('*a b*')
	})
})

describe('changes that change nothing', () => {
	test('clearing a fill on cells without one touches nothing, `_x_` and all', () => {
		const { table: t } = table([['h', 'h'], ['_x_', '**~~y~~**']])
		const edits = restyleCells(t, { minRow: 1, maxRow: 1, minCol: 0, maxCol: 1 }, (c) => setLook(c, 'fill', undefined), rules(), writer(rules()).markersFor)
		expect(edits).toEqual([])
	})
})

describe('borders, one side and redrawn', () => {
	test('a single side goes only on that edge of the selection', () => {
		const { table: t } = table([['h', 'h'], ['a', 'b'], ['c', 'd']])
		const b = { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 }
		const out: string[] = []
		restyleCells(t, b, (c, at) => {
			bordersFor(c, at, b, 'left', { line: 'thin' })
			out.push(Object.keys(c.style.cell?.border ?? {}).join(','))
		}, rules(), writer(rules()).markersFor)
		expect(out).toEqual(['left', '', 'left', ''])
	})

	test('redrawing keeps which sides a cell has, with the new line and colour', async () => {
		const { restyleBordersOf } = await import('./table-style')
		const c = readCell('<o-1>x</o-1>', rules('o-1: border top thin; border left dashed red'))
		restyleBordersOf(c, { line: 'thick', color: 'blue' })
		expect(c.style.cell?.border).toEqual({ top: { line: 'thick', color: 'blue' }, left: { line: 'thick', color: 'blue' } })
		const plain = readCell('x', rules())
		restyleBordersOf(plain, { line: 'thick' })
		expect(plain.style.cell).toBeUndefined()
	})
})

describe('decimals, as a sheet’s buttons', () => {
	test('a number without a format: more decimals shows one more than it shows now', async () => {
		const { withCellDecimals } = await import('./table-style-bar')
		const c = readCell('1234.567', rules())
		withCellDecimals(c, (now) => now + 1)
		expect(c.style.cell?.number).toBe('#,##0.0000')
		const text = readCell('n/a', rules())
		withCellDecimals(text, (now) => now + 1)
		expect(text.style.cell).toBeUndefined()
	})

	test('a format’s decimals change within 0–10', async () => {
		const { withCellDecimals } = await import('./table-style-bar')
		const c = readCell('<o-1>5</o-1>', rules('o-1: number "0.00"'))
		withCellDecimals(c, (now) => now - 5)
		expect(c.style.cell?.number).toBe('0')
	})
})

describe('markers that are only text', () => {
	test('made bold, highlighted, italic or struck through, a cell keeps markers that pair up as nothing, escaped', () => {
		const w = writer(rules())
		const wrap = (text: string, flag: 'bold' | 'highlight' | 'italic' | 'strike') => writeCell({ ...readCell(text, rules()), [flag]: true }, w.markersFor)
		expect(wrap('2**10', 'bold')).toBe('**2\\*\\*10**')
		expect(wrap('a == b', 'highlight')).toBe('==a \\=\\= b==')
		expect(wrap('2 * 3', 'italic')).toBe('*2 \\* 3*')
		expect(wrap('x ~~ y', 'strike')).toBe('~~x \\~\\~ y~~')
		expect(wrap('*a* and *b*', 'italic')).toBe('*a and b*')
	})
})
