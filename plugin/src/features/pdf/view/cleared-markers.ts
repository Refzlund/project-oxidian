import { stackCards } from '@oxidian/comments/stack'
import { setIcon, type Component } from 'obsidian'
import { gutterColumn } from '../../comments/hosts/pdf-pins'
import type { DrawingCamera } from '../../drawings/session.svelte'
import type { DisplayBox } from '../core/coords'
import type { PageSlot } from '../core/layout'
import type { Annotation, CoverAnnotation, UserRect } from '../core/types'
import type { AreaSelection } from './area-selection.svelte'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Cleared areas in the gutter
	──────────────────────────────
	Design → Clear an area: each cleared area shown gets a small marker beside the pages, on the comments'
	side and level with the area, so nobody forgets that the page has content under it. Hovering one outlines
	its area; clicking one selects the area as a click on it does (its pop-up deletes it), moving the view to
	it first when it is off screen. Hidden cleared areas (the display menu's *Show cleared areas* off) have none.

	→ KEY: the markers keep to a lane of their own, between the pages and the comments' column
	  (`gutterColumn`, the gap the comments leave beside the pages), so they never cover a comment's card or
	  pin; among themselves they stack as the comments' cards do (`stackCards`).
	→ NOTE: only in the PDF view: an embed has no gutter (its comments are pins on their spots).
*/

/** A marker's side, in CSS pixels (a comment pin's is 24: `comments/layout.ts`). */
export const markerSize = 18
/** Space between two stacked markers. */
const markerGap = 4
/** Space between a marker and the comments' column: they leave 24 px beside the pages, the marker sits in its middle. */
const laneGap = 3
/** How far inside the editor's edges an area clicked from its marker is brought, when it was outside them. */
const showMargin = 48

/** A cleared area to mark: its id, and its top and bottom on screen (the editor's pixels). */
export interface MarkedArea {
	id: string
	top: number
	bottom: number
}

/** A marker placed: its area's id, and its box's top-left in the editor's pixels. */
export interface PlacedMarker {
	id: string
	x: number
	y: number
}

/**
 * @description Where the markers go: in a lane beside the comments' column, on the pages' side of it, each
 *   level with its area's top, kept on screen while some of its area is, and pushed down by the one above it
 *   when they'd overlap. Areas wholly off screen get none.
 * @param column - the comments' column (`gutterColumn`), in the editor's pixels
 * @param side - which side of the pages the comments' gutter is (the Comments setting)
 * @param height - the editor's height (CSS px)
 * @returns in the areas' order down the screen
 */
export function placeMarkers(areas: readonly MarkedArea[], column: { x: number; width: number }, side: 'left' | 'right', height: number): PlacedMarker[] {
	const x = side === 'right' ? column.x - laneGap - markerSize : column.x + column.width + laneGap
	const onScreen = areas.filter((area) => area.bottom >= 0 && area.top <= height)
	// (A tall area scrolled half out keeps its marker in view, at the top of what's left of it.)
	const anchor = (area: MarkedArea) => Math.min(Math.max(area.top, 0), Math.max(area.top, area.bottom - markerSize))
	const stacked = stackCards(
		onScreen.map((area) => ({ id: area.id, anchorY: anchor(area), height: markerSize })),
		markerGap
	)
	return stacked.map(({ id, y }) => ({ id, x: Math.round(x), y: Math.round(y) }))
}

/**
 * @description How far to move the camera (screen pixels) so a box on screen is inside the editor with
 *   `showMargin` to spare; nothing along a side it already fits within. A box larger than the editor shows its
 *   top-left corner.
 * @param box - the box on screen (the editor's pixels)
 * @param size - the editor's size (CSS px)
 */
export function panToShow(box: DisplayBox, size: { w: number; h: number }): { dx: number; dy: number } {
	const along = (start: number, length: number, room: number) => {
		const margin = Math.min(showMargin, Math.max(0, (room - length) / 2))
		if (start < margin) return margin - start
		if (start + length > room - margin) return Math.max(margin - start, room - margin - (start + length))
		return 0
	}
	return { dx: along(box.x, box.w, size.w), dy: along(box.y, box.h, size.h) }
}

/** The cleared areas a view shows (not hidden, placed on a page), in the companion's order. */
export function shownCovers(annotations: readonly Annotation[], hides: (mark: Annotation) => boolean): CoverAnnotation[] {
	return annotations.filter((a): a is CoverAnnotation => a.type === 'cover' && !a.unplaced && !hides(a))
}

/** What the markers need from the view. */
export interface ClearedMarkersHost {
	/** The element around the editor: the markers' layer goes in it. */
	el: HTMLElement
	/** *Reactive*: the open PDF's cleared areas and pages; null while none is open. */
	opened(): { annotations: readonly Annotation[]; slots: readonly PageSlot[] } | null
	/** *Reactive*: the editor's camera. */
	camera(): DrawingCamera
	/** *Reactive*: changes whenever the pages may have moved (`PdfViewContext.pagesPlaced`). */
	pagesPlaced(): number
	/** An area's box in the world; null when its page isn't placed. */
	worldBox(page: number, rect: UserRect): DisplayBox | null
	/** *Reactive*: whether the view hides a mark now (`HiddenMarks.hides`). */
	hides(mark: Annotation): boolean
	/** Which side of the pages the comments' gutter is (the Comments setting). */
	side(): 'left' | 'right'
	/** *Reactive*: the areas selected (their markers show it). */
	areas: AreaSelection
	/** Outlines an area on the page (its marker hovered), or none. */
	hover(id: string | null): void
	/** Selects an area, as clicking it does. */
	select(id: string): void
	/** Moves the view by screen pixels (`dx`, `dy`), the zoom kept. */
	pan(dx: number, dy: number): void
}

/** The tooltip and label of every marker. */
const markerLabel = 'Cleared area: the page has content under it. Hold U to see it.'

/** The markers of one PDF view (see the file's notes). */
export class ClearedMarkers {
	#layer: HTMLDivElement | null = null
	/** The markers shown, by their area's id: kept across draws, so a hovered one stays hovered. */
	#shown = new Map<string, HTMLButtonElement>()

	constructor(private host: ClearedMarkersHost) {}

	/** Draws the markers, following the PDF, the camera, the pages and what's hidden, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		const layer = this.host.el.createDiv({ cls: 'oxidian-pdf-cleared-markers' })
		this.#layer = layer
		owner.register(() => {
			layer.remove()
			this.#layer = null
			this.#shown.clear()
		})
		owner.register(
			watch(
				() => {
					const opened = this.host.opened()
					return {
						covers: opened ? shownCovers(opened.annotations, (a) => this.host.hides(a)) : [],
						slots: opened?.slots ?? [],
						camera: this.host.camera(),
						placed: this.host.pagesPlaced(),
						selected: this.host.areas.ids
					}
				},
				({ covers, slots, camera }) => this.#draw(covers, slots, camera)
			)
		)
		// (The editor resized without the camera moving: the comments' column moved, and the lane with it.)
		const view = this.host.el.ownerDocument.defaultView as (Window & { ResizeObserver?: typeof ResizeObserver }) | null
		if (view?.ResizeObserver) {
			const observer = new view.ResizeObserver(() => this.#redraw())
			observer.observe(this.host.el)
			owner.register(() => observer.disconnect())
		}
	}

	/** Draws again with what the view shows now (after a resize). */
	#redraw(): void {
		const opened = this.host.opened()
		this.#draw(opened ? shownCovers(opened.annotations, (a) => this.host.hides(a)) : [], opened?.slots ?? [], this.host.camera())
	}

	/** Places a marker for each cleared area on screen, over the editor's canvas. */
	#draw(covers: readonly CoverAnnotation[], slots: readonly PageSlot[], camera: DrawingCamera): void {
		const layer = this.#layer
		const canvas = this.host.el.querySelector<HTMLElement>('.oxidian-drawing-background')
		if (!layer) return
		if (!canvas || !covers.length) return void this.#keep(new Set())
		// The layer lies exactly over the canvas, whose top-left is the camera's origin.
		const around = this.host.el.getBoundingClientRect()
		const box = canvas.getBoundingClientRect()
		Object.assign(layer.style, { left: `${box.left - around.left}px`, top: `${box.top - around.top}px`, width: `${box.width}px`, height: `${box.height}px` })
		const size = { w: box.width, h: box.height }

		const areas = covers.flatMap((cover) => {
			const world = this.host.worldBox(cover.page, cover.rect)
			return world ? [{ id: cover.id, top: world.y * camera.zoom + camera.y, bottom: (world.y + world.h) * camera.zoom + camera.y }] : []
		})
		const placed = placeMarkers(areas, gutterColumn(slots, camera, size, this.host.side()), this.host.side(), size.h)
		this.#keep(new Set(placed.map((marker) => marker.id)))
		for (const marker of placed) {
			const button = this.#shown.get(marker.id) ?? this.#make(marker.id)
			Object.assign(button.style, { left: `${marker.x}px`, top: `${marker.y}px` })
			button.toggleClass('is-active', this.host.areas.has(marker.id))
		}
	}

	/** Takes away the markers of areas not in `ids`. */
	#keep(ids: ReadonlySet<string>): void {
		for (const [id, button] of this.#shown) {
			if (ids.has(id)) continue
			button.remove()
			this.#shown.delete(id)
			// (A marker taken away while hovered gets no pointerleave: its outline goes with it.)
			if (button.matches(':hover')) this.host.hover(null)
		}
	}

	/** A marker for an area: hovering it outlines the area, clicking it selects the area. */
	#make(id: string): HTMLButtonElement {
		const button = this.#layer!.createEl('button', { cls: 'oxidian-pdf-cleared-marker', attr: { 'aria-label': markerLabel, 'data-tooltip-position': 'top', 'data-id': id } })
		setIcon(button, 'lucide-eye-off')
		button.addEventListener('pointerenter', () => this.host.hover(id))
		button.addEventListener('pointerleave', () => this.host.hover(null))
		button.addEventListener('click', (e) => {
			e.preventDefault()
			this.#show(id)
			this.host.select(id)
		})
		this.#shown.set(id, button)
		return button
	}

	/** Brings an area into view when it's (partly) outside the editor. */
	#show(id: string): void {
		const opened = this.host.opened()
		const cover = opened?.annotations.find((a): a is CoverAnnotation => a.id === id && a.type === 'cover')
		const world = cover && this.host.worldBox(cover.page, cover.rect)
		const canvas = this.host.el.querySelector<HTMLElement>('.oxidian-drawing-background')
		if (!world || !canvas) return
		const { x, y, zoom } = this.host.camera()
		const rect = canvas.getBoundingClientRect()
		const { dx, dy } = panToShow({ x: world.x * zoom + x, y: world.y * zoom + y, w: world.w * zoom, h: world.h * zoom }, { w: rect.width, h: rect.height })
		if (dx || dy) this.host.pan(dx, dy)
	}
}
