import { Menu } from 'obsidian'
import type { PdfScrolling } from '../../../settings/settings'
import type { DrawingCamera, DrawingSession } from '../../drawings/session.svelte'
import type { DisplayBox, DisplayPoint } from '../core/coords'
import type { PdfTarget, UserRect } from '../core/types'
import { matchRects, selectionRange } from '../render/page-text'
import type { PdfControls } from './controls.svelte'
import type { OpenedPdf } from './opened-pdf.svelte'
import { centredCamera, pagesBox, readerStart, scrollAxes } from './page-scroll'
import { placeAtTop } from './place-in-view'
import { boxAround, targetPlace, type TargetPlace } from './targets'
import type { PdfFit, PdfViewMemory } from './view-memory'

/*
	──────────────────────────────
	   The view's camera and fits
	──────────────────────────────
	Where the PDF view looks: the editor's camera followed (`DrawingBackground.view`), kept on the pages as a
	reader scrolls (`page-scroll.ts`), the fits (width, page, height, actual size) kept up on resize until the
	person zooms by hand, going to a page or a link's place (and flashing it), the zoom menu, where a PDF opens
	the first time, and where this device last looked.

	→ GOTCHA: the camera is moved from `cameraMoved` only when the size changed, or when it went past the
	  limits (an embed's pages, `bounds`; the view's pages while they're kept centred, `scrolling`): moving it
	  calls it again. And only just after, never while `cameraMoved` runs: it runs inside the editor's own
	  report of its camera, and a camera set there was shown by the editor but never reported, so the pages
	  stayed where they were (seen on opening a PDF whose remembered zoom wasn't the fit's: the ink at 77%, the
	  pages at 36%).
	→ KEY: every move of the camera is reported there (the wheel, pans, pinches, zooms, fits, the scrollbars,
	  `setCamera`), so that is where the limits are kept.
	→ NOTE: an embed edited in place (`pdf-view.ts`, `PdfEditor`) gives `bounds` (its pages) and `focus` (its
	  region, which the fits frame instead of the page).
	→ NOTE: a PDF this device hasn't shown opens at actual size at most (`readerStart`), with no fit kept after;
	  one it has opens where it was last, at the fit's zoom if a fit is kept; a link's place wins over both.
	  A resize keeps a fit with the line at the top of the view where it is; choosing a fit goes to the top of
	  the page in view.
	→ GOTCHA: the editor reports a camera a moment after it's set, and restores its saved view a frame after
	  a PDF is shown: moves made in between start from the camera asked for (`#asked`), and the restore keeps
	  a link's place already gone to (`#targetShown`).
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
	/** How the camera moves over the pages (`page-scroll.ts`); absent (an embed): freely, within `bounds`. */
	scrolling?(): PdfScrolling
	/** A PDF this device hasn't shown opens as a reader opens it (`readerStart`); absent (an embed): at its fit. */
	opensAsReader?: boolean
	/**
	 * The camera is moved by anything but the wheel's glide (`glideBy`): a scroll, a pan, auto-scroll, a page,
	 * a link, a fit, a zoom, or the editor itself (its scrollbars, a pinch). A glide in progress stops.
	 */
	jumped?(): void
}

/** What's left to do once the editor has its size: a first view, a fit (from the page's top), or a fit keeping the place. */
type Pending = 'first' | 'fit' | 'keep'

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
	/** What still has to be done once the editor has a size. */
	#pending: Pending | null = null
	/** A place asked for by a link before the pages were there. */
	#pendingTarget: PdfTarget | null = null
	/** Where the first view of a PDF put the camera, until the camera is reported anywhere else. */
	#firstView: DrawingCamera | null = null
	/**
	 * The camera last asked of the editor, until it reports it (it does a moment later): a move that follows at
	 * once (a link's place right after the first view, two scrolls) starts from it, not from the camera before.
	 */
	#asked: DrawingCamera | null = null
	/** A link's place was gone to since the PDF was shown: the editor's restore, which comes a frame later, keeps it. */
	#targetShown = false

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

	/**
	 * A PDF was put under the editor: where it opens the first time (or, in an embed, its fit), and a link's
	 * place, follow. One shown before opens where it was (`savedView`, which the editor restores).
	 */
	shown(opened: OpenedPdf): void {
		this.#pending = this.host.memory() ? null : this.host.opensAsReader ? 'first' : 'fit'
		this.#firstView = null
		this.#targetShown = false
		if (!this.size.width) return
		opened.layer.view(this.camera, this.size)
		this.#settle()
	}

	/** The editor's camera moved (or it resized): the pages follow, and a fit is kept up (see the file's notes). */
	cameraMoved(camera: DrawingCamera, size: { width: number; height: number }): void {
		// Past the limits: moved back (just after, see the file's notes), and this runs again for it.
		const kept = size.width && this.host.session.setCamera ? this.#kept(camera, size) : null
		if (kept) {
			queueMicrotask(() => this.setCamera(kept))
			return
		}
		const resized = size.width !== this.size.width || size.height !== this.size.height
		// (Moved from the first view: it's no longer worked out again as the pages' sizes are read.)
		if (this.#firstView && !sameCamera(camera, this.#firstView)) this.#firstView = null
		// A camera nobody here asked for: the editor moved it itself (its scrollbars, a pinch, a zoom).
		if (!this.#asked || !sameCamera(camera, this.#asked)) this.host.jumped?.()
		this.#asked = null
		this.camera = { ...camera }
		this.size = { ...size }
		this.host.controls.zoom = camera.zoom / actualSize
		const opened = this.host.opened()
		opened?.layer.view(camera, size)
		if (!opened || !size.width) return
		if (resized) {
			// (A first view or a fit still waiting for the size goes first.)
			if (this.fit() !== 'free') this.#pending ??= 'keep'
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
		const { zoom } = this.#now()
		const spot = opened.layer.worldPoint(page, left, top) ?? { x: slot.x, y: slot.y }
		const y = top === null ? slot.y : spot.y
		this.setCamera({ zoom, x: this.size.width / 2 - (slot.x + slot.w / 2) * zoom, y: fitPadding - y * zoom })
	}

	/** Moves the camera (a glide of the wheel stops, `jumped`). */
	setCamera(camera: DrawingCamera): void {
		this.host.jumped?.()
		this.#move(camera)
	}

	/** Asks the editor for a camera, kept as asked until it's reported (`#asked`). */
	#move(camera: DrawingCamera): void {
		const set = this.host.session.setCamera
		if (!set) return
		this.#asked = camera
		set(camera)
	}

	/** The camera as it is, or as last asked for when the editor hasn't reported that yet. */
	#now(): DrawingCamera {
		return this.#asked ?? this.camera
	}

	/** Zooms about the middle of the view. */
	zoomTo(zoom: number): void {
		if (!this.size.width) return
		const { x, y, zoom: from } = this.#now()
		const to = Math.min(maxZoom, Math.max(minZoom, zoom))
		const cx = (this.size.width / 2 - x) / from
		const cy = (this.size.height / 2 - y) / from
		this.setCamera({ zoom: to, x: this.size.width / 2 - cx * to, y: this.size.height / 2 - cy * to })
	}

	/**
	 * Applies the fit to the page in view.
	 * @param keep - keep the line at the top of the view where it is (a resize), rather than going to the top
	 *   of the page in view (the fit chosen); fits that frame a whole page centre it either way
	 */
	applyFit(keep = false): void {
		const camera = this.#fitCamera(keep)
		if (!camera) return
		this.#fitZoom = camera.zoom
		this.setCamera(camera)
	}

	/**
	 * Moves the view by screen pixels, as scrolling would (positive: what's further right or down shows): a
	 * touchpad, a middle-button pan, auto-scroll. A glide of the wheel stops (`jumped`).
	 */
	scrollBy(dx: number, dy: number): void {
		this.host.jumped?.()
		this.glideBy(dx, dy)
	}

	/** A step of the wheel's own glide (`WheelGlide`): moves as `scrollBy` does, without stopping the glide. */
	glideBy(dx: number, dy: number): void {
		const { x, y, zoom } = this.#now()
		this.#move({ zoom, x: x - dx, y: y - dy })
	}

	/**
	 * A step of a fling (`touch-input.ts`): the pages carried on by screen pixels the way a finger drew them (the
	 * camera moves by them), kept within the limits as it goes rather than put back after, so reaching an edge
	 * stops only that way. Nothing else stops for it (a glide of the wheel goes on).
	 * @returns which ways the limits stopped it
	 */
	carryBy(dx: number, dy: number): { x: boolean; y: boolean } {
		const { x, y, zoom } = this.#now()
		const wanted = { zoom, x: x + dx, y: y + dy }
		const kept = this.size.width && this.host.session.setCamera ? this.#kept(wanted, this.size) : null
		this.#move(kept ?? wanted)
		return { x: !!kept && Math.abs(kept.x - wanted.x) >= 0.5, y: !!kept && Math.abs(kept.y - wanted.y) >= 0.5 }
	}

	/** The directions there is anything to scroll in now (`scrollAxes`). */
	scrollAxes(): { x: boolean; y: boolean } {
		return scrollAxes(this.host.scrolling?.() ?? 'free', this.#pages(), this.camera.zoom, this.size.width, fitPadding)
	}

	/**
	 * The pages were placed again as their sizes were read (`readGeometries`: until then they stand in with the
	 * first page's): a first view nobody has moved from yet is worked out again for their real widths, and the
	 * camera is kept on them.
	 */
	pagesPlaced(): void {
		// (Asked for before the editor reported it, the first view still counts as untouched.)
		if (this.#firstView) this.#applyFirst()
		else this.keepOnPages()
	}

	/** Puts the camera back on the pages now, if it's past the limits (the scrolling chosen, the pages placed again). */
	keepOnPages(): void {
		const kept = this.size.width && this.host.session.setCamera ? this.#kept(this.#now(), this.size) : null
		if (kept) this.setCamera(kept)
	}

	/** After the pages moved: the fit again, or the page in view kept in view. */
	refit(): void {
		if (this.fit() !== 'free') this.applyFit()
		else this.goTo(this.host.controls.page, null)
	}

	/** Brings a world point into view when it's off screen (a find match), keeping the zoom. */
	reveal(spot: DisplayPoint): void {
		const camera = this.#now()
		const { zoom } = camera
		const screenY = spot.y * zoom + camera.y
		if (screenY > fitPadding && screenY < this.size.height - fitPadding) return
		this.setCamera({ zoom, x: camera.x, y: this.size.height / 3 - spot.y * zoom })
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
	 * What the editor restores when a PDF is shown: a link's page first; else where this device last looked, at
	 * the zoom of the fit it keeps (so the editor's restore isn't taken for zooming by hand); else, the first
	 * time, where it opens (`readerStart`, or an embed's fit).
	 */
	savedView(): { cx: number; cy: number; zoom: number } | null {
		const target = this.#pendingTarget
		// (A link's place already gone to: this restore comes a frame after it, and must not undo it.)
		if (!target && this.#targetShown) return this.#viewOf(this.#now())
		const memory = this.host.memory()
		const first = !memory && this.host.opensAsReader ? this.#firstCamera() : null
		const fitted = first ? null : this.#fitCamera(false)
		if (fitted) this.#fitZoom = fitted.zoom
		const start = first ?? (memory ? null : fitted)
		if (!target && start) return this.#viewOf(start)
		if (!target && memory) return { cx: memory.cx, cy: memory.cy, zoom: fitted?.zoom ?? memory.zoom }
		const opened = this.host.opened()
		const page = target?.page ?? (target?.id ? opened?.store.companion.annotations.find((a) => a.id === target.id)?.page : undefined)
		// (Else the page in view: the first, or an embed's first.)
		const slot = opened?.arrangement.slots[(page ?? this.host.controls.page) - 1]?.page
		if (!slot) return null
		// (The link's exact place, and its flash, follow once the editor has its size: `#applyPending`.)
		return { cx: slot.x + slot.w / 2, cy: slot.y + slot.h / 2, zoom: start?.zoom ?? fitted?.zoom ?? memory?.zoom ?? actualSize }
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

	/** Applies the first view or a fit still waiting, then a link's place still waiting. */
	#settle(): void {
		const pending = this.#pending
		this.#pending = null
		if (pending === 'first') this.#applyFirst()
		else if (pending) this.applyFit(pending === 'keep')
		void this.#applyPending()
	}

	/**
	 * Where a PDF this device hasn't shown opens (`readerStart`). It's remembered at once, with no fit kept, so
	 * the zoom stays where it opened when the pane is resized; waits when the pages aren't placed yet.
	 */
	#applyFirst(): void {
		const start = this.#firstCamera()
		if (!start) {
			this.#pending = 'first'
			return
		}
		// (Within the limits already, so it's remembered as shown, and the editor reports what was set.)
		const camera = this.#kept(start, this.size) ?? start
		this.#fitZoom = null
		this.#firstView = camera
		this.setCamera(camera)
		this.host.set({ ...this.#viewOf(camera), fit: 'free' })
	}

	/** A camera as a remembered view: the world point at the middle of the view, and the zoom. */
	#viewOf(camera: DrawingCamera): { cx: number; cy: number; zoom: number } {
		const { width, height } = this.size
		return { cx: (width / 2 - camera.x) / camera.zoom, cy: (height / 2 - camera.y) / camera.zoom, zoom: camera.zoom }
	}

	/** `readerStart` for the pages and the view now. */
	#firstCamera(): DrawingCamera | null {
		const slots = this.host.opened()?.arrangement.slots ?? []
		return readerStart(slots, this.size, fitPadding, actualSize, { min: minZoom, max: maxZoom })
	}

	/** The shown pages' world box now; null before they're placed. */
	#pages(): DisplayBox | null {
		return pagesBox(this.host.opened()?.arrangement.slots ?? [])
	}

	/** The camera moved back within the limits (an embed's pages, or the view's kept centred); null when it's within them. */
	#kept(camera: DrawingCamera, size: { width: number; height: number }): DrawingCamera | null {
		const bounds = this.host.bounds?.()
		if (bounds) return clampCamera(camera, size, bounds)
		if (this.host.scrolling?.() !== 'center') return null
		const pages = this.#pages()
		return pages ? centredCamera(camera, size, pages, fitPadding) : null
	}

	/**
	 * Where the fit puts the camera for the page in view (or the focus, framed whole); null without a fit, pages
	 * or a size.
	 * @param keep - fits that start at the page's top keep the line at the top of the view instead (`applyFit`)
	 */
	#fitCamera(keep: boolean): DrawingCamera | null {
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
		// (The world line at the top of the view now, as the camera was before the fit.)
		const top = keep ? (fitPadding - this.camera.y) / this.camera.zoom : slot.y
		const y = fit === 'page' || fit === 'height' ? height / 2 - (slot.y + slot.h / 2) * zoom : fitPadding - top * zoom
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
		this.#targetShown = true
		const slot = opened.arrangement.slots[place.page - 1]?.page
		const box = boxAround(place.boxes)
		if (!slot || !box) {
			this.goTo(place.page, null)
			return
		}
		const world: DisplayBox = { x: slot.x + box.x, y: slot.y + box.y, w: box.w, h: box.h }
		const { width, height } = this.size
		const { zoom } = this.#now()
		if (world.w * zoom > width - 2 * fitPadding || world.h * zoom > height - 2 * fitPadding) {
			this.host.jumped?.()
			this.host.session.fitBox?.(world, fitPadding)
		} else this.setCamera({ zoom, x: width / 2 - (world.x + world.w / 2) * zoom, y: height / 3 - world.y * zoom })
		opened.layer.flash(place.page, place.boxes.length ? place.boxes : [box])
	}
}

/** Whether two cameras show the same (within half a pixel, as a camera worked out again from a saved view lands). */
function sameCamera(a: DrawingCamera, b: DrawingCamera): boolean {
	return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.zoom - b.zoom) < 1e-9
}

/** The fits, as the zoom and display menus name them. */
export const fitChoices: readonly [PdfFit, string][] = [
	['width', 'Fit width'],
	['page', 'Fit page'],
	['height', 'Fit height'],
	['actual', 'Actual size']
]
