import { describe, expect, test } from 'bun:test'
import { anchoredThreads } from '../anchored'
import { displayMatrix } from '../../pdf/core/coords'
import { companionTextStart, linelessNewPins, parseCompanion, readCompanionNote, serializeCompanion, writeCompanionNote } from '../../pdf/core/companion'
import { applyEdits, readLines } from '@oxidian/comments/section'
import { serializeLine } from '@oxidian/comments/lines'
import { writeCompanionFiles } from '../../pdf/store/companion-files'
import { anchorFor } from '../../pdf/view/quote-text'
import { quoteBadges } from '../../pdf/render/page-marks'
import { layoutCompanion, mainPart } from '../../pdf/core/companion-parts'
import { isPdfKind, pdfKinds, type Annotation, type CommentAnnotation, type Companion, type HighlightAnnotation, type PageGeometry } from '../../pdf/core/types'
import { layerOf } from '../../pdf/embed/layers'
import { inkOnCanvas, isInk } from '../../pdf/view/canvas-elements'
import type { PdfTextSelection } from '../../pdf/view/text-selection'
import { planCopy } from '../../pdf/write/copy'
import { pageMarkShapes } from '../../pdf/render/page-marks'
import { companionNote } from '../../pdf/view/sidebar-items'
import { EditorBridge } from '../../pdf/view/editor-bridge'
import { companionForCopy, companionForPages } from '../../pdf/tools/companion-ops'
import { storedFrom, type Shown } from '../../pdf/view/canvas-elements'
import { commentHighlight, gutterColumn, pdfSpotAt, pinPoint, placePdfPins, selectionSpot, withAnnotations, withoutPin, type PageArrangement } from './pdf-pins'

/** A page 600 × 800 points, turned by `/Rotate`. */
const page = (rotate: PageGeometry['rotate'] = 0): PageGeometry => ({ mediaBox: [0, 0, 600, 800], cropBox: [0, 0, 600, 800], rotate })

/** One page shown with its display space starting at world (100, 50): its size as shown, after the turn. */
function arrangementOf(geometry: PageGeometry, hidden = false): PageArrangement {
	const turned = geometry.rotate === 90 || geometry.rotate === 270
	const box = { x: 100, y: 50, w: turned ? 800 : 600, h: turned ? 600 : 800 }
	return { slots: [{ page: box, extent: box, ...(hidden ? { hidden: true as const } : {}) }], matrices: [displayMatrix(geometry)] }
}

const pin = (id: string, thread: string, x: number, y: number, on?: CommentAnnotation['on']): CommentAnnotation => ({ id, type: 'comment', page: 1, map: 0, x, y, w: 0, h: 0, thread, ...(on ? { on } : {}) })
const highlight = (id: string, color = 'yellow', quads: HighlightAnnotation['quads'] = [[100, 600, 300, 620]]): HighlightAnnotation => ({ id, type: 'highlight', page: 1, map: 0, color, quads, quote: { exact: 'words', prefix: '', suffix: '' }, selection: [0, 0, 0, 5] })
const rectangle = (id: string, extra: Record<string, unknown> = {}): Annotation => ({ id, type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 100, h: 50, ...extra }) as Annotation
const companionOf = (...annotations: Annotation[]): Companion => ({ header: { version: 1, pageMap: 0, remaps: [] }, annotations, unplaced: [], broken: [] })

describe('a pin is a PDF kind, never ink', () => {
	test('comment is one of the PDF kinds, so `isInk` is false for a pin', () => {
		expect(pdfKinds).toContain('comment')
		const p = pin('p1', 'k3a9x2m1', 10, 20)
		expect(isPdfKind(p)).toBe(true)
		expect(isInk(p)).toBe(false)
	})

	test('a pin line is read as a pin; a comment line from before comments moved stays a broken line', () => {
		const pinLine = '{"id":"p1","type":"comment","page":2,"map":0,"x":10,"y":20,"w":0,"h":0,"thread":"k3a9x2m1","on":{"id":"h1","fx":0.5,"fy":0}}'
		const old = '{"id":"c2","type":"comment","page":3,"map":2,"anchor":"h1","text":"Compare","time":"2026-12-12T18:40"}'
		const parsed = parseCompanion(`{"version":1,"pageMap":0,"remaps":[]}\n${pinLine}\n${old}`)
		expect(parsed.annotations).toEqual([expect.objectContaining({ id: 'p1', type: 'comment', thread: 'k3a9x2m1' })])
		expect(parsed.broken).toEqual([old])
		// (A target that isn't whole is no pin either.)
		expect(parseCompanion('{"id":"p2","type":"comment","page":1,"map":0,"x":1,"y":2,"thread":"t","on":{"fx":1}}').broken).toHaveLength(1)
	})

	test('the editor never gets a pin: only ink goes on the canvas', () => {
		const { elements } = inkOnCanvas([pin('p1', 't', 10, 20), rectangle('r1')], arrangementOf(page()) as never)
		expect(elements.map((el) => el.id)).toEqual(['r1'])
	})

	test('an embed draws no pin, and a copy writes none as ink', async () => {
		expect(layerOf(pin('p1', 't', 10, 20))).toBeNull()
		const options = { include: { highlights: true, ink: true, shapes: true, text: true, comments: true, bookmarks: true, snippets: true, fields: true, covers: true, pieces: true, redactions: true }, mode: 'editable', outside: 'leave', covers: 'paint' } as const
		const plan = await planCopy(companionOf(pin('p1', 't', 10, 20), highlight('n1', 'none')), options, { colour: (c: string) => c } as never)
		expect(plan.items).toEqual([])
		// (A highlight with no colour, made to hold a comment, isn't drawn in a copy either; a coloured one is.)
		expect((await planCopy(companionOf(highlight('y1')), options, { colour: (c: string) => c } as never)).items).toHaveLength(1)
	})

	test('the generated text section never lists a pin; the threads anchored are read from the block', () => {
		const text = writeCompanionNote(null, companionOf(pin('p1', 'k3a9x2m1', 10, 20), rectangle('r1', { type: 'text', text: 'A note' })), 'Paper.pdf')
		const section = text.slice(text.indexOf(companionTextStart))
		expect(section).toContain('A note')
		expect(section).not.toContain('k3a9x2m1')
		expect(anchoredThreads(text)).toEqual(new Set(['k3a9x2m1']))
		expect(readCompanionNote(text).companion.annotations.map((a) => a.id)).toEqual(['p1', 'r1'])
	})

	test("a pin stays in the main note when the companion is split, whatever its page", () => {
		const far = { ...pin('p1', 't', 10, 20), page: 120 }
		const layout = layoutCompanion(companionOf(far, { ...rectangle('r1'), page: 120 } as Annotation), true)
		expect(layout.get(mainPart)!.annotations.map((a) => a.id)).toEqual(['p1'])
		expect([...layout.values()].flatMap((c) => c.annotations.map((a) => a.id)).sort()).toEqual(['p1', 'r1'])
		expect(serializeCompanion(layout.get(mainPart)!)).toContain('"thread":"t"')
	})
})

describe('where a pin is', () => {
	test('a bare pin: its user-space point through the page matrix to the world, on an unturned page', () => {
		const [placed] = placePdfPins([pin('p1', 't', 100, 700)], arrangementOf(page()))
		// User y is up: 700 is 100 points below the top edge of an 800-high page.
		expect(placed.world).toEqual({ x: 200, y: 150 })
	})

	test('on a page turned by /Rotate 90 the same user point lands where the turned page shows it', () => {
		// Flip (x, 800 − y), then one quarter clockwise: (X, Y) → (800 − Y, X), so (100, 700) → (700, 100).
		const [placed] = placePdfPins([pin('p1', 't', 100, 700)], arrangementOf(page(90)))
		expect(placed.world).toEqual({ x: 800, y: 150 })
		expect(placed.point).toEqual({ x: 100, y: 700 })
	})

	test('on a highlight: fractions of its box from the top-left as read, the page turned or not', () => {
		const h = highlight('h1')
		const on = pin('p1', 't', 0, 0, { id: 'h1', fx: 1, fy: 0 })
		expect(pinPoint(on, new Map([['h1', h]]))).toMatchObject({ page: 1, point: { x: 300, y: 620 } })
		const [placed] = placePdfPins([h, on], arrangementOf(page(90)))
		// (300, 620) → flip (300, 180) → turn (800 − 180, 300) = (620, 300), at the slot's corner.
		expect(placed.world).toEqual({ x: 720, y: 350 })
		expect(placed).toMatchObject({ target: 'h1', targetKind: 'mark' })
	})

	test('on a turned shape: its unrotated box, then its angle, as the drawing places it', () => {
		const r = rectangle('r1', { angle: 90 })
		const on = pin('p1', 't', 0, 0, { id: 'r1', fx: 1, fy: 0 })
		// Top-right of the unturned box is (200, 150); turned 90° clockwise as seen about (150, 125): (175, 75).
		const { point } = pinPoint(on, new Map([['r1', r]]))
		expect(point.x).toBeCloseTo(175, 9)
		expect(point.y).toBeCloseTo(75, 9)
	})

	test('a pin whose target is gone stays at its own spot', () => {
		expect(pinPoint(pin('p1', 't', 40, 50, { id: 'gone', fx: 1, fy: 1 }), new Map())).toEqual({ page: 1, point: { x: 40, y: 50 } })
	})

	test('a pin on a page not shown has no world point (offscreen)', () => {
		expect(placePdfPins([pin('p1', 't', 100, 700)], arrangementOf(page(), true))[0].world).toBeNull()
		expect(placePdfPins([{ ...pin('p1', 't', 100, 700), page: 2 }], arrangementOf(page()))[0].world).toBeNull()
	})
})

describe("where the Comment tool's click puts a pin", () => {
	const arrangement = arrangementOf(page())
	// World (200, 230) is user (100, 620): the highlight's top-left corner.
	test('on the topmost highlight there, with where on it', () => {
		const spot = pdfSpotAt([highlight('h1')], arrangement, { x: 300, y: 240 }, undefined, false)
		expect(spot).toEqual({ page: 1, x: 200, y: 610, on: { id: 'h1', fx: 0.5, fy: 0.5 } })
	})

	test('Alt puts it on the bare page; beside the pages there is nowhere to put it', () => {
		expect(pdfSpotAt([highlight('h1')], arrangement, { x: 300, y: 240 }, undefined, true)).toEqual({ page: 1, x: 200, y: 610 })
		expect(pdfSpotAt([highlight('h1')], arrangement, { x: 20, y: 240 }, undefined, false)).toBeNull()
	})

	test('on the drawing element the editor found (drawn over the page), on its page', () => {
		const spot = pdfSpotAt([highlight('h1'), rectangle('r1')], arrangement, { x: 300, y: 240 }, { id: 'r1', fx: 0.25, fy: 0.5 }, false)
		expect(spot).toEqual({ page: 1, x: 200, y: 610, on: { id: 'r1', fx: 0.25, fy: 0.5 } })
	})
})

describe('a comment on selected text', () => {
	const part = { page: 1, selection: [0, 0, 0, 5] as [number, number, number, number], quads: [[100, 600, 300, 620]] as [number, number, number, number][], quote: { exact: 'words', prefix: '', suffix: '' } }
	const selection: PdfTextSelection = { parts: [part], text: 'words' }

	test('starts at its first line, and its highlight has no colour', () => {
		expect(selectionSpot(selection)).toMatchObject({ page: 1, x: 100, y: 620 })
		let n = 0
		const made = commentHighlight(companionOf(), selection, () => `h${++n}`, 'k3a9x2m1')
		expect(made.id).toBe('h1')
		expect(made.companion.annotations).toEqual([expect.objectContaining({ id: 'h1', type: 'highlight', color: 'none', comment: 'k3a9x2m1' })])
	})

	test('text highlighted exactly already keeps its colour, and the pin goes on that highlight', () => {
		const yellow = highlight('y1')
		const made = commentHighlight(companionOf(yellow), selection, () => 'new', 'k3a9x2m1')
		expect(made.id).toBe('y1')
		expect(made.companion.annotations).toEqual([yellow])
	})

	test("deleting the pin takes away a highlight with no colour only that pin was on, never a coloured one", () => {
		const none = highlight('n1', 'none')
		const companion = companionOf(none, highlight('y1'), pin('p1', 'a', 0, 0, { id: 'n1' }), pin('p2', 'b', 0, 0, { id: 'y1' }))
		expect(withoutPin(companion, 'a').removed.map((a) => a.id)).toEqual(['p1', 'n1'])
		expect(withoutPin(companion, 'b').removed.map((a) => a.id)).toEqual(['p2'])
		const shared = withAnnotations(companion, [pin('p3', 'c', 0, 0, { id: 'n1' })])
		expect(withoutPin(shared, 'a').removed.map((a) => a.id)).toEqual(['p1'])
	})
})

describe('the gutter column', () => {
	const slots = [{ page: { x: 0, y: 0, w: 600, h: 800 }, extent: { x: 0, y: 0, w: 600, h: 800 } }]
	test('beside the pages shown, as wide as the room left', () => {
		expect(gutterColumn(slots, { x: 50, y: 0, zoom: 1 }, { w: 1200, h: 700 }, 'right')).toEqual({ x: 674, width: 514 })
		expect(gutterColumn(slots, { x: 400, y: 0, zoom: 1 }, { w: 1200, h: 700 }, 'left')).toEqual({ x: 12, width: 364 })
	})

	test('with no room beside the pages, a narrow column of pins at the edge', () => {
		expect(gutterColumn(slots, { x: 0, y: 0, zoom: 2 }, { w: 1000, h: 700 }, 'right')).toEqual({ x: 968, width: 32 })
	})
})

describe("a comment's highlight is the comments layer's alone", () => {
	const none = { ...highlight('n1', 'none'), comment: 'k3a9x2m1' } as HighlightAnnotation
	const pinOn = pin('p1', 'k3a9x2m1', 0, 0, { id: 'n1' })

	test('the page and thumbnails, embeds, the Notes tab, the text section and arrows leave it out; a coloured one is kept', () => {
		expect(pageMarkShapes([none, highlight('y1')], 1, displayMatrix(page())).map((m) => m.id)).toEqual(['y1'])
		expect(layerOf(none)).toBeNull()
		expect(layerOf(highlight('y1'))).toBe('highlights')
		expect(companionNote(none, () => 0)).toBeNull()
		expect(companionNote(highlight('y1'), () => 0)).toMatchObject({ kind: 'highlight' })
		const text = writeCompanionNote(null, companionOf(none, highlight('y1', 'yellow', [[0, 0, 1, 1]])), 'Paper.pdf')
		expect(text.slice(text.indexOf(companionTextStart)).match(/> words/g)).toHaveLength(1)
		const bridge = new EditorBridge({} as never)
		const opened = { arrangement: arrangementOf(page()), store: { companion: companionOf(none, highlight('y1')) } }
		expect(bridge.attachTargets(opened as never).map((t) => t.id)).toEqual(['y1'])
	})

	test('the Notes tab lists no pin (comments are the panel’s)', () => {
		expect(companionNote(pinOn, () => 0)).toBeNull()
	})

	test('a file made from other pages (merge, split, organise as new) leaves comments behind: its note gets no threads', () => {
		const pdf = { sha256: 'new', size: 1, pages: 1 }
		const companion = companionOf(none, pinOn, highlight('y1'))
		expect(companionForPages([{ companion, map: [1] }], pdf)!.annotations.map((a) => a.id)).toEqual(['y1'])
	})

	test('a copy with the same pages (compress, password, page numbers, watermark) keeps every comment anchored', async () => {
		const pdf = { sha256: 'new', size: 1, pages: 1 }
		const source = companionOf(none, pinOn, highlight('y1'))
		const sourceText = applyEdits(writeCompanionNote(null, source, 'Paper.pdf'), [])
		const withThread = sourceText + '\n<!-- oxidian-comments\n' + serializeLine({ id: 'k3a9x2m1', type: 'thread', by: 'a', name: 'Ann', at: '2026-01-01T00:00:00Z' }) + '\n-->\n'
		const written = new Map<string, string>()
		const vault = { getFileByPath: () => null, create: async (path: string, text: string) => void written.set(path, text) }
		// (As `saveNewPdf` writes a copy's note: from the original's text, with `companionForCopy`.)
		await writeCompanionFiles({ vault } as never, 'Copy.pdf', companionForCopy(source, pdf), new Map(), 'Copy.pdf', withThread)
		const copy = written.get('Copy.pdf.annotations.md')!
		const threads = new Set(readLines(copy).filter((line) => line.type === 'thread').map((line) => line.id))
		expect(threads).toEqual(new Set(['k3a9x2m1']))
		expect(anchoredThreads(copy)).toEqual(threads)
		expect(readCompanionNote(copy).companion.annotations.map((a) => a.id)).toEqual(['n1', 'p1', 'y1'])
	})

	test('a link copied from commented text, and its *quoted in* badge, never take the comment’s highlight as their anchor', () => {
		const part = { page: 1, selection: [0, 0, 0, 5] as [number, number, number, number], quads: none.quads, quote: none.quote }
		const made = anchorFor(companionOf(none), part, () => 'q1')
		expect(made.id).toBe('q1')
		expect(quoteBadges([none], 1, displayMatrix(page()), 600, new Map([['n1', 1]]))).toEqual([])
	})

	test("a comment's highlight on a deleted page goes with its pin too", () => {
		const lostMark = { ...none, id: 'n9', unplaced: 'page-deleted' as const }
		const companion = { ...companionOf(none, pinOn), unplaced: [lostMark] }
		expect(withoutPin(companion, 'k3a9x2m1').companion.unplaced).toEqual([])
	})

	test("a save leaves out a new pin whose thread has no lines in the note it writes over, never one already there", () => {
		const text = writeCompanionNote(null, companionOf(pin('old', 'gone0001', 1, 1)), 'Paper.pdf') + '\n<!-- oxidian-comments\n' + serializeLine({ id: 'here0001', type: 'thread', by: 'a', name: 'Ann', at: '2026-01-01T00:00:00Z' }) + '\n-->\n'
		const next = companionOf(pin('old', 'gone0001', 1, 1), pin('new1', 'here0001', 1, 1), pin('new2', 'gone0002', 1, 1))
		expect(linelessNewPins(next, text)).toEqual(new Set(['new2']))
		expect(linelessNewPins(next, null)).toEqual(new Set(['old', 'new1', 'new2']))
	})

	test('every page of a comment on text goes with its pin, never one another pin is on', () => {
		const second = { ...highlight('n2', 'none'), page: 2, comment: 'k3a9x2m1' } as HighlightAnnotation
		const companion = companionOf(none, second, pinOn, highlight('y1'))
		expect(withoutPin(companion, 'k3a9x2m1').removed.map((a) => a.id)).toEqual(['p1', 'n1', 'n2'])
		const shared = withAnnotations(companion, [pin('p3', 'other001', 0, 0, { id: 'n2' })])
		expect(withoutPin(shared, 'k3a9x2m1').removed.map((a) => a.id)).toEqual(['p1', 'n1'])
	})
})

describe('a pin whose page was deleted', () => {
	test('anchors nothing: its thread is detached, to be placed again; placing it again replaces it', () => {
		const lost = { ...pin('p1', 'k3a9x2m1', 1, 1), unplaced: 'page-deleted' as const }
		const text = writeCompanionNote(null, { ...companionOf(), unplaced: [lost] }, 'Paper.pdf')
		expect(anchoredThreads(text)).toEqual(new Set())
		const again = withAnnotations({ ...companionOf(), unplaced: [lost] }, [pin('p2', 'k3a9x2m1', 5, 5)])
		expect(again.unplaced).toEqual([])
		expect(again.annotations.map((a) => a.id)).toEqual(['p2'])
	})

	test('a comment line with a place but no thread is no pin (a broken line, kept)', () => {
		expect(parseCompanion('{"id":"c1","type":"comment","page":1,"map":0,"x":1,"y":2,"w":0,"h":0}').broken).toHaveLength(1)
	})
})

describe("a pin pasted into the PDF's editor", () => {
	test('is stored once, however many edits follow (its line is never written twice)', () => {
		const arrangement = arrangementOf(page()) as never
		const shown = new Map<string, Shown>()
		const rect = { id: 'r1', type: 'rectangle', x: 200, y: 150, w: 100, h: 50, page: 1, map: 0 }
		const pasted = { id: 'pz', type: 'comment', x: 250, y: 175, w: 0, h: 0, thread: 'newthrd1', on: { id: 'r1', fx: 0.5, fy: 0.5 }, page: 1, map: 0 }
		let stored = storedFrom([rect, pasted] as never, [], shown, arrangement, 0)
		for (const stroke of ['s1', 's2']) {
			const elements = [...[...shown.values()].map((entry) => entry.canvas), { id: stroke, type: 'stroke', x: 300, y: 300, w: 10, h: 10, points: [[0, 0, 0.5]], page: 1, map: 0 }]
			stored = storedFrom(elements as never, stored, shown, arrangement, 0)
		}
		expect(stored.map((a) => a.id)).toEqual(['r1', 'pz', 's1', 's2'])
		expect(stored.filter((a) => a.type === 'comment')).toEqual([expect.objectContaining({ id: 'pz', thread: 'newthrd1', page: 1 })])
	})
})
