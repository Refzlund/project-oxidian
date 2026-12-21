import { expect, test } from 'bun:test'
import { applyMatrix, displayMatrix } from '../core/coords'
import type { Annotation, PageGeometry } from '../core/types'
import { badgeSize, hasCovers, markLine, pageMarkShapes, quoteBadges, quoteMarks, redactionMarks, type HighlightMark } from './page-marks'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

const highlight = (page: number, quads: [number, number, number, number][], extra: Partial<Annotation> = {}): Annotation =>
	({ id: `h${page}`, type: 'highlight', page, map: 0, color: 'yellow', quads, quote: { exact: 'x', prefix: '', suffix: '' }, ...extra }) as Annotation

test("a highlight's lines are boxes in display space: y flipped about the page's top", () => {
	const [mark] = pageMarkShapes([highlight(3, [[72, 640, 410, 652]])], 3, displayMatrix(letter))
	expect(mark).toEqual({ kind: 'highlight', id: 'h3', box: { x: 72, y: 140, w: 338, h: 12 }, style: 'highlight', color: 'yellow', unverified: false })
})

test('on a page turned a quarter, a line of text stands upright on screen, and its box follows the matrix', () => {
	const turned: PageGeometry = { ...letter, rotate: 90 }
	const matrix = displayMatrix(turned)
	const [mark] = pageMarkShapes([highlight(1, [[72, 640, 410, 652]])], 1, matrix)
	// The box holds exactly the four corners the matrix takes the quad's corners to.
	const corners = [
		[72, 640],
		[410, 652]
	].map(([x, y]) => applyMatrix(matrix, { x, y }))
	expect(mark.box.x).toBeCloseTo(Math.min(...corners.map((c) => c.x)))
	expect(mark.box.y).toBeCloseTo(Math.min(...corners.map((c) => c.y)))
	expect(mark.box.w).toBeCloseTo(12)
	expect(mark.box.h).toBeCloseTo(338)
})

test('only this page, only placed ones, covers under highlights; other kinds are not drawn', () => {
	const annotations: Annotation[] = [
		highlight(1, [[0, 0, 10, 10]]),
		{ id: 'c1', type: 'cover', page: 1, map: 0, rect: [100, 100, 200, 150], paper: '#fffef0' } as Annotation,
		highlight(2, [[0, 0, 10, 10]]),
		{ ...highlight(1, [[0, 0, 10, 10]]), id: 'gone', unplaced: 'not-found' } as Annotation,
		{ id: 'b1', type: 'bookmark', page: 1, map: 0, y: 300, name: 'Method' } as Annotation,
		{ id: 'r1', type: 'redaction', page: 1, map: 0, rects: [[0, 0, 5, 5]] } as Annotation
	]
	const marks = pageMarkShapes(annotations, 1, displayMatrix(letter))
	expect(marks.map((m) => `${m.kind}:${m.id}`)).toEqual(['cover:c1', 'highlight:h1'])
	expect(marks[0]).toMatchObject({ box: { x: 100, y: 642, w: 100, h: 50 }, paper: '#fffef0' })
	expect(hasCovers(annotations)).toBe(true)
	expect(hasCovers([highlight(1, [[0, 0, 1, 1]])])).toBe(false)
})

test('a moved part of a page covers its original, on the page it came from, unless that shows too', () => {
	const piece = { id: 'p1', type: 'piece', page: 2, map: 0, x: 0, y: 0, w: 100, h: 50, from: { page: 1, map: 0, rect: [100, 100, 200, 150] }, paper: '#fffef0' } as unknown as Annotation
	const matrix = displayMatrix(letter)
	expect(pageMarkShapes([highlight(1, [[0, 0, 10, 10]]), piece], 1, matrix)[0]).toEqual({ kind: 'cover', id: 'p1', box: { x: 100, y: 642, w: 100, h: 50 }, paper: '#fffef0' })
	expect(pageMarkShapes([piece], 2, matrix)).toEqual([])
	expect(hasCovers([piece])).toBe(true)
	const both = { ...piece, original: true } as Annotation
	expect(pageMarkShapes([both], 1, matrix)).toEqual([])
	expect(hasCovers([both])).toBe(false)
	expect(pageMarkShapes([{ ...piece, unplaced: 'page-deleted' } as Annotation], 1, matrix)).toEqual([])
})

test('every line of a multi-line highlight gets its own box, keeping its style', () => {
	const marks = pageMarkShapes([highlight(1, [[72, 640, 410, 652], [72, 626, 300, 638]], { style: 'underline', unverified: true })], 1, displayMatrix(letter))
	expect(marks).toHaveLength(2)
	expect(marks.every((m) => m.kind === 'highlight' && m.style === 'underline' && m.unverified)).toBe(true)
})

/** The numbers in an SVG path, as [x, y] pairs. */
const pointsOf = (d: string) => {
	const n = d.match(/-?\d+(\.\d+)?/g)!.map(Number)
	return Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]])
}

test('an underline runs along the baseline, a strikethrough through the middle of the letters', () => {
	// A line of 12 pt type: its rectangle runs from 3 pt below the baseline (y 640) to the top of the type (652).
	const quad: [number, number, number, number] = [72, 637, 410, 652]
	const matrix = displayMatrix(letter)
	const under = pointsOf(markLine('underline', quad, matrix)!.d)
	const strike = pointsOf(markLine('strike', quad, matrix)!.d)
	// Display y grows down: the baseline (user 640) is at 152; an underline sits just under it, a strike above it.
	expect(under.map(([x]) => x)).toEqual([72, 410])
	expect(under[0][1]).toBeGreaterThan(152)
	expect(under[0][1]).toBeLessThan(155)
	expect(strike[0][1]).toBeLessThan(152 - 2)
	expect(strike[0][1]).toBeGreaterThan(152 - 6)
	expect(markLine('highlight', quad, matrix)).toBeNull()
	// A rectangle from the font's own descent to its ascent (Helvetica's): the lines land the same way.
	const own: [number, number, number, number] = [72, 640 - 0.207 * 12, 410, 640 + 0.718 * 12]
	const ownUnder = pointsOf(markLine('underline', own, matrix)!.d)
	const ownStrike = pointsOf(markLine('strike', own, matrix)!.d)
	expect(ownUnder[0][1]).toBeGreaterThan(152)
	expect(ownUnder[0][1]).toBeLessThan(155)
	expect(ownStrike[0][1]).toBeLessThan(152 - 2)
	expect(ownStrike[0][1]).toBeGreaterThan(152 - 6)
})

test('a squiggle is a wave along the line: it goes both above and below it, from end to end', () => {
	const quad: [number, number, number, number] = [72, 637, 410, 652]
	const { d } = markLine('squiggly', quad, displayMatrix(letter))!
	expect(d.startsWith('M72 ')).toBe(true)
	expect(d.match(/Q/g)!.length).toBeGreaterThan(10)
	const ys = pointsOf(d).map(([, y]) => y)
	const base = ys[0]
	expect(Math.max(...ys)).toBeGreaterThan(base)
	expect(Math.min(...ys)).toBeLessThan(base)
	expect(pointsOf(d).at(-1)![0]).toBeCloseTo(410)
})

test('on a page turned a quarter, an underline stands upright beside the text, as the text does', () => {
	const matrix = displayMatrix({ ...letter, rotate: 90 })
	const [a, b] = pointsOf(markLine('underline', [72, 637, 410, 652], matrix)!.d)
	// The same x on screen, running down the page.
	expect(a[0]).toBeCloseTo(b[0])
	expect(Math.abs(a[1] - b[1])).toBeCloseTo(338)
})

test('underline, strikethrough and squiggle marks carry their line; highlights none', () => {
	const marks = pageMarkShapes([highlight(1, [[72, 637, 410, 652]], { style: 'squiggly' })], 1, displayMatrix(letter)) as HighlightMark[]
	expect(marks[0].line?.d).toContain('Q')
	expect((pageMarkShapes([highlight(1, [[72, 637, 410, 652]])], 1, displayMatrix(letter))[0] as HighlightMark).line).toBeUndefined()
})

test('a quote anchor is drawn only once a note quotes it; its badge sits right of the page, badges never overlap', () => {
	const quote = (id: string, top: number) => ({ id, type: 'quote', page: 1, map: 0, quads: [[72, top - 12, 300, top]], quote: { exact: 'x', prefix: '', suffix: '' } }) as Annotation
	const annotations = [quote('q1', 700), quote('q2', 698), quote('q3', 400)]
	const matrix = displayMatrix(letter)
	expect(pageMarkShapes(annotations, 1, matrix)).toEqual([])
	expect(quoteMarks(annotations, 1, matrix, new Map())).toEqual([])
	const quoted = new Map([
		['q1', 2],
		['q2', 1]
	])
	expect(quoteMarks(annotations, 1, matrix, quoted).map((m) => m.id)).toEqual(['q1', 'q2'])
	const badges = quoteBadges(annotations, 1, matrix, 612, quoted)
	expect(badges.map((b) => [b.id, b.count])).toEqual([
		['q1', 2],
		['q2', 1]
	])
	expect(badges[0].box).toEqual({ x: 612 + badgeSize.gap, y: 92, w: badgeSize.w, h: badgeSize.h })
	// q2 starts 2 pt lower and is pushed below q1's badge.
	expect(badges[1].box.y).toBe(92 + badgeSize.h + 2)
})

test("a passage's later page is underlined when its first page's anchor is quoted; only the first gets the badge", () => {
	const quote = (id: string, page: number, extra: Partial<Annotation> = {}) => ({ id, type: 'quote', page, map: 0, quads: [[72, 688, 300, 700]], quote: { exact: 'x', prefix: '', suffix: '' }, ...extra }) as Annotation
	const annotations = [quote('q1', 1), quote('q1b', 2, { continues: 'q1' }), quote('q9', 2, { continues: 'gone' })]
	const matrix = displayMatrix(letter)
	const quoted = new Map([['q1', 3]])
	expect(quoteMarks(annotations, 2, matrix, quoted).map((m) => m.id)).toEqual(['q1b'])
	expect(quoteBadges(annotations, 2, matrix, 612, quoted)).toEqual([])
	expect(quoteBadges(annotations, 1, matrix, 612, quoted).map((b) => [b.id, b.count])).toEqual([['q1', 3]])
	// Quoted itself (a link straight at the later page's anchor), it counts on its own.
	expect(quoteMarks(annotations, 2, matrix, new Map([['q9', 1]])).map((m) => m.id)).toEqual(['q9'])
})

test('areas marked for redaction: one box per rectangle, on their page only, placed ones only', () => {
	const annotations = [
		{ id: 'r1', type: 'redaction', page: 1, map: 0, rects: [[72, 700, 200, 712], [72, 680, 150, 692]] },
		{ id: 'r2', type: 'redaction', page: 2, map: 0, rects: [[0, 0, 10, 10]] },
		{ id: 'r3', type: 'redaction', page: 1, map: 0, rects: [[0, 0, 10, 10]], unplaced: 'page-deleted' },
		highlight(1, [[72, 640, 410, 652]])
	] as Annotation[]
	expect(redactionMarks(annotations, 1, displayMatrix(letter))).toEqual([
		{ kind: 'redaction', id: 'r1', box: { x: 72, y: 80, w: 128, h: 12 } },
		{ kind: 'redaction', id: 'r1', box: { x: 72, y: 100, w: 78, h: 12 } }
	])
	// They are not page-mark shapes: the thumbnails and embeds that draw those don't get them unasked.
	expect(pageMarkShapes(annotations, 1, displayMatrix(letter)).map((m) => m.kind)).toEqual(['highlight'])
})

test('an underline, strikethrough or squiggle on highlighted words is drawn after (over) the highlight, whichever was made first', () => {
	const quads: [number, number, number, number][] = [[72, 640, 410, 652]]
	const annotations = [
		highlight(1, quads, { id: 'u', style: 'underline' }),
		highlight(1, quads, { id: 's', style: 'strike' }),
		highlight(1, quads, { id: 'y' }),
		highlight(1, quads, { id: 'q', style: 'squiggly' })
	]
	const marks = pageMarkShapes(annotations, 1, displayMatrix(letter)) as HighlightMark[]
	// The highlight's box first, then the lines in the order they were made (the page layer's line layer comes
	// where the first line does, so it lies over every highlight box).
	expect(marks.map((m) => m.id)).toEqual(['y', 'u', 's', 'q'])
	expect(marks.map((m) => !!m.line)).toEqual([false, true, true, true])
})
