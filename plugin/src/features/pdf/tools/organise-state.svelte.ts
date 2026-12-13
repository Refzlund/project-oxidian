/*
	──────────────────────────────
	  The organise grid's state
	──────────────────────────────
	What the person did in *Organise pages*, kept as the writer's steps (`organise-plan.ts`), the pages
	those steps make, the selection, and the documents thumbnails of inserted pages are drawn from. The
	sidebar's Pages grid can drive the same state, so organising works the same in both places.

	→ KEY: every action reads positions off the grid as it stands and appends ONE step; *Undo* drops the
	  last. Nothing touches the file until *Apply* or *Save as new PDF* hands the steps to the writer.
	→ GOTCHA: this module reaches `write/pages.ts` (through `organise-plan.ts`), so it is loaded only by
	  the organise dialog's `import()`.
*/

import type { PageNumber } from '../core/types'
import type { PdfDocument } from '../render/pdfjs-types'
import { dropTarget, moveIsNoOp, organised, type OrganiseStep } from './organise-plan'

/** Where an inserted page's thumbnail comes from. */
export interface InsertedSource {
	doc: PdfDocument
	name: string
}

export class OrganiseState {
	/** Raw: insert steps carry the inserted PDF's bytes, which needn't be watched. */
	steps = $state.raw<OrganiseStep[]>([])
	/** For each `insertFrom` step (by index), how many pages its PDF has. */
	insertedCounts = $state.raw<Record<number, number>>({})
	/** Positions picked (1-based), in the grid as it stands. */
	selected = $state<number[]>([])
	/** Inserted PDFs' preview documents, by step index. */
	readonly sources = new Map<number, InsertedSource>()

	constructor(private readonly pageCount: () => number) {}

	/** The pages the steps make, and each original page's new number. */
	view = $derived.by(() => organised(this.pageCount(), this.steps, this.insertedCounts))

	/** Pages in the grid now. */
	get count(): number {
		return this.view.slots.length
	}

	/**
	 * Picks a page: alone, added to the selection (Ctrl/Cmd), or as a run from the last pick (Shift).
	 *
	 * @param position - 1-based
	 */
	pick(position: number, mode: 'only' | 'toggle' | 'range' = 'only'): void {
		if (mode === 'toggle') this.selected = this.selected.includes(position) ? this.selected.filter((p) => p !== position) : [...this.selected, position]
		else if (mode === 'range' && this.selected.length) {
			const from = this.selected[this.selected.length - 1]
			const [a, b] = from < position ? [from, position] : [position, from]
			this.selected = [...new Set([...this.selected, ...Array.from({ length: b - a + 1 }, (_, i) => a + i)])]
		} else this.selected = [position]
	}

	/** The positions an action applies to: the selection, in order. */
	get chosen(): PageNumber[] {
		return [...this.selected].sort((a, b) => a - b)
	}

	#push(step: OrganiseStep): void {
		this.steps = [...this.steps, step]
	}

	/**
	 * Moves pages to before a place in the grid (a drop).
	 *
	 * @param moving - positions dragged (the selection, or the one page under the pointer)
	 * @param dropAt - 1-based position they're dropped before; `count + 1` for the end
	 */
	move(moving: PageNumber[], dropAt: number): void {
		const sorted = [...moving].sort((a, b) => a - b)
		const before = dropTarget(this.count, sorted, dropAt)
		if (!sorted.length || moveIsNoOp(this.count, sorted, before)) return
		this.#push({ kind: 'move', pages: sorted, before })
		this.selected = []
	}

	/** Moves the selection one place earlier (-1) or later (+1): the keyboard's way to move. */
	nudge(by: -1 | 1): void {
		const pages = this.chosen
		if (!pages.length) return
		const target = by < 0 ? pages[0] - 1 : pages[pages.length - 1] + 2
		if (target < 1 || target > this.count + 1) return
		this.move(pages, target)
	}

	/** Deletes the selection. */
	remove(): void {
		if (!this.selected.length || this.selected.length >= this.count) return
		this.#push({ kind: 'delete', pages: this.chosen })
		this.selected = []
	}

	/** Puts a copy right after each selected page. */
	duplicate(): void {
		if (!this.selected.length) return
		this.#push({ kind: 'duplicate', pages: this.chosen })
		this.selected = []
	}

	/** Turns the selection clockwise. */
	rotate(by: 90 | 180 | 270): void {
		if (!this.selected.length) return
		this.#push({ kind: 'rotate', pages: this.chosen, by })
	}

	/**
	 * Inserts a blank page.
	 *
	 * @param before - 1-based position, or null for the end
	 */
	insertBlank(before: PageNumber | null): void {
		this.#push({ kind: 'insertBlank', before })
		this.selected = []
	}

	/**
	 * Inserts every page of another PDF.
	 *
	 * @param source - its bytes, preview document, name and page count
	 * @param password - its password, when it has one
	 * @param dropPassword - its password is dropped in the result (the result isn't protected)
	 */
	insertFrom(before: PageNumber | null, source: { bytes: Uint8Array; doc: PdfDocument; name: string; pages: number }, password?: string, dropPassword?: boolean): void {
		const index = this.steps.length
		this.sources.set(index, { doc: source.doc, name: source.name })
		this.insertedCounts = { ...this.insertedCounts, [index]: source.pages }
		// `dropPassword` arrives with the write layer's fail-closed change; until then it is ignored.
		const step = { kind: 'insertFrom', before, source: source.bytes, ...(password !== undefined ? { password } : {}), ...(dropPassword ? { dropPassword } : {}) } as OrganiseStep
		this.#push(step)
		this.selected = []
	}

	/** Takes back the last action. */
	undo(): void {
		const last = this.steps.length - 1
		if (last < 0) return
		this.sources.get(last)?.doc.destroy().catch((error: unknown) => console.error('[Oxidian] PDF tools: closing an inserted PDF failed', error))
		this.sources.delete(last)
		const { [last]: _, ...rest } = this.insertedCounts
		this.insertedCounts = rest
		this.steps = this.steps.slice(0, last)
		this.selected = []
	}

	/** Closes the inserted PDFs' preview documents (the dialog closed). */
	close(): void {
		for (const { doc } of this.sources.values()) doc.destroy().catch((error: unknown) => console.error('[Oxidian] PDF tools: closing an inserted PDF failed', error))
		this.sources.clear()
	}
}
