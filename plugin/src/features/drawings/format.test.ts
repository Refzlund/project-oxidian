import { describe, expect, test } from 'bun:test'
import {
	changedRange,
	drawingBlock,
	findDrawingBlocks,
	hasDrawingFlag,
	splitOwnRules,
	hasWords,
	withoutFormatting,
	lineOffset,
	locateBlock,
	newDrawingNote,
	parseDrawing,
	readDrawingNote,
	readingOrder,
	replaceBlock,
	serializeDrawing,
	textSection,
	writeDrawingNote
} from './format'
import { textsOf } from './model'
import type { Drawing, DrawingElement } from './model'

const box = (id: string, x: number, y: number, text?: string): DrawingElement => ({
	id,
	type: 'rectangle',
	x,
	y,
	w: 100,
	h: 50,
	...(text === undefined ? {} : { text })
})

describe('block format', () => {
	test('one line per element, and back', () => {
		const drawing: Drawing = { version: 1, elements: [box('a', 0, 0, 'Hi'), box('b', 10.123456, 20, '**$x = 3**')] }
		const source = serializeDrawing(drawing)
		expect(source.split('\n')).toHaveLength(3)
		expect(source.split('\n')[0]).toBe('{"version":1}')
		const back = parseDrawing(source)
		expect(back.elements.map((e) => e.id)).toEqual(['a', 'b'])
		expect(back.elements[1].x).toBe(10.12)
		expect(back.broken).toBeUndefined()
	})

	test('lines that do not parse are kept, never dropped', () => {
		const source = '{"version":1}\n{"id":"a","type":"rectangle","x":0,"y":0,"w":1,"h":1}\n{"id":"b", broken\n'
		const parsed = parseDrawing(source)
		expect(parsed.elements).toHaveLength(1)
		expect(parsed.broken).toEqual(['{"id":"b", broken'])
		expect(serializeDrawing(parsed).endsWith('{"id":"b", broken')).toBe(true)
	})

	test('image elements load, with their file', () => {
		const source = '{"version":1}\n{"id":"i","type":"image","x":0,"y":0,"w":100,"h":50,"src":"Attachments/cat.png"}'
		const parsed = parseDrawing(source)
		expect(parsed.elements).toEqual([{ id: 'i', type: 'image', x: 0, y: 0, w: 100, h: 50, src: 'Attachments/cat.png' }])
		expect(parsed.broken).toBeUndefined()
	})

	test('icon elements load, with their icon', () => {
		for (const icon of ['lucide-star', '⭐']) {
			const line = { id: 'k', type: 'icon', x: 0, y: 0, w: 64, h: 64, icon }
			const parsed = parseDrawing(`{"version":1}\n${JSON.stringify(line)}`)
			expect(parsed.elements).toEqual([line as DrawingElement])
			expect(parsed.broken).toBeUndefined()
		}
	})

	test('any text size, a hairline and square edges come back as they were', () => {
		const line = { id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 0, points: [[0, 0], [10, 0]], strokeWidth: 0.25, strokeEdges: 'square', stroke: 'red/40' } as DrawingElement
		const text = { ...box('t', 0, 0, 'Hi'), type: 'text', fontSize: 10.5 } as DrawingElement
		expect(parseDrawing(serializeDrawing({ version: 1, elements: [line, text] })).elements).toEqual([line, text])
	})

	test('unknown fields survive a round trip', () => {
		const source = '{"version":1,"future":true}\n{"id":"a","type":"ellipse","x":0,"y":0,"w":1,"h":1,"glow":"blue"}'
		expect(serializeDrawing(parseDrawing(source))).toBe(source)
	})

	test('duplicate ids keep the first', () => {
		const line = '{"id":"a","type":"rectangle","x":0,"y":0,"w":1,"h":1}'
		expect(parseDrawing(`{"version":1}\n${line}\n${line.replace('"x":0', '"x":5')}`).elements).toHaveLength(1)
	})

	test('a whole drawing on one line is read too', () => {
		const parsed = parseDrawing('{"version":1,"elements":[{"id":"a","type":"text","x":0,"y":0,"w":1,"h":1,"text":"x"}]}')
		expect(parsed.elements.map((e) => e.id)).toEqual(['a'])
	})

	test('blocks are found outside frontmatter and other code', () => {
		const note = [
			'---',
			'a: 1',
			'---',
			'```js',
			'```oxidian-drawing',
			'```',
			'text',
			'```oxidian-drawing',
			'{"version":1}',
			'```',
			'~~~oxidian-drawing',
			'{"version":1}',
			'~~~'
		].join('\n')
		const blocks = findDrawingBlocks(note)
		expect(blocks).toHaveLength(2)
		expect(blocks[0].source).toBe('{"version":1}')
		expect(note.slice(blocks[0].from, blocks[0].to)).toBe('```oxidian-drawing\n{"version":1}\n```')
	})
})

describe('reading order', () => {
	test('top to bottom, then left to right; tops within 10 px are one row', () => {
		const order = readingOrder([box('c', 0, 100), box('b', 200, 5), box('a', 50, 0), box('d', -10, 8)])
		expect(order.map((e) => e.id)).toEqual(['d', 'a', 'b', 'c'])
	})

	test('nudging a box by a pixel does not swap two texts', () => {
		const before = readingOrder([box('left', 0, 100), box('right', 300, 100)]).map((e) => e.id)
		const after = readingOrder([box('left', 0, 101), box('right', 300, 100)]).map((e) => e.id)
		expect(after).toEqual(before)
	})
})

describe('drawing notes', () => {
	test('a new note is flagged, has a block and a text section', () => {
		const note = newDrawingNote()
		expect(note.startsWith('---\noxidian-drawing: true\n---\n```oxidian-drawing\n')).toBe(true)
		expect(note).toContain('<!-- oxidian-drawing-text -->')
		expect(readDrawingNote(note).drawing.elements).toEqual([])
	})

	test('writing keeps everything else in the note', () => {
		const note = '---\noxidian-drawing: true\ntags: [a]\n---\n```oxidian-drawing\n{"version":1}\n```\n\n<!-- oxidian-drawing-text -->\n\nold\n\n<!-- /oxidian-drawing-text -->\n\nMy own notes below.\n'
		const drawing: Drawing = { version: 1, elements: [box('a', 0, 0, 'See [[Other note]]')] }
		const next = writeDrawingNote(note, drawing)
		expect(next).toContain('tags: [a]')
		expect(next).toContain('My own notes below.')
		expect(next).toContain('See [[Other note]]')
		expect(next).not.toContain('\nold\n')
		expect(readDrawingNote(next).drawing.elements[0].text).toBe('See [[Other note]]')
		// Writing again changes nothing.
		expect(writeDrawingNote(next, drawing)).toBe(next)
	})

	test('in a note with \\r\\n line breaks the drawing and its text section get plain ones, as an older version writes them, and all else keeps its own', () => {
		const windows = (text: string) => text.replaceAll('\n', '\r\n')
		const drawing: Drawing = { version: 1, elements: [box('a', 0, 0, 'One')] }
		const [before, below] = ['---\noxidian-drawing: true\n---\n', '\nBelow\n'].map(windows)
		const empty = drawingBlock({ version: 1, elements: [] })
		expect(writeDrawingNote(windows(`${newDrawingNote()}\nBelow\n`), drawing)).toBe(`${before}${drawingBlock(drawing)}\r\n\r\n${textSection(drawing)}\r\n${below}`)
		// Without a section yet: it goes below the closing fence's line, which stays as it is.
		for (const block of [windows(empty), empty]) expect(writeDrawingNote(`${before}${block}\r\n${below}`, drawing)).toBe(`${before}${drawingBlock(drawing)}\r\n\n${textSection(drawing)}\n${below}`)
	})

	test('a block with plain line endings keeps the Windows ones that some of its lines have: only what changed is another line', () => {
		const [a, b, c] = [box('a', 0, 0), box('b', 0, 50), box('c', 0, 100)]
		const note = (...lines: string[]) => `---\r\n---\r\n\`\`\`oxidian-drawing\n{"version":1}\n${lines.join('')}\`\`\`\r\n\r\n${textSection({ version: 1, elements: [] })}\r\n`
		const [lineA, lineB, lineC] = [a, b, c].map((el) => JSON.stringify(el))
		const moved = { ...c, x: 5 }
		expect(writeDrawingNote(note(`${lineA}\r\n`, `${lineB}\n`, `${lineC}\n`), { version: 1, elements: [a, b, moved] })).toBe(note(`${lineA}\r\n`, `${lineB}\n`, `${JSON.stringify(moved)}\n`))
	})

	test('a note without a block or section gets both after its frontmatter', () => {
		const next = writeDrawingNote('---\noxidian-drawing: true\n---\nHello\n', { version: 1, elements: [box('a', 0, 0, 'A')] })
		expect(next.indexOf('```oxidian-drawing')).toBeLessThan(next.indexOf('<!-- oxidian-drawing-text -->'))
		expect(next).toContain('Hello')
	})

	test('the text section keeps texts from becoming headings or rules', () => {
		const section = textSection({ version: 1, elements: [box('a', 0, 0, '# Title\n---\nbody')] })
		expect(section).toContain('\\# Title\n\\---\nbody')
	})

	test("the text section leaves out a text box's formatting: its marks and its rules", () => {
		const text = '| A | B |\n| --- | --- |\n| <o-1>1</o-1> | \\<o-2> |\n\n<!-- oxidian-format\no-1: fill red\n-->'
		const section = textSection({ version: 1, elements: [box('a', 0, 0, text)] })
		expect(section).toContain('| 1 | \\<o-2> |\n\n<!-- /oxidian-drawing-text -->')
		expect(section).not.toContain('oxidian-format')
		expect(section).not.toContain('fill red')
	})

	test("a text's own rules: only the section ending it, after its words", () => {
		const rules = '\n\n<!-- oxidian-format\no-1: fill red\n-->'
		expect(splitOwnRules('| <o-1>1</o-1> |' + rules)).toEqual({ body: '| <o-1>1</o-1> |', rules })
		expect(splitOwnRules('words')).toEqual({ body: 'words', rules: '' })
		// An example of a section earlier on (in a code block) isn't it; the real one at the end is.
		const example = '```\n<!-- oxidian-format\no-9: red\n-->\n```\nmore'
		expect(splitOwnRules(example + rules)).toEqual({ body: example, rules })
		expect(splitOwnRules(example).rules).toBe('')
		// Not one with text after it, and with \r\n line breaks too.
		expect(splitOwnRules('a' + rules + '\nafter').rules).toBe('')
		expect(withoutFormatting('| <o-1>1</o-1> |\r\n\r\n<!-- oxidian-format\r\no-1: fill red\r\n-->\r\n')).toBe('| 1 |')
	})

	test('a text with nothing but its rules left has no words, and no place in the text section', () => {
		const rulesOnly = '\n\n<!-- oxidian-format\no-1: fill red\n-->'
		expect(hasWords(rulesOnly)).toBe(false)
		expect(hasWords('a' + rulesOnly)).toBe(true)
		expect(textsOf({ version: 1, elements: [box('a', 0, 0, rulesOnly), box('b', 0, 50, 'b')] }).map((el) => el.id)).toEqual(['b'])
	})

	test('the flag', () => {
		expect(hasDrawingFlag({ 'oxidian-drawing': true })).toBe(true)
		expect(hasDrawingFlag({ 'Oxidian-Drawing': 'yes' })).toBe(true)
		expect(hasDrawingFlag({ 'oxidian-drawing': false })).toBe(false)
		expect(hasDrawingFlag({})).toBe(false)
		expect(hasDrawingFlag(undefined)).toBe(false)
	})
})

describe('blocks in other notes', () => {
	test('only the changed stretch is replaced', () => {
		for (const [a, b] of [
			['abcXdef', 'abcYYdef'],
			['same', 'same'],
			['', 'new'],
			['aaa', 'aa'],
			['block\nsection old\nend', 'block2\nsection new\nend']
		]) {
			const r = changedRange(a, b)
			expect(a.slice(0, r.from) + r.insert + a.slice(r.to)).toBe(b)
		}
	})

	test('a block is found by its content; identical ones by the nearest line', () => {
		const block = drawingBlock({ version: 1, elements: [] })
		const note = `A\n${block}\nB\n${block}\n`
		expect(locateBlock(note, '{"version":1}')).toBeNull()
		const second = locateBlock(note, '{"version":1}', lineOffset(note, 4))!
		expect(second.from).toBe(note.lastIndexOf('```oxidian-drawing'))
		expect(locateBlock(`x\n${block}`, '{"version":1}\n')?.from).toBe(2)
		expect(locateBlock(note, '{"version":2}')).toBeNull()
	})

	test('a block is replaced where it is, or found again after the note changed', () => {
		const old = drawingBlock({ version: 1, elements: [] })
		const note = `Intro\n\n${old}\n\nEnd`
		const [block] = findDrawingBlocks(note)
		const next = replaceBlock(note, block, old, { version: 1, elements: [box('a', 0, 0)] })!
		expect(next.startsWith('Intro\n\n```oxidian-drawing\n{"version":1}\n{"id":"a"')).toBe(true)
		expect(next.endsWith('\n\nEnd')).toBe(true)

		const shifted = `More intro\n${note}`
		expect(replaceBlock(shifted, block, old, { version: 1, elements: [] })).toBe(shifted)
		expect(replaceBlock('nothing here', block, old, { version: 1, elements: [] })).toBeNull()
	})
})
