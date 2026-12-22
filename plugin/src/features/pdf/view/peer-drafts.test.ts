import { describe, expect, test } from 'bun:test'
import type { HostDraftFrame } from '../../drawings/presence'
import type { HostDraftChannel } from '../../drawings/session.svelte'
import type { Annotation, PageGeometry } from '../core/types'
import { areaTool } from './area-tool'
import { arrange } from './canvas-elements'
import { areaDraft, pdfHostDraftOf, PdfDraftHandoff, peerMarksOf, showPeerDrafts, textDraft, type PdfHostDraft } from './peer-drafts'
import { pointOut } from './shared-space'

/*
	The PDF's own tools, live (`peer-drafts.ts`): what *Clear area*, *Redact* and the text-marking tools hold is
	sent in page space, checked as it arrives, drawn on another device's layout where it is on the page, and let go
	once its change is in that device's note. The tool's side (`area-tool.ts`) holds, drops and gives up as it should.
*/

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const column = arrange([letter, letter], 0, { mode: 'column' }, [])
const spreads = arrange([letter, letter], 90, { mode: 'spread', roomToWrite: 0.5 }, [])
const peer = { id: 3, name: 'Basia', color: '#ff6633', place: null }
const frame = (body: unknown, over: Partial<HostDraftFrame> = {}): HostDraftFrame => ({ peer, seq: 1, body, next: null, f: 0, lingering: false, ...over })
const middle = (b: { x: number; y: number; w: number; h: number }) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })

describe('checking what arrives', () => {
	test('an area and a text selection pass; anything else, or anything malformed, is nothing', () => {
		const area = areaDraft('cover', 'a1', { page: 2, rect: [10.123, 20, 30, 40] })
		expect(area).toEqual({ t: 'area', kind: 'cover', id: 'a1', page: 2, rect: [10.12, 20, 30, 40] })
		expect(pdfHostDraftOf(JSON.parse(JSON.stringify(area)))).toEqual(area)
		const text: PdfHostDraft = { t: 'text', style: 'underline', color: '#00ff00', parts: [{ page: 1, rects: [[1, 2, 3, 4]] }] }
		expect(pdfHostDraftOf(text)).toEqual(text)
		for (const bad of [
			null,
			'area',
			[],
			{ t: 'area', kind: 'paint', id: 'x', page: 1, rect: [0, 0, 1, 1] },
			{ t: 'area', kind: 'cover', id: 'x', page: 0, rect: [0, 0, 1, 1] },
			{ t: 'area', kind: 'cover', id: 'x', page: 1, rect: [0, 0, 1, Infinity] },
			{ t: 'area', kind: 'cover', id: 'x'.repeat(65), page: 1, rect: [0, 0, 1, 1] },
			{ t: 'text', style: 'bold', color: 'red', parts: [{ page: 1, rects: [[0, 0, 1, 1]] }] },
			{ t: 'text', style: 'highlight', color: 'red', parts: [{ page: 1, rects: ['no'] }] }
		])
			expect(pdfHostDraftOf(bad)).toBe(null)
		// A text selection is capped, whatever it claims.
		const huge = { t: 'text', style: 'highlight', color: 'red', parts: [{ page: 1, rects: Array.from({ length: 5000 }, () => [0, 0, 1, 1]) }] }
		expect((pdfHostDraftOf(huge) as Extract<PdfHostDraft, { t: 'text' }>).parts[0].rects).toHaveLength(400)
	})
})

describe('drawn on another layout', () => {
	test('an area is where it is on its page, tweened towards the next snapshot', () => {
		const a = areaDraft('redaction', 'r', { page: 2, rect: [100, 300, 200, 400] })
		const b = areaDraft('redaction', 'r', { page: 2, rect: [100, 300, 300, 500] })
		const [mark] = peerMarksOf([frame(a, { next: b, f: 0.5 })], spreads)
		expect(mark).toMatchObject({ kind: 'redaction', color: '#ff6633', name: 'Basia' })
		const [page, x, y] = pointOut(spreads, middle(mark.boxes[0]))!
		expect(page).toBe(2)
		// Halfway: [100, 300, 250, 450], its middle (175, 375).
		expect(Math.hypot(x - 175, y - 375)).toBeLessThan(0.5)
	})

	test('text selected on one layout lands over the same lines on another; a page not shown there draws nothing', () => {
		const p1 = column.slots[0].page
		const boxes = [{ x: p1.x + 72, y: p1.y + 100, w: 300, h: 12 }]
		const body = textDraft('highlight', 'yellow', boxes, column)!
		const [mark] = peerMarksOf([frame(body)], spreads)
		const there = pointOut(spreads, middle(mark.boxes[0]))!
		const here = pointOut(column, middle(boxes[0]))!
		expect(there[0]).toBe(here[0])
		expect(Math.hypot(there[1] - here[1], there[2] - here[2])).toBeLessThan(0.5)
		const embed = arrange([letter, letter], 0, { mode: 'column', only: [2] }, [])
		expect(peerMarksOf([frame(body)], embed)).toEqual([])
		expect(peerMarksOf([frame({ t: 'paint' })], spreads)).toEqual([])
	})
})

describe('let go once the change arrives', () => {
	const cover = (id: string): Annotation => ({ id, type: 'cover', page: 2, map: 0, rect: [0, 0, 1, 1], paper: '#fff' }) as Annotation
	const mark = (id: string, page: number): Annotation => ({ id, type: 'highlight', page, map: 0, color: 'yellow', quads: [[0, 0, 1, 1]] }) as unknown as Annotation

	test('a dropped area once its id is in the note; until then it stays', () => {
		const handoff = new PdfDraftHandoff()
		const settled: number[] = []
		const shown: unknown[][] = []
		const dropped = frame(areaDraft('cover', 'c9', { page: 2, rect: [0, 0, 10, 10] }), { lingering: true })
		showPeerDrafts([dropped], (_, seq) => settled.push(seq), spreads, [cover('other')], handoff, (marks) => shown.push(marks))
		expect(settled).toEqual([])
		expect(shown.at(-1)).toHaveLength(1)
		showPeerDrafts([dropped], (_, seq) => settled.push(seq), spreads, [cover('other'), cover('c9')], handoff, (marks) => shown.push(marks))
		expect(settled).toEqual([1])
		expect(shown.at(-1)).toEqual([])
	})

	test('a dropped text selection once a mark not there before shows on one of its pages', () => {
		const handoff = new PdfDraftHandoff()
		const settled: number[] = []
		const body = textDraft('highlight', 'yellow', [{ x: column.slots[0].page.x + 72, y: column.slots[0].page.y + 100, w: 100, h: 12 }], column)!
		const dropped = frame(body, { lingering: true })
		const show = (annotations: Annotation[]) => showPeerDrafts([dropped], (_, seq) => settled.push(seq), column, annotations, handoff, () => {})
		show([mark('old', 1)])
		// (A mark on another page, or one already there, isn't it.)
		show([mark('old', 1), mark('elsewhere', 2)])
		expect(settled).toEqual([])
		show([mark('old', 1), mark('elsewhere', 2), mark('new', 1)])
		expect(settled).toEqual([1])
	})

	test('a held one is never settled, whatever the note has', () => {
		const settled: number[] = []
		showPeerDrafts([frame(areaDraft('cover', 'c1', { page: 2, rect: [0, 0, 1, 1] }))], (_, seq) => settled.push(seq), spreads, [cover('c1')], new PdfDraftHandoff(), () => {})
		expect(settled).toEqual([])
	})
})

describe('the area tools’ side', () => {
	/** An area tool on the column layout, with what it told the others and what it made. */
	function tool() {
		const told: string[] = []
		const bodies: unknown[] = []
		const made: { page: number; id: string }[] = []
		const hostDraft: HostDraftChannel = {
			hold: (body) => {
				told.push(body ? 'hold' : 'hold-nothing')
				bodies.push(body)
			},
			drop: (body) => {
				told.push('drop')
				bodies.push(body)
			},
			cancel: () => told.push('cancel')
		}
		const pdf = { arrangement: column, measuring: false, layer: { setMarquee: () => {}, pieces: [] } }
		const ctx = { pdf, session: { camera: { x: 0, y: 0, zoom: 1 }, hostDraft } }
		const t = areaTool(ctx as never, { id: 'pdf-clear-area', icon: 'x', label: 'Clear area' }, 'cover', (area, _pdf, id) => made.push({ page: area.page!.page, id }))
		return { t, told, bodies, made }
	}
	const ev = {} as PointerEvent
	const p1 = column.slots[0].page

	test('a drag holds its area on its page as it goes, and drops it with the id it was made with', () => {
		const { t, told, bodies, made } = tool()
		t.down!({ x: p1.x + 10, y: p1.y + 10 }, ev)
		t.move!({ x: p1.x + 60, y: p1.y + 40 }, ev)
		t.move!({ x: p1.x + 110, y: p1.y + 80 }, ev)
		t.up!({ x: p1.x + 110, y: p1.y + 80 }, ev)
		expect(told).toEqual(['hold', 'hold', 'drop'])
		const held = bodies[1] as Extract<PdfHostDraft, { t: 'area' }>
		expect(held).toMatchObject({ t: 'area', kind: 'cover', page: 1 })
		// (y up in the page's user space: 792 − 80 to 792 − 10.)
		expect(held.rect).toEqual([10, 712, 110, 782])
		expect(made).toEqual([{ page: 1, id: held.id }])
		expect((bodies[2] as { id: string }).id).toBe(held.id)
	})

	test('a click, or a press taken back, makes nothing and gives up what the others were shown', () => {
		const { t, told, made } = tool()
		t.down!({ x: p1.x + 10, y: p1.y + 10 }, ev)
		t.move!({ x: p1.x + 12, y: p1.y + 11 }, ev)
		t.up!({ x: p1.x + 12, y: p1.y + 11 }, ev)
		t.down!({ x: p1.x + 10, y: p1.y + 10 }, ev)
		t.move!({ x: p1.x + 80, y: p1.y + 80 }, ev)
		t.cancel!()
		expect(told).toEqual(['hold', 'cancel', 'hold', 'cancel'])
		expect(made).toEqual([])
	})

	test('each drag is made with an id of its own', () => {
		const { t, made } = tool()
		for (let i = 0; i < 2; i++) {
			t.down!({ x: p1.x + 10, y: p1.y + 10 }, ev)
			t.up!({ x: p1.x + 90, y: p1.y + 90 }, ev)
		}
		expect(made[0].id).not.toBe(made[1].id)
	})
})
