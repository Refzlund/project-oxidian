import { describe, expect, test } from 'bun:test'
import { evaluateNote, type NoteContext } from '../variables/evaluate'
import { scan } from '../variables/scan'
import { drawingBlock, writeDrawingNote } from './format'
import type { BoxElement, Drawing } from './model'
import { applyBindings, bindingResult, drawingValues } from './values'

const context: NoteContext = {
	external: (target) => (target.note === 'Budget' && target.name === 'total' ? { value: 1200 } : { error: 'No such' }),
	isThisNote: () => false
}

const text = (id: string, x: number, y: number, t: string, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'text', x, y, w: 100, h: 20, text: t, ...over })

describe('variables in drawings', () => {
	const drawing: Drawing = {
		version: 1,
		elements: [
			// Saved out of order: reading order puts a before b.
			text('b', 0, 100, '**$y = $x * 2**\n$y + 1 ='),
			text('a', 0, 0, '**$x = 3**'),
			text('c', 0, 200, 'Budget: {{Budget$total}}')
		]
	}

	test('assignments in a drawing count in the note, in reading order', () => {
		const note = `Before **$z = 1**\n\n${drawingBlock(drawing)}\n\nAfter $x + $y =\n`
		const s = scan(note)
		expect(s.assignments.map((a) => a.name)).toEqual(['z', 'x', 'y'])
		const evaluation = evaluateNote(s, context)
		expect(evaluation.finalValues.get('y')).toEqual({ value: 6 })
		// The note's own calculation after the block sees the drawing's values.
		expect(evaluation.answers.at(-1)?.result).toEqual({ value: 9 })
		// References and calculations inside the drawing stay out of the note's own lists.
		expect(s.queries).toHaveLength(1)
		expect(s.references).toHaveLength(0)
	})

	test('the drawing gets its own answers and references', () => {
		const note = drawingBlock(drawing)
		const s = scan(note)
		const values = drawingValues(s.drawings![0], evaluateNote(s, context))
		expect(values.answers.get('b')?.[0].result).toEqual({ value: 7 })
		const [ref] = values.texts.get('c')!.references
		expect(values.evaluation.resolve(ref.target, ref.start)).toEqual({ value: 1200 })
	})

	test('a value used before it is assigned is an error, like in notes', () => {
		const s = scan(drawingBlock({ version: 1, elements: [text('a', 0, 0, '$late ='), text('b', 0, 50, '**$late = 1**')] }))
		const values = drawingValues(s.drawings![0], evaluateNote(s, context))
		expect('error' in values.answers.get('a')![0].result).toBe(true)
	})

	test("a drawing note's text section isn't read again", () => {
		const note = writeDrawingNote('---\noxidian-drawing: true\n---\n', drawing)
		expect(note).toContain('**$x = 3**')
		const s = scan(note)
		expect(s.assignments.map((a) => a.name)).toEqual(['x', 'y'])
		expect(s.queries).toHaveLength(0)
		expect(s.references).toHaveLength(0)
	})
})

describe('values that drive shapes', () => {
	const drawing: Drawing = {
		version: 1,
		elements: [text('a', 0, 0, '**$h = 4**\n**$c = "red"**'), { id: 'bar', type: 'rectangle', x: 0, y: 50, w: 20, h: 10, bind: { h: '$h * 10', fill: '$c', w: '$missing' } }]
	}
	const s = scan(drawingBlock(drawing))
	const values = drawingValues(s.drawings![0], evaluateNote(s, context))

	test('settings follow their expression; broken ones keep the saved value', () => {
		const bound = applyBindings(drawing.elements[1], (e) => bindingResult(e, values))
		expect(bound.element.h).toBe(40)
		expect(bound.element.fill).toBe('red')
		expect(bound.element.w).toBe(20)
		expect(bound.errors.w).toBeDefined()
	})

	test('a `{{=…}}` calculation in a setting is worked out (it errored: no calculation resolver)', () => {
		const bound = applyBindings({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 1, h: 1, bind: { w: '{{=$h * 5}} + 1', h: '{{=SUM(1, 2)}}' } }, (e) => bindingResult(e, values))
		expect(bound.errors).toEqual({})
		expect(bound.element.w).toBe(21)
		expect(bound.element.h).toBe(3)
	})

	test('values never change the reading order', () => {
		// A bound y moves the shape on screen, but the order uses the saved y.
		const loop: Drawing = {
			version: 1,
			elements: [text('b', 0, 100, '**$y = 200**'), text('a', 0, 300, '**$y = 50**', { bind: { y: '$y' } })]
		}
		const ls = scan(drawingBlock(loop))
		expect(ls.assignments.map((a) => a.expression)).toEqual(['200', '50'])
		const v = drawingValues(ls.drawings![0], evaluateNote(ls, context))
		expect(applyBindings(loop.elements[1], (e) => bindingResult(e, v)).element.y).toBe(50)
		// Same again: shown positions aren't saved, so nothing flips.
		expect(scan(drawingBlock(loop)).assignments.map((a) => a.expression)).toEqual(['200', '50'])
	})

	test('non-colours and non-numbers are refused', () => {
		const bad = applyBindings({ id: 'x', type: 'rectangle', x: 0, y: 0, w: 1, h: 1, bind: { fill: '"banana"', x: '"abc"' } }, (e) => bindingResult(e, values))
		expect(bad.errors.fill).toContain('not a colour')
		expect(bad.errors.x).toContain('not a number')
	})
})

describe('spreadsheet formulas in drawings', () => {
	test('a text with =SUM(…) is answered like in a note', () => {
		const drawing: Drawing = { version: 1, elements: [text('f', 0, 0, '**$x = 4**\n=SUM(1, 2, $x)')] }
		const s = scan(drawingBlock(drawing))
		const values = drawingValues(s.drawings![0], evaluateNote(s, context))
		expect(values.answers.get('f')?.map((a) => a.result)).toEqual([{ value: 7 }])
	})
})
