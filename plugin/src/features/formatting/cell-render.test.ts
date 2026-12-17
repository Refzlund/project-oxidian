import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { styleRenderedCells, typedNumber } from './cell-render'
import type { CellLook } from './cell-look'

/** A rendered table (as Reading view draws one) in a page; `<o-N>` marks written as in the note. */
function page(rows: string[][]) {
	const window = new Window()
	const doc = window.document as unknown as Document
	const body = rows.map((row, r) => `<tr>${row.map((cell) => (r === 0 ? `<th>${cell}</th>` : `<td>${cell}</td>`)).join('')}</tr>`)
	doc.body.innerHTML = `<table><thead>${body[0]}</thead><tbody>${body.slice(1).join('')}</tbody></table>`
	const marks = () => [...doc.querySelectorAll('*')].filter((el) => /^o-\d+$/.test(el.localName)) as HTMLElement[]
	const cell = (r: number, c: number) => (doc.querySelector('table') as HTMLTableElement).rows[r].cells[c]
	return { doc, marks, cell }
}

const looks = (byId: Record<number, CellLook>) => (id: number) => byId[id]

describe('drawing a cell’s look', () => {
	test('fill, border and alignment go on the cell, not the mark', () => {
		const { marks, cell } = page([['a'], ['<o-1>x</o-1>']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00', border: { bottom: { line: 'thick', color: '#ff0000' } }, align: 'right', valign: 'top' } }))
		const td = cell(1, 0)
		expect(td.style.backgroundImage).toContain('#ffff00')
		// (A hex colour: happy-dom misreads `var()` inside a border shorthand, which Chromium reads fine.)
		expect(td.style.borderBottom).toBe('3px solid #ff0000')
		expect(td.style.textAlign).toBe('right')
		expect(td.style.verticalAlign).toBe('top')
		expect(marks()[0].getAttribute('style')).toBeNull()
	})

	test('a number is shown in its format, and put back as typed when the rule goes', () => {
		const { marks } = page([['a'], ['<o-1><strong>-1234.5</strong></o-1>']])
		styleRenderedCells(marks(), looks({ 1: { number: '#,##0.00;[Red]-#,##0.00' } }))
		expect(marks()[0].textContent).toBe('-1,234.50')
		expect(marks()[0].style.color).toBe('var(--color-red)')
		styleRenderedCells(marks(), looks({}))
		expect(marks()[0].textContent).toBe('-1234.5')
	})

	test('text that isn’t a number is left as it is', () => {
		const { marks } = page([['a'], ['<o-1>n/a</o-1>']])
		styleRenderedCells(marks(), looks({ 1: { number: '0.00' } }))
		expect(marks()[0].textContent).toBe('n/a')
	})

	test('a merge spans the cells and hides the ones it covers, cut at the table’s edge', () => {
		const { marks, cell } = page([
			['h1', 'h2', 'h3'],
			['<o-1>big</o-1>', '', 'c'],
			['', '', 'f']
		])
		styleRenderedCells(marks(), looks({ 1: { merge: { cols: 2, rows: 5 } } }))
		expect(cell(1, 0).colSpan).toBe(2)
		expect(cell(1, 0).rowSpan).toBe(2)
		expect([cell(1, 1), cell(2, 0), cell(2, 1)].map((td) => td.style.display)).toEqual(['none', 'none', 'none'])
		expect(cell(1, 2).style.display).toBe('')
	})

	test('restyled with another look, the old one is gone: no stale fill, merge or hidden cells', () => {
		const { marks, cell } = page([['h1', 'h2'], ['<o-1>big</o-1>', '']])
		styleRenderedCells(marks(), looks({ 1: { fill: 'red', merge: { cols: 2, rows: 1 } } }))
		styleRenderedCells(marks(), looks({ 1: { align: 'center' } }))
		expect(cell(1, 0).style.backgroundImage).toBe('')
		expect(cell(1, 0).colSpan).toBe(1)
		expect(cell(1, 1).style.display).toBe('')
		expect(cell(1, 0).style.textAlign).toBe('center')
	})

	test('a mark outside a table draws no cell look', () => {
		const window = new Window()
		const doc = window.document as unknown as Document
		doc.body.innerHTML = '<p><o-1>12</o-1></p>'
		const mark = doc.querySelector('p')!.firstElementChild as HTMLElement
		styleRenderedCells([mark], looks({ 1: { number: '0.00', fill: 'red' } }))
		expect(mark.textContent).toBe('12')
		expect(doc.querySelector('p')!.getAttribute('style')).toBeNull()
	})
})

describe('numbers as typed', () => {
	test('plain, signed, decimal and exponent forms are numbers; grouped or worded ones are not', () => {
		expect(['12', '-3', '+4.5', '.5', '1e6', ' 7 '].map(typedNumber)).toEqual([12, -3, 4.5, 0.5, 1e6, 7])
		expect(['1,234', '12 kr', '', 'Infinity', '0x10'].map(typedNumber)).toEqual([null, null, null, null, null])
	})
})

describe('text on a fill', () => {
	test('a pale hex fill gets black text, a dark one white; a theme colour’s tint keeps the theme’s', async () => {
		const { textOnFill, pageColors } = await import('../../shared/colors')
		expect(['#b7e1cd', '#ffff00', '#1155cc', '#000000', '#ffffff/30', 'yellow'].map((fill) => textOnFill(fill, pageColors.light))).toEqual(['#000000', '#000000', '#ffffff', '#ffffff', undefined, undefined])
	})

	test('the cell takes it, and a restyle without the fill takes it off', () => {
		const { marks, cell } = page([['a'], ['<o-1>x</o-1>']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#b7e1cd' } }))
		expect(cell(1, 0).style.color).toBe('#000000')
		styleRenderedCells(marks(), looks({ 1: { align: 'left' } }))
		expect(cell(1, 0).style.color).toBe('')
	})
})

describe('one look per cell', () => {
	test('a coloured word inside a filled cell keeps the fill and the merge: the outermost mark decides', () => {
		const { marks, cell } = page([['a', 'b'], ['<o-1>12 <o-2>34</o-2></o-1>', ''], ['<o-3>x</o-3> <o-4>y</o-4>', '']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00', merge: { cols: 2, rows: 1 } }, 2: {}, 3: { fill: '#ff0000' } }))
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')
		expect(cell(1, 0).colSpan).toBe(2)
		expect(cell(1, 1).style.display).toBe('none')
		// (A mark beside it with no cell look doesn't undo it either.)
		expect(cell(2, 0).style.backgroundImage).toContain('#ff0000')
	})

	test('an inner mark’s number is its own, under an outer mark’s fill', () => {
		const { marks } = page([['a'], ['<o-1>x <o-2>1234.5</o-2></o-1>']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00' }, 2: { number: '#,##0.00' } }))
		expect(marks()[1].textContent).toBe('1,234.50')
	})

	test('two marks with cell looks: the outer one’s is drawn', () => {
		const { marks, cell } = page([['a'], ['<o-1>12 <o-2>34</o-2></o-1>']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00' }, 2: { fill: '#ff0000' } }))
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')
	})

	test('restyling only the inner mark keeps the outer mark’s look', () => {
		const { marks, cell } = page([['a'], ['<o-1>12 <o-2>34</o-2></o-1>']])
		const lookOf = looks({ 1: { fill: '#ffff00' } })
		styleRenderedCells(marks(), lookOf)
		styleRenderedCells([marks()[1]], lookOf)
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')
	})

	test('a header cell’s merge stays in the header: it hides no body cell', () => {
		const { marks, cell } = page([['<o-1>Title</o-1>', 'b'], ['c', 'd']])
		styleRenderedCells(marks(), looks({ 1: { merge: { cols: 1, rows: 2 } } }))
		expect(cell(1, 0).style.display).toBe('')
		expect(cell(0, 0).rowSpan).toBe(1)
	})
})

describe('Live Preview’s table editor', () => {
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

	test('a cleared style attribute (clicking into a cell) gets the look back, merges’ hidden cells too', async () => {
		const { marks, cell } = page([['a', 'b'], ['<o-1>big</o-1>', '']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00', align: 'center', merge: { cols: 2, rows: 1 } } }))
		cell(1, 0).removeAttribute('style')
		cell(1, 1).removeAttribute('style')
		await settle()
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')
		expect(cell(1, 0).style.textAlign).toBe('center')
		expect(cell(1, 1).style.display).toBe('none')
	})

	test('a fill alone (no merge) comes back when the style is cleared', async () => {
		const { marks, cell } = page([['a'], ['<o-1>x</o-1>']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00' } }))
		cell(1, 0).removeAttribute('style')
		await settle()
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')
	})

	test('a cell whose content changes but still holds its mark (the cell editor put in it) keeps its look', async () => {
		const { marks, cell } = page([['a'], ['<o-1>x</o-1>']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00' } }))
		cell(1, 0).append(cell(1, 0).ownerDocument.createElement('div'))
		await settle()
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')
	})

	test('a cell being edited (its editor inside it) keeps the look drawn on it, marks or not', async () => {
		const { drawLookOn } = await import('./cell-render')
		const { cell } = page([['a'], ['x']])
		drawLookOn(cell(1, 0), { fill: '#ffff00' })
		cell(1, 0).innerHTML = '<div class="cm-editor">x</div>'
		await settle()
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')
	})

	test('a merge alone, redrawn without marks, is undone', async () => {
		const { marks, cell } = page([['a', 'b'], ['<o-1>big</o-1>', '']])
		styleRenderedCells(marks(), looks({ 1: { merge: { cols: 2, rows: 1 } } }))
		cell(1, 0).innerHTML = 'plain'
		await settle()
		expect(cell(1, 0).colSpan).toBe(1)
		expect(cell(1, 1).style.display).toBe('')
	})

	test('once stopped (the plugin unloading), a cleared look stays cleared', async () => {
		const { stopWatchingTables } = await import('./cell-render')
		const { marks, cell } = page([['a'], ['<o-1>x</o-1>']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00' } }))
		stopWatchingTables()
		cell(1, 0).removeAttribute('style')
		await settle()
		expect(cell(1, 0).style.backgroundImage).toBe('')
	})

	test('a cell whose content is redrawn without marks loses its look and its merge', async () => {
		const { marks, cell } = page([['a', 'b'], ['<o-1>big</o-1>', '']])
		styleRenderedCells(marks(), looks({ 1: { fill: '#ffff00', merge: { cols: 2, rows: 1 } } }))
		cell(1, 0).innerHTML = 'plain'
		await settle()
		expect(cell(1, 0).style.backgroundImage).toBe('')
		expect(cell(1, 0).colSpan).toBe(1)
		expect(cell(1, 1).style.display).toBe('')
	})

	test('a mark not yet in the page is drawn once it is; restyled meanwhile, the older look never lands', async () => {
		const { doc, cell } = page([['a'], ['']])
		const later = doc.createElement('div')
		later.innerHTML = '<o-1>x</o-1>'
		const mark = later.firstElementChild as HTMLElement
		styleRenderedCells([mark], looks({ 1: { fill: '#ffff00' } }))
		cell(1, 0).append(later)
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')

		const other = page([['a'], ['']])
		const waiting = other.doc.createElement('div')
		waiting.innerHTML = '<o-1>x</o-1>'
		const stale = waiting.firstElementChild as HTMLElement
		styleRenderedCells([stale], looks({ 1: { fill: '#ffff00' } }))
		styleRenderedCells([stale], looks({}))
		other.cell(1, 0).append(waiting)
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(other.cell(1, 0).style.backgroundImage).toBe('')
	})
})

describe('the wire from rendered marks', () => {
	test('styling rendered marks draws their cells’ looks', async () => {
		const { styleRenderedMarks } = await import('./reading-view')
		const { marks, cell } = page([['a'], ['<o-1>x</o-1>']])
		styleRenderedMarks(marks(), () => ({ color: 'red', cell: { fill: '#ffff00' } }))
		expect(cell(1, 0).style.backgroundImage).toContain('#ffff00')
	})

	test('a number’s `[Red]` colour goes over its mark’s own colour', async () => {
		const { styleRenderedMarks } = await import('./reading-view')
		const { marks } = page([['a'], ['<o-1>-5</o-1>']])
		styleRenderedMarks(marks(), () => ({ color: '#00ff00', cell: { number: '0;[Red]-0' } }))
		expect(marks()[0].style.color).toBe('var(--color-red)')
	})
})
