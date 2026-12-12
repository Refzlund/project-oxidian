import type { PdfThemeMode } from '../../../settings/settings'
import type { UserRect } from '../core/types'
import { linkAt, linksOf, type PdfLink } from './pdf-links'
import type { PageViewport, PdfDocument, PdfJsLib, PdfPage, RenderTask, TextContent, TextLayerTask } from './pdfjs-types'
import { isScannedPage, pictureRects, sizeOf } from './pictures'
import { cssColour, paperColour, paperFilter, paperOf, type Paper, type ThemeColours } from './paper'
import { currentSlot, pagesIn, renderScale, slotAt, tileAboveZoom, tilesFor, viewRange, type Box, type Camera, type Tile } from './visible'

/*
	──────────────────────────────
	       Pages under the editor
	──────────────────────────────
	The drawing editor's background (its `DrawingHost.background`): the PDF's pages drawn at their places on
	the canvas, under the annotations, following the editor's camera. Only pages within a screen of the view
	exist at all; each is drawn at the zoom it's seen at (in tiles above 200%), and pages that leave give their
	canvases back. Each visible page also gets PDF.js's text layer (for native text selection and find).

	→ KEY: world units are PDF points (pdf-core's convention); the camera maps them to the screen as
	  screen = world · zoom + (x, y). One world div carries that transform, so panning never touches a page.
	→ KEY: pages are rendered in their original colours. The mode (Theme, Sepia) is one SVG filter on the
	  canvases (`paper.ts`), and pictures are drawn again, unfiltered, over their areas: switching modes or
	  themes never renders again.
	→ GOTCHA: a render waits until the camera has been still for a moment; meanwhile the last drawing is
	  stretched. Rendering on every frame of a pinch would queue hundreds of renders.
*/

/** The drawing editor's background contract (pdf-editor's `DrawingHost.background`). */
export interface BackgroundLayer {
	mount(el: HTMLElement): void
	/** The camera moved or the editor resized: screen = world · zoom + (x, y). */
	view(camera: Camera, size: { width: number; height: number }): void
	unmount(): void
}

/** How the pages look and how much they may cost. */
export interface PageLayerOptions {
	mode: PdfThemeMode
	theme: ThemeColours
	/** Photos keep their colours in Theme mode. */
	keepPictures: boolean
	/** A phone: smaller canvases, released sooner. */
	mobile: boolean
	/** The page in view changed (1-based). */
	onPage?(page: number): void
}

/** A find match to mark: a 1-based page and its rectangles in user space. */
export interface PageMark {
	page: number
	rects: UserRect[]
	current: boolean
}

/** A link on a page, and which page. */
export interface PageLink {
	page: number
	link: PdfLink
}

/** What one page shown in the DOM holds. */
interface ShownPage {
	el: HTMLDivElement
	/** Drawn canvases by `scale:tile`, each with its picture overlay when it has one. */
	canvases: Map<string, { canvas: HTMLCanvasElement; pictures: HTMLCanvasElement | null; scale: number }>
	text: { el: HTMLDivElement; task: TextLayerTask } | null
	marks: HTMLDivElement
}

/** What's known about a page's content once it's been looked at. */
interface PageFacts {
	pictures: UserRect[]
	scanned: boolean
}

const svgNs = 'http://www.w3.org/2000/svg'
let layers = 0

/** A canvas drawn and waiting for its place, or the job of drawing one. */
interface Job {
	index: number
	key: string
	scale: number
	tile: Tile | null
	distance: number
}

export class PageLayer implements BackgroundLayer {
	#root: HTMLDivElement | null = null
	#world: HTMLDivElement | null = null
	#filter: SVGFilterElement | null = null
	#filterId = `oxidian-pdf-paper-${++layers}`
	#slots: Box[] = []
	#rotations: number[] = []
	#camera: Camera = { x: 0, y: 0, zoom: 1 }
	#size = { width: 0, height: 0 }
	#shown = new Map<number, ShownPage>()
	#pages = new Map<number, Promise<PdfPage>>()
	#texts = new Map<number, Promise<TextContent>>()
	#links = new Map<number, PdfLink[]>()
	#facts = new Map<number, Promise<PageFacts>>()
	#marks: PageMark[] = []
	#running: { job: Job; task: RenderTask } | null = null
	/** A canvas is being drawn (from asking for the page to placing the canvas). */
	#drawing = false
	/** Canvases that failed to draw (`page:key`), not tried again until the layout changes. */
	#failed = new Set<string>()
	#timer: number | null = null
	#current = -1
	#textSelection = false

	constructor(
		private lib: PdfJsLib,
		private doc: PdfDocument,
		private options: PageLayerOptions
	) {}

	/** Places the pages: their slots (world, index i = page i + 1) and each page's view rotation (degrees). */
	setLayout(slots: Box[], rotations: number[]): void {
		const moved = slots.some((s, i) => {
			const old = this.#slots[i]
			return !old || old.w !== s.w || old.h !== s.h || (rotations[i] ?? 0) !== (this.#rotations[i] ?? 0)
		})
		this.#slots = slots
		this.#rotations = rotations
		this.#failed.clear()
		// A page that changed size or turn is drawn afresh; one that only moved keeps its canvases.
		if (moved) for (const index of [...this.#shown.keys()]) this.#hide(index)
		this.#update(true)
	}

	/** The mode or theme changed: only the filter and the paper colour change, nothing is rendered again. */
	setLook(mode: PdfThemeMode, theme: ThemeColours): void {
		this.options = { ...this.options, mode, theme }
		this.#applyLook()
	}

	/** The paper under a world point, for ink and highlights that follow it; null beside the pages. */
	paperAt(x: number, y: number): Paper | null {
		return slotAt(this.#slots, x, y) >= 0 ? paperOf(this.options.mode, this.options.theme.dark) : null
	}

	/** The PDF link under a world point, on a page whose links have been read (every page near the view). */
	linkAt(x: number, y: number): PageLink | null {
		const index = slotAt(this.#slots, x, y)
		const links = this.#links.get(index)
		const viewport = index >= 0 ? this.#viewportAt(index) : null
		if (!links || !viewport) return null
		const slot = this.#slots[index]
		const [ux, uy] = viewport.convertToPdfPoint(x - slot.x, y - slot.y)
		const link = linkAt(links, ux, uy)
		return link ? { page: index + 1, link } : null
	}

	/** A user-space point on a page, in world units (for moving the view to a destination). */
	worldPoint(page: number, x: number | null, y: number | null): { x: number; y: number } | null {
		const index = page - 1
		const slot = this.#slots[index]
		const viewport = this.#viewportAt(index)
		if (!slot) return null
		if (!viewport) return { x: slot.x, y: slot.y }
		const [vx, vy] = viewport.convertToViewportPoint(x ?? 0, y ?? 0)
		return { x: x === null ? slot.x : slot.x + vx, y: y === null ? slot.y : slot.y + vy }
	}

	/** A page's text (read once, then kept): for find, and its text layer. */
	textContent(page: number): Promise<TextContent> {
		const index = page - 1
		let text = this.#texts.get(index)
		if (!text) {
			text = this.#page(index).then((p) => p.getTextContent())
			this.#texts.set(index, text)
		}
		return text
	}

	/** Marks find matches on their pages; the current one stands out. */
	setMarks(marks: PageMark[]): void {
		this.#marks = marks
		for (const [index, shown] of this.#shown) this.#drawMarks(index, shown)
	}

	/** Lets presses through to the text layers, so text can be selected (the "select text" tool). */
	setTextSelection(on: boolean): void {
		this.#textSelection = on
		this.#root?.toggleClass('is-selecting-text', on)
	}

	mount(el: HTMLElement): void {
		const doc = el.ownerDocument
		this.#root = el.createDiv({ cls: 'oxidian-pdf-pages' })
		this.#root.toggleClass('is-selecting-text', this.#textSelection)
		this.#world = this.#root.createDiv({ cls: 'oxidian-pdf-world' })
		const svg = doc.createElementNS(svgNs, 'svg')
		svg.setAttribute('class', 'oxidian-pdf-filters')
		svg.setAttribute('aria-hidden', 'true')
		this.#filter = doc.createElementNS(svgNs, 'filter')
		this.#filter.id = this.#filterId
		this.#filter.setAttribute('color-interpolation-filters', 'sRGB')
		svg.appendChild(this.#filter)
		this.#root.appendChild(svg)
		this.#applyLook()
		this.#update(true)
	}

	view(camera: Camera, size: { width: number; height: number }): void {
		const zoomed = camera.zoom !== this.#camera.zoom
		this.#camera = { ...camera }
		this.#size = { ...size }
		if (this.#world) this.#world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`
		this.#update(!zoomed)
	}

	unmount(): void {
		if (this.#timer !== null) window.clearTimeout(this.#timer)
		this.#timer = null
		this.#running?.task.cancel()
		this.#running = null
		for (const index of [...this.#shown.keys()]) this.#hide(index)
		this.#root?.remove()
		this.#root = this.#world = null
		this.#filter = null
	}

	/** Drawing settings for this device. */
	get #budget() {
		return this.options.mobile ? { pixels: 4_194_304, margin: 0.5 } : { pixels: 16_777_216, margin: 1 }
	}

	#pixelRatio(): number {
		return this.#root?.ownerDocument.defaultView?.devicePixelRatio ?? 1
	}

	#page(index: number): Promise<PdfPage> {
		let page = this.#pages.get(index)
		if (!page) {
			page = this.doc.getPage(index + 1)
			this.#pages.set(index, page)
			// A page that failed to load is asked for again next time.
			page.catch(() => this.#pages.delete(index))
		}
		return page
	}

	/** Viewports at scale 1 (world units) by page, kept once a page has loaded. */
	#viewports = new Map<number, PageViewport>()

	#viewportAt(index: number): PageViewport | null {
		return this.#viewports.get(index) ?? null
	}

	#rotationOf(page: PdfPage, index: number): number {
		return (((page.rotate + (this.#rotations[index] ?? 0)) % 360) + 360) % 360
	}

	/** Shows the pages near the view, hides the far ones, and draws what's missing (at once, or once still). */
	#update(now: boolean): void {
		if (!this.#world || !this.#size.width) return
		const range = viewRange(this.#camera, this.#size, this.#budget.margin)
		const near = new Set(pagesIn(this.#slots, range))
		for (const index of [...this.#shown.keys()]) if (!near.has(index)) this.#hide(index)
		for (const index of near) if (!this.#shown.has(index)) this.#show(index)

		const current = currentSlot(this.#slots, this.#camera, this.#size)
		if (current !== this.#current && current >= 0) {
			this.#current = current
			this.options.onPage?.(current + 1)
		}

		if (this.#running && !near.has(this.#running.job.index)) this.#running.task.cancel()
		this.#dropFarTiles()
		if (this.#timer !== null) window.clearTimeout(this.#timer)
		this.#timer = window.setTimeout(
			() => {
				this.#timer = null
				this.#pump()
			},
			now ? 0 : 150
		)
	}

	#show(index: number): void {
		const slot = this.#slots[index]
		if (!this.#world || !slot) return
		const el = this.#world.createDiv({ cls: 'oxidian-pdf-page', attr: { 'data-page': String(index + 1) } })
		Object.assign(el.style, { left: `${slot.x}px`, top: `${slot.y}px`, width: `${slot.w}px`, height: `${slot.h}px` })
		const shown: ShownPage = { el, canvases: new Map(), text: null, marks: el.createDiv({ cls: 'oxidian-pdf-marks' }) }
		this.#shown.set(index, shown)
		this.#prepare(index, shown).catch((error: unknown) => {
			// A page that left while it was being prepared cancels its text layer: expected.
			if (this.#shown.get(index) === shown) console.error(`[Oxidian] PDFs: page ${index + 1}'s text and links could not be read`, error)
		})
	}

	/** Once the page is loaded: its viewport, links and text layer. */
	async #prepare(index: number, shown: ShownPage): Promise<void> {
		const page = await this.#page(index)
		if (this.#shown.get(index) !== shown) return
		this.#viewports.set(index, page.getViewport({ scale: 1, rotation: this.#rotationOf(page, index) }))
		this.#drawMarks(index, shown)
		if (!this.#links.has(index)) this.#links.set(index, linksOf(await page.getAnnotations({ intent: 'display' })))
		const content = await this.textContent(index + 1)
		if (this.#shown.get(index) !== shown || shown.text) return
		const el = shown.el.createDiv({ cls: 'textLayer oxidian-pdf-text' })
		const task = new this.lib.TextLayer({ textContentSource: content, container: el, viewport: this.#viewports.get(index)! })
		shown.text = { el, task }
		await task.render()
	}

	#hide(index: number): void {
		const shown = this.#shown.get(index)
		if (!shown) return
		this.#shown.delete(index)
		for (const { canvas, pictures } of shown.canvases.values()) release(canvas, pictures)
		shown.text?.task.cancel()
		shown.el.remove()
	}

	/** The canvases each shown page should have now: at the scale for this zoom, its tiles near the view. */
	#wanted(index: number): { scale: number; canvases: { key: string; tile: Tile | null }[] } {
		const range = viewRange(this.#camera, this.#size, this.#budget.margin)
		const slot = this.#slots[index]
		const scale = renderScale(this.#camera.zoom, this.#pixelRatio(), slot, this.#budget.pixels)
		if (this.#camera.zoom <= tileAboveZoom) return { scale, canvases: [{ key: `${scale}:page`, tile: null }] }
		return { scale, canvases: tilesFor(slot, scale, range).map((tile) => ({ key: `${scale}:${tile.col},${tile.row}`, tile })) }
	}

	/** Tiles that scrolled away go; drawings at another scale stay until this scale has covered the page. */
	#dropFarTiles(): void {
		for (const [index, shown] of this.#shown) {
			const { scale, canvases } = this.#wanted(index)
			const keys = new Set(canvases.map((c) => c.key))
			for (const [key, drawn] of shown.canvases) {
				if (drawn.scale !== scale || keys.has(key)) continue
				release(drawn.canvas, drawn.pictures)
				shown.canvases.delete(key)
			}
		}
	}

	/** The canvases near the view that are missing at the scale they should be drawn at, nearest first. */
	#jobs(): Job[] {
		const range = viewRange(this.#camera, this.#size, this.#budget.margin)
		const centre = { x: range.x + range.w / 2, y: range.y + range.h / 2 }
		const jobs: Job[] = []
		for (const [index, shown] of this.#shown) {
			const slot = this.#slots[index]
			const { scale, canvases: wanted } = this.#wanted(index)
			for (const { key, tile } of wanted) {
				if (shown.canvases.has(key) || this.#failed.has(`${index}:${key}`)) continue
				const x = slot.x + (tile ? (tile.x + tile.w / 2) / scale : slot.w / 2)
				const y = slot.y + (tile ? (tile.y + tile.h / 2) / scale : slot.h / 2)
				jobs.push({ index, key, scale, tile, distance: Math.hypot(x - centre.x, y - centre.y) })
			}
		}
		return jobs.sort((a, b) => a.distance - b.distance)
	}

	/** Draws the next missing canvas, one at a time (PDF.js renders a page at a time anyway). */
	#pump(): void {
		if (this.#drawing || !this.#root) return
		const [job] = this.#jobs()
		if (!job) return
		this.#drawing = true
		this.#draw(job)
			.catch((error: unknown) => {
				// Cancelled renders (the page left) are expected; anything else is reported once and not retried.
				if ((error as { name?: string } | null)?.name === 'RenderingCancelledException') return
				this.#failed.add(`${job.index}:${job.key}`)
				console.error(`[Oxidian] PDFs: page ${job.index + 1} could not be drawn`, error)
			})
			.finally(() => {
				this.#drawing = false
				this.#running = null
				this.#pump()
			})
	}

	async #draw(job: Job): Promise<void> {
		const page = await this.#page(job.index)
		const shown = this.#shown.get(job.index)
		if (!shown || shown.canvases.has(job.key)) return
		const viewport = page.getViewport({ scale: job.scale, rotation: this.#rotationOf(page, job.index) })
		const canvas = (this.#root?.ownerDocument ?? document).createElement('canvas')
		canvas.width = job.tile ? job.tile.w : Math.ceil(viewport.width)
		canvas.height = job.tile ? job.tile.h : Math.ceil(viewport.height)
		const context = canvas.getContext('2d', { alpha: false })
		if (!context) throw new Error('No 2D canvas context')
		const task = page.render({ canvasContext: context, viewport, transform: job.tile ? [1, 0, 0, 1, -job.tile.x, -job.tile.y] : null, background: 'white', intent: 'display' })
		this.#running = { job, task }
		await task.promise
		this.#running = null
		canvas.className = 'oxidian-pdf-canvas'
		place(canvas, job)
		const pictures = this.#shown.get(job.index) === shown ? await this.#pictureOverlay(page, job, viewport, canvas) : null
		if (this.#shown.get(job.index) !== shown) {
			release(canvas, pictures)
			return
		}
		shown.el.insertBefore(canvas, shown.marks)
		if (pictures) shown.el.insertBefore(pictures, shown.marks)
		shown.canvases.set(job.key, { canvas, pictures, scale: job.scale })

		// This scale now covers what's in view: older drawings at other scales go.
		const stillMissing = this.#jobs().some((j) => j.index === job.index && j.scale === job.scale)
		if (!stillMissing) {
			for (const [key, drawn] of shown.canvases) {
				if (drawn.scale === job.scale) continue
				release(drawn.canvas, drawn.pictures)
				shown.canvases.delete(key)
			}
		}
	}

	/**
	 * The page's pictures drawn again over it, shown only in Theme mode (CSS) so they keep their colours; null
	 * when there are none, or the page is a scan (then the whole page takes the theme). Made in every mode, so
	 * switching to Theme mode needs no new drawing.
	 */
	async #pictureOverlay(page: PdfPage, job: Job, viewport: PageViewport, canvas: HTMLCanvasElement): Promise<HTMLCanvasElement | null> {
		if (!this.options.keepPictures) return null
		const facts = await this.#factsOf(job.index, page)
		if (facts.scanned || !facts.pictures.length) return null
		const overlay = canvas.ownerDocument.createElement('canvas')
		overlay.width = canvas.width
		overlay.height = canvas.height
		const context = overlay.getContext('2d')
		if (!context) return null
		const dx = job.tile ? -job.tile.x : 0
		const dy = job.tile ? -job.tile.y : 0
		context.beginPath()
		for (const rect of facts.pictures) {
			const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect)
			context.rect(Math.min(x1, x2) + dx, Math.min(y1, y2) + dy, Math.abs(x2 - x1), Math.abs(y2 - y1))
		}
		context.clip()
		context.drawImage(canvas, 0, 0)
		overlay.className = 'oxidian-pdf-pictures'
		place(overlay, job)
		return overlay
	}

	/** Where a page's pictures are, and whether it's a scan (then the whole page takes the theme). */
	#factsOf(index: number, page: PdfPage): Promise<PageFacts> {
		let facts = this.#facts.get(index)
		if (!facts) {
			facts = Promise.all([page.getOperatorList(), this.textContent(index + 1)]).then(([ops, text]) => {
				const pictures = pictureRects(ops.fnArray, ops.argsArray, this.lib.OPS)
				const [x1, y1, x2, y2] = page.view
				const pageArea = Math.abs((x2 - x1) * (y2 - y1))
				const textItems = text.items.filter((item) => typeof (item as { str?: unknown }).str === 'string' && (item as { str: string }).str.trim()).length
				// → TODO(pdf-integration): pdf-core's `core/paper.ts` isScannedPage (same summary shape).
				return { pictures, scanned: isScannedPage({ textItems, images: pictures.map(sizeOf), pageArea }) }
			})
			this.#facts.set(index, facts)
		}
		return facts
	}

	#drawMarks(index: number, shown: ShownPage): void {
		shown.marks.empty()
		const viewport = this.#viewportAt(index)
		if (!viewport) return
		for (const mark of this.#marks) {
			if (mark.page !== index + 1) continue
			for (const rect of mark.rects) {
				const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect)
				const el = shown.marks.createDiv({ cls: ['oxidian-pdf-mark', ...(mark.current ? ['is-current'] : [])] })
				Object.assign(el.style, { left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`, width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px` })
			}
		}
	}

	/** The filter and paper colour for the current mode and theme. */
	#applyLook(): void {
		if (!this.#root || !this.#filter) return
		const { mode, theme } = this.options
		const filter = paperFilter(mode, theme)
		this.#filter.replaceChildren()
		if (filter) {
			const doc = this.#filter.ownerDocument
			if (filter.matrix) {
				const matrix = doc.createElementNS(svgNs, 'feColorMatrix')
				matrix.setAttribute('type', 'matrix')
				matrix.setAttribute('values', filter.matrix.join(' '))
				this.#filter.appendChild(matrix)
			}
			const transfer = doc.createElementNS(svgNs, 'feComponentTransfer')
			for (const [i, channel] of ['feFuncR', 'feFuncG', 'feFuncB'].entries()) {
				const fn = doc.createElementNS(svgNs, channel)
				fn.setAttribute('type', 'linear')
				fn.setAttribute('slope', String(filter.slopes[i]))
				fn.setAttribute('intercept', String(filter.intercepts[i]))
				transfer.appendChild(fn)
			}
			this.#filter.appendChild(transfer)
		}
		this.#root.style.setProperty('--oxidian-pdf-filter', filter ? `url(#${this.#filterId})` : 'none')
		this.#root.style.setProperty('--oxidian-pdf-paper', cssColour(paperColour(mode, theme)))
		this.#root.dataset.mode = mode
	}
}

/** Puts a canvas at its place on its page: the whole page, or its tile (world units). */
function place(canvas: HTMLCanvasElement, job: Job): void {
	if (!job.tile) {
		Object.assign(canvas.style, { left: '0', top: '0', width: '100%', height: '100%' })
		return
	}
	const { x, y, w, h } = job.tile
	Object.assign(canvas.style, { left: `${x / job.scale}px`, top: `${y / job.scale}px`, width: `${w / job.scale}px`, height: `${h / job.scale}px` })
}

/** Removes canvases and gives their memory back at once (a detached canvas keeps it until collected). */
function release(canvas: HTMLCanvasElement, pictures: HTMLCanvasElement | null): void {
	for (const c of [canvas, pictures]) {
		if (!c) continue
		c.width = c.height = 0
		c.remove()
	}
}
