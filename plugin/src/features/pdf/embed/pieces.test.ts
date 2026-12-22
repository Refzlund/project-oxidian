import { expect, test } from 'bun:test'
import type { DrawingElement } from '@oxidian/drawing/model'
import type { PieceSource } from '../core/pieces'
import type { PdfDocument } from '../render/pdfjs-types'
import { doc } from '../../../testing/obsidian-dom'
import { EmbedPiece } from './pieces'

/** An embed's moved part whose drawing ends when `finish` says; `cancelled` counts the drawings stopped. */
function embedded() {
	const proto = Object.getPrototypeOf(doc.createElement('canvas')) as HTMLCanvasElement
	const ownContext = proto.getContext
	proto.getContext = (() => ({ setTransform() {}, fillRect() {}, save() {}, restore() {} })) as never
	const running: { done: () => void; cancelled: boolean }[] = []
	const page = {
		getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, scale, convertToViewportRectangle: ([l, b, r, t]: number[]) => [l * scale, (792 - b) * scale, r * scale, (792 - t) * scale] }),
		render: () => {
			const task = { done: () => {}, cancelled: false }
			running.push(task)
			return {
				promise: new Promise<void>((resolve, reject) => {
					task.done = () => (task.cancelled ? reject(new Error('cancelled')) : resolve())
				}),
				cancel: () => (task.cancelled = true)
			}
		}
	}
	const holder = () => doc.createElement('div')
	const holders = { paper: holder(), over: holder(), group: doc.createElementNS('http://www.w3.org/2000/svg', 'g') as SVGElement }
	const source: PieceSource = { page: 1, rect: [100, 600, 200, 650], paper: '#ffffff', blanks: [], redacted: [] }
	const el = { id: 'p', type: 'piece', x: 0, y: 0, w: 100, h: 50 } as DrawingElement
	const part = new EmbedPiece(el, source, holders, { getPage: async () => page } as unknown as PdfDocument, async () => ({ pictures: [], scanned: false }), 5000)
	return { part, holders, running, canvases: () => [...holders.paper.querySelectorAll('canvas')], close: () => (proto.getContext = ownContext) }
}

test('a page scrolled past while its moved part is being drawn gets no canvas back; scrolled to again, it’s drawn', async () => {
	const { part, running, canvases, close } = embedded()
	try {
		part.draw(1, { x: 0, y: 0 })
		await Bun.sleep(0)
		part.clear()
		await Bun.sleep(0)
		expect(running[0].cancelled).toBe(true)
		running[0].done()
		await Bun.sleep(0)
		expect(canvases()).toHaveLength(0)

		part.draw(2, { x: 0, y: 0 })
		await Bun.sleep(0)
		running[1].done()
		await Bun.sleep(5)
		// (100 × 50 points at 2 pixels each are 20,000 pixels: more than the 5,000 this device may give one.)
		expect(canvases().map((canvas) => [canvas.width, canvas.height])).toEqual([[100, 50]])
		part.destroy()
		expect(canvases()).toHaveLength(0)
	} finally {
		close()
	}
})
