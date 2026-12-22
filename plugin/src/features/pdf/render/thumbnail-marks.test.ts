import { afterAll, beforeAll, expect, test } from 'bun:test'
import { displayMatrix } from '../core/coords'
import type { DrawingElement } from '../../drawings/model'
import type { Annotation, PageGeometry } from '../core/types'
import { pageMarkShapes } from './page-marks'
import { drawThumbnailMarks } from './thumbnail-marks'

/*
	The thumbnail's drawing, recorded: a fake 2D context that logs each fill, stroke and path drawn, and the
	line width and blend in force at the time. (Bun has no canvas; `Path2D` is stood in for by its path text.)
*/

/** A drawing call the fake context saw, with the state it was made in. */
interface Call {
	op: 'fillRect' | 'strokeRect' | 'stroke'
	/** The path stroked (`stroke`), or the rectangle (`fillRect`, `strokeRect`). */
	what: string
	lineWidth: number
	blend: string
	/** How far a sharp corner may reach, and how corners are drawn. */
	corners: string
}

/** A recording context scaled `scale` times (the thumbnail's pixels per point). */
function recorder(scale: number) {
	const calls: Call[] = []
	const state = { lineWidth: 1, globalCompositeOperation: 'source-over', globalAlpha: 1, filter: 'none', fillStyle: '', strokeStyle: '', lineCap: 'butt', lineJoin: 'miter', miterLimit: 10 }
	const stack: (typeof state)[] = []
	const log = (op: Call['op'], what: string) => calls.push({ op, what, lineWidth: state.lineWidth, blend: state.globalCompositeOperation, corners: `${state.lineJoin} ${state.miterLimit}` })
	const doc = {
		body: { createSpan: () => ({ style: { color: '' }, remove() {} }) },
		defaultView: { getComputedStyle: () => ({ color: 'rgb(1, 2, 3)' }) }
	}
	const context = Object.assign(state, {
		canvas: { ownerDocument: doc },
		getTransform: () => ({ a: scale, b: 0 }),
		save: () => stack.push({ ...state }),
		restore: () => Object.assign(state, stack.pop()),
		fillRect: (x: number, y: number, w: number, h: number) => log('fillRect', `${x} ${y} ${w} ${h}`),
		strokeRect: (x: number, y: number, w: number, h: number) => log('strokeRect', `${x} ${y} ${w} ${h}`),
		stroke: (path?: { d: string }) => log('stroke', path?.d ?? ''),
		translate() {},
		rotate() {},
		beginPath() {},
		moveTo() {},
		lineTo() {}
	})
	return { context: context as unknown as CanvasRenderingContext2D, calls }
}

const real = (globalThis as { Path2D?: unknown }).Path2D
beforeAll(() => {
	;(globalThis as { Path2D?: unknown }).Path2D = class {
		constructor(public d: string) {}
	}
})
afterAll(() => {
	;(globalThis as { Path2D?: unknown }).Path2D = real
})

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const mark = (id: string, style: string | undefined) =>
	({ id, type: 'highlight', page: 1, map: 0, color: 'yellow', ...(style ? { style } : {}), quads: [[72, 640, 410, 652]], quote: { exact: 'x', prefix: '', suffix: '' } }) as Annotation

test('underlines, strikethroughs and squiggles are drawn as their lines, the path the page draws; highlights as boxes', () => {
	const annotations = [mark('h', undefined), mark('u', 'underline'), mark('s', 'strike'), mark('q', 'squiggly')]
	const shapes = pageMarkShapes(annotations, 1, displayMatrix(letter))
	const { context, calls } = recorder(2)
	drawThumbnailMarks(context, shapes, [], 'none', 'light')
	expect(calls.map((c) => c.op)).toEqual(['fillRect', 'stroke', 'stroke', 'stroke'])
	const lines = shapes.flatMap((s) => (s.kind === 'highlight' && s.line ? [s.line.d] : []))
	expect(calls.slice(1).map((c) => c.what)).toEqual(lines)
	// The squiggle is a wave (curves), not a straight line.
	expect(calls[3].what).toContain('Q')
	// Blended as the highlight boxes are, over light paper.
	expect(calls.every((c) => c.blend === 'multiply')).toBe(true)
})

test('a line is never thinner than one of the thumbnail’s pixels', () => {
	const shapes = pageMarkShapes([mark('u', 'underline')], 1, displayMatrix(letter))
	const line = shapes[0].kind === 'highlight' ? shapes[0].line! : null
	// Big enough: its own width.
	const big = recorder(4)
	drawThumbnailMarks(big.context, shapes, [], 'none', 'light')
	expect(big.calls[0].lineWidth).toBe(line!.width)
	// A tenth of a pixel a point: one pixel (ten points), not a hairline.
	const small = recorder(0.1)
	drawThumbnailMarks(small.context, shapes, [], 'none', 'light')
	expect(small.calls[0].lineWidth).toBe(10)
})

test('a line’s corners are its own, a sharp one cut where the editor cuts it', () => {
	const corner = { id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 0], [0, 2]] } as unknown as DrawingElement
	const { context, calls } = recorder(2)
	drawThumbnailMarks(context, [], [corner, { ...corner, strokeEdges: 'square' } as DrawingElement], 'none', 'light')
	expect(calls.map((c) => c.corners)).toEqual(['round 4', 'miter 4'])
})

test('areas marked for redaction are outlined over everything else, and dark paper screens the lines', () => {
	const shapes = pageMarkShapes([mark('u', 'underline')], 1, displayMatrix(letter))
	const { context, calls } = recorder(1)
	drawThumbnailMarks(context, shapes, [], 'none', 'dark', [{ x: 10, y: 20, w: 30, h: 40 }])
	expect(calls.map((c) => [c.op, c.blend])).toEqual([
		['stroke', 'screen'],
		['fillRect', 'source-over'],
		['strokeRect', 'source-over']
	])
	expect(calls[2].what).toBe('10 20 30 40')
})
