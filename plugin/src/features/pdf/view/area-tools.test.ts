import { describe, expect, test } from 'bun:test'
import { History, type HostStep } from '../../drawings/edit'
import type { HostTool } from '../../drawings/session.svelte'
import { emptyCompanion } from '../core/companion'
import { displayMatrix } from '../core/coords'
import type { Companion, CoverAnnotation, PageGeometry, RedactionAnnotation, UserRect } from '../core/types'
import { clearAreaExtension } from './clear-area'
import type { PdfViewContext } from './extensions'
import type { PagePointerHandler } from './page-pointer'
import { pageText, PageTexts } from '../render/page-text'
import { redactExtension } from './redact'
import type { PdfTextSelection } from './text-selection'

/*
	*Clear area* and *Redact* as a view runs them: their tools dragged over a page of a fake view, the pop-up's
	*Redact* on a selection, and holding a cleared area.
*/

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/**
 * A view of one letter page at the world's origin, its companion note at `pageMap` 2, the editor at 100%, and
 * the settings' look for new redaction marks (black, unlabelled unless given).
 */
function viewWith(options: { measuring?: boolean; waiting?: boolean; paper?: string; redactColour?: string; redactLabel?: string } = {}) {
	let companion: Companion = { ...emptyCompanion(), header: { ...emptyCompanion().header, pageMap: 2 } }
	const sampled: { page: number; rect: UserRect }[] = []
	const revealed: (string | null)[] = []
	const handlers: PagePointerHandler[] = []
	const pdf = {
		measuring: options.measuring ?? false,
		arrangement: { slots: [{ page: { x: 0, y: 0, w: 612, h: 792 }, extent: { x: 0, y: 0, w: 612, h: 792 } }], matrices: [displayMatrix(letter)] },
		layer: {
			setMarquee() {},
			paperAround: async (page: number, rect: UserRect) => {
				sampled.push({ page, rect })
				return options.paper ?? '#f4ecd8'
			},
			revealCover: (id: string | null) => revealed.push(id)
		},
		// One run of 10 pt type at (100, 700), 6 pt a letter (as `text-selection.test.ts` lays runs out).
		texts: new PageTexts(1, async () => pageText({ items: [{ str: 'Jane Doe', dir: 'ltr', transform: [10, 0, 0, 10, 100, 700], width: 48, height: 10, fontName: 'f', hasEOL: false }], styles: {} })),
		store: {
			get companion() {
				return companion
			},
			change(edit: (c: Companion) => Companion) {
				if (options.waiting) return false
				companion = edit(companion)
				return true
			}
		}
	}
	// (The editor's undo history, fed as `Drawing.svelte` feeds it.)
	const history = new History<string>()
	const session = { activeTool: 'select', camera: { x: 0, y: 0, zoom: 1 }, recordStep: (step: HostStep) => history.pushStep(step) }
	const plugin = { settings: { data: { pdf: { redactColour: options.redactColour ?? '#000000', redactLabel: options.redactLabel ?? '' } } } }
	const ctx = {
		plugin,
		pdf,
		session,
		pageAt: (world: { x: number; y: number }) => (world.x >= 0 && world.x <= 612 && world.y >= 0 && world.y <= 792 ? { page: 1, point: { x: world.x, y: 792 - world.y } } : null),
		onPagePointer: (handler: PagePointerHandler) => {
			handlers.push(handler)
			return () => handlers.splice(handlers.indexOf(handler), 1)
		}
	} as unknown as PdfViewContext
	return { ctx, session, sampled, revealed, handlers, history, companion: () => companion }
}

/** Drags a tool from one world point to another. */
function drag(tool: HostTool, from: [number, number], to: [number, number]) {
	const e = {} as PointerEvent
	tool.down!({ x: from[0], y: from[1] }, e)
	tool.move!({ x: to[0], y: to[1] }, e)
	tool.up!({ x: to[0], y: to[1] }, e)
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('Clear area', () => {
	test('a dragged rectangle becomes a cover in the paper colour sampled around it', async () => {
		const { ctx, sampled, companion } = viewWith()
		const [tool] = clearAreaExtension.hostTools!(ctx)
		drag(tool, [72, 92], [300, 152])
		await settle()
		expect(sampled).toEqual([{ page: 1, rect: [72, 640, 300, 700] }])
		const [cover] = companion().annotations as CoverAnnotation[]
		expect(cover).toMatchObject({ type: 'cover', page: 1, map: 2, rect: [72, 640, 300, 700], paper: '#f4ecd8' })
	})

	test('a click, a drag beside the pages, or pages still being measured make nothing', async () => {
		const plain = viewWith()
		const [tool] = clearAreaExtension.hostTools!(plain.ctx)
		drag(tool, [72, 92], [75, 95])
		drag(tool, [700, 10], [800, 90])
		const measuring = viewWith({ measuring: true })
		drag(clearAreaExtension.hostTools!(measuring.ctx)[0], [72, 92], [300, 152])
		await settle()
		expect(plain.companion().annotations).toEqual([])
		expect(measuring.companion().annotations).toEqual([])
		expect(measuring.sampled).toEqual([])
	})

	test('holding a cleared area shows its original until let go; not off it, nor with a drawing tool', () => {
		const { ctx, session, revealed, handlers } = viewWith()
		const off = clearAreaExtension.mount!(ctx) as () => void
		const [cover] = [{ id: 'c1', type: 'cover', page: 1, map: 2, rect: [72, 640, 300, 700], paper: '#fff' } as CoverAnnotation]
		ctx.pdf!.store.change((c) => ({ ...c, annotations: [cover] }))
		const hold = (x: number, y: number) => handlers[0].hold!({} as PointerEvent, { x, y })
		const release = hold(100, 120)
		expect(revealed).toEqual(['c1'])
		release!()
		expect(revealed).toEqual(['c1', null])
		expect(hold(400, 400)).toBeNull()
		session.activeTool = 'pen'
		expect(hold(100, 120)).toBeNull()
		off()
		expect(handlers).toEqual([])
	})
})

describe('Redact', () => {
	test('a dragged rectangle is marked for redaction (no words: the copy checks the area itself)', () => {
		const { ctx, companion } = viewWith()
		const [tool] = redactExtension.hostTools!(ctx)
		drag(tool, [72, 92], [300, 152])
		expect(companion().annotations as RedactionAnnotation[]).toEqual([{ id: expect.any(String), type: 'redaction', page: 1, map: 2, rects: [[72, 640, 300, 700]], color: '#000000' }])
	})

	test('new marks, dragged or from the pop-up, get the box colour and label of the settings', () => {
		const { ctx, companion } = viewWith({ redactColour: '#b22222', redactLabel: 'Private' })
		drag(redactExtension.hostTools!(ctx)[0], [72, 92], [300, 152])
		const selection: PdfTextSelection = { text: 'Jane', parts: [{ page: 1, quads: [[100, 700, 200, 710]], cover: [[100, 697, 200, 712]], quote: { exact: 'Jane', prefix: '', suffix: '' } }] }
		void redactExtension.selectionItems![0].run(selection, ctx)
		expect(companion().annotations).toMatchObject([
			{ type: 'redaction', color: '#b22222', label: 'Private' },
			{ type: 'redaction', text: 'Jane', color: '#b22222', label: 'Private' }
		])
	})

	test('the pop-up’s Redact marks the selected text with its words, on each page; offered only over placed lines', () => {
		const { ctx, companion } = viewWith()
		const [item] = redactExtension.selectionItems!
		const selection: PdfTextSelection = { text: 'Account 1234', parts: [{ page: 1, quads: [[100, 700, 200, 710]], cover: [[100, 697, 200, 712]], quote: { exact: 'Account 1234', prefix: '', suffix: '' } }] }
		expect(item.when!(selection, ctx)).toBe(true)
		void item.run(selection, ctx)
		expect(companion().annotations).toMatchObject([{ type: 'redaction', page: 1, map: 2, text: 'Account 1234' }])
		expect(item.when!({ text: 'x', parts: [{ ...selection.parts[0], quads: [] }] }, ctx)).toBe(false)
	})

	test("a highlight clicked is redacted over its whole type, read again from its page (its marks' lines leave accents out)", async () => {
		const { ctx, companion } = viewWith()
		const selection: PdfTextSelection = { text: 'Jane', parts: [{ page: 1, selection: [0, 0, 0, 4], quads: [[100, 698, 124, 708]], quote: { exact: 'Jane', prefix: '', suffix: '' } }] }
		await redactExtension.selectionItems![0].run(selection, ctx)
		// A quarter of 10 pt below the baseline to its full height, padded: 12.5 pt tall, 2.5 to the sides.
		expect((companion().annotations[0] as RedactionAnnotation).rects).toEqual([[97.5, 697.25, 126.5, 710.25]])
	})

	test('a highlight clicked that has no selection= numbers is found on its page by its quote, and redacted over its whole type', async () => {
		const { ctx, companion } = viewWith()
		const selection: PdfTextSelection = { text: 'Jane', parts: [{ page: 1, quads: [[100, 698, 124, 708]], quote: { exact: 'Jane', prefix: '', suffix: '' } }] }
		await redactExtension.selectionItems![0].run(selection, ctx)
		expect((companion().annotations[0] as RedactionAnnotation).rects).toEqual([[97.5, 697.25, 126.5, 710.25]])
	})

	test('a note waiting for its PDF takes no mark', () => {
		const { ctx, companion } = viewWith({ waiting: true })
		drag(redactExtension.hostTools!(ctx)[0], [72, 92], [300, 152])
		expect(companion().annotations).toEqual([])
	})
})

describe('Ctrl+Z after Clear area and Redact', () => {
	test('a cleared area, a redaction dragged and one from the pop-up are each one step, taken back last first', async () => {
		const { ctx, history, companion } = viewWith()
		drag(clearAreaExtension.hostTools!(ctx)[0], [72, 92], [300, 152])
		await settle()
		drag(redactExtension.hostTools!(ctx)[0], [72, 200], [300, 260])
		const selection: PdfTextSelection = { text: 'Jane', parts: [{ page: 1, quads: [[100, 700, 200, 710]], cover: [[100, 697, 200, 712]], quote: { exact: 'Jane', prefix: '', suffix: '' } }] }
		void redactExtension.selectionItems![0].run(selection, ctx)
		const types = () => companion().annotations.map((a) => ('text' in a ? `${a.type} ${a.text}` : a.type))
		expect(types()).toEqual(['cover', 'redaction', 'redaction Jane'])
		history.undo('ink')
		expect(types()).toEqual(['cover', 'redaction'])
		history.undo('ink')
		expect(types()).toEqual(['cover'])
		history.undo('ink')
		expect(types()).toEqual([])
		expect(history.canUndo).toBe(false)
	})
})
