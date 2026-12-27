import { beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { History, type HostStep } from '../../drawings/edit'
import type { HostTool } from '../../drawings/session.svelte'
import { emptyCompanion } from '../core/companion'
import { displayMatrix } from '../core/coords'
import { drawnWith } from '../core/drawn-page-in-tests'
import { farthest } from '../core/drawn-page'
import { blanksIn, markedThroughPiece, outside, pieceMatrix, placedPieces, redactedInSource, type PieceAnnotation } from '../core/pieces'
import type { Annotation, Companion, CoverAnnotation, PageGeometry, RedactionAnnotation, UserRect } from '../core/types'
import { clearAreaExtension } from './clear-area'
import type { PdfViewContext } from './extensions'
import type { PagePointerHandler } from './page-pointer'
import { pageText, PageTexts } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
import { shownRuns } from '../render/piece-text'
import { redactExtension } from './redact'
import { selectionPart, type PdfTextSelection } from './text-selection'

/*
	*Clear area* and *Redact* as a view runs them: their tools dragged over a page of a fake view, the pop-up's
	*Redact* on a selection, and holding a cleared area.
*/

/** What the person was told. */
const notices: string[] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Notice: class {
		constructor(text: string) {
			notices.push(text)
		}
	}
}))
beforeEach(() => void notices.splice(0))

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/**
 * A view of one letter page at the world's origin, its companion note at `pageMap` 2, the editor at 100%, and
 * the settings' look for new redaction marks (black, unlabelled unless given).
 */
function viewWith(options: { measuring?: boolean; waiting?: boolean; paper?: string; redactColour?: string; redactLabel?: string; pieces?: PieceAnnotation[]; gaps?: UserRect[]; own?: TextItem[]; ink?: UserRect[] } = {}) {
	let companion: Companion = { ...emptyCompanion(), header: { ...emptyCompanion().header, pageMap: 2 }, annotations: [...(options.pieces ?? [])] }
	const sampled: { page: number; rect: UserRect }[] = []
	const revealed: (string | null)[] = []
	const handlers: PagePointerHandler[] = []
	const pdf = {
		measuring: options.measuring ?? false,
		arrangement: { slots: [{ page: { x: 0, y: 0, w: 612, h: 792 }, extent: { x: 0, y: 0, w: 612, h: 792 } }], matrices: [displayMatrix(letter)] },
		layer: {
			setMarquee() {},
			get pieces() {
				return placedPieces(companion.annotations)
			},
			// (Blank paper all over, unless it's said where parts moved from it left the only blank places.)
			ownShown: async (_page: number, rect: UserRect) => (options.gaps ? outside(rect, options.gaps) : []),
			drawnOn: async () => ({ letters: options.ink ?? [], plain: [] }),
			drawnAround: async (_page: number, [l, b, r, t]: UserRect, more: number) => drawnWith([l - more, b - more, r + more, t + more], options.ink ?? []),
			paperAround: async (page: number, rect: UserRect) => {
				sampled.push({ page, rect })
				return options.paper ?? '#f4ecd8'
			},
			revealCover: (id: string | null) => revealed.push(id)
		},
		// One run of 10 pt type at (100, 700), 6 pt a letter (as `text-selection.test.ts` lays runs out).
		texts: new PageTexts(1, async () => pageText({ items: [{ str: 'Jane Doe', dir: 'ltr', transform: [10, 0, 0, 10, 100, 700], width: 48, height: 10, fontName: 'f', hasEOL: false }], styles: {} }), async () => [[0, 6, 12, 18, 24, 30, 36, 42, 48]]),
		// (The page's own text: the parts of it moved in these tests lie where they show other words, or none.)
		source: { texts: () => new PageTexts(1, async () => pageText({ items: options.own ?? [], styles: {} })) },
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
	test('a dragged rectangle is marked for redaction (no words: the copy checks the area itself)', async () => {
		const { ctx, companion } = viewWith()
		const [tool] = redactExtension.hostTools!(ctx)
		drag(tool, [72, 92], [300, 152])
		await settle()
		expect(companion().annotations as RedactionAnnotation[]).toEqual([{ id: expect.any(String), type: 'redaction', page: 1, map: 2, rects: [[72, 640, 300, 700]], color: '#000000' }])
	})

	test('new marks, dragged or from the pop-up, get the box colour and label of the settings', async () => {
		const { ctx, companion } = viewWith({ redactColour: '#b22222', redactLabel: 'Private' })
		drag(redactExtension.hostTools!(ctx)[0], [72, 92], [300, 152])
		await settle()
		const selection: PdfTextSelection = { text: 'Jane', parts: [{ page: 1, quads: [[100, 700, 200, 710]], cover: [{ page: 1, rects: [[100, 697, 200, 712]], text: 'Jane' }], quote: { exact: 'Jane', prefix: '', suffix: '' } }] }
		void redactExtension.selectionItems![0].run(selection, ctx)
		expect(companion().annotations).toMatchObject([
			{ type: 'redaction', color: '#b22222', label: 'Private' },
			{ type: 'redaction', text: 'Jane', color: '#b22222', label: 'Private' }
		])
	})

	test('the pop-up’s Redact marks the selected text with its words, on each page; offered only over placed lines', () => {
		const { ctx, companion } = viewWith()
		const [item] = redactExtension.selectionItems!
		const selection: PdfTextSelection = { text: 'Account 1234', parts: [{ page: 1, quads: [[100, 700, 200, 710]], cover: [{ page: 1, rects: [[100, 697, 200, 712]], text: 'Account 1234' }], quote: { exact: 'Account 1234', prefix: '', suffix: '' } }] }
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

	test('a note waiting for its PDF takes no mark', async () => {
		const { ctx, companion } = viewWith({ waiting: true })
		drag(redactExtension.hostTools!(ctx)[0], [72, 92], [300, 152])
		await settle()
		expect(companion().annotations).toEqual([])
	})
})

/*
	A part of a page moved elsewhere shows words that are somewhere else in the PDF: what's marked or cleared on it is
	marked or cleared there, so it follows the part, and outlives it.
*/
describe('over a part of a page moved elsewhere', () => {
	/** 200 × 30 points of page 1, moved down to y 300. */
	const from: UserRect = [100, 690, 300, 720]
	const part = (extra: Partial<PieceAnnotation> = {}): PieceAnnotation => ({ id: 'p1', type: 'piece', page: 1, map: 2, x: 100, y: 300, w: 200, h: 30, from: { page: 1, map: 2, rect: from }, paper: '#ffffff', ...extra })
	const marks = (annotations: readonly Annotation[]) => annotations.filter((a) => a.type === 'redaction') as RedactionAnnotation[]
	/** Drags a tool from one place on page 1 to another, both in its user space. */
	const over = async (view: ReturnType<typeof viewWith>, tool: HostTool, [left, bottom, right, top]: UserRect) => {
		drag(tool, [left, 792 - top], [right, 792 - bottom])
		await settle()
		return view.companion().annotations
	}
	const redact = (view: ReturnType<typeof viewWith>) => redactExtension.hostTools!(view.ctx)[0]

	test('an area marked on it is marked where the PDF has it, and shows on it wherever it’s moved next', async () => {
		const view = viewWith({ pieces: [part()] })
		const made = marks(await over(view, redact(view), [120, 305, 200, 325]))
		expect(made.map(({ page, rects }) => ({ page, rects }))).toEqual([{ page: 1, rects: [[120, 695, 200, 715]] }])
		// Moved on, turned and half the size: still marked, over the same words.
		const next = part({ x: 400, y: 100, w: 100, h: 15, angle: 90 })
		expect(redactedInSource(next, view.companion().annotations).map(({ rect }) => rect)).toEqual([[120, 695, 200, 715]])
		// Nothing is left on the empty paper it was marked on.
		expect(markedThroughPiece(part(), view.companion().annotations)).toEqual([])
	})

	test('something of the page’s own under it, or beside it in the area, is marked on the page too, in one step', async () => {
		const printed = viewWith({ pieces: [part()], gaps: [] })
		expect(marks(await over(printed, redact(printed), [120, 305, 200, 325])).map(({ rects }) => rects[0])).toEqual([
			[120, 305, 200, 325],
			[120, 695, 200, 715]
		])
		const wide = viewWith({ pieces: [part()], gaps: [] })
		const made = marks(await over(wide, redact(wide), [280, 305, 340, 325]))
		expect(made.map(({ rects }) => rects[0])).toEqual([
			[280, 305, 340, 325],
			[280, 695, 300, 715]
		])
		expect(new Set(made.map(({ id }) => id)).size).toBe(2)
		wide.history.undo('ink')
		expect(marks(wide.companion().annotations)).toEqual([])
		// (Reaching out over empty paper, there's nothing to mark there.)
		const past = viewWith({ pieces: [part()] })
		expect(marks(await over(past, redact(past), [280, 305, 340, 325])).map(({ rects }) => rects[0])).toEqual([[280, 695, 300, 715]])
	})

	test('in the gap another part left, and past it: marked and cleared on the page is only what’s outside the gap', async () => {
		const gap: UserRect = [90, 303, 310, 328]
		for (const [extension, type] of [[redactExtension, 'redaction'], [clearAreaExtension, 'cover']] as const) {
			const view = viewWith({ pieces: [part()], gaps: [gap] })
			const made = (await over(view, extension.hostTools!(view.ctx)[0], [120, 300, 200, 326])).filter((a) => a.type === type) as (CoverAnnotation | RedactionAnnotation)[]
			expect(made.map((each) => (each.type === 'cover' ? each.rect : each.rects[0]))).toEqual([
				[120, 300, 200, 303],
				[120, 690, 200, 716]
			])
			expect(new Set(made.map(({ id }) => id)).size).toBe(2)
		}
	})

	test('past both sides of the gap: what’s marked on the page is one mark, the larger side of it first', async () => {
		const view = viewWith({ pieces: [part()], gaps: [[90, 303, 310, 328]] })
		const made = marks(await over(view, redact(view), [120, 296, 200, 340]))
		expect(made.map(({ rects }) => rects)).toEqual([
			[
				[120, 328, 200, 340],
				[120, 296, 200, 303]
			],
			[[120, 690, 200, 720]]
		])
	})

	test('one reaching past its page’s edge: what’s over the edge is marked too, also by a drag beginning beside the page', async () => {
		// (100 points of it are past the page's right edge, at 612.)
		const hanging = part({ x: 512 })
		for (const area of [[560, 305, 700, 325], [640, 305, 700, 325]] as UserRect[]) {
			const view = viewWith({ pieces: [hanging] })
			const made = marks(await over(view, redact(view), area))
			expect(made.at(-1)!.rects).toEqual([[area[0] - 412, 695, 288, 715]])
		}
	})

	test('a page whose drawing can’t be read counts as having something under it', async () => {
		const view = viewWith({ pieces: [part()] })
		view.ctx.pdf!.layer.ownShown = async () => {
			throw new Error('The page can’t be drawn')
		}
		const errors = spyOn(console, 'error').mockImplementation(() => {})
		expect(marks(await over(view, redact(view), [120, 305, 200, 325]))).toHaveLength(2)
		expect(errors).toHaveBeenCalledTimes(1)
		errors.mockRestore()
	})

	test('letters the part was cut through are marked whole where they are: their tops could be read beside the mark', async () => {
		const line: TextItem = { str: 'Account 1234', dir: 'ltr', transform: [10, 0, 0, 10, 100, 714.5], width: 72, height: 10, fontName: 'f', hasEOL: false }
		const view = viewWith({ pieces: [part()], own: [line] })
		// (6 points a letter: "1234" from 148 to 172; the part ends at 720, 5.5 above the line.)
		const [mark] = marks(await over(view, redact(view), [146, 305, 180, 330]))
		expect(mark.rects).toEqual([
			[146, 695, 180, 720],
			[148, 712, 172, 724.5]
		])
		// (3 points of them, the part being over their middle: it has a good part of their ink.)
		const high = viewWith({ pieces: [part()], own: [{ ...line, transform: [10, 0, 0, 10, 100, 717] }] })
		expect(marks(await over(high, redact(high), [146, 305, 180, 330]))[0].rects[1]).toEqual([148, 714.5, 172, 727])
		// Words whole in the part add nothing.
		const whole = viewWith({ pieces: [part()], own: [{ ...line, transform: [10, 0, 0, 10, 100, 700] }] })
		expect(marks(await over(whole, redact(whole), [146, 305, 180, 325]))[0].rects).toHaveLength(1)
	})

	test('letters that aren’t text (a scan’s) and that the part was cut through are marked up to where they end', async () => {
		// (Strokes from 700 up to 724, in a part that ends at 720; another line above them.)
		const strokes = [150, 158, 166].map((x): UserRect => [x, 700, x + 5, 724])
		const view = viewWith({ pieces: [part()], ink: [...strokes, [140, 727, 190, 735]] })
		const [mark] = marks(await over(view, redact(view), [146, 305, 180, 330]))
		expect(mark.rects[0]).toEqual([146, 695, 180, 720])
		const [left, bottom, right, top] = mark.rects[1]
		expect([left <= 150, bottom <= 720, right >= 171, top >= 724, top < 727]).toEqual([true, true, true, true, true])
		expect(mark.rects).toHaveLength(2)
		expect(notices).toEqual([expect.stringContaining('Look at page 1')])
		// Whole in the part, they add nothing.
		const whole = viewWith({ pieces: [part()], ink: strokes.map(([l, b, r]): UserRect => [l, b, r, 712]) })
		expect(marks(await over(whole, redact(whole), [146, 305, 180, 330]))[0].rects).toHaveLength(1)
		expect(notices.splice(1)).toEqual([expect.stringContaining('check that none of what you marked can still be read there')])
	})

	test('figures drawn over typed underscores that the part was cut through are marked too, though the PDF has a text there', async () => {
		const typed: TextItem = { str: '____________', dir: 'ltr', transform: [10, 0, 0, 10, 100, 718], width: 72, height: 10, fontName: 'f', hasEOL: false }
		// (All within the height of the type, whose middle is past the part, which ends at 720.)
		const figures = [150, 158, 166].map((x): UserRect => [x, 716, x + 2, 727])
		const view = viewWith({ pieces: [part()], own: [typed], ink: figures })
		const [mark] = marks(await over(view, redact(view), [146, 305, 180, 330]))
		expect(mark.rects.slice(1).some(([left, bottom, right, top]) => left <= 150 && bottom <= 720 && right >= 168 && top >= 727)).toBe(true)
		expect(notices).toEqual([expect.stringContaining('cut through')])
	})

	test('something that goes on far past the part, or a page that can’t be drawn: only the area is marked, and the page to look at is named', async () => {
		// (Checked, 3 points a square, as a photo is: no row or column of it is blank, or a line.)
		const checked = Array.from({ length: 400 }, (_, i): UserRect => [130 + (i % 20) * 6 + (Math.floor(i / 20) % 2) * 3, 690 + Math.floor(i / 20) * 3, 133 + (i % 20) * 6 + (Math.floor(i / 20) % 2) * 3, 693 + Math.floor(i / 20) * 3])
		const photo = viewWith({ pieces: [part()], ink: checked })
		expect(marks(await over(photo, redact(photo), [146, 305, 180, 330]))[0].rects).toEqual([[146, 695, 180, 720]])
		expect(notices).toEqual([expect.stringContaining('Look at page 1')])
		// (Straight lines right past it are no letters.)
		const ruled = viewWith({ pieces: [part()], ink: [150, 170].map((x): UserRect => [x, 660, x + 1, 720 + farthest + 20]) })
		expect(marks(await over(ruled, redact(ruled), [146, 305, 180, 330]))[0].rects).toHaveLength(1)
		expect(notices.splice(1)).toEqual([expect.stringContaining('check that none of what you marked can still be read there')])

		const broken = viewWith({ pieces: [part()] })
		broken.ctx.pdf!.layer.drawnAround = async () => {
			throw new Error('The page can’t be drawn')
		}
		const errors = spyOn(console, 'error').mockImplementation(() => {})
		expect(marks(await over(broken, redact(broken), [146, 305, 180, 330]))).toHaveLength(1)
		expect(errors).toHaveBeenCalledTimes(1)
		errors.mockRestore()
		expect(notices).toHaveLength(2)
		expect(notices[1]).toContain('Look at page 1')
		expect(notices[1]).toContain('couldn’t be drawn')
		expect(notices[1]).not.toContain('it was cut through something')
	})

	test('the PDF closed while its page is still read: the mark can’t be made any more, which is said', async () => {
		const view = viewWith({ pieces: [part()] })
		const { pdf } = view.ctx
		drag(redact(view), [120, 792 - 325], [200, 792 - 305])
		;(view.ctx as { pdf: unknown }).pdf = null
		await settle()
		expect(view.companion().annotations.filter((a) => a.type === 'redaction')).toEqual([])
		expect(notices).toEqual([expect.stringContaining('mark it again')])
		;(view.ctx as { pdf: unknown }).pdf = pdf
	})

	test('closed while an area is being cleared, that’s said as well', async () => {
		const view = viewWith({ pieces: [part()] })
		drag(clearAreaExtension.hostTools!(view.ctx)[0], [120, 792 - 325], [200, 792 - 305])
		;(view.ctx as { pdf: unknown }).pdf = null
		await settle()
		expect(notices).toEqual([expect.stringContaining('clear it again')])
	})

	test('cleared on it, the page it’s from is cleared, in the paper there', async () => {
		const view = viewWith({ pieces: [part()], paper: '#eeeeee' })
		const made = (await over(view, clearAreaExtension.hostTools!(view.ctx)[0], [120, 305, 200, 325])).filter((a) => a.type === 'cover') as CoverAnnotation[]
		expect(made).toMatchObject([{ page: 1, rect: [120, 695, 200, 715], paper: '#eeeeee' }])
		expect(view.sampled).toEqual([{ page: 1, rect: [120, 695, 200, 715] }])
		expect(blanksIn(part({ x: 0, y: 0 }), view.companion().annotations)).toEqual([{ rect: [120, 695, 200, 715], color: '#eeeeee' }])
	})

	test('words selected on it are marked where the PDF has them, their letters whole however it was cut', () => {
		const view = viewWith({ pieces: [part()] })
		// The part was cut through the letters: only the lower half of the line is in it.
		const line: TextItem = { str: 'Account 1234', dir: 'ltr', transform: [10, 0, 0, 10, 100, 700], width: 72, height: 10, fontName: 'f', hasEOL: false }
		const own = { run: line, edges: Array.from({ length: 13 }, (_, i) => i * 6) }
		const matrix = pieceMatrix(part())
		const shown = shownRuns([own], [[100, 690, 300, 704]], [{ matrix, source: { page: 1, rect: [100, 690, 300, 704], blanks: [] }, runs: [own] }])
		const text = pageText({ items: shown.map(({ run }) => run), styles: {} })
		const selected = selectionPart(1, text, { run: 1, offset: 8 }, { run: 1, offset: 12 })!
		expect(selected.quads[0][1]).toBeLessThan(330)
		// (Its number in the text layer means nothing to another reader: the link to it says where it is.)
		expect(selected.selection).toBeUndefined()
		void redactExtension.selectionItems![0].run({ text: '1234', parts: [selected] }, view.ctx)
		// 10 pt type on the line at 700: from 2.5 below it to 10 above, padded.
		expect(marks(view.companion().annotations)).toMatchObject([{ page: 1, text: '1234', rects: [[145.5, 697.25, 174.5, 710.25]] }])
	})
})

describe('Ctrl+Z after Clear area and Redact', () => {
	test('a cleared area, a redaction dragged and one from the pop-up are each one step, taken back last first', async () => {
		const { ctx, history, companion } = viewWith()
		drag(clearAreaExtension.hostTools!(ctx)[0], [72, 92], [300, 152])
		await settle()
		drag(redactExtension.hostTools!(ctx)[0], [72, 200], [300, 260])
		await settle()
		const selection: PdfTextSelection = { text: 'Jane', parts: [{ page: 1, quads: [[100, 700, 200, 710]], cover: [{ page: 1, rects: [[100, 697, 200, 712]], text: 'Jane' }], quote: { exact: 'Jane', prefix: '', suffix: '' } }] }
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
