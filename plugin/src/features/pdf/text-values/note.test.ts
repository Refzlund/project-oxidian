import { describe, expect, test } from 'bun:test'
import type { BoxElement, DrawingElement } from '@oxidian/drawing/model'
import { drawingValues } from '../../drawings/values'
import { evaluateNote, type NoteContext } from '../../variables/evaluate'
import { scan } from '../../variables/scan'
import { companionTextSection, emptyCompanion, writeCompanionNote } from '../core/companion'
import { textBoxesNote } from './note'

/** A text box at a world position. */
const text = (id: string, x: number, y: number, t: string): BoxElement => ({ id, type: 'text', x, y, w: 100, h: 20, text: t })
/** A stroke: no text, never part of the note. */
const stroke: DrawingElement = { id: 's', type: 'stroke', x: 0, y: 0, w: 10, h: 10, points: [[0, 0, 0.5]] } as DrawingElement

/** The companion's own properties (`{{author}}`) and another note's (`{{Budget:total}}`). */
const context: NoteContext = {
	external: (target) => {
		if (!target.note && target.name === 'author') return { value: 'Ada' }
		if (target.note === 'Budget' && target.name === 'total') return { value: 1200 }
		return { error: 'No such' }
	},
	isThisNote: () => false
}

/** What each text box's references read, by id, worked out as the PDF view does. */
function valuesOf(companionText: string | null, elements: DrawingElement[]): Map<string, unknown[]> {
	const note = textBoxesNote(companionText, { version: 1, elements })!
	const noteScan = scan(note.text)
	const drawing = noteScan.drawings!.find((d) => d.from === note.blockFrom)!
	const values = drawingValues(drawing, evaluateNote(noteScan, context))
	const out = new Map<string, unknown[]>()
	for (const [id, placed] of values.texts) out.set(id, placed.references.map((r) => values.evaluation.resolve(r.target, r.start)))
	return out
}

describe('textBoxesNote', () => {
	test('is null when no text box could show a value or an answer', () => {
		expect(textBoxesNote('---\na: 1\n---\n', { version: 1, elements: [text('t', 0, 0, 'Just words'), stroke] })).toBeNull()
		expect(textBoxesNote(null, { version: 1, elements: [] })).toBeNull()
	})

	test('is the companion note without its text section, then a block of the text boxes alone', () => {
		const boxes = [text('t', 0, 0, 'By {{author}}'), stroke]
		const companion = writeCompanionNote(null, emptyCompanion(), 'Paper.pdf') + '\nMy own words.\n'
		const note = textBoxesNote(companion, { version: 1, elements: boxes })!
		expect(note.text.startsWith('---\noxidian-pdf: "[[Paper.pdf]]"\n---\n')).toBe(true)
		expect(note.text).toContain('My own words.')
		expect(note.text).not.toContain(companionTextSection(emptyCompanion()).split('\n')[0])
		expect(note.text.slice(note.blockFrom)).toBe('```oxidian-drawing\n{"version":1}\n{"id":"t","type":"text","x":0,"y":0,"w":100,"h":20,"text":"By {{author}}"}\n```\n')
	})

	test("text boxes read the companion's properties, its own values and other notes'", () => {
		const companion = '---\nauthor: Ada\n---\n**$x = 3**\n'
		const read = valuesOf(companion, [text('a', 0, 0, '{{author}} and {{Budget:total}}'), text('b', 0, 100, 'x is {{$x}}')])
		expect(read.get('a')).toEqual([{ value: 'Ada' }, { value: 1200 }])
		expect(read.get('b')).toEqual([{ value: 3 }])
	})

	test("a text box's assignment is read where the box is, not also from the companion's text section", () => {
		// `{{$y}}` comes before the box assigning `$y`, so it has no value yet: as in a drawing.
		const boxes = [text('a', 0, 0, '{{$y}}'), text('b', 0, 100, '**$y = 5**')]
		// The companion as written: its text section repeats the boxes, above where the block is read.
		const section = `<!-- oxidian-pdf-text -->\n\n${boxes.map((b) => b.text).join('\n\n')}\n\n<!-- /oxidian-pdf-text -->`
		const [read] = valuesOf(`---\na: 1\n---\n${section}\n`, boxes).get('a')!
		expect(read).toHaveProperty('error')
	})

	test('a PDF without a companion note still reads other notes', () => {
		expect(valuesOf(null, [text('a', 0, 0, '{{Budget:total}}')]).get('a')).toEqual([{ value: 1200 }])
	})
})
