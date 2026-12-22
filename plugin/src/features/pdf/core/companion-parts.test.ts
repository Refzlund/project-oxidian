import { describe, expect, test } from 'bun:test'
import { annotationLine, pdfPathForCompanion } from './companion'
import { joinBelow, joinCompanion, keepEditsOverMoves, keepsSplit, layoutCompanion, layoutInPlace, mainPart, notesBytes, noteWrites, partOfPage, partOfPath, partPath, sameNote, splitAbove, withNoteChange } from './companion-parts'
import type { Annotation, Companion } from './types'

const stroke = (id: string, page: number): Annotation => ({ id, type: 'stroke', page, map: 0, x: 1, y: 2, w: 3, h: 4, points: [[0, 0, 0.5]] }) as Annotation
const companion = (annotations: Annotation[], extra: Partial<Companion> = {}): Companion => ({ header: { version: 1, pageMap: 2, remaps: [], sha256: 'abc' }, annotations, unplaced: [], broken: [], ...extra })

describe('a companion in parts', () => {
	test('pages 1–50 stay in the main note; each next 50 pages are a part', () => {
		expect([1, 50, 51, 100, 101, 299, 300].map(partOfPage)).toEqual([mainPart, mainPart, '51-100', '51-100', '101-150', '251-300', '251-300'])
		expect(partPath('Papers/Paper.pdf', mainPart)).toBe('Papers/Paper.pdf.annotations.md')
		expect(partPath('Papers/Paper.pdf', '51-100')).toBe('Papers/Paper.pdf.annotations 51-100.md')
	})

	test('a part’s path is known as its PDF’s, and no other file is', () => {
		const pdf = 'Papers/Paper.pdf'
		expect(partOfPath(pdf, 'Papers/Paper.pdf.annotations.md')).toBe(mainPart)
		expect(partOfPath(pdf, 'Papers/Paper.pdf.annotations 51-100.md')).toBe('51-100')
		expect(partOfPath(pdf, 'Papers/Paper.pdf.annotations 51-100 (conflict).md')).toBeNull()
		expect(partOfPath(pdf, 'Papers/Paper.pdf.annotations notes.md')).toBeNull()
		expect(partOfPath(pdf, 'Other/Paper.pdf.annotations 51-100.md')).toBeNull()
		// Moving and hiding go by the same names.
		expect(pdfPathForCompanion(partPath(pdf, '51-100'))).toBe(pdf)
	})

	test('are laid out by page and joined back to the same companion', () => {
		const whole = companion([stroke('a', 3), stroke('b', 70), stroke('c', 12), stroke('d', 160), stroke('e', 99)], { unplaced: [{ ...stroke('u', 80), unplaced: 'page-deleted' } as Annotation], broken: ['not json'] })
		const notes = layoutCompanion(whole, true)
		expect([...notes.keys()]).toEqual([mainPart, '51-100', '151-200'])
		expect(notes.get(mainPart)).toMatchObject({ header: whole.header, unplaced: whole.unplaced, broken: ['not json'] })
		expect(notes.get(mainPart)!.annotations.map((a) => a.id)).toEqual(['a', 'c'])
		expect(notes.get('51-100')).toMatchObject({ header: { part: '51-100', pageMap: 2, remaps: [] }, unplaced: [], broken: [] })
		expect(notes.get('51-100')!.annotations.map((a) => a.id)).toEqual(['b', 'e'])

		const joined = joinCompanion(notes)
		expect(joined.header).toBe(whole.header)
		expect(joined.annotations.map((a) => a.id)).toEqual(['a', 'c', 'b', 'e', 'd'])
		expect(joined.unplaced).toEqual(whole.unplaced!)
		// Each annotation's order within its page is kept: what's drawn later is still over what's drawn earlier.
		expect(layoutCompanion(whole, false)).toEqual(new Map([[mainPart, whole]]))
	})

	test('an annotation found in two notes (a part not emptied yet) is taken once, from the main note', () => {
		const moved = { ...stroke('b', 70), x: 9 } as Annotation
		const joined = joinCompanion(new Map([['51-100', companion([stroke('b', 70)])], [mainPart, companion([moved])]]))
		expect(joined.annotations).toEqual([moved])
	})

	test('split past one sync segment, and join only well below it', () => {
		expect(keepsSplit(splitAbove, false)).toBe(false)
		expect(keepsSplit(splitAbove + 1, false)).toBe(true)
		expect(keepsSplit(joinBelow, true)).toBe(true)
		expect(keepsSplit(joinBelow - 1, true)).toBe(false)
	})

	test('a note is unchanged while it holds the same annotation objects', () => {
		const a = stroke('a', 1)
		const before = companion([a])
		expect(sameNote(before, { ...before, annotations: [a] })).toBe(true)
		expect(sameNote(before, { ...before, annotations: [{ ...a }] })).toBe(false)
		expect(sameNote(before, { ...before, broken: ['x'] })).toBe(false)
		expect(sameNote(before, { ...before, header: { ...before.header, pageMap: 3 } })).toBe(false)
		expect(sameNote(before, { ...before, header: { ...before.header } })).toBe(true)
	})
})

describe('an annotation found in two notes', () => {
	/** `stroke` in numbering `map`, with a colour that tells its copies apart. */
	const copy = (id: string, page: number, map: number, colour: string) => ({ ...stroke(id, page), map, colour }) as Annotation
	const colourOf = (joined: Companion, id: string) => joined.annotations.find((a) => a.id === id)?.colour

	test('the copy in the newest numbering is taken, even from the note written before the other', () => {
		// A page tool moved `x` from page 1 to page 60 (numbering 1); the main note, still holding the old copy, was
		// written after the part (an edit elsewhere in it).
		const notes = new Map([
			[mainPart, companion([copy('x', 1, 0, 'old')])],
			['51-100', companion([copy('x', 60, 1, 'moved')])]
		])
		const written = new Map([
			[mainPart, 20],
			['51-100', 10]
		])
		expect(colourOf(joinCompanion(notes, written), 'x')).toBe('moved')
	})

	test('in one numbering, the copy from the note written last is taken, whichever note comes first', () => {
		const notes = new Map([
			[mainPart, companion([copy('x', 60, 1, 'before')])],
			['51-100', companion([copy('x', 60, 1, 'edited')])]
		])
		expect(colourOf(joinCompanion(notes, new Map([[mainPart, 10], ['51-100', 20]])), 'x')).toBe('edited')
		expect(colourOf(joinCompanion(notes, new Map([[mainPart, 20], ['51-100', 10]])), 'x')).toBe('before')
	})
})

describe('writing notes in an order that loses nothing', () => {
	test('a note gaining lines it couldn’t read is written before the part giving them up', () => {
		// A part's unreadable lines (from a newer version on another device) move into the main note when laid out.
		const held = new Map([
			[mainPart, companion([stroke('a', 1)])],
			['51-100', companion([stroke('b', 60)], { broken: ['{"from":"a newer version"}'] })]
		])
		const whole = joinCompanion(held)
		const order = noteWrites(held, layoutCompanion(whole, true)).map((write) => [write.key, write.companion.broken.length])
		expect(order).toEqual([
			[mainPart, 1],
			['51-100', 0]
		])
	})

	test('a note gaining annotations and giving up others is first written with both', () => {
		const held = new Map([
			[mainPart, companion([stroke('a', 1), stroke('b', 2)])],
			['51-100', companion([stroke('c', 60)])]
		])
		// `b` moved to page 70, `c` to page 3: each note gains one and gives one up.
		const moved = { ...joinCompanion(held), annotations: [stroke('a', 1), stroke('c', 3), stroke('b', 70)] }
		const writes = noteWrites(held, layoutCompanion(moved, true)).map((write) => `${write.key || 'main'}: ${allIds(write.companion)}`)
		expect(writes).toEqual(['main: a b c', '51-100: c b', '51-100: b', 'main: a c'])
	})
})

/** A companion's annotation ids, placed and not, in order. */
const allIds = (c: Companion) => [...c.annotations, ...(c.unplaced ?? [])].map((a) => a.id).join(' ')

describe('one note changed, the others as they are (withNoteChange)', () => {
	// Pages 1–50 in the main note, 51–100 in a part, as a split lays them out.
	const early = [stroke('a', 3), stroke('b', 40)]
	const late = [stroke('x', 70), stroke('y', 90)]
	const ids = (c: Companion) => allIds(c).split(' ').filter(Boolean).sort()
	/** This device: the main note still whole (from before the split), and the part the split made. */
	const staleMain = () => {
		const main = companion([...early, ...late])
		const part = companion(late, { header: { version: 1, pageMap: 2, remaps: [], part: '51-100' } })
		const notes = new Map([
			[mainPart, main],
			['51-100', part]
		])
		return { main, part, whole: joinCompanion(notes) }
	}

	test('the main note trimmed by a split, arriving after its part: what it let go of moved there, nothing is deleted', () => {
		const { main, part, whole } = staleMain()
		const result = withNoteChange(whole, mainPart, main, companion(early), new Map([['51-100', part]]))
		expect(ids(result)).toEqual(['a', 'b', 'x', 'y'])
	})

	test('without the other notes (the old behaviour), the same trim deletes every annotation past page 50', () => {
		const { main, whole } = staleMain()
		expect(ids(withNoteChange(whole, mainPart, main, companion(early)))).toEqual(['a', 'b'])
	})

	test('a real deletion still deletes: one on the main note’s own pages, with no copy anywhere', () => {
		const { main, part, whole } = staleMain()
		const result = withNoteChange(whole, mainPart, main, companion([early[1]]), new Map([['51-100', part]]))
		expect(ids(result)).toEqual(['b', 'x', 'y'])
	})

	test('its annotations are in the note’s order from then on, so the next save moves no line in it', () => {
		// Drawn at the same moment on two devices: `mine` after `a` here, the other's before it in the note.
		const before = companion([early[0], stroke('mine', 3), early[1]])
		const after = companion([stroke('theirs', 3), stroke('mine', 3), early[0], early[1], stroke('last', 3)])
		expect(allIds(withNoteChange(before, mainPart, before, after))).toBe('theirs mine a b last')

		// In parts: each note's own order, whatever the other holds between.
		const { main, part, whole } = staleMain()
		const reordered = withNoteChange(whole, '51-100', part, companion([late[1], late[0]], { header: part.header }), new Map([[mainPart, main]]))
		const layout = layoutCompanion(reordered, true)
		expect(allIds(layout.get('51-100')!)).toBe('y x')
		expect(allIds(layout.get(mainPart)!)).toBe('a b')
	})

	test('a copy in the part that differs in one field: still a move, and the part’s version stays', () => {
		const { main, whole } = staleMain()
		const recoloured = { ...late[0], color: '#ff0000' } as Annotation
		const part = companion([recoloured, late[1]], { header: { version: 1, pageMap: 2, remaps: [], part: '51-100' } })
		const result = withNoteChange(whole, mainPart, main, companion(early), new Map([['51-100', part]]))
		expect(ids(result)).toEqual(['a', 'b', 'x', 'y'])
		expect(result.annotations.find((a) => a.id === 'x')).toEqual(recoloured)
	})

	test('a deletion in the joined main note stays deleted, though a part not yet emptied still holds it', () => {
		// Joined: the main note holds pages 51–100 again, so dropping `x` from it is a deletion.
		const joinedMain = companion([...early, ...late])
		const stalePart = companion(late, { header: { version: 1, pageMap: 2, remaps: [], part: '51-100' } })
		const whole = joinCompanion(new Map([[mainPart, joinedMain], ['51-100', stalePart]]))
		const result = withNoteChange(whole, mainPart, joinedMain, companion([...early, late[1]]), new Map([['51-100', stalePart]]))
		expect(ids(result)).toEqual(['a', 'b', 'y'])
	})

	test('thousands of annotations moved between the notes at once are gone through once, not once for each', () => {
		// (Looked through once for each, 20,000 took longer than this test is given.)
		const many = Array.from({ length: 20_000 }, (_, i) => stroke(`m${i}`, 51 + (i % 50)))
		const edited = many.map((a) => ({ ...a, x: 9 }) as Annotation)
		const [nothing, held] = [companion([]), companion(edited)]
		const others = new Map([['51-100', held]])
		const joined = withNoteChange(joinCompanion(new Map([[mainPart, nothing], ['51-100', held]])), mainPart, nothing, companion(many), others)
		expect(joined.annotations).toEqual(many)
		// (Edited here since they were agreed, the edits stand over the copies the join moved.)
		const kept = keepEditsOverMoves(joined, nothing, companion(many), new Map([['51-100', { held, agreed: companion(many) }]]))
		expect(kept).toMatchObject({ kept: true })
		expect(kept.companion.annotations).toEqual(edited)
		// And back: the main note trimmed by a split.
		expect(withNoteChange(companion(many), mainPart, companion(many), nothing, others).annotations).toEqual(edited)
	})

	test('a deletion in a part stays deleted, though the main note here still holds it from before the split', () => {
		// The part's own pages: the main note isn't where `x` belongs, so its copy is no destination.
		const { main, part, whole } = staleMain()
		const result = withNoteChange(whole, '51-100', part, companion([late[1]], { header: part.header }), new Map([[mainPart, main]]))
		expect(ids(result)).toEqual(['a', 'b', 'y'])
	})

	test('an annotation that couldn’t be placed, dropped from the trimmed main note, is deleted: it stays in the main note', () => {
		// (A part may hold a copy from before it lost its page; the main note is still where it belongs.)
		const unplaced = { ...stroke('u', 70), unplaced: 'page-deleted' } as Annotation
		const main = companion([...early, ...late], { unplaced: [unplaced] })
		const part = companion([...late, { ...unplaced, unplaced: undefined } as Annotation], { header: { version: 1, pageMap: 2, remaps: [], part: '51-100' } })
		const whole = joinCompanion(new Map([[mainPart, main], ['51-100', part]]))
		const result = withNoteChange(whole, mainPart, main, companion(early), new Map([['51-100', part]]))
		expect(ids(result)).toEqual(['a', 'b', 'x', 'y'])
	})

	test('a comment dropped from the trimmed main note is deleted: comments stay in the main note', () => {
		const comment = { ...stroke('c', 70), type: 'comment' } as Annotation
		const main = companion([...early, comment, ...late])
		const part = companion([comment, ...late], { header: { version: 1, pageMap: 2, remaps: [], part: '51-100' } })
		const whole = joinCompanion(new Map([[mainPart, main], ['51-100', part]]))
		const result = withNoteChange(whole, mainPart, main, companion(early), new Map([['51-100', part]]))
		expect(ids(result)).toEqual(['a', 'b', 'x', 'y'])
	})
})

describe('the size of a companion’s notes (notesBytes)', () => {
	test('is their texts together, an annotation held in two notes counted once', () => {
		const shared = stroke('b', 70)
		const notes = [
			{ text: 'x'.repeat(1000), companion: companion([stroke('a', 3), shared]) },
			{ text: 'y'.repeat(600), companion: companion([shared, stroke('c', 80)]) }
		]
		expect(notesBytes(notes)).toBe(1600 - annotationLine(shared).length - 1)
		expect(notesBytes([notes[0], { ...notes[1], companion: companion([stroke('c', 80)]) }])).toBe(1600)
	})
})

describe('writing in place while a join reaches this device one note at a time (layoutInPlace)', () => {
	const partHeader: Companion['header'] = { version: 1, pageMap: 2, remaps: [], part: '51-100' }
	/** The main note joined elsewhere (pages 1–100), and the part not yet removed: `x` in both, `d` in the part alone. */
	const held = () =>
		new Map([
			[mainPart, companion([stroke('a', 3), stroke('x', 70)])],
			['51-100', companion([stroke('x', 70), stroke('d', 80)], { header: partHeader })]
		])
	const ids = (c: Companion | undefined) => allIds(c!).split(' ').filter(Boolean)

	test('moves, trims and empties nothing: every note keeps what it holds', () => {
		const notes = held()
		const layout = layoutInPlace(joinCompanion(notes), notes)
		expect([...layout.keys()]).toEqual([mainPart, '51-100'])
		expect(ids(layout.get(mainPart))).toEqual(['a', 'x'])
		expect(ids(layout.get('51-100'))).toEqual(['x', 'd'])
	})

	test('a change to what the main note holds goes to the main note only; the part’s copy is left as it was', () => {
		const notes = held()
		const shown = joinCompanion(notes)
		const recoloured = { ...shown, annotations: shown.annotations.map((a) => (a.id === 'x' ? ({ ...a, color: '#ff0000' } as Annotation) : a)) }
		const layout = layoutInPlace(recoloured, notes)
		expect(layout.get(mainPart)!.annotations.find((a) => a.id === 'x')).toMatchObject({ color: '#ff0000' })
		expect(layout.get('51-100')).toEqual(notes.get('51-100'))
	})

	test('no part is written: an edit to what a part alone holds goes in the main note, the part keeps its copy', () => {
		const notes = held()
		const shown = joinCompanion(notes)
		const recoloured = { ...shown, annotations: shown.annotations.map((a) => (a.id === 'd' ? ({ ...a, color: '#ff0000' } as Annotation) : a)) }
		const layout = layoutInPlace(recoloured, notes)
		expect(layout.get('51-100')).toBe(notes.get('51-100'))
		expect(layout.get(mainPart)!.annotations.find((a) => a.id === 'd')).toMatchObject({ color: '#ff0000' })
	})

	test('a new annotation goes in the main note, whatever its page; one deleted that a part alone holds stays there, going with the part', () => {
		const notes = held()
		const shown = joinCompanion(notes)
		const layout = layoutInPlace({ ...shown, annotations: [...shown.annotations.filter((a) => a.id !== 'd'), stroke('n', 90)] }, notes)
		expect(layout.get('51-100')).toBe(notes.get('51-100'))
		expect(ids(layout.get(mainPart))).toEqual(['a', 'x', 'n'])
	})

	test('an annotation deleted here leaves the main note; the part’s copy, about to go with the part, is left', () => {
		const notes = held()
		const shown = joinCompanion(notes)
		const layout = layoutInPlace({ ...shown, annotations: shown.annotations.filter((a) => a.id !== 'x') }, notes)
		expect(ids(layout.get(mainPart))).toEqual(['a'])
		expect(ids(layout.get('51-100'))).toEqual(['x', 'd'])
	})
})
