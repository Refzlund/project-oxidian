import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import type { DrawingElement, PieceElement } from '../../drawings/model'
import { emptyCompanion } from '../core/companion'
import type { PieceAnnotation, PieceSource } from '../core/pieces'
import type { Annotation, Companion } from '../core/types'
import type { PieceBlend, PiecePixels, PixelStart } from '../render/piece-picture'
import { doc } from '../../../testing/obsidian-dom'
import type { PdfViewContext } from './extensions'
import type { OpenedPdf } from './opened-pdf.svelte'
import { followPieces, pdfPieces } from './pieces'
import { PieceView } from './piece-view'

/*
	A moved part in the editor (`PieceView`), its pages kept in step with the parts on them (`followPieces`), and whether
	originals show: wired to a stand-in for the open PDF that says what it was asked.

	→ GOTCHA: runes aren't compiled in a plain test (`watch.svelte.ts` reads `$effect` as a global), so `watch` gets a
	  stand-in whose effects run again when `flush` says something changed.
*/
const effects = new Set<() => void>()
const flush = () => effects.forEach((effect) => effect())
const rune = (fn: () => void) => {
	effects.add(fn)
	fn()
}
beforeAll(() => {
	const root = (fn: () => void) => {
		const before = new Set(effects)
		fn()
		const made = [...effects].filter((effect) => !before.has(effect))
		return () => made.forEach((effect) => effects.delete(effect))
	}
	Object.assign(globalThis, { $effect: Object.assign(rune, { root }) })
})
afterAll(() => {
	delete (globalThis as { $effect?: unknown }).$effect
})

const piece = (extra: Partial<PieceAnnotation> = {}): PieceAnnotation => ({ id: 'p1', type: 'piece', page: 1, map: 0, x: 100, y: 300, w: 200, h: 30, from: { page: 1, map: 0, rect: [100, 690, 300, 720] }, paper: '#ffffff', ...extra })
const cover = { id: 'c1', type: 'cover', page: 1, map: 0, rect: [100, 690, 150, 720], paper: '#ffffff' } as Annotation

/** A view of one page at (0, 0) in the world, whose layer notes what it's asked, and draws a part once `ready` says. */
function viewOf(annotations: Annotation[]) {
	let companion: Companion = { ...emptyCompanion(), annotations }
	const asked: string[] = []
	const given: PiecePixels[] = []
	let ready = Promise.resolve()
	const pdf = {
		arrangement: { slots: [{ page: { x: 0, y: 0, w: 612, h: 792 } }], matrices: [] },
		layer: {
			look: { filter: 'none', pictures: 'none' },
			piecePicture: async (source: PieceSource) => {
				asked.push(`picture of ${source.rect.join()} blank ${source.blanks.length}`)
				let cancelled = false
				return {
					draw: async (size: number, start: PixelStart) => {
						asked.push(`draw ${size}`)
						await ready
						if (cancelled) return null
						const canvas = doc.createElement('canvas')
						canvas.width = canvas.height = 10
						const pixels: PiecePixels = { canvas, pictures: null, scale: size, start }
						given.push(pixels)
						return pixels
					},
					cancel: () => {
						cancelled = true
						asked.push('cancelled')
					}
				}
			},
			marksOver: (page: number, el: HTMLElement) => {
				asked.push(`marks of ${page}`)
				el.createDiv({ cls: 'mark' })
				return () => asked.push('marks stopped')
			}
		},
		store: {
			get companion() {
				return companion
			}
		}
	}
	const ctx = { pdf, pagesPlaced: 0, session: { camera: { x: 0, y: 0, zoom: 1 } }, pageAt: () => ({ page: 1, point: { x: 0, y: 0 } }) }
	return {
		ctx: ctx as unknown as PdfViewContext,
		pdf: pdf as unknown as OpenedPdf,
		asked,
		given,
		/** What it's asked since the last time. */
		since: () => asked.splice(0),
		hold: () => {
			let go = () => {}
			ready = new Promise((resolve) => (go = resolve))
			return go
		},
		change(next: Annotation[]) {
			companion = { ...companion, annotations: next }
			flush()
		}
	}
}

/** What the divs a part is drawn in hold. */
const holders = () => ({ paper: doc.createElement('div'), over: doc.createElement('div') })
const element = (extra: Partial<PieceElement> = {}) => ({ id: 'p1', type: 'piece', x: 100, y: 462, w: 200, h: 30, from: piece().from, paper: '#ffffff', ...extra }) as PieceElement
const settle = () => Bun.sleep(0)

describe('a moved part in the editor', () => {
	test('is drawn at the size it’s shown at, and again only when that or what it shows changes', async () => {
		const view = viewOf([piece()])
		const at = holders()
		const shown = new PieceView(view.ctx, at, element(), () => 'darken')
		shown.update(element(), 2)
		await settle()
		expect(view.since()).toEqual(['picture of 100,690,300,720 blank 0', 'draw 2'])
		expect(at.paper.querySelectorAll('canvas')).toHaveLength(1)
		// Moved by whole pixels, or told the same again: nothing to draw.
		shown.update(element({ x: 150 }), 2)
		shown.update(element({ x: 150 }), 2)
		expect(view.since()).toEqual([])
		// Something else on the pages changed: nothing; something cleared in it: drawn afresh.
		view.change([piece(), { ...cover, rect: [0, 0, 10, 10] } as Annotation])
		expect(view.since()).toEqual([])
		view.change([piece(), cover])
		await settle()
		expect(view.since().sort()).toEqual(['cancelled', 'draw 2', 'picture of 100,690,300,720 blank 1'])
		expect(at.paper.querySelectorAll('canvas')).toHaveLength(1)
		shown.destroy()
	})

	test('gone while it’s being drawn, its pixels are given back, and nothing of it is left', async () => {
		const view = viewOf([piece()])
		const at = holders()
		const go = view.hold()
		const shown = new PieceView(view.ctx, at, element(), () => 'darken')
		shown.update(element(), 2)
		await settle()
		shown.destroy()
		await settle()
		go()
		await settle()
		expect(view.asked.at(-1)).toBe('cancelled')
		expect(view.given).toEqual([])
		expect([at.paper.childElementCount, at.over.childElementCount]).toEqual([0, 0])
	})

	test('hiding what’s under it, it shows its page’s marks itself, in their places however it’s turned; see-through, it doesn’t', () => {
		const view = viewOf([piece()])
		const at = holders()
		let blend: PieceBlend = 'normal'
		const shown = new PieceView(view.ctx, at, element({ angle: 90 }), () => blend)
		expect(view.since()).toContain('marks of 1')
		const page = () => at.paper.querySelector<HTMLElement>('.oxidian-pdf-piece-page')
		// The page's corner is 100 left of and 462 above the part's, which is turned about its own middle.
		expect(page()!.style.transform).toBe('translate(100px, 15px) rotate(-90deg) translate(-200px, -477px)')
		// As large as the page: a line under words is drawn in a picture that fills it.
		expect([page()!.style.width, page()!.style.height]).toEqual(['612px', '792px'])
		shown.fit(element({ x: 50, angle: 90 }))
		expect(page()!.style.transform).toContain('translate(-150px, -477px)')
		expect(view.since()).toEqual([])
		blend = 'darken'
		shown.fit(element())
		expect([page(), view.since()]).toEqual([null, ['marks stopped']])
		blend = 'normal'
		shown.fit(element())
		shown.destroy()
		expect(view.since()).toEqual(['marks of 1', 'marks stopped'])
	})

	test('drawn whole, light paper made white gets its colour back under it; other paper is in the drawing already', () => {
		const paperOf = (paper: string, blend: PieceBlend) => {
			const view = viewOf([piece({ paper })])
			const at = holders()
			const shown = new PieceView(view.ctx, at, element({ paper }), () => blend)
			const { backgroundColor } = at.paper.querySelector<HTMLElement>('.oxidian-pdf-piece-sheet')!.style
			shown.destroy()
			return backgroundColor
		}
		expect([paperOf('#f4ecd8', 'normal'), paperOf('#f4ecd8', 'darken'), paperOf('#1b4f8a', 'normal')]).toEqual(['#f4ecd8', '', ''])
	})

	test('one that can’t be drawn is outlined, and it’s reported', async () => {
		const view = viewOf([piece()])
		;(view.pdf.layer as unknown as { piecePicture: unknown }).piecePicture = async () => {
			throw new Error('No such page')
		}
		const errors = spyOn(console, 'error').mockImplementation(() => {})
		const at = holders()
		const shown = new PieceView(view.ctx, at, element(), () => 'darken')
		shown.update(element(), 2)
		await settle()
		expect(at.paper.classList.contains('is-failed')).toBe(true)
		expect(errors).toHaveBeenCalledTimes(1)
		errors.mockRestore()
		shown.destroy()
	})
})

test('the pages follow the parts shown on them, not those hidden, and hear whose text changed', () => {
	const view = viewOf([piece(), piece({ id: 'p2' }), cover])
	const set: string[][] = []
	;(view.pdf.layer as unknown as { setPieces: unknown }).setPieces = (pieces: PieceAnnotation[], annotations: Annotation[]) => {
		set.push([...pieces.map(({ id }) => id), `of ${annotations.length}`])
		return pieces.map(({ from }) => from.page)
	}
	const changed: number[] = []
	const stop = followPieces({ opened: () => view.pdf, hides: (a) => a.id === 'p2', textChanged: (opened, page) => (expect(opened).toBe(view.pdf), void changed.push(page)) })
	expect(set).toEqual([['p1', 'of 3']])
	view.change([cover])
	expect([set.at(-1), changed]).toEqual([['of 1'], [1]])
	stop()
	view.change([])
	expect(set).toHaveLength(2)
})

test('*Show the original too* is one choice for a part and its copies, as one edit; covered again, nothing is left of it', () => {
	const copy = piece({ id: 'p2', y: 100 })
	const other = piece({ id: 'p3', from: { page: 1, map: 0, rect: [0, 0, 50, 50] } })
	const view = viewOf([piece(), copy, other])
	const edited: [string[], DrawingElement | null][] = []
	Object.assign(view.ctx.session, { edit: (ids: string[], change: (el: DrawingElement) => DrawingElement | null) => edited.push([ids, change(element() as DrawingElement)]) })
	/** Opens the right-click menu on the first part, and clicks its item. */
	const click = () => {
		const item = { setTitle: () => item, setIcon: () => item, setChecked: (on: boolean) => ((checked = on), item), onClick: (run: () => void) => ((clicked = run), item) }
		let checked = false
		let clicked = () => {}
		pdfPieces(view.ctx).menu({ addItem: (make: (each: typeof item) => void) => make(item) } as never, [element() as DrawingElement])
		clicked()
		return checked
	}
	expect(click()).toBe(false)
	expect(edited).toEqual([[['p1', 'p2'], { ...element(), original: true } as unknown as DrawingElement]])
	view.change([piece({ original: true }), { ...copy, original: true } as Annotation, other])
	expect(click()).toBe(true)
	expect(edited[1]).toEqual([['p1', 'p2'], element() as unknown as DrawingElement])
})
