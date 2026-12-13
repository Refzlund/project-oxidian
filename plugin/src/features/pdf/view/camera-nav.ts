import { Menu } from 'obsidian'
import type { DrawingCamera, DrawingSession } from '../../drawings/session.svelte'
import type { DisplayBox, DisplayPoint } from '../core/coords'
import type { PdfTarget, UserRect } from '../core/types'
import { matchRects, selectionRange } from '../render/page-text'
import type { PdfControls } from './controls.svelte'
import type { OpenedPdf } from './opened-pdf.svelte'
import { placeAtTop } from './place-in-view'
import { boxAround, targetPlace, type TargetPlace } from './targets'
import type { PdfFit, PdfViewMemory } from './view-memory'

/*
	──────────────────────────────
	   The view's camera and fits
	──────────────────────────────
	Where the PDF view looks: the editor's camera followed (`DrawingBackground.view`), the fits (width, page,
	height, actual size) kept up on resize until the person zooms by hand, going to a page or a link's place
	(and flashing it), the zoom menu, and where this device last looked.

	→ GOTCHA: the camera is moved from `cameraMoved` only when the size changed, or when it went past an
	  embed's pages (`bounds`): moving it calls it again. And only just after, never while `cameraMoved` runs:
	  it runs inside the editor's own report of its camera, and a camera set there was shown by the editor
	  but never reported, so the pages stayed where they were (seen on opening a PDF whose remembered zoom
	  wasn't the fit's: the ink at 77%, the pages at 36%).
	→ NOTE: an embed edited in place (`pdf-view.ts`, `PdfEditor`) gives `bounds` (its pages) and `focus` (its
	  region, which the fits frame instead of the page).
	→ KEY: world units are PDF points; 100% (actual size) is 96 dpi, so a zoom of 96/72 world units per pixel.
*/

/** Points to world units at "actual size": 100% is 96 dpi, and a point is 1/72 inch. */
export const actualSize = 96 / 72

/** The editor's own zoom limits (10–800% of a world unit per pixel), so a fit it clamps isn't taken for zooming by hand. */
const minZoom = 0.1
const maxZoom = 8

/** Room left around a page when fitting it (screen pixels). */
export const fitPadding = 24

/** What the camera needs from the view. */
export interface CameraNavHost {
	/** The PDF open now. */
	opened(): OpenedPdf | null
	session: DrawingSession
	controls: PdfControls
	/** This device's view of the PDF shown; null when it has none. */
	memory(): PdfViewMemory | null
	/** Changes how this device shows this PDF, and remembers it. */
	set(change: Partial<PdfViewMemory>): void
	/** The editor's background element (the pages' layer), for client to world coordinates. */
	backgroundEl(): HTMLElement | null
	/** The world box the middle of the view must stay over (an embed's pages); null or absent: anywhere. */
	bounds?(): DisplayBox | null
	/** The world box the fits frame instead of the page in view (an embed's region); null or absent: the page. */
	focus?(): DisplayBox | null
}

/**
 * The camera moved back so the middle of the view stays over `bounds`, at the same zoom; null when it does
 * already, or is less than half a pixel past them.
 */
export function clampCamera(camera: DrawingCamera, size: { width: number; height: number }, bounds: DisplayBox): DrawingCamera | null {
	const { zoom } = camera
	const cx = (size.width / 2 - camera.x) / zoom
	const cy = (size.height / 2 - camera.y) / zoom
	const x = Math.min(bounds.x + bounds.w, Math.max(bounds.x, cx))
	const y = Math.min(bounds.y + bounds.h, Math.max(bounds.y, cy))
	const kept = { zoom, x: size.width / 2 - x * zoom, y: size.height / 2 - y * zoom }
	// (A camera put back on the edge reads as a hair past it when worked out again: moving it again would never end.)
	if (Math.abs(kept.x - camera.x) < 0.5 && Math.abs(kept.y - camera.y) < 0.5) return null
	return kept
}

export class CameraNav {
	camera: DrawingCamera = { x: 0, y: 0, zoom: 1 }
	size = { width: 0, height: 0 }
	/** The zoom the current fit set; a different zoom means the person zoomed by hand. */
	#fitZoom: number | null = null
	/** The fit still has to be applied once the editor has a size. */
	#fitPending = false
	/** A place asked for by a link before the pages were there. */
	#pendingTarget: PdfTarget | null = null

	constructor(private host: CameraNavHost) {}

	/** The fit this device keeps for the PDF (width until chosen). */
	fit(): PdfFit {
		return this.host.memory()?.fit ?? 'width'
	}

	/** A link's place to go to as soon as the pages, the editor's size and its camera are there. */
	goToTarget(target: PdfTarget): void {
		this.#pendingTarget = target
		void this.#applyPending()
	}

	/** A PDF was put under the editor: the fit (unless this device keeps a free view) and a link's place follow. */
	shown(opened: OpenedPdf): void {
		const memory = this.host.memory()
		this.#fitPending = !memory || (memory.fit ?? 'width') !== 'free'
		if (!this.size.width) return
		opened.layer.view(this.camera, this.size)
		this.#settle()
	}

	/** The editor's camera moved (or it resized): the pages follow, and a fit is kept up (see the file's notes). */
	cameraMoved(camera: DrawingCamera, size: { width: number; height: number }): void {
		// Past the pages an embed shows: moved back (just after, see the file's notes), and this runs again for it.
		const bounds = size.width && this.host.session.setCamera ? this.host.bounds?.() : null
		const kept = bounds ? clampCamera(camera, size, bounds) : null
		if (kept) {
			queueMicrotask(() => this.setCamera(kept))
			return
		}
		const resized = size.width !== this.size.width || size.height !== this.size.height
		this.camera = { ...camera }
		this.size = { ...size }
		this.host.controls.zoom = camera.zoom / actualSize
		const opened = this.host.opened()
		opened?.layer.view(camera, size)
		if (!opened || !size.width) return
		if (resized) {
			if (this.fit() !== 'free') this.#fitPending = true
			queueMicrotask(() => this.#settle())
		} else if (this.#fitZoom !== null && Math.abs(camera.zoom - this.#fitZoom) > 1e-6) {
			// Zoomed by hand: the fit lets go until it's chosen again.
			this.#fitZoom = null
			this.host.set({ fit: 'free' })
		}
	}

	/** The world point under client coordinates; null before the pages are mounted. */
	worldAt(clientX: number, clientY: number): DisplayPoint | null {
		const rect = this.host.backgroundEl()?.getBoundingClientRect()
		if (!rect) return null
		return { x: (clientX - rect.left - this.camera.x) / this.camera.zoom, y: (clientY - rect.top - this.camera.y) / this.camera.zoom }
	}

	/** Moves the view to a page (its top, or a height on it in user space), keeping the zoom. */
	goTo(page: number, top: number | null, left: number | null = null): void {
		const opened = this.host.opened()
		const slot = opened?.arrangement.slots[page - 1]?.page
		if (!opened || !slot) return
		const zoom = this.camera.zoom
		const spot = opened.layer.worldPoint(page, left, top) ?? { x: slot.x, y: slot.y }
		const y = top === null ? slot.y : spot.y
		this.setCamera({ zoom, x: this.size.width / 2 - (slot.x + slot.w / 2) * zoom, y: fitPadding - y * zoom })
	}

	setCamera(camera: DrawingCamera): void {
		this.host.session.setCamera?.(camera)
	}

	/** Zooms about the middle of the view. */
	zoomTo(zoom: number): void {
		if (!this.size.width) return
		const { x, y, zoom: from } = this.camera
		const to = Math.min(maxZoom, Math.max(minZoom, zoom))
		const cx = (this.size.width / 2 - x) / from
		const cy = (this.size.height / 2 - y) / from
		this.setCamera({ zoom: to, x: this.size.width / 2 - cx * to, y: this.size.height / 2 - cy * to })
	}

	/** Applies the fit to the page in view. */
	applyFit(): void {
		const camera = this.#fitCamera()
		if (!camera) return
		this.#fitZoom = camera.zoom
		this.setCamera(camera)
	}

	/** After the pages moved: the fit again, or the page in view kept in view. */
	refit(): void {
		if (this.fit() !== 'free') this.applyFit()
		else this.goTo(this.host.controls.page, null)
	}

	/** Brings a world point into view when it's off screen (a find match), keeping the zoom. */
	reveal(spot: DisplayPoint): void {
		const { zoom } = this.camera
		const screenY = spot.y * zoom + this.camera.y
		if (screenY > fitPadding && screenY < this.size.height - fitPadding) return
		this.setCamera({ zoom, x: this.camera.x, y: this.size.height / 3 - spot.y * zoom })
	}

	/** The view now, as remembered. */
	viewNow(): PdfViewMemory {
		const { x, y, zoom } = this.camera
		return { cx: (this.size.width / 2 - x) / zoom, cy: (this.size.height / 2 - y) / zoom, zoom }
	}

	/** The page and user-space height at the top of the view (where *Bookmark here* points, `placeAtTop`). */
	placeInView(): { page: number; y: number } {
		const page = this.host.controls.page
		const opened = this.host.opened()
		if (!opened) return { page, y: 0 }
		const { x, y, zoom } = this.camera
		const top = { x: (this.size.width / 2 - x) / zoom, y: (fitPadding - y) / zoom }
		return placeAtTop(opened.arrangement.slots, opened.arrangement.matrices, top, page) ?? { page, y: 0 }
	}

	/**
	 * What the editor restores when a PDF is shown: a link's page first, else the fit (so the editor's restore
	 * doesn't undo it, and isn't taken for zooming by hand), else where this device last looked.
	 */
	savedView(): { cx: number; cy: number; zoom: number } | null {
		const target = this.#pendingTarget
		const fitted = this.#fitCamera()
		if (fitted) this.#fitZoom = fitted.zoom
		const memory = this.host.memory()
		const { width, height } = this.size
		if (!target && fitted) return { cx: (width / 2 - fitted.x) / fitted.zoom, cy: (height / 2 - fitted.y) / fitted.zoom, zoom: fitted.zoom }
		if (!target && memory) return { cx: memory.cx, cy: memory.cy, zoom: memory.zoom }
		const opened = this.host.opened()
		const page = target?.page ?? (target?.id ? opened?.store.companion.annotations.find((a) => a.id === target.id)?.page : undefined)
		// (Else the page in view: the first, or an embed's first.)
		const slot = opened?.arrangement.slots[(page ?? this.host.controls.page) - 1]?.page
		if (!slot) return null
		// (The link's exact place, and its flash, follow once the editor has its size: `#applyPending`.)
		return { cx: slot.x + slot.w / 2, cy: slot.y + slot.h / 2, zoom: fitted?.zoom ?? memory?.zoom ?? actualSize }
	}

	/** The editor's camera came to rest: this device's view of the PDF is kept. */
	remember(view: { cx: number; cy: number; zoom: number }): void {
		if (!this.host.opened()) return
		this.host.set(view)
	}

	/** The zoom label's menu: steps, fits and fixed zooms (100% is actual size). */
	zoomMenu(e: MouseEvent): void {
		e.preventDefault()
		e.stopPropagation()
		const menu = new Menu()
		const zoom = this.camera.zoom
		menu.addItem((i) => i.setTitle('Zoom in').setIcon('lucide-zoom-in').onClick(() => this.zoomTo(zoom * 1.2)))
		menu.addItem((i) => i.setTitle('Zoom out').setIcon('lucide-zoom-out').onClick(() => this.zoomTo(zoom / 1.2)))
		for (const [fit, title] of fitChoices)
			menu.addItem((i) =>
				i
					.setSection('fit')
					.setTitle(title)
					.setChecked(this.fit() === fit)
					.onClick(() => {
						this.host.set({ fit })
						this.applyFit()
					})
			)
		for (const percent of [50, 100, 200]) menu.addItem((i) => i.setSection('fixed').setTitle(`Zoom to ${percent}%`).setChecked(Math.abs(zoom / actualSize - percent / 100) < 0.005).onClick(() => this.zoomTo((actualSize * percent) / 100)))
		// From the keyboard (Shift+F10, the Menu key) there's no pointer: under the label.
		const label = (e.target as HTMLElement | null)?.closest<HTMLElement>('.oxidian-pdf-zoom-level')
		if (!e.clientX && !e.clientY && label) {
			const r = label.getBoundingClientRect()
			menu.showAtPosition({ x: r.left, y: r.bottom + 4 }, label.ownerDocument)
		} else menu.showAtMouseEvent(e)
	}

	/** Applies a fit and a link's place still waiting. */
	#settle(): void {
		if (this.#fitPending) {
			this.#fitPending = false
			this.applyFit()
		}
		void this.#applyPending()
	}

	/** Where the fit puts the camera for the page in view (or the focus, framed whole); null without a fit, pages or a size. */
	#fitCamera(): DrawingCamera | null {
		const opened = this.host.opened()
		const fit = this.fit()
		const slot = opened?.arrangement.slots[this.host.controls.page - 1]?.page
		if (!opened || !slot || fit === 'free' || !this.size.width) return null
		const { width, height } = this.size
		const focus = this.host.focus?.()
		if (focus && focus.w > 0 && focus.h > 0) {
			// (Actual size stays actual size, on the focus; every other fit frames it whole.)
			const framed = fit === 'actual' ? actualSize : Math.min((width - 2 * fitPadding) / focus.w, (height - 2 * fitPadding) / focus.h)
			const zoom = Math.min(maxZoom, Math.max(minZoom, framed))
			return { zoom, x: width / 2 - (focus.x + focus.w / 2) * zoom, y: height / 2 - (focus.y + focus.h / 2) * zoom }
		}
		// A spread's width is its row's: every page beside this one (an embed's pages only: the others are far off).
		const row = opened.arrangement.slots
			.filter((s) => !s.hidden)
			.map((s) => s.page)
			.filter((s) => s.y < slot.y + slot.h && slot.y < s.y + s.h)
		if (!row.length) return null
		const left = Math.min(...row.map((s) => s.x))
		const rowWidth = Math.max(...row.map((s) => s.x + s.w)) - left
		const fitted =
			fit === 'actual'
				? actualSize
				: fit === 'height'
					? (height - 2 * fitPadding) / slot.h
					: fit === 'page'
						? Math.min((width - 2 * fitPadding) / rowWidth, (height - 2 * fitPadding) / slot.h)
						: (width - 2 * fitPadding) / rowWidth
		const zoom = Math.min(maxZoom, Math.max(minZoom, fitted))
		const x = width / 2 - (left + rowWidth / 2) * zoom
		const y = fit === 'page' || fit === 'height' ? height / 2 - (slot.y + slot.h / 2) * zoom : fitPadding - slot.y * zoom
		return { x, y, zoom }
	}

	/** Goes to the place a link asked for, once the pages, the editor's size and its camera are there, and flashes it. */
	async #applyPending(): Promise<void> {
		const target = this.#pendingTarget
		const opened = this.host.opened()
		if (!target || !opened?.arrangement.slots.length || !this.size.width || !this.host.session.setCamera) return
		this.#pendingTarget = null
		let selection: UserRect[] | null = null
		const count = opened.geometries.length
		if (target.selection && target.page !== undefined) {
			const text = await opened.texts.text(Math.min(Math.max(1, target.page), count)).catch(() => null)
			const range = text ? selectionRange(text, target.selection) : null
			selection = text && range ? matchRects(text, range.start, range.end) : null
		}
		if (this.host.opened() !== opened) return
		const { matrices } = opened.arrangement
		const place = targetPlace(target, opened.store.companion.annotations, opened.geometries, (page) => matrices[page - 1] ?? null, selection)
		if (place) this.#goToPlace(opened, place)
	}

	/** Brings a place into view (at the zoom in use, unless it doesn't fit), and flashes it. */
	#goToPlace(opened: OpenedPdf, place: TargetPlace): void {
		const slot = opened.arrangement.slots[place.page - 1]?.page
		const box = boxAround(place.boxes)
		if (!slot || !box) {
			this.goTo(place.page, null)
			return
		}
		const world: DisplayBox = { x: slot.x + box.x, y: slot.y + box.y, w: box.w, h: box.h }
		const { width, height } = this.size
		const zoom = this.camera.zoom
		if (world.w * zoom > width - 2 * fitPadding || world.h * zoom > height - 2 * fitPadding) this.host.session.fitBox?.(world, fitPadding)
		else this.setCamera({ zoom, x: width / 2 - (world.x + world.w / 2) * zoom, y: height / 3 - world.y * zoom })
		opened.layer.flash(place.page, place.boxes.length ? place.boxes : [box])
	}
}

/** The fits, as the zoom and display menus name them. */
export const fitChoices: readonly [PdfFit, string][] = [
	['width', 'Fit width'],
	['page', 'Fit page'],
	['height', 'Fit height'],
	['actual', 'Actual size']
]
