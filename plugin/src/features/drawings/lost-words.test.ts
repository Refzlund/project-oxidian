import { describe, expect, test } from 'bun:test'
import { parseDrawing } from './format'
import { LostWords } from './lost-words'

/** A drawing whose block has a line for each of `lines`, all of the shape r1 but those that say another. */
const drawing = (...lines: { text?: string; x?: number; id?: string }[]) => parseDrawing(lines.map((line) => JSON.stringify({ id: 'r1', type: 'rectangle', x: 0, y: 0, w: 10, h: 10, ...line })).join('\n'))
const start = drawing({ text: 'Start' })
const words = (told: { hidden: string }[]) => told.map(({ hidden }) => hidden)

/** One person's drawing, opened at `start`, changed here to `mine` (or not at all). */
function person(mine?: ReturnType<typeof drawing>) {
	const lost = new LostWords()
	expect(lost.opened(start)).toEqual([])
	/** A change made here, and what the note has then. */
	const changes = (to: ReturnType<typeof drawing>, note = to) => {
		lost.changed(to)
		return words(lost.wrote(() => note))
	}
	if (mine) expect(changes(mine)).toEqual([])
	/** Another version arrives, and is shown. */
	const arrives = (theirs: ReturnType<typeof drawing>) => words(lost.arrived(theirs, theirs))
	return { lost, arrives, changes }
}

describe('words that lost to others', () => {
	const both = drawing({ text: 'Hers' }, { text: 'Mine' })

	test('told at once to whoever wrote them, once', () => {
		const { arrives, changes } = person(drawing({ text: 'Mine' }))
		expect(arrives(both)).toEqual(['Mine'])
		expect(arrives(drawing({ text: 'Hers' }, { text: 'Mine' }, { id: 'r2' }))).toEqual([])
		expect(changes(drawing({ text: 'Hers', x: 5 }))).toEqual([])
	})

	test('what another program wrote as words, and isn’t any, is told to nobody', () => {
		const odd = [null, 5, {}, '', undefined].map((text) => ({ text }) as { text?: string })
		expect(words(new LostWords().opened(drawing({ text: 'Hers' }, ...odd)))).toEqual([])
		expect(new LostWords().opened(drawing(odd[0], { text: 'Mine' }))).toEqual([{ id: 'r1', shown: '', hidden: 'Mine' }])
	})

	test('told to whoever takes them out, if nobody was told here', () => {
		const { arrives, changes } = person(drawing({ text: 'Hers' }))
		expect(arrives(both)).toEqual([])
		expect(changes(drawing({ text: 'Hers', x: 5 }))).toEqual(['Mine'])
		expect(changes(drawing({ text: 'Hers', x: 6 }))).toEqual([])
	})

	test('not told while the note still has them, nor once the shape says them', () => {
		const { lost, arrives, changes } = person(drawing({ text: 'Hers' }))
		arrives(both)
		// (Another shape moved; this one's place not rounded yet.)
		expect(changes(drawing({ text: 'Hers', x: 0.0001 }, { id: 'r2' }), drawing({ text: 'Hers' }, { text: 'Mine' }, { id: 'r2' }))).toEqual([])
		expect(changes(drawing({ text: 'Mine' }))).toEqual([])
		arrives(both)
		expect(lost.opened(drawing({ id: 'r3' }))).toEqual([])
		expect(changes(drawing({ id: 'r3', x: 5 }))).toEqual([])
	})

	test('a third person, whichever of the two came first', () => {
		for (const first of ['Hers', 'Mine']) {
			const { arrives, changes } = person()
			expect(arrives(drawing({ text: first }))).toEqual([])
			expect(arrives(both)).toEqual([])
			expect(changes(drawing({ text: 'Hers', x: 5 }))).toEqual(['Mine'])
		}
		// (Seen here, and back to what was said before.)
		const { arrives } = person()
		arrives(drawing({ text: 'New' }))
		expect(arrives(drawing({ text: 'Start', x: 5 }, { text: 'New' }))).toEqual(['New'])
	})

	test('a line that only moved the shape has no words that are lost', () => {
		const after = drawing({ text: 'New' }, { text: 'Start', x: 5 })
		for (const mine of [undefined, drawing({ text: 'New' }), drawing({ text: 'Start', x: 5 })]) {
			const { arrives, changes } = person(mine)
			expect(arrives(after)).toEqual([])
			expect(changes(drawing({ text: 'New', x: 6 }))).toEqual([])
		}
		// Again and again, while another person writes on.
		const { arrives, changes } = person()
		for (let i = 1; i <= 4; i++) {
			expect(changes(drawing({ text: i === 1 ? 'Start' : `Draft ${i - 1}`, x: i }))).toEqual([])
			expect(arrives(drawing({ text: `Draft ${i}` }, { text: i === 1 ? 'Start' : `Draft ${i - 1}`, x: i }))).toEqual([])
		}
	})

	test('the same words lost again are told again; others’ later words are no loss', () => {
		const { changes, arrives } = person(drawing({ text: 'Mine' }))
		expect(arrives(both)).toEqual(['Mine'])
		arrives(drawing({ text: 'Hers' }))
		changes(drawing({ text: 'Mine' }))
		expect(arrives(both)).toEqual(['Mine'])

		const other = person(drawing({ text: 'Mine' }))
		expect(other.arrives(drawing({ text: 'Later' }))).toEqual([])
		expect(other.arrives(drawing({ text: 'Later', x: 5 }, { text: 'Later' }))).toEqual([])
	})

	test('written here, then closed and opened again before the others’ words arrive: told', () => {
		const wrote = new Map<string, string>()
		const mine = drawing({ text: 'Mine' })
		const before = new LostWords()
		before.opened(start, wrote)
		before.changed(mine)
		const lost = new LostWords()
		expect(lost.opened(mine, wrote)).toEqual([])
		expect(words(lost.arrived(both, both))).toEqual(['Mine'])

		// Opened a second time from a file that hasn't the words yet: the first pane still knows whose they are.
		const first = new LostWords()
		first.opened(start, wrote)
		first.changed(mine)
		expect(new LostWords().opened(start, wrote)).toEqual([])
		expect(words(new LostWords().opened(both, wrote))).toEqual(['Mine'])
		expect([...wrote]).toEqual([['r1', 'Mine']])
		expect(words(first.arrived(both, both))).toEqual(['Mine'])

		// Replaced by somebody who saw them, meanwhile: a line that has them still is no loss.
		const later = new LostWords()
		later.opened(drawing({ text: 'Later' }), wrote)
		expect(words(later.arrived(drawing({ text: 'New' }, { text: 'Mine', x: 5 }), drawing({ text: 'New' })))).toEqual([])
	})

	test('told of as the drawing was opened: no second time once another shape changes, and this one', () => {
		const lost = new LostWords()
		expect(words(lost.opened(both))).toEqual(['Mine'])
		const other = drawing({ text: 'Hers' }, { text: 'Mine' }, { id: 'r2' })
		expect(lost.arrived(other, other)).toEqual([])
		const moved = drawing({ text: 'Hers', x: 5 }, { id: 'r2' })
		lost.changed(moved)
		expect(lost.wrote(() => moved)).toEqual([])
	})

	test('what is told with them is what the shape says by then, or that it is gone', () => {
		for (const [to, shown] of [[drawing({ text: 'Newest' }), 'Newest'], [drawing({ x: 5 }), ''], [drawing({ id: 'r2' }), null]] as const) {
			const { lost } = person(drawing({ text: 'Hers' }))
			lost.arrived(both, both)
			lost.changed(to)
			expect(lost.wrote(() => to)).toEqual([{ id: 'r1', shown, hidden: 'Mine' }])
		}
	})

	test('opened, a drawing tells all it hides, each once', () => {
		expect(words(new LostWords().opened(drawing({ text: 'One' }, { text: 'Two' }, { text: 'Two', x: 5 })))).toEqual(['Two'])
		expect(new LostWords().opened(drawing({ text: 'One' }, { text: 'Two' }, { text: ' ' }, { text: 'One', x: 5 }))).toEqual([{ id: 'r1', shown: 'One', hidden: 'Two' }])
	})
})
