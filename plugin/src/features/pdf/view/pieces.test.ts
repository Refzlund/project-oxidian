import { describe, expect, test } from 'bun:test'
import type { HostTool } from '../../drawings/session.svelte'
import type { DrawingElement, PieceElement } from '../../drawings/model'
import { emptyCompanion } from '../core/companion'
import { displayMatrix, elementToUser } from '../core/coords'
import { placedPieces, type PieceAnnotation } from '../core/pieces'
import type { Companion, PageGeometry, UserRect } from '../core/types'
import type { PdfViewContext } from './extensions'
import { pdfPieces, piecesExtension, withoutOpenPieces } from './pieces'

/*
	*Move part of the page* as a view runs it: the tool dragged over the pages of a fake view, what it hands the
	editor, how a part lies on the paper it's on, and which press on one is the text layer's.
*/

const letter = (rotate: PageGeometry['rotate'] = 0): PageGeometry => ({ mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate })

/** A view of two letter pages, one under the other from the world's origin, its companion note at `pageMap` 2. */
function viewWith(options: { paper?: string; noPaper?: boolean; rotate?: PageGeometry['rotate']; annotations?: unknown[]; pagesPaper?: 'light' | 'dark' } = {}) {
	const geometry = letter(options.rotate)
	const [w, h] = (options.rotate ?? 0) % 180 ? [792, 612] : [612, 792]
	const slots = [0, h + 20].map((y) => ({ page: { x: 0, y, w, h }, extent: { x: 0, y, w, h } }))
	const companion: Companion = { ...emptyCompanion(), header: { ...emptyCompanion().header, pageMap: 2 }, annotations: (options.annotations ?? []) as Companion['annotations'] }
	const matrix = displayMatrix(geometry)
	const inserted: { elements: DrawingElement[]; select?: boolean }[] = []
	const session = {
		activeTool: 'pdf-move-part',
		camera: { x: 0, y: 0, zoom: 1 },
		insert: (elements: DrawingElement[], { select }: { select?: boolean }) => inserted.push({ elements, select }),
		setTool: (id: string) => (session.activeTool = id),
		selected: [] as string[],
		select: (ids: string[]) => (session.selected = ids)
	}
	const ctx = {
		session,
		pagesPlaced: 0,
		pdf: {
			measuring: false,
			arrangement: { slots, matrices: slots.map(() => matrix) },
			layer: {
				setMarquee() {},
				pieces: placedPieces(companion.annotations),
				paperAround: async () => {
					if (options.noPaper) throw new Error('The page can’t be drawn')
					return options.paper ?? '#f4ecd8'
				},
				paperAreas: () => slots.map(({ page }) => ({ ...page, paper: options.pagesPaper ?? 'light' }))
			},
			store: { companion }
		},
		pageAt: (world: { x: number; y: number }) => {
			const index = slots.findIndex(({ page }) => world.x >= page.x && world.x <= page.x + page.w && world.y >= page.y && world.y <= page.y + page.h)
			return index < 0 ? null : { page: index + 1, point: { x: world.x, y: 792 - (world.y - slots[index].page.y) } }
		}
	} as unknown as PdfViewContext
	return { ctx, session, inserted, slots, matrix }
}

/** Drags the tool from one world point to another, and lets the paper be sampled. */
async function drag(tool: HostTool, from: [number, number], to: [number, number]) {
	const e = {} as PointerEvent
	tool.down!({ x: from[0], y: from[1] }, e)
	tool.move!({ x: to[0], y: to[1] }, e)
	tool.up!({ x: to[0], y: to[1] }, e)
	await new Promise((resolve) => setTimeout(resolve, 0))
}

const moved = (rect: UserRect, extra: Partial<PieceAnnotation> = {}): PieceAnnotation => ({ id: 'p1', type: 'piece', page: 1, map: 2, x: 0, y: 0, w: rect[2] - rect[0], h: rect[3] - rect[1], from: { page: 1, map: 2, rect }, paper: '#ffffff', ...extra })

describe('the tool', () => {
	test('a dragged rectangle is a part of the page, over its original, selected, and Select is the tool: it can be dragged at once', async () => {
		const { ctx, session, inserted } = viewWith()
		await drag(piecesExtension.hostTools!(ctx)[0], [72, 92], [300, 152])
		const from = { page: 1, map: 2, rect: [72, 640, 300, 700] }
		expect(inserted).toEqual([{ select: true, elements: [expect.objectContaining({ type: 'piece', x: 72, y: 92, w: 228, h: 60, from, paper: '#f4ecd8' })] }])
		expect(inserted[0].elements[0]).not.toHaveProperty('gaps')
		expect(session.activeTool).toBe('select')
	})

	test('on the second page, its place there; on a turned page, turned as the page is, and stored upright', async () => {
		const { ctx, inserted, slots } = viewWith()
		await drag(piecesExtension.hostTools!(ctx)[0], [72, 912], [300, 972])
		expect(inserted[0].elements[0]).toMatchObject({ y: 912, from: { page: 2, rect: [72, 632, 300, 692] } })

		const turned = viewWith({ rotate: 90 })
		await drag(piecesExtension.hostTools!(turned.ctx)[0], [100, 200], [300, 250])
		const [el] = turned.inserted[0].elements as PieceElement[]
		expect(el.angle).toBe(90)
		const [left, bottom, right, top] = el.from.rect
		const stored = elementToUser(el, turned.slots[0].page, turned.matrix) as unknown as PieceAnnotation
		expect(stored).toMatchObject({ x: left, y: bottom, w: right - left, h: top - bottom })
		expect(stored.angle ?? 0).toBe(0)
		expect(slots).toHaveLength(2)
	})

	test('over what another part took, it says so; that one’s copy counts, one whose original shows doesn’t', async () => {
		const over = viewWith({ annotations: [moved([72, 660, 200, 720])] })
		await drag(piecesExtension.hostTools!(over.ctx)[0], [72, 92], [300, 152])
		expect(over.inserted[0].elements[0]).toMatchObject({ gaps: [[72, 660, 200, 700]] })
		const shown = viewWith({ annotations: [moved([72, 660, 200, 720], { original: true })] })
		await drag(piecesExtension.hostTools!(shown.ctx)[0], [72, 92], [300, 152])
		expect(shown.inserted[0].elements[0]).not.toHaveProperty('gaps')
	})

	test('dragged on a part moved already, it takes hold of that one: the page under it isn’t what’s seen there', async () => {
		const { ctx, session, inserted } = viewWith({ annotations: [moved([72, 100, 372, 200], { x: 72, y: 600 })] })
		await drag(piecesExtension.hostTools!(ctx)[0], [100, 100], [300, 180])
		expect(inserted).toEqual([])
		expect(session).toMatchObject({ selected: ['p1'], activeTool: 'select' })
		// Reaching past it, the page beside it is taken as anywhere.
		await drag(piecesExtension.hostTools!(ctx)[0], [100, 100], [400, 180])
		expect(inserted).toHaveLength(1)
	})

	test('a click, or a sliver, takes nothing; a page whose paper can’t be read is moved on white, and it’s reported', async () => {
		const plain = viewWith()
		const [tool] = piecesExtension.hostTools!(plain.ctx)
		await drag(tool, [72, 92], [73, 93])
		await drag(tool, [72, 92], [300, 92.5])
		expect(plain.inserted).toEqual([])

		const reported = console.error
		const errors: unknown[] = []
		console.error = (...args: unknown[]) => errors.push(args[0])
		try {
			const unread = viewWith({ noPaper: true })
			await drag(piecesExtension.hostTools!(unread.ctx)[0], [72, 92], [300, 152])
			expect(unread.inserted[0].elements[0]).toMatchObject({ paper: '#ffffff' })
		} finally {
			console.error = reported
		}
		expect(errors).toEqual([expect.stringContaining('[Oxidian]')])
	})
})

describe('how a part lies on what’s under it', () => {
	const at = (x: number, y: number, paper = '#ffffff') => ({ id: 'p1', type: 'piece', x, y, w: 100, h: 50, from: { page: 1, map: 2, rect: [0, 0, 100, 50] }, paper }) as PieceElement

	test('on a page its paper lets the page through, on a dark one too; beside the pages, across an edge, or on coloured paper it’s whole', () => {
		const light = pdfPieces(viewWith().ctx)
		expect(light.blend(at(100, 100))).toBe('darken')
		// (A drag snapped to the page's edge, a hair over it, is on the page.)
		expect(light.blend(at(-0.4, 100))).toBe('darken')
		expect(light.blend(at(-50, 100))).toBe('normal')
		expect(light.blend(at(700, 100))).toBe('normal')
		expect(light.blend(at(100, 780))).toBe('normal')
		expect(light.blend(at(100, 100, '#1b4f8a'))).toBe('normal')
		expect(pdfPieces(viewWith({ pagesPaper: 'dark' }).ctx).blend(at(100, 100))).toBe('lighten')
	})
})

test('a press on the letters of a part not selected is the text layer’s; on a selected one, or a shape, the editor’s', () => {
	const shape = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10 } as DrawingElement
	const part = { ...moved([0, 0, 10, 10]) } as unknown as DrawingElement
	expect(withoutOpenPieces([shape, part], new Set())).toEqual([shape])
	expect(withoutOpenPieces([shape, part], new Set(['p1']))).toEqual([shape, part])
})
