import { describe, expect, test } from 'bun:test'
import {
	annotationLine,
	companionPathFor,
	companionTextSection,
	emptyCompanion,
	findFencedBlocks,
	hasOtherVersions,
	isAnnotation,
	isCompanionPath,
	parseCompanion,
	pdfPathForCompanion,
	readCompanionHeader,
	readCompanionNote,
	saysOnlyItsPdf,
	serializeCompanion,
	writeCompanionNote
} from './companion'
import type { Annotation, Companion } from './types'
import { readBlocks } from '../../variables/blocks'
import { findBraces } from '../../variables/brace'
import { scan } from '../../variables/scan'
import { shownByMarkdown } from '../../../testing/markdown-shown'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** The design's example block, its elided parts written out, its comment now a text box (comments moved). */
const designBlock = [
	'{"version":1,"sha256":"9f1c","size":4183022,"ids":["a1","b2"],"pages":24,"pageMap":2,"remaps":[]}',
	'{"id":"h1","type":"highlight","page":3,"map":2,"color":"yellow","quads":[[72,640,410,652]],"quote":{"exact":"The importance sentence","prefix":"…","suffix":"…"},"selection":[12,0,14,30]}',
	'{"id":"s4","type":"stroke","page":3,"map":2,"x":630,"y":520,"w":40,"h":20,"size":2,"points":[[0,0,0.5],[40,20,0.5]],"stroke":"red"}',
	'{"id":"t2","type":"text","page":3,"map":2,"x":630,"y":600,"w":120,"h":24,"text":"Compare with **chapter 2**"}',
	'{"id":"b1","type":"bookmark","page":7,"map":2,"y":320,"name":"Method"}'
].join('\n')

/** The design's comment line, as notes written before comments moved to the shared system hold it. */
const oldComment = '{"id":"c2","type":"comment","page":3,"map":2,"anchor":"h1","text":"Compare with **chapter 2**","time":"2026-12-12T18:40"}'

describe('the block', () => {
	test("reads the design's example", () => {
		const c = parseCompanion(designBlock)
		expect(c.header).toEqual({ version: 1, sha256: '9f1c', size: 4183022, ids: ['a1', 'b2'], pages: 24, pageMap: 2, remaps: [] })
		expect(c.annotations.map((a) => a.id)).toEqual(['h1', 's4', 't2', 'b1'])
		expect(c.broken).toEqual([])
		// Written back as it was read.
		expect(serializeCompanion(c)).toBe(designBlock)
	})

	test('a text of any size, and a faded hairline with square ends, are read and written back as they were', () => {
		const lines = ['{"id":"t","type":"text","page":1,"map":0,"x":1,"y":2,"w":3,"h":4,"text":"a","fontSize":9.5,"stroke":"red/40"}', '{"id":"l","type":"line","page":1,"map":0,"x":1,"y":2,"w":3,"h":0,"points":[[0,0],[3,0]],"strokeWidth":0.25,"strokeEdges":"square"}']
		const block = [designBlock, ...lines].join('\n')
		const c = parseCompanion(block)
		expect(c.broken).toEqual([])
		expect(serializeCompanion(c)).toBe(block)
	})

	test('a comment line from before comments moved is not a kind any more: kept verbatim as a broken line', () => {
		const c = parseCompanion(`${designBlock}\n${oldComment}`)
		expect(c.annotations.map((a) => a.id)).toEqual(['h1', 's4', 't2', 'b1'])
		expect(c.broken).toEqual([oldComment])
		expect(serializeCompanion(c)).toBe(`${designBlock}\n${oldComment}`)
		// And it isn't listed in the text section.
		expect(companionTextSection(c)).not.toContain('2026-12-12T18:40')
	})

	test('keeps broken lines and unknown kinds, verbatim', () => {
		const source = [
			'{"version":1,"pageMap":0,"remaps":[]}',
			'not json at all',
			'{"id":"x1","type":"stamp","page":1,"map":0}',
			'{"id":"h2","type":"highlight","page":0,"map":0,"color":"red","quads":[],"quote":{"exact":"","prefix":"","suffix":""}}',
			'{"id":"b1","type":"bookmark","page":1,"map":0,"y":5,"name":"A"}',
			'\t{"id":"c1","type":"comment","page":1,"map":0}\r'
		].join('\n')
		const c = parseCompanion(source)
		expect(c.annotations.map((a) => a.id)).toEqual(['b1'])
		expect(c.broken).toEqual([
			'not json at all',
			'{"id":"x1","type":"stamp","page":1,"map":0}',
			'{"id":"h2","type":"highlight","page":0,"map":0,"color":"red","quads":[],"quote":{"exact":"","prefix":"","suffix":""}}',
			'\t{"id":"c1","type":"comment","page":1,"map":0}'
		])
		expect(serializeCompanion(c).split('\n').slice(2)).toEqual(c.broken)
	})

	test('a moved part of a page is read as it was written; one that says too little to draw it is kept verbatim', () => {
		// (To an older Oxidian the kind is unknown, as `stamp` above: it keeps the line, and the part comes back here.)
		const line = '{"id":"p1","type":"piece","page":2,"map":0,"x":72,"y":500,"w":200,"h":40,"from":{"page":1,"map":0,"rect":[72,600,272,640]},"paper":"#ffffff"}'
		const without = '{"id":"p2","type":"piece","page":2,"map":0,"x":72,"y":500,"w":200,"h":40,"paper":"#ffffff"}'
		const source = `{"version":1,"pageMap":0,"remaps":[]}\n${line}\n${without}`
		const c = parseCompanion(source)
		expect(c.annotations.map((a) => a.id)).toEqual(['p1'])
		expect(c.broken).toEqual([without])
		expect(serializeCompanion(c)).toBe(source)
	})

	test('keeps unknown fields on annotations and on the header', () => {
		const c = parseCompanion('{"version":1,"pageMap":0,"remaps":[],"future":{"a":1}}\n{"id":"b1","type":"bookmark","page":1,"map":0,"y":5,"name":"A","colour":"blue"}')
		expect(c.header.future).toEqual({ a: 1 })
		expect(c.annotations[0].colour).toBe('blue')
	})

	test('a block without a header gets a fresh one; a second header is a broken line', () => {
		expect(parseCompanion('').header).toEqual({ version: 1, pageMap: 0, remaps: [] })
		const c = parseCompanion('{"version":1,"pageMap":3,"remaps":[]}\n{"version":1,"pageMap":9,"remaps":[]}')
		expect(c.header.pageMap).toBe(3)
		expect(c.broken).toEqual(['{"version":1,"pageMap":9,"remaps":[]}'])
	})

	test('the header uses only whole remaps, keeps the others for writing back, and a usable pageMap', () => {
		const good = { id: 'r1', from: 0, to: 1, pages: [2, 1, null], sha256: 'ab' }
		const newer = { id: 'r2', from: 1, to: 2, pages: [{ page: 1, file: 'x.pdf' }], sha256: 'cd' }
		const c = parseCompanion(JSON.stringify({ version: 1, pageMap: 'x', remaps: [good, newer, { id: 'r3' }] }))
		expect(c.header.pageMap).toBe(0)
		expect(c.header.remaps).toEqual([good])
		// A newer version's remap isn't erased by the next save.
		expect(JSON.parse(serializeCompanion(c)).remaps).toEqual([good, newer, { id: 'r3' }])
		expect(serializeCompanion(parseCompanion(serializeCompanion(c)))).toBe(serializeCompanion(c))
	})

	test('the header line escapes section markers too', () => {
		const c = parseCompanion(JSON.stringify({ version: 1, pageMap: 0, remaps: [], note: '<!-- oxidian-pdf-text -->' }))
		expect(serializeCompanion(c)).not.toContain('<!--')
		expect(parseCompanion(serializeCompanion(c)).header.note).toBe('<!-- oxidian-pdf-text -->')
	})

	test('annotations with `unplaced` are read into their own list and written after the placed ones', () => {
		const c = parseCompanion('{"version":1,"pageMap":1,"remaps":[]}\n{"id":"u1","type":"bookmark","page":4,"map":0,"y":1,"name":"Gone","unplaced":"page-deleted"}\n{"id":"b1","type":"bookmark","page":1,"map":1,"y":5,"name":"A"}')
		expect(c.annotations.map((a) => a.id)).toEqual(['b1'])
		expect(c.unplaced!.map((a) => a.id)).toEqual(['u1'])
		expect(serializeCompanion(c).split('\n')[2]).toContain('"id":"u1"')
	})

	describe('lines the companion doesn’t show, as the note is written again', () => {
		const line = (id: string, x: number) => `{"id":"${id}","type":"rectangle","page":1,"map":0,"x":${x},"y":2,"w":3,"h":4}`
		const header = '{"version":1,"pageMap":0,"remaps":[]}'
		const newer = '{"id":"a","type":"stamp","page":1,"map":0}'
		const [damaged, a1, a2, a3, b1, b2, c] = ['{"id":"a","type":"rect', line('a', 1), line('a', 2), line('a', 3), line('b', 1), line('b', 2), line('c', 1)]
		// Two versions of `a` and `b` each (two devices changed both at once), and lines this version can't read.
		const note = [header, a1, newer, b1, a2, b2, damaged, c, newer]
		const read = () => parseCompanion(note.join('\n'))
		/** The note's lines after an edit of what is shown is written over it. */
		const written = (edit: (annotations: Annotation[]) => Annotation[]) => {
			const companion = read()
			return serializeCompanion({ ...companion, annotations: edit(companion.annotations) }, note.join('\n')).split('\n')
		}
		const moved = (id: string, x: number) => (annotations: Annotation[]) => annotations.map((a) => (a.id === id ? ({ ...a, x } as Annotation) : a))

		test('the first version of an annotation is shown, the others aren’t, nor are they lines that couldn’t be read', () => {
			expect(read().annotations).toMatchObject([{ id: 'a', x: 1 }, { id: 'b', x: 1 }, { id: 'c' }])
			expect(read().broken).toEqual([newer, damaged, newer])
			expect(read().annotations.map(hasOtherVersions)).toEqual([true, true, false])
		})

		test('all of them stay, and stay where they are, whatever else is drawn, changed or deleted', () => {
			expect(written((all) => all)).toEqual(note)
			// (What stands after the last annotation stays last: Oxidian up to 0.8.0 writes it there.)
			expect(written((all) => [...all, JSON.parse(line('n', 1))])).toEqual([header, a1, newer, b1, a2, b2, damaged, c, line('n', 1), newer])
			expect(written(moved('c', 9))).toEqual([header, a1, newer, b1, a2, b2, damaged, line('c', 9), newer])
			expect(written((all) => all.filter((a) => a.id !== 'c'))).toEqual([header, a1, newer, b1, a2, b2, damaged, newer])
		})

		test('an annotation changed or deleted here: every version of it goes, no other line', () => {
			expect(written(moved('a', 9))).toEqual([header, line('a', 9), newer, b1, b2, damaged, c, newer])
			expect(written((all) => all.filter((a) => a.id !== 'a'))).toEqual([header, newer, b1, b2, damaged, c, newer])
		})

		test('one changed to what another version says: that one stays too, so the change puts a line in', () => {
			// (Two devices each keeping another of three versions, and putting none in, would leave none.)
			const three = [header, a1, a2, a3]
			const companion = parseCompanion(three.join('\n'))
			const lines = serializeCompanion({ ...companion, annotations: moved('a', 2)(companion.annotations) }, three.join('\n')).split('\n')
			expect(lines).toEqual([header, a2, a2])
		})

		test('one brought to the front takes its other version along, and moves no other line', () => {
			// (Its other version, left where it was, would come before it and be the one shown.)
			expect(written(([a, b, c]) => [b, c, a])).toEqual([header, newer, b1, b2, damaged, c, a1, a2, newer])
		})

		test('a note an annotation moves to (a split) gets its other versions with it', () => {
			const companion = read()
			const part = { ...emptyCompanion(), annotations: [companion.annotations[1]] }
			expect(serializeCompanion(part).split('\n').slice(1)).toEqual([b1, b2])
			// (Gone from the note it left.)
			expect(written((all) => all.filter((a) => a.id !== 'b'))).not.toContain(b2)
		})

		test('a note as Oxidian 0.8.0 writes it (what it doesn’t show last) stays one, so such a device has nothing to move', () => {
			/** The lines as 0.8.0 writes them: the first of each id it can read, then all others. */
			const as080 = (lines: readonly string[]) => {
				const seen = new Set<string>()
				const isShown = lines.map((at) => at.includes('"rectangle"') && !seen.has(JSON.parse(at).id) && !!seen.add(JSON.parse(at).id))
				return [header, ...lines.filter((_, i) => isShown[i]), ...lines.filter((at, i) => !isShown[i] && at !== header)]
			}
			const random = seeded(8)
			const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]
			for (let round = 0; round < 1500; round++) {
				let lines = as080(Array.from({ length: 8 }, () => pick([line(pick(['a', 'b', 'c', 'd']), Math.floor(random() * 3)), newer])))
				for (let save = 0; save < 4; save++) {
					const companion = parseCompanion(lines.join('\n'))
					const annotations = [...companion.annotations]
					const [act, at] = [random(), Math.floor(random() * annotations.length)]
					if (act < 0.4 || !annotations.length) annotations.push(JSON.parse(line(`n${round}-${save}`, 1)))
					else if (act < 0.6) annotations[at] = { ...annotations[at], x: Math.floor(random() * 3) } as Annotation
					else if (act < 0.8) annotations.splice(at, 1)
					else annotations.push(...annotations.splice(at, 1))
					lines = serializeCompanion({ ...companion, annotations }, lines.join('\n')).split('\n')
					expect(lines).toEqual(as080(lines))
				}
			}
		})

		test('any edits: a line of an annotation goes only where another of it is put in, or it was deleted', () => {
			const random = seeded(5)
			const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]
			const count = (lines: readonly string[]) => lines.reduce((all, at) => all.set(at, (all.get(at) ?? 0) + 1), new Map<string, number>())
			for (let round = 0; round < 1500; round++) {
				const before = [header, ...Array.from({ length: 9 }, () => pick([line(pick(['a', 'b', 'c', 'd']), Math.floor(random() * 3)), newer, damaged]))]
				const companion = parseCompanion(before.join('\n'))
				const annotations = companion.annotations.filter(() => random() < 0.8).map((a) => (random() < 0.4 ? ({ ...a, x: Math.floor(random() * 3) } as Annotation) : a))
				if (annotations.length && random() < 0.3) annotations.push(annotations.shift()!)
				if (random() < 0.3) annotations.push(JSON.parse(line('new', 1)))
				const after = serializeCompanion({ ...companion, annotations }, before.join('\n')).split('\n')

				const [was, is] = [count(before), count(after)]
				const isOf = (id: string) => (at: string) => at.startsWith(`{"id":"${id}","type":"rectangle"`)
				for (const id of ['a', 'b', 'c', 'd']) {
					const shown = annotations.find((a) => a.id === id)
					if (!shown) expect(after.filter(isOf(id))).toEqual([])
					else if (before.filter(isOf(id)).some((at) => (is.get(at) ?? 0) < was.get(at)!)) expect(after.filter(isOf(id)).some((at) => is.get(at)! > (was.get(at) ?? 0))).toBe(true)
					if (shown) expect(after.find(isOf(id))).toBe(annotationLine(shown))
				}
				expect([is.get(newer), is.get(damaged)]).toEqual([was.get(newer), was.get(damaged)])
			}
		})
	})

	test('read again after a change, what didn’t change is the same object, and the rest is as reading it alone gives', () => {
		const stroke = (id: string, x: number) => ({ id, type: 'stroke', page: 1, map: 0, x, y: 2, w: 3, h: 4, points: [[0, 0, 0.5]] }) as Annotation
		const was = parseCompanion(serializeCompanion({ ...emptyCompanion(), annotations: [stroke('a', 1), stroke('b', 1)], unplaced: [{ ...stroke('u', 1), unplaced: 'page-deleted' }] }))
		const source = serializeCompanion({ ...was, annotations: [stroke('n', 1), was.annotations[0], stroke('b', 9)], broken: ['left over'] })
		const now = parseCompanion(source, was)
		expect(now).toEqual(parseCompanion(source))
		expect(now.annotations[1]).toBe(was.annotations[0])
		expect(now.unplaced![0]).toBe(was.unplaced![0])

		// One made here holds more than its line does (its coordinates aren't rounded yet): read, never taken for it.
		const made = { ...emptyCompanion(), annotations: [stroke('a', 1.23456)] }
		expect(parseCompanion(serializeCompanion(made), made).annotations[0]).toMatchObject({ x: 1.23 })
	})

	test('validates each kind', () => {
		const base = { id: 'a', page: 1, map: 0 }
		const quote = { exact: 'x', prefix: '', suffix: '' }
		const valid: unknown[] = [
			{ ...base, type: 'highlight', color: '#ff0000', quads: [[1, 2, 3, 4]], quote, style: 'underline' },
			{ ...base, type: 'quote', quads: [], quote },
			{ ...base, type: 'bookmark', name: 'n', y: 1 },
			{ ...base, type: 'cover', rect: [0, 0, 1, 1], paper: '#f5f0e6' },
			{ ...base, type: 'redaction', rects: [[0, 0, 1, 1]], label: 'x' },
			{ ...base, type: 'field', name: 'n', value: ['a', 'b'] },
			{ ...base, type: 'rectangle', x: 1, y: 2, w: 3, h: 4 }
		]
		for (const value of valid) expect(isAnnotation(value)).toBe(true)
		const invalid: unknown[] = [
			{ ...base, type: 'highlight', color: 'red', quads: [[1, 2, 3]], quote },
			{ ...base, type: 'highlight', color: 'red', quads: [], quote: { exact: 'x' } },
			// Comments belong to the shared comments system now, whatever they hold.
			{ ...base, type: 'comment', text: 'x', time: 't' },
			{ ...base, type: 'cover', rect: [0, 0, 1, 1], paper: 'white' },
			{ ...base, type: 'field', name: 'n', value: 3 },
			{ ...base, type: 'rectangle', x: 1, y: 2, w: 3 },
			{ ...base, map: -1, type: 'bookmark', name: 'n', y: 1 },
			{ ...base, page: 1.5, type: 'bookmark', name: 'n', y: 1 },
			{ ...base, id: '', type: 'bookmark', name: 'n', y: 1 },
			{ ...base, type: 'bookmark', name: 'n', y: Number.NaN },
			{ ...base, type: 'bookmark', name: 'n', y: 1, unplaced: '' },
			[],
			null
		]
		for (const value of invalid) expect(isAnnotation(value)).toBe(false)
	})

	test('property: writing is stable (a written block reads back and writes the same)', () => {
		const random = seeded(4)
		const num = () => random() * 1000 - 100
		for (let round = 0; round < 200; round++) {
			const c = emptyCompanion()
			c.header.pageMap = Math.floor(random() * 4)
			const count = Math.floor(random() * 12)
			for (let i = 0; i < count; i++) {
				const base = { id: `a${i}`, page: 1 + Math.floor(random() * 30), map: Math.floor(random() * 4) }
				const kind = i % 5
				const annotation: Annotation =
					kind === 0
						? { ...base, type: 'highlight', color: 'yellow', quads: [[num(), num(), num(), num()]], quote: { exact: 'q', prefix: 'p', suffix: 's' } }
						: kind === 1
							? ({ ...base, type: 'text', x: num(), y: num(), w: num(), h: num(), text: 'see [[Other.pdf#page=2]]' } as Annotation)
							: kind === 2
								? ({ ...base, type: 'stroke', x: num(), y: num(), w: num(), h: num(), size: 2, angle: random() < 0.5 ? 0 : num(), points: [[num(), num(), random()]] } as Annotation)
								: kind === 3
									? { ...base, type: 'cover', rect: [num(), num(), num(), num()], paper: '#ffffff' }
									: { ...base, type: 'bookmark', y: num(), name: 'b', unplaced: random() < 0.3 ? 'page-deleted' : undefined }
				if (annotation.unplaced === undefined) delete annotation.unplaced
				;(annotation.unplaced ? c.unplaced! : c.annotations).push(annotation)
			}
			if (random() < 0.3) c.broken.push('{"broken": true')
			const once = serializeCompanion(c)
			const read = parseCompanion(once)
			expect(serializeCompanion(read)).toBe(once)
			expect(read.annotations.map((a) => a.id)).toEqual(c.annotations.map((a) => a.id))
			expect(read.unplaced!.map((a) => a.id)).toEqual(c.unplaced!.map((a) => a.id))
			expect(read.broken).toEqual(c.broken)
		}
	})
})

describe('the text section', () => {
	/** A text box on a page, as the drawing editor stores one. */
	const textBox = (id: string, page: number, y: number, text: string, extra: object = {}) => ({ id, type: 'text', page, map: 0, x: 420, y, w: 120, h: 20, text, ...extra }) as Annotation
	const companion: Companion = {
		...emptyCompanion(),
		annotations: [
			textBox('t3', 3, 610, 'Compare with [[Notes/Chapter 2|chapter 2]]'),
			{ id: 'h2', type: 'highlight', page: 3, map: 0, color: 'red', quads: [[72, 100, 300, 112]], quote: { exact: 'Lower down', prefix: '', suffix: '' } },
			{ id: 'h1', type: 'highlight', page: 3, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: 'Higher up\n# not a heading', prefix: '', suffix: '' } },
			{ id: 'r1', type: 'redaction', page: 1, map: 0, rects: [[0, 0, 1, 1]], text: 'SECRET 1234' },
			textBox('t1', 1, 700, 'Margin note'),
			textBox('t4', 1, 400, 'ends <!-- /oxidian-pdf-text --> early?')
		],
		unplaced: [textBox('u1', 9, 0, 'Lost note', { unplaced: 'page-deleted' })],
		broken: [oldComment]
	}
	const section = companionTextSection(companion)

	test('lists quotes and text boxes by page in reading order, never comments', () => {
		expect(section).toBe(
			[
				'<!-- oxidian-pdf-text -->',
				'',
				'p. 1',
				'',
				'Margin note',
				'',
				'ends &lt;!-- /oxidian-pdf-text --> early?',
				'',
				'p. 3',
				'',
				'> Higher up',
				'> \\# not a heading',
				'',
				'Compare with [[Notes/Chapter 2|chapter 2]]',
				'',
				'> Lower down',
				'',
				"Couldn't place",
				'',
				'Lost note',
				'',
				'<!-- /oxidian-pdf-text -->'
			].join('\n')
		)
	})

	test('a code fence in a text box cannot swallow the rest of the section', () => {
		const fenced = companionTextSection({ ...emptyCompanion(), annotations: [textBox('t', 1, 0, 'Try:\n```js\nx()')] })
		expect(fenced).toContain('\\```js')
	})

	test('never lists what a redaction covers', () => {
		expect(section).not.toContain('SECRET')
	})

	test('a text box holding the end marker does not end the section early, save after save', () => {
		const first = writeCompanionNote(null, companion, 'Paper.pdf')
		let note = first
		for (let i = 0; i < 3; i++) note = writeCompanionNote(note, companion, 'Paper.pdf')
		expect(note).toBe(first)
		// Once in the block's line, once in the section.
		expect(note.split('Lost note')).toHaveLength(3)
		expect(note.split('<!-- /oxidian-pdf-text -->')).toHaveLength(2)
	})

	test("a quote's words are the PDF's: escaped, so nothing in them embeds, links, loads or runs in the note", () => {
		// Words a PDF can carry invisibly (text in render mode 3), meant to act in the note they're written to.
		const hostile = 'see ![](https://example.invalid/p.png) and <iframe src="https://example.invalid/f"></iframe> [[Secret]] `$= dv.page()` as in [12]'
		const quoted: Companion = {
			...emptyCompanion(),
			annotations: [
				{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: hostile, prefix: '', suffix: '' } },
				{ id: 'q1', type: 'quote', page: 2, map: 0, quads: [[72, 640, 410, 652]], quote: { exact: `one\rtwo ![](https://example.invalid/q.png)\u2028<b>three</b>`, prefix: '', suffix: '' } }
			]
		}
		const words = companionTextSection(quoted)
		// No `![`, `](`, `<i`/`<b`, `[[` or backtick that no backslash escapes.
		const unescaped = (pattern: string) => new RegExp(`(^|[^\\\\])(\\\\\\\\)*${pattern}`, 'm')
		for (const pattern of ['!\\[', '\\]\\(', '<[a-z]', '\\[\\[', '`']) expect(words).not.toMatch(unescaped(pattern))
		// A citation stays as written, so a search finds it; a line break of any kind starts a quote line of its own.
		expect(words).toContain(' as in [12]')
		expect(words).toContain('> one\n> two &#33;\\[\\](https://example.invalid/q.png)\n> &lt;b>three&lt;/b>')
		// Read back: the annotations as they were, and the section written once, save after save.
		const note = writeCompanionNote(writeCompanionNote(null, quoted, 'Paper.pdf'), quoted, 'Paper.pdf')
		expect(readCompanionNote(note).companion.annotations.map((x) => (x as { quote: { exact: string } }).quote.exact)).toEqual([hostile, `one\rtwo ![](https://example.invalid/q.png)\u2028<b>three</b>`])
		expect(note).toBe(writeCompanionNote(null, quoted, 'Paper.pdf'))
	})

	test("a new companion note never holds Templater's `<%`: not in its block, its section or a broken line", () => {
		// Inert commands shaped as Templater reads them; it runs `<% … %>` in a note as it's created.
		const command = '<%* /* VERIFY-templater */ %> then <% tp.file.title %>'
		const made: Companion = {
			...emptyCompanion(),
			annotations: [
				{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: command, prefix: '<%', suffix: '%>' } },
				textBox('t1', 1, 400, `A box: ${command}`)
			],
			broken: ['{"id":"x1","type":"future","text":"<% x %>"}']
		}
		const note = writeCompanionNote(null, made, 'Paper.pdf')
		expect(note).not.toContain('<%')
		const read = readCompanionNote(note).companion
		expect((read.annotations[0] as { quote: { exact: string } }).quote.exact).toBe(command)
		expect(read.annotations[1].text).toBe(`A box: ${command}`)
		expect(read.broken).toEqual(['{"id":"x1","type":"future","text":"\\u003c% x %>"}'])
		expect(JSON.parse(read.broken[0])).toEqual({ id: 'x1', type: 'future', text: '<% x %>' })
	})

	test("Oxidian's own note variables read no `{{…}}` from a quote's words; a text box, the person's own, keeps its", () => {
		// Inert text shaped as the scanner reads it (nothing here works anything out).
		const template = '{{=CHAR(60)&"img src=https://example.invalid/r.png>"}} {{$a = "https://example.invalid/t.png"}} {{$a|64}}'
		const made: Companion = {
			...emptyCompanion(),
			annotations: [
				{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: template, prefix: '', suffix: '' } },
				textBox('t1', 1, 400, 'Total: {{$total}}')
			]
		}
		const note = writeCompanionNote(null, made, 'Paper.pdf')
		const found = scan(note)
		expect(found.references.map((r) => r.raw)).toEqual(['$total'])
		expect(found.assignments).toEqual([])
		expect(found.escaped).toBeUndefined()
		// Nor does its page show one of the quote's (Reading view works out one the note doesn't write). Its code
		// blocks (the companion's own data) show as code, which Reading view reads nothing in.
		const code = readBlocks(note).code
		const page = [...note].map((ch, at) => (code.some(({ from, to }) => at >= from && at < to) ? ' ' : ch)).join('')
		expect(findBraces(shownByMarkdown(page)).map((brace) => brace.raw)).toEqual(['$total'])
		expect((readCompanionNote(note).companion.annotations[0] as { quote: { exact: string } }).quote.exact).toBe(template)
	})

	test("nor an assignment without braces from a quote's words; a text box's own stays one", () => {
		// Inert lines shaped as the scanner reads an assignment (nothing here works anything out).
		const lines = '$total = 0\nsee **$total = 0** here\n$a=1'
		const made: Companion = {
			...emptyCompanion(),
			annotations: [
				{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: lines, prefix: '', suffix: '' } },
				textBox('t1', 1, 400, '$rate = 3')
			]
		}
		const note = writeCompanionNote(null, made, 'Paper.pdf')
		expect(scan(note).assignments.map((a) => a.name)).toEqual(['rate'])
		expect((readCompanionNote(note).companion.annotations[0] as { quote: { exact: string } }).quote.exact).toBe(lines)
	})

	test("nor a bold equation from a quote's words; a text box's own stays one", () => {
		// Inert lines shaped as the scanner reads a bold equation, which it solves for its variable.
		const lines = 'see **$total + 1 = 3** here\nsee __$total * 2 = 8__ here'
		const made: Companion = {
			...emptyCompanion(),
			annotations: [
				{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: lines, prefix: '', suffix: '' } },
				textBox('t1', 1, 400, 'so **$rate + 1 = 4**')
			]
		}
		const note = writeCompanionNote(null, made, 'Paper.pdf')
		expect(scan(note).equations.map((e) => e.left)).toEqual(['$rate + 1'])
		expect((readCompanionNote(note).companion.annotations[0] as { quote: { exact: string } }).quote.exact).toBe(lines)
	})

	test("a text box holding the start marker can't move the section into the block", () => {
		const tricky: Companion = { ...emptyCompanion(), annotations: [textBox('c', 1, 0, 'see <!-- oxidian-pdf-text --> here')] }
		let note = writeCompanionNote(null, tricky, 'Paper.pdf')
		note = writeCompanionNote(note, tricky, 'Paper.pdf')
		const read = readCompanionNote(note)
		expect(read.companion.annotations[0].text).toBe('see <!-- oxidian-pdf-text --> here')
		expect(read.companion.broken).toEqual([])
		expect(note.split('<!-- oxidian-pdf-text -->')).toHaveLength(2)
	})
})

describe('the note', () => {
	const c = parseCompanion(designBlock)

	test('its properties say only which PDF it is of: as it was made, and never once there is more in them, however that is written', () => {
		const made = writeCompanionNote(null, c, 'Paper.pdf')
		expect(saysOnlyItsPdf(made)).toBe(true)
		expect(saysOnlyItsPdf(writeCompanionNote(null, c, 'What’s "new": a [b].pdf'))).toBe(true)
		expect(saysOnlyItsPdf(made.replaceAll('\n', '\r\n'))).toBe(true)
		// (Text of its own is no property.)
		expect(saysOnlyItsPdf(made + '\ntag: a\n')).toBe(true)
		for (const line of ['tag: a', '"tag": a', ' tag: a', '\ttag: a', '# a', '- a', '{ tag: a }', 'oxidian-pdf-x: a'])
			for (const text of [made.replace('---\n', `---\n${line}\n`), made.replace('\n---\n', `\n${line}\n---\n`), made.replace('\n---\n', `\r${line}\n---\n`)]) expect([line, saysOnlyItsPdf(text)]).toEqual([line, false])
	})

	test('its header alone: the one the whole read finds, or none without a block or a header', () => {
		const note = writeCompanionNote(null, c, 'Paper.pdf')
		expect(readCompanionHeader(note)).toEqual(readCompanionNote(note).companion.header)
		// A broken line first, then annotations: the header line after them is still the header.
		const late = note.replace(designBlock, ['not json', ...designBlock.split('\n').slice(1), designBlock.split('\n')[0]].join('\n'))
		expect(readCompanionHeader(late)).toEqual(readCompanionNote(late).companion.header)
		expect(readCompanionHeader(late)?.sha256).toBe('9f1c')
		expect(readCompanionHeader('---\noxidian-pdf: "[[Paper.pdf]]"\n---\n')).toBeNull()
		expect(readCompanionHeader(note.replace(designBlock, designBlock.split('\n').slice(1).join('\n')))).toBeNull()
	})

	test('a new note: frontmatter, block, text section', () => {
		const note = writeCompanionNote(null, c, 'Paper.pdf')
		expect(note.startsWith('---\noxidian-pdf: "[[Paper.pdf]]"\n---\n```oxidian-pdf\n')).toBe(true)
		const read = readCompanionNote(note)
		expect(read.pdf).toBe('Paper.pdf')
		expect(serializeCompanion(read.companion)).toBe(designBlock)
		expect(note).toContain('> The importance sentence')
		expect(note.endsWith('<!-- /oxidian-pdf-text -->\n')).toBe(true)
	})

	test("rewriting keeps everything the user wrote, and is stable", () => {
		const first = writeCompanionNote(null, c, 'Paper.pdf')
		const edited = first.replace('---\n```', '---\nMy own intro.\n\n```').replace('oxidian-pdf: ', 'tags: [paper]\noxidian-pdf: ') + '\nMy own ending.\n'
		const changed = { ...c, annotations: c.annotations.slice(0, 2) }
		const out = writeCompanionNote(edited, changed, 'Paper.pdf')
		expect(out).toContain('My own intro.')
		expect(out).toContain('My own ending.')
		expect(out).toContain('tags: [paper]')
		expect(out).not.toContain('Compare with')
		expect(parseCompanion(readCompanionNote(out).block!.source).annotations).toHaveLength(2)
		expect(writeCompanionNote(out, changed, 'Paper.pdf')).toBe(out)
	})

	test("the shared comments system's section is never touched, wherever it sits", () => {
		const comments = [
			'<!-- oxidian-comments -->',
			'- [[Paper.pdf#page=3&id=h1|p. 3]] Compare with **chapter 2**, see [[Notes/Ch 2]]',
			'  - Agreed. `code` and <!-- a note --> inside',
			'<!-- /oxidian-comments -->'
		].join('\n')
		const first = writeCompanionNote(null, c, 'Paper.pdf')
		const blockEnd = readCompanionNote(first).block!.to
		const placements = {
			'between the block and the text section': first.slice(0, blockEnd) + '\n\n' + comments + first.slice(blockEnd),
			'after the text section': first + '\n' + comments + '\n',
			'before the block': first.replace('---\n```', `---\n${comments}\n\n\`\`\``),
			'right after the block, no text section yet': first.slice(0, blockEnd) + '\n\n' + comments + '\n'
		}
		const changed = { ...c, annotations: c.annotations.slice(0, 2) }
		for (const [where, note] of Object.entries(placements)) {
			let out = writeCompanionNote(note, changed, 'Paper.pdf')
			out = writeCompanionNote(out, changed, 'Paper.pdf')
			expect(out.split(comments), where).toHaveLength(2)
			expect(out.split('<!-- oxidian-pdf-text -->'), where).toHaveLength(2)
			expect(readCompanionNote(out).companion.annotations.map((a) => a.id), where).toEqual(['h1', 's4'])
			// Stable from here on.
			expect(writeCompanionNote(out, changed, 'Paper.pdf'), where).toBe(out)
		}
	})

	test('the property follows a renamed PDF, and is added to frontmatter without it', () => {
		const first = writeCompanionNote(null, c, 'Paper.pdf')
		expect(readCompanionNote(writeCompanionNote(first, c, 'Papers/Renamed "v2".pdf')).pdf).toBe('Papers/Renamed "v2".pdf')
		const noProperty = writeCompanionNote('---\ntags: [a]\n---\nText', c, 'Paper.pdf')
		expect(noProperty.startsWith('---\ntags: [a]\noxidian-pdf: "[[Paper.pdf]]"\n---\n```oxidian-pdf\n')).toBe(true)
		expect(noProperty).toContain('Text')
		const noFrontmatter = writeCompanionNote('Just text', c, 'Paper.pdf')
		expect(noFrontmatter.startsWith('---\noxidian-pdf: "[[Paper.pdf]]"\n---\n```oxidian-pdf')).toBe(true)
		expect(noFrontmatter).toContain('Just text')
	})

	test('a block inside another code block is not the companion', () => {
		const text = '````md\n```oxidian-pdf\n{"version":1}\n```\n````\n'
		expect(findFencedBlocks(text)).toEqual([])
		expect(readCompanionNote(text).block).toBeNull()
	})

	test('a block whose closing fence was deleted: the section it swallowed is never taken for the section', () => {
		const note = writeCompanionNote(null, c, 'Paper.pdf')
		const lines = note.split('\n')
		const fence = lines.lastIndexOf('```')
		const unclosed = [...lines.slice(0, fence), ...lines.slice(fence + 1)].join('\n')
		const once = writeCompanionNote(unclosed, readCompanionNote(unclosed).companion, 'Paper.pdf')
		const block = readCompanionNote(once).block!
		expect(block.closed).toBe(true)
		// Exactly one section, after the block; the swallowed lines stay inside it, kept.
		expect(once.slice(block.to).split('<!-- oxidian-pdf-text -->')).toHaveLength(2)
		expect(readCompanionNote(once).companion.annotations.map((a) => a.id)).toEqual(['h1', 's4', 't2', 'b1'])
		expect(writeCompanionNote(once, readCompanionNote(once).companion, 'Paper.pdf')).toBe(once)
		expect(once.slice(block.to)).toContain('Compare with **chapter 2**')
	})

	test('an unclosed block keeps what it held', () => {
		const text = '---\noxidian-pdf: "[[Paper.pdf]]"\n---\n```oxidian-pdf\n{"version":1,"pageMap":0,"remaps":[]}\nleft over'
		const read = readCompanionNote(text)
		expect(read.companion.broken).toEqual(['left over'])
		const out = writeCompanionNote(text, read.companion, 'Paper.pdf')
		expect(readCompanionNote(out).companion.broken).toEqual(['left over'])
	})
})

describe('paths', () => {
	test('companion and PDF paths', () => {
		expect(companionPathFor('Papers/Paper.pdf')).toBe('Papers/Paper.pdf.annotations.md')
		expect(pdfPathForCompanion('Papers/Paper.pdf.annotations.md')).toBe('Papers/Paper.pdf')
		expect(pdfPathForCompanion('Papers/Paper.PDF.annotations 51-100.md')).toBe('Papers/Paper.PDF')
		expect(pdfPathForCompanion('Papers/Paper.pdf.md')).toBeNull()
		expect(pdfPathForCompanion('Papers/Paper.annotations.md')).toBeNull()
		expect(isCompanionPath('a.pdf.annotations.md')).toBe(true)
		expect(isCompanionPath('a.pdf')).toBe(false)
	})
})
