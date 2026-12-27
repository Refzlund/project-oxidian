import { describe, expect, test } from 'bun:test'
import { moveBy, remove, reroute, update } from './edit'
import { followTargets } from './comment-pins'
import { onlyFollowed } from './followed'
import { asSaved } from './format'
import { addIdea, estimateText, moveAmongSiblings, newRoot, reorder, setLook, settleMindMaps } from './mindmap'
import type { DrawingElement } from './model'

/*
	Each change is made as the editor makes it (`edit.ts`, `mindmap.ts`), and each element it left otherwise is asked
	about: was it changed itself, or did it only follow? Both ways round, as an undo step and a redo step ask it.
*/

const box = (id: string, x: number, y = 0) => ({ id, type: 'rectangle', x, y, w: 100, h: 60 }) as DrawingElement
const arrow = (over: object = {}) => ({ id: 'l', type: 'arrow', x: 100, y: 30, w: 200, h: 0, points: [[0, 0], [200, 0]], ...over }) as unknown as DrawingElement
const pin = { id: 'p', type: 'comment', x: 50, y: 30, w: 0, h: 0, thread: 't', on: { id: 'a', fx: 0.5, fy: 0.5 } } as DrawingElement

/** The ids a change left otherwise, and which of those only followed. */
function told(before: DrawingElement[], after: DrawingElement[]) {
	const [was, now] = [asSaved(before), asSaved(followTargets(after, before))]
	const both = now.flatMap((el) => was.filter((x) => x.id === el.id && JSON.stringify(x) !== JSON.stringify(el)).map((x) => [x, el] as const))
	const followed = both.filter(([x, el]) => onlyFollowed(x, el, was, now)).map(([x]) => x.id)
	expect(both.filter(([x, el]) => onlyFollowed(el, x, now, was)).map(([x]) => x.id)).toEqual(followed)
	return { changed: both.map(([x]) => x.id).filter((id) => !followed.includes(id)), followed }
}

describe('a line on something', () => {
	const drawing = reroute([box('a', 0), box('b', 300), arrow({ start: { id: 'a' }, end: { id: 'b' } }), pin])

	test('follows what it is on, which a comment’s pin does too, and lets go as that is deleted', () => {
		expect(told(drawing, moveBy(drawing, new Set(['a']), 37, 81))).toEqual({ changed: ['a'], followed: ['l', 'p'] })
		expect(told(drawing, remove(drawing, new Set(['b'])))).toEqual({ changed: [], followed: ['l'] })
	})

	test('is changed by hand: an end moved on the same thing, put on another or taken off it, its colour, its free end, a bend', () => {
		const by = (over: object, from = drawing) => told(from, update(from, new Set(['l']), (el) => ({ ...el, ...over }) as DrawingElement)).changed
		expect(by({ end: { id: 'b', at: [0.5, 1] } })).toEqual(['l'])
		expect(by({ end: { id: 'a' } })).toEqual(['l'])
		expect(by({ end: undefined })).toEqual(['l'])
		expect(by({ stroke: 'red' })).toEqual(['l'])
		const free = reroute([box('a', 0), arrow({ start: { id: 'a' } })])
		expect(by({ points: [[0, 0], [200, 90]] }, free)).toEqual(['l'])
		const bent = reroute([box('a', 0), box('b', 300), arrow({ points: [[0, 0], [100, 90], [200, 0]], start: { id: 'a' }, end: { id: 'b' } })])
		expect(by({ points: [[0, 0], [100, 140], [200, 0]] }, bent)).toEqual(['l'])
		// (One on something that isn't an element, a PDF's highlight, taken off it.)
		expect(by({ end: undefined }, [box('a', 0), arrow({ end: { id: 'highlight' } })])).toEqual(['l'])
	})

	test('one on nothing, and a pin put somewhere else on its shape, are changed by whatever differs', () => {
		const loose = [box('a', 0), arrow(), pin]
		expect(told(loose, moveBy(loose, new Set(['l']), 5, 0))).toEqual({ changed: ['l'], followed: [] })
		expect(told(loose, update(loose, new Set(['p']), (el) => ({ ...el, on: { id: 'a', fx: 0, fy: 0 } }) as DrawingElement))).toEqual({ changed: ['p'], followed: [] })
	})
})

describe('an idea of a map', () => {
	const grown = (layout: 'right' | 'map' | 'free', measure = estimateText) => {
		let map: DrawingElement[] = setLook([newRoot('root', { x: 0, y: 0 }, measure)], 'root', { layout }, measure)
		for (const id of ['one', 'two', 'three', 'four']) map = addIdea(map, 'root', id, measure, { side: 'right' })!
		map = map.map((el) => ({ ...el, text: `Idea ${el.id}` }) as DrawingElement)
		return asSaved(settleMindMaps(addIdea(map, 'two', 'under', measure)!, measure))
	}
	const spot = (map: DrawingElement[], id: string, dy: number) => {
		const el = map.find((x) => x.id === id)!
		return { x: el.x + el.w / 2, y: el.y + el.h / 2 + dy }
	}

	test('follows as another is deleted, added before it or written in, and as the map is moved', () => {
		const map = grown('right')
		expect(told(map, settleMindMaps(remove(map, new Set(['one'])), estimateText)).changed).toEqual([])
		expect(told(map, addIdea(map, 'root', 'new', estimateText, { before: 'one' })!).changed).toEqual([])
		const written = settleMindMaps(update(map, new Set(['one']), (el) => ({ ...el, text: 'So long that it takes several lines and pushes all of the others further down' }) as DrawingElement), estimateText)
		expect(told(map, written)).toMatchObject({ changed: ['one'], followed: ['two', 'three', 'four', 'under'] })
		expect(told(map, settleMindMaps(moveBy(map, new Set(['root']), 50, 0), estimateText)).changed).toEqual(['root'])
	})

	test('follows as all are measured in other fonts, the root and the ideas of a free map too', () => {
		const wide = (text: string, size: number) => estimateText(text, size) * 1.3
		for (const layout of ['right', 'map', 'free'] as const) {
			const map = grown(layout, wide)
			const { changed, followed } = told(map, settleMindMaps(map, estimateText))
			expect({ layout, changed, followed }).toEqual({ layout, changed: [], followed: map.map((el) => el.id) })
		}
	})

	test('is changed by hand: moved among the others, to the other side or in a free map; those it passes only follow', () => {
		const map = grown('map')
		expect(told(map, reorder(map, 'one', spot(map, 'four', 40), estimateText)).changed).toEqual(['one'])
		expect(told(map, reorder(map, 'three', { x: -500, y: 0 }, estimateText)).changed).toEqual(['three'])
		// (Two that swapped places: which one was moved isn't to be told, so both were.)
		expect(told(map, moveAmongSiblings(map, 'one', 1, estimateText)).changed).toEqual(['one', 'two'])
		const free = grown('free')
		expect(told(free, moveBy(free, new Set(['three']), 0, 200))).toEqual({ changed: ['three'], followed: [] })
	})
})
