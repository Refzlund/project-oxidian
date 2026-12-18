import { describe, expect, test } from 'bun:test'
import type { Draft } from '../../shared/live-view'
import type { DraftFrame, PeerFrame } from '../../shared/live-presence'
import {
	DraftHandoff,
	drawingDraftOf,
	elementsDraft,
	heldDraft,
	maxDraftElements,
	maxDraftPoints,
	moveDraft,
	previewOf,
	previewsOf,
	quantized,
	sentBody,
	tweenElement,
	withPreviews,
	type DrawingDraftBody
} from './live-drafts'
import type { BoxElement, DrawingElement, PathElement, StrokeElement } from './model'
import { placeIn, placeOut, worldSpace, type SharedSpace } from './presence'

/*
	A drawing's drafts: made from what the editor has in hand, checked as they arrive, laid over the drawing as
	previews (never into it), and let go once their change arrives.
*/

const rect = (id: string, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x: 0, y: 0, w: 100, h: 50, ...over })
const line = (id: string, points: [number, number][], over: Partial<PathElement> = {}): PathElement => ({ id, type: 'line', x: 0, y: 0, w: 10, h: 10, points, ...over })
const stroke = (id: string, n: number): StrokeElement => ({ id, type: 'stroke', x: 0, y: 0, w: n, h: 1, size: 4, points: Array.from({ length: n }, (_, i) => [i, 0, 0.5, 0]) as StrokeElement['points'] })

/** A draft as received, around `body`. */
const draft = (body: unknown, t = 0, state: Draft['state'] = 'held', seq = 1): Draft => ({ kind: 'drawing', seq, t, at: t, state, body })
/** A frame showing `a`, `f` of the way to `b`. */
const frame = (a: Draft | null, b: Draft | null = null, f = 0, lingering = false): DraftFrame => ({ seq: (a ?? b)!.seq, draft: a, next: b, f, newest: b ?? a!, lingering })

describe('making a draft from what’s in hand', () => {
	test('a gesture’s draft is the elements it changed or made, and what it took away, rounded', () => {
		const a = rect('a')
		const b = rect('b')
		const before = [a, b]
		const now = [{ ...a, x: 10.123456 }, rect('new')]
		expect(elementsDraft('resize', before, now)).toEqual({ g: 'resize', put: [{ ...a, x: 10.12 }, rect('new')], gone: ['b'] })
		expect(elementsDraft('resize', before, before)).toBeNull()
	})

	test('more elements than a draft carries: none (the selection’s outline still shows)', () => {
		const before = Array.from({ length: maxDraftElements + 1 }, (_, i) => rect(`r${i}`))
		expect(elementsDraft('rotate', before, before.map((el) => ({ ...el, angle: 10 })))).toBeNull()
	})

	test('a long stroke is thinned evenly, its last point kept', () => {
		const long = quantized(stroke('s', maxDraftPoints * 3))
		expect(long.points).toHaveLength(maxDraftPoints)
		expect(long.points.at(-1)![0]).toBe(maxDraftPoints * 3 - 1)
	})

	test('a move is its anchor where it started and the offset; a value-held element is never the anchor', () => {
		const held = rect('held', { bind: { x: '$x' } })
		expect(moveDraft([held, rect('free', { x: 5, y: 6 })], new Set(['held', 'free']), 1.234, 2)).toEqual({ g: 'move', anchor: ['free', 5, 6], dx: 1.23, dy: 2 })
		expect(moveDraft([held], new Set(['held']), 1, 1)).toBeNull()
	})
})

describe('checking a draft as it arrives', () => {
	test('a move needs an anchor of an id and two numbers, and numbers for its offset', () => {
		expect(drawingDraftOf({ g: 'move', anchor: ['a', 1, 2], dx: 3, dy: 4 })).toEqual({ g: 'move', anchor: ['a', 1, 2], dx: 3, dy: 4 })
		for (const bad of [{ g: 'move', anchor: ['a', 1], dx: 3, dy: 4 }, { g: 'move', anchor: [1, 1, 2], dx: 3, dy: 4 }, { g: 'move', anchor: ['a', 1, 2], dx: '3', dy: 4 }, { g: 'fly', put: [], gone: [] }, null, []])
			expect(drawingDraftOf(bad)).toBeNull()
	})

	test('elements must be elements, within the caps', () => {
		expect(drawingDraftOf({ g: 'stroke', put: [rect('a')], gone: [] })).not.toBeNull()
		expect(drawingDraftOf({ g: 'stroke', put: [{ id: 'a', type: 'rectangle' }], gone: [] })).toBeNull()
		expect(drawingDraftOf({ g: 'stroke', put: [stroke('s', maxDraftPoints + 1)], gone: [] })).toBeNull()
		expect(drawingDraftOf({ g: 'erase', put: [], gone: [3] })).toBeNull()
		expect(drawingDraftOf({ g: 'erase', put: Array.from({ length: maxDraftElements + 1 }, (_, i) => rect(`r${i}`)), gone: [] })).toBeNull()
	})
})

describe('tweening between snapshots', () => {
	test('box, angle (the short way round) and points slide', () => {
		const a = rect('a', { x: 0, angle: 350 })
		const b = rect('a', { x: 100, w: 200, angle: 10 })
		expect(tweenElement(a, b, 0.5)).toMatchObject({ x: 50, w: 150, angle: 360 })
		const l = tweenElement(line('l', [[0, 0], [10, 0]]), line('l', [[0, 0], [20, 10]]), 0.5) as PathElement
		expect(l.points).toEqual([[0, 0], [15, 5]])
	})

	test('a stroke growing shows its new points as playback reaches them', () => {
		const t = tweenElement(stroke('s', 10), stroke('s', 20), 0.5) as StrokeElement
		expect(t.points).toHaveLength(15)
	})

	test('words change at halfway; at either end, the snapshot itself', () => {
		const a = rect('a', { text: 'Hel' })
		const b = rect('a', { text: 'Hello' })
		expect(tweenElement(a, b, 0.4).text).toBe('Hel')
		expect(tweenElement(a, b, 0.6).text).toBe('Hello')
		expect(tweenElement(a, b, 0)).toBe(a)
		expect(tweenElement(a, b, 1)).toBe(b)
	})
})

describe('previews laid over the drawing', () => {
	const doc = [rect('a', { x: 0, y: 0 }), rect('b', { x: 200, y: 0 }), line('arrow', [[0, 0], [10, 0]], { start: { id: 'a' } })]

	test('a move shifts what the sender moves by as much as its anchor needs, its offset riding the samples', () => {
		const body = moveDraft(doc, new Set(['a']), 10, 0)!
		const p = previewOf(frame(draft(body)), [0, 0, 30, 5], ['a'], doc)!
		expect(p).toMatchObject({ kind: 'move', anchor: 'a', x: 30, y: 5 })
		const shown = withPreviews(doc, [p], new Set())!
		expect(shown.elements.find((el) => el.id === 'a')).toMatchObject({ x: 30, y: 5 })
		expect(shown.moving).toEqual(new Set(['a']))
		// (The note itself is untouched.)
		expect(doc[0]).toMatchObject({ x: 0, y: 0 })
	})

	test('a move whose change already arrived doesn’t move twice: the anchor is where it should end', () => {
		const body = moveDraft(doc, new Set(['a']), 30, 5)!
		const committed = doc.map((el) => (el.id === 'a' ? { ...el, x: 30, y: 5 } : el))
		const p = previewOf(frame(draft(body)), null, ['a'], committed)!
		expect(withPreviews(committed, [p], new Set())).toBeNull()
	})

	test('dropped (lingering): the drop’s own offset, not the pointer’s', () => {
		const body = moveDraft(doc, new Set(['a']), 30, 5)!
		const p = previewOf(frame(draft(body, 0, 'dropped'), null, 0, true), [0, 0, 99, 99], ['a'], doc)!
		expect(p).toMatchObject({ x: 30, y: 5 })
	})

	test('elements in hand are put in place, new ones on top, what was taken away gone', () => {
		const body = elementsDraft('erase', doc, [{ ...doc[0], w: 5 }, doc[2], rect('piece')])!
		const shown = withPreviews(doc, [previewOf(frame(draft(body)), null, [], doc)!], new Set())!
		expect(shown.elements.map((el) => el.id)).toEqual(['a', 'arrow', 'piece'])
		expect(shown.elements[0].w).toBe(5)
		expect(shown.previewed).toEqual(new Set(['a', 'piece', 'b']))
	})

	test('what this person has in hand stays as they have it', () => {
		const body = elementsDraft('resize', doc, [{ ...doc[0], w: 5 }, doc[1], doc[2]])!
		const p = previewOf(frame(draft(body)), null, [], doc)!
		expect(withPreviews(doc, [p], new Set(['a']))).toBeNull()
		const move = previewOf(frame(draft(moveDraft(doc, new Set(['a']), 9, 9)!)), null, ['a'], doc)!
		expect(withPreviews(doc, [move], new Set(['a']))).toBeNull()
	})

	test('snapshots tween while held', () => {
		const at = (x: number) => elementsDraft('resize', doc, [{ ...doc[0], x }, doc[1], doc[2]])!
		const p = previewOf(frame(draft(at(0), 0), draft(at(100), 100), 0.25), null, [], doc)!
		expect(p.kind === 'put' && p.put[0].x).toBe(25)
	})
})

describe('letting a dropped draft go once its change arrives', () => {
	test('a stroke: as soon as the note has its id', () => {
		const body = heldDraft('stroke', [stroke('s', 5)])
		const handoff = new DraftHandoff()
		const f = frame(draft(body, 0, 'dropped'), null, 0, true)
		expect(handoff.arrived(1, f, [])).toBe(false)
		expect(handoff.arrived(1, f, [stroke('s', 5)])).toBe(true)
	})

	test('a text: when the note’s element changes after the drop was seen, however it was tidied on commit', () => {
		const before = rect('t', { text: 'Hi' })
		const body = heldDraft('text', [rect('t', { text: 'Hello  ' })])
		const handoff = new DraftHandoff()
		const f = frame(draft(body, 0, 'dropped'), null, 0, true)
		expect(handoff.arrived(1, f, [before])).toBe(false)
		expect(handoff.arrived(1, f, [rect('t', { text: 'Hello', h: 60 })])).toBe(true)
		// (Once arrived, it stays arrived.)
		expect(handoff.arrived(1, f, [before])).toBe(true)
	})

	test('a change that arrived before the drop was seen: the note already shows it', () => {
		const body = heldDraft('text', [rect('t', { text: 'Hello' })])
		expect(new DraftHandoff().arrived(1, frame(draft(body, 0, 'dropped'), null, 0, true), [rect('t', { text: 'Hello' })])).toBe(true)
	})

	test('only once playback has reached the drop does the preview go, so it never jumps ahead of the pointer', () => {
		const held = draft(heldDraft('stroke', [stroke('s', 3)]), 0)
		const dropped = draft(heldDraft('stroke', [stroke('s', 6)]), 100, 'dropped')
		const settled: number[] = []
		const peer = { id: 4, name: 'Basia', color: '#ff0000', place: null }
		const doc = [stroke('s', 6)]
		const playing: PeerFrame = { peer, point: null, drafts: [{ seq: 1, draft: held, next: dropped, f: 0.5, newest: dropped, lingering: true }] }
		const handoff = new DraftHandoff()
		expect(previewsOf([playing], doc, handoff, (_, seq) => settled.push(seq))).toHaveLength(1)
		expect(settled).toEqual([])
		const reached: PeerFrame = { peer, point: null, drafts: [{ seq: 1, draft: dropped, next: null, f: 0, newest: dropped, lingering: true }] }
		expect(previewsOf([reached], doc, handoff, (_, seq) => settled.push(seq))).toHaveLength(0)
		expect(settled).toEqual([1])
	})
})

describe('a host’s own space (a PDF: a page and a spot on it)', () => {
	/** Pages 1000 high, laid out one under another here. */
	const pages: SharedSpace = {
		kind: 'pdf',
		pointOut: (p) => [Math.floor(p.y / 1000), p.x, p.y % 1000],
		pointIn: (v) => ({ x: v[1], y: v[0] * 1000 + v[2] }),
		elementsOut: (els) => els.map((el) => ({ page: Math.floor(el.y / 1000), el: { ...el, y: el.y % 1000 } })),
		elementsIn: (sent) => (Array.isArray(sent) ? sent.map((s: { page: number; el: DrawingElement }) => ({ ...s.el, y: s.page * 1000 + s.el.y })) : null)
	}

	test('places and elements travel in the space, and come back as this device has them', () => {
		const place = placeOut(pages, { x: 5, y: 2010 }, ['b', 'a'])
		expect(place).toEqual({ kind: 'pdf', at: [2, 5, 10], selected: ['a', 'b'] })
		expect(placeIn(place, pages)).toEqual({ kind: 'drawing', x: 5, y: 2010, selected: ['a', 'b'] })
		expect(placeIn(place, worldSpace)).toBeNull()
		const body: DrawingDraftBody = heldDraft('text', [rect('t', { y: 1500 })])
		const sent = sentBody(body, pages)
		expect(drawingDraftOf(sent, pages)).toEqual(body)
	})

	test('an offset never travels in a host’s space', () => {
		expect(drawingDraftOf({ g: 'move', anchor: ['a', 1, 2], dx: 3, dy: 4 }, pages)).toBeNull()
	})
})

describe('another device’s draft, however it’s made, never breaks this one', () => {
	const doc = [rect('a'), line('l', [[0, 0], [9, 9]])]

	test('every field is checked before anything uses it: text and names words, numbers finite, points numbers', () => {
		const good = { g: 'text', put: [rect('a', { text: 'Hi', fontSize: 20 })], gone: [] }
		expect(drawingDraftOf(good)).not.toBeNull()
		for (const bad of [
			{ text: 42 },
			{ text: { toString: 1 } },
			{ name: ['x'] },
			{ fontSize: '20px' },
			{ angle: 'turn' },
			{ stroke: 3 },
			{ groups: 'g' },
			{ locked: 'yes' },
			{ crop: [0, 0, 'x', 1] },
			{ bind: { x: 3 } }
		])
			expect({ bad, read: drawingDraftOf({ g: 'text', put: [{ ...rect('a'), ...bad }], gone: [] }) }).toEqual({ bad, read: null })
		for (const points of [[[0, 'x']], [0, 1], [[0]], [[0, 0, 0, 0, 0]], 'pts'])
			expect({ points, read: drawingDraftOf({ g: 'path', put: [{ ...line('l', [[0, 0]]), points }], gone: [] }) }).toEqual({ points, read: null })
		expect(drawingDraftOf({ g: 'path', put: [{ ...line('l', [[0, 0]]), start: { id: 3 } }], gone: [] })).toBeNull()
	})

	test('a host’s space that throws converting what arrived: no preview, no throw', () => {
		const throwing: SharedSpace = { ...worldSpace, kind: 'pdf', elementsIn: () => { throw new TypeError('page of undefined') } }
		expect(drawingDraftOf({ g: 'text', put: [rect('a')], gone: [] }, throwing)).toBeNull()
	})

	test('an embed, a picture or a PDF part in another’s preview is drawn as a placeholder: its address is never loaded', () => {
		const embed = { ...rect('e'), type: 'embed', src: 'https://example.invalid/track', caption: 'x' } as DrawingElement
		const picture = { ...rect('p'), type: 'image', src: 'https://example.invalid/pixel.png' } as DrawingElement
		const pdf = { ...rect('d'), type: 'pdf', link: 'Secret.pdf' } as DrawingElement
		const p = previewOf(frame(draft({ g: 'create', put: [embed, picture, pdf], gone: [] })), null, [], [])!
		const shown = withPreviews([], [p], new Set())!.elements
		expect(shown.map((el) => el.type)).toEqual(['rectangle', 'rectangle', 'rectangle'])
		for (const el of shown) expect(JSON.stringify(el)).not.toMatch(/example\.invalid|Secret\.pdf/)
		expect(shown[0]).toMatchObject({ id: 'e', x: 0, y: 0, w: 100, h: 50 })
	})

	test('a picture or embed the note already has, at the same address, is drawn as itself while it’s resized or moved (nothing reloads)', () => {
		const picture = { ...rect('p'), type: 'image', src: 'Pictures/cat.png' } as DrawingElement
		const embed = { ...rect('e', { x: 300 }), type: 'embed', src: 'https://example.invalid/video' } as DrawingElement
		const doc = [picture, embed]
		const p = previewOf(frame(draft(elementsDraft('resize', doc, [{ ...picture, w: 300 }, { ...embed, x: 400 }])!)), null, [], doc)!
		const shown = withPreviews(doc, [p], new Set())!.elements
		expect(shown[0]).toMatchObject({ type: 'image', src: 'Pictures/cat.png', w: 300 })
		expect(shown[1]).toMatchObject({ type: 'embed', src: 'https://example.invalid/video', x: 400 })
	})

	test('one whose address differs from the note’s, or of another type under the same id, is a placeholder', () => {
		const picture = { ...rect('p'), type: 'image', src: 'Pictures/cat.png' } as DrawingElement
		const swapped = { ...picture, src: 'https://example.invalid/pixel.png' } as DrawingElement
		const retyped = { ...rect('r'), type: 'embed', src: 'https://example.invalid/' } as DrawingElement
		const doc = [picture, rect('r')]
		const p = previewOf(frame(draft({ g: 'resize', put: [swapped, retyped], gone: [] })), null, [], doc)!
		expect(withPreviews(doc, [p], new Set())!.elements.map((el) => el.type)).toEqual(['rectangle', 'rectangle'])
	})

	test('fuzz: thousands of bodies, broken every way, through every step a frame takes, never throw', () => {
		let seed = 7
		const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
		const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]
		const junk = (): unknown => pick([null, undefined, 0, -1, 1e308, 'x', '', true, [], {}, [[1, 'a']], { id: 3 }, [null], { __proto__: null }, Number.MAX_SAFE_INTEGER])
		const base: DrawingElement[] = [rect('a'), line('l', [[0, 0], [9, 9]]), stroke('s', 4), rect('t', { type: 'text', text: 'Hi' }), { ...rect('e'), type: 'embed', src: 'x' } as DrawingElement]
		const mutate = (el: DrawingElement): unknown => {
			const out: Record<string, unknown> = { ...el }
			const keys = [...Object.keys(out), 'text', 'name', 'points', 'angle', 'fontSize', 'start', 'end', 'groups', 'crop', 'bind', 'labelAt', 'size']
			for (let i = 0; i < 1 + Math.floor(random() * 3); i++) out[pick(keys)] = junk()
			return random() < 0.2 ? junk() : out
		}
		let accepted = 0
		for (let i = 0; i < 3000; i++) {
			const g = pick(['move', 'resize', 'text', 'stroke', 'erase', 'nope', 5])
			const body: unknown =
				random() < 0.15
					? junk()
					: g === 'move'
						? { g, anchor: random() < 0.5 ? ['a', junk(), 1] : ['a', 1, 1], dx: random() < 0.8 ? 3 : junk(), dy: 1 }
						: { g, put: Array.from({ length: Math.floor(random() * 4) }, () => (random() < 0.5 ? mutate(pick(base)) : pick(base))), gone: random() < 0.8 ? ['a'] : junk() }
			const a = draft(body, 0)
			const b = draft(body, 100)
			const read = drawingDraftOf(body)
			if (read) accepted++
			const p = previewOf(frame(a, b, random()), random() < 0.5 ? [1, 2, 3, 4] : null, ['a'], doc)
			if (p) withPreviews(doc, [p], new Set())
			new DraftHandoff().arrived(1, frame(draft(body, 0, 'dropped'), null, 0, true), doc)
		}
		// (Some were valid all along: the checks don't refuse everything.)
		expect(accepted).toBeGreaterThan(100)
	})
})

describe("a host's own gesture (a PDF's area being dragged, its text being marked)", () => {
	const peer = { id: 7, name: 'Basia', color: '#ff6633', place: null }
	const host = (body: unknown, state: Draft['state'] = 'held', t = 0) => ({ ...draft({ g: 'host', host: body }, t, state), kind: 'pdf' })
	const pdfSpace = (heard: { frames: unknown[]; settle: (peer: number, seq: number) => void }[]): SharedSpace => ({
		...worldSpace,
		kind: 'pdf',
		drafts: (frames, settle) => heard.push({ frames: [...frames], settle })
	})

	test('goes as it is sent, never through the space’s elements', () => {
		const space = { ...worldSpace, elementsOut: () => { throw new Error('not elements') } }
		expect(sentBody({ g: 'host', host: { page: 2, rect: [1, 2, 3, 4] } }, space)).toEqual({ g: 'host', host: { page: 2, rect: [1, 2, 3, 4] } })
	})

	test('is handed to the host to draw, and stays until the host settles it, never by the editor', () => {
		const heard: { frames: unknown[]; settle: (peer: number, seq: number) => void }[] = []
		const space = pdfSpace(heard)
		const handoff = new DraftHandoff()
		const settled: number[] = []
		const held = host({ page: 1, rect: [0, 0, 10, 10] })
		const shown: PeerFrame = { peer, point: null, drafts: [frame(held)] }
		expect(previewsOf([shown], [], handoff, (_, seq) => settled.push(seq), space)).toEqual([])
		expect(heard.at(-1)!.frames).toEqual([{ peer, seq: 1, body: { page: 1, rect: [0, 0, 10, 10] }, next: null, f: 0, lingering: false }])
		// Dropped: the editor's handoff doesn't take it for arrived (nothing in the note to compare), so it lingers.
		const dropped = host({ page: 1, rect: [0, 0, 12, 12] }, 'dropped', 5)
		const lingering: PeerFrame = { peer, point: null, drafts: [frame(dropped, null, 0, true)] }
		expect(handoff.arrived(peer.id, lingering.drafts[0], [], space)).toBe(false)
		previewsOf([lingering], [], handoff, (_, seq) => settled.push(seq), space)
		expect(settled).toEqual([])
		expect(heard.at(-1)!.frames).toEqual([expect.objectContaining({ lingering: true, body: { page: 1, rect: [0, 0, 12, 12] } })])
		// The host settles it through what it was given.
		heard.at(-1)!.settle(peer.id, 1)
		expect(settled).toEqual([1])
		// No host draft: the host is told there are none.
		previewsOf([], [], handoff, () => {}, space)
		expect(heard.at(-1)!.frames).toEqual([])
	})

	test('is never read as elements, by the preview or the handoff', () => {
		const odd = { ...draft({ g: 'host', host: { put: 'not a list' } }) }
		expect(previewOf(frame(odd), null, [], [])).toBe(null)
		expect(new DraftHandoff().arrived(1, frame({ ...odd, state: 'dropped' }, null, 0, true), [])).toBe(false)
	})

	test('a drawing receiving one (another client, hostile or confused) skips it: no preview, no settle, no throw', () => {
		const handoff = new DraftHandoff()
		const settled: number[] = []
		const stray = draft({ g: 'host', host: { page: 1 } }, 0, 'dropped')
		const frames: PeerFrame[] = [{ peer, point: null, drafts: [frame(stray, null, 0, true)] }]
		expect(previewsOf(frames, [rect('a')], handoff, (_, seq) => settled.push(seq))).toEqual([])
		expect(settled).toEqual([])
	})
})
