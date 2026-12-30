import { newId } from '../../drawings/model'
import type { PageViewport, PdfDocument, PdfJsLib } from '../render/pdfjs-types'
import type { PdfViewContext } from '../view/extensions'
import type { OpenedPdf } from '../view/opened-pdf.svelte'
import { watch } from '../view/watch.svelte'
import { fieldChange, formWidgets, sameFields, storedFields, storedFor, valueFrom, type WidgetData } from './values'
import { holdsWork } from '../../../shared/held-work'

/*
	──────────────────────────────
	   Form fields, filled in place
	──────────────────────────────
	The PDF's own form fields as HTML controls over the pages (design → The PDF's own links, forms and
	annotations), drawn by PDF.js's annotation layer for the pages near the view. What's typed is kept in the
	companion note (`values.ts`); the PDF itself is never changed.

	The overlay lives INSIDE the drawing editor's root, above its canvas and under its controls:
	→ KEY: keys typed into a field reach the editor's own `onKeyDown`, whose `inField` guard leaves them to the
	  field (it only covers fields inside the root). The PDF view's bare keys (Z, U) skip inputs (`bareKey`).
	→ KEY: the editor root is a size container (a stacking context), so an overlay beside it would cover the
	  toolbar; inside it, `z-index: 1` sits over the canvas and under the controls (`z-index: 3`).
	→ NOTE: fields take presses only while the select tool is in use: drawing with the pen goes across them.
	→ NOTE: the page's canvas still draws each field as the PDF last saved it, so the controls are opaque
	  white, and take the page's own look (`--oxidian-pdf-filter`, copied from the pages) so they match it.
	→ GOTCHA: the wheel over a field would stop at it (the editor pans and zooms on its canvas): it's passed on.
	→ NOTE: only a change to the companion's FIELD values draws the fields again (each stroke saved would redraw
	  every shown page's fields otherwise), and a field whose value went is given the PDF's own back: the
	  overlay's storage outlives the companion's values.
*/

/** PDF.js's annotation layer, as far as this uses it (`pdfjsLib.AnnotationLayer`). */
interface AnnotationLayerLike {
	render(params: Record<string, unknown>): Promise<void>
}

/** PDF.js's library with its annotation layer (not in `PdfJsLib`: only this uses it). */
export type FormsLib = PdfJsLib & { AnnotationLayer?: new (options: Record<string, unknown>) => AnnotationLayerLike }

/** PDF.js's storage of values typed into its form controls, by widget id. */
interface AnnotationStorageLike {
	/** The widget's entry merged into `defaultValue` (which is returned), or `defaultValue` when it has none. */
	getValue(key: string, defaultValue: Record<string, unknown>): { value?: unknown }
	/** Merges `value` into the widget's entry. */
	setValue(key: string, value: Record<string, unknown>): void
	/** Forgets the widget's entry: its control shows the PDF's own value (`fieldValue`) again. */
	remove(key: string): void
}

/** What PDF.js's annotation elements ask of the viewer's link service; nothing here follows links. */
const noLinks = {
	eventBus: null,
	externalLinkEnabled: false,
	isInPresentationMode: false,
	getDestinationHash: () => '#',
	getAnchorUrl: () => '#',
	addLinkAttributes: () => {},
	goToDestination: async () => {},
	executeNamedAction: () => {},
	executeSetOCGState: async () => {}
}

/** How far around the view pages get their fields ready, as a share of the view's size. */
const nearShare = 0.5
/** How long typing in a text field waits before its value is kept (each keystroke would be a change). */
const typingMs = 400

/** One page's fields: its section in the overlay's world, and its widgets by id. */
interface ShownPage {
	/** The page's element in the overlay's world, holding PDF.js's annotation layer. */
	section: HTMLElement
	/** The page's form widgets, by their id (the controls' `data-element-id`). */
	widgets: Map<string, WidgetData>
	/** The page's turn its layer was drawn for. */
	rotation: number
}

/** The form-field overlay of one PDF view (see the file's notes). */
export class FormsOverlay {
	/** The view the overlay is in. */
	#ctx: PdfViewContext
	/** Obsidian's PDF.js, with its annotation layer. */
	#lib: FormsLib
	/** The overlay's element, over the editor's canvas: as big as the view, it clips the fields. */
	#container: HTMLElement
	/** The pages' world, moved and scaled with the camera: page sections are placed in it in world units. */
	#world: HTMLElement
	/** The PDF shown; null while none is. */
	#pdf: OpenedPdf | null = null
	/** The values PDF.js's controls show and take (the overlay's own: `storageFor`); null while no PDF is shown. */
	#storage: AnnotationStorageLike | null = null
	/** The field values the companion held when last seen: a change to anything else draws nothing again. */
	#fields: ReturnType<typeof storedFields> = new Map()
	/** The pages whose fields are drawn now, by page number. */
	#shown = new Map<number, ShownPage>()
	/** Pages being read or drawn now. */
	#busy = new Set<number>()
	/** Pages without fields: never read again for this PDF. */
	#empty = new Set<number>()
	/** The frame placing waits for (`requestAnimationFrame`); 0 when none is asked for. */
	#frame = 0
	/** A text field typed in, whose value is kept once the typing pauses (`typingMs`), on leaving it, or closing. */
	#typing: { timer: number; id: string; page: number } | null = null
	/** Stops following the open PDF's companion. */
	#unfollow: (() => void) | null = null
	/** The pages' element whose look is followed. */
	#look: { pages: HTMLElement; observer: MutationObserver } | null = null
	/** Stop what the overlay follows: the view's state and its own listeners. */
	#offs: (() => void)[] = []

	/**
	 * Puts the overlay into a view's editor and follows the view: the PDF open, the camera, the pages' places and
	 * the tool in use (fields take presses only with the select tool).
	 * @param lib - Obsidian's PDF.js; must have its `AnnotationLayer` (`register.ts` checks)
	 * @param follow - follows reactive state (`watch`); a test gives its own
	 */
	constructor(ctx: PdfViewContext, lib: FormsLib, follow: typeof watch = watch) {
		this.#ctx = ctx
		this.#lib = lib
		const root = ctx.el.querySelector<HTMLElement>('.oxidian-drawing-editor') ?? ctx.el
		this.#container = root.createDiv({ cls: 'oxidian-pdf-forms' })
		this.#world = this.#container.createDiv({ cls: 'oxidian-pdf-forms-world' })
		this.#listen()
		this.#offs.push(
			holdsWork('a field of a form', () => this.#typing !== null),
			follow(
				() => ctx.pdf,
				(pdf) => this.#open(pdf)
			),
			follow(
				() => ctx.session.camera,
				() => this.#placeSoon()
			),
			// (A new layout or turn moves the pages, not the camera.)
			follow(
				() => ctx.pagesPlaced,
				() => this.#placeSoon()
			),
			follow(
				() => ctx.session.activeTool,
				(tool) => this.#container.toggleClass('is-filling', tool === 'select')
			)
		)
	}

	/** Removes the overlay and stops following the view; a value being typed is kept first. */
	destroy(): void {
		this.#keepTyped()
		this.#unfollow?.()
		this.#unfollow = null
		this.#look?.observer.disconnect()
		for (const off of this.#offs) off()
		this.#offs = []
		cancelAnimationFrame(this.#frame)
		this.#container.remove()
	}

	// ── The PDF, its values and its look ────────────────────────────────────────────────────────────

	/** Shows another PDF's fields (or none): the old one's are taken away, a value being typed kept first. */
	#open(pdf: OpenedPdf | null): void {
		this.#keepTyped()
		this.#clear()
		this.#unfollow?.()
		this.#unfollow = null
		this.#pdf = pdf
		this.#empty.clear()
		this.#storage = pdf ? storageFor(pdf.doc) : null
		if (!pdf) return
		this.#fields = storedFields(pdf.store.companion.annotations)
		// Values changed elsewhere (another device, the note edited, undo): the controls show them again.
		this.#unfollow = pdf.store.subscribe((companion, origin) => {
			const fields = storedFields(companion.annotations)
			const changed = !sameFields(fields, this.#fields)
			this.#fields = fields
			if (changed && origin !== this) this.#redraw()
		})
		this.#placeSoon()
	}

	/**
	 * Takes the pages' look (Theme colours, Sepia), which the page layer sets on its own element, and follows
	 * it. Looked for on every placing: the page layer's element comes and goes with the PDF.
	 */
	#followLook(): void {
		const pages = this.#ctx.el.querySelector<HTMLElement>('.oxidian-pdf-pages')
		if (!pages || pages === this.#look?.pages) return
		this.#look?.observer.disconnect()
		const copy = () => this.#container.style.setProperty('--oxidian-pdf-filter', getComputedStyle(pages).getPropertyValue('--oxidian-pdf-filter') || 'none')
		copy()
		const observer = new MutationObserver(copy)
		observer.observe(pages, { attributes: true, attributeFilter: ['style', 'data-mode'] })
		this.#look = { pages, observer }
	}

	// ── Which pages show their fields ───────────────────────────────────────────────────────────────

	/** Places the fields at the next frame (once, however often it's asked before then). */
	#placeSoon(): void {
		if (this.#frame) return
		this.#frame = requestAnimationFrame(() => {
			this.#frame = 0
			this.#place()
		})
	}

	/** Moves the overlay with the camera, and shows the fields of the pages near the view. */
	#place(): void {
		const pdf = this.#pdf
		const { camera } = this.#ctx.session
		this.#world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`
		if (!pdf) return
		this.#followLook()
		const width = this.#container.clientWidth / camera.zoom
		const height = this.#container.clientHeight / camera.zoom
		const near = {
			x: -camera.x / camera.zoom - width * nearShare,
			y: -camera.y / camera.zoom - height * nearShare,
			w: width * (1 + 2 * nearShare),
			h: height * (1 + 2 * nearShare)
		}
		const wanted = new Set<number>()
		pdf.arrangement.slots.forEach((slot, index) => {
			const box = slot.page
			const overlaps = box.x < near.x + near.w && box.x + box.w > near.x && box.y < near.y + near.h && box.y + box.h > near.y
			if (overlaps) wanted.add(index + 1)
		})
		for (const [page, shown] of this.#shown) {
			// (A page holding the field being typed in stays, wherever it went.)
			if (wanted.has(page) || this.#focusedIn(shown)) continue
			shown.section.remove()
			this.#shown.delete(page)
		}
		for (const page of wanted) {
			const shown = this.#shown.get(page)
			if (shown) this.#position(page, shown)
			else if (!this.#empty.has(page) && !this.#busy.has(page)) void this.#show(page, pdf)
		}
	}

	/** Puts a page's section on its slot; draws it again if the view turned since. */
	#position(page: number, shown: ShownPage): void {
		const pdf = this.#pdf
		const slot = pdf?.arrangement.slots[page - 1]
		if (!pdf || !slot) return
		const { x, y, w, h } = slot.page
		Object.assign(shown.section.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` })
		if (shown.rotation !== turnOf(pdf, page) && !this.#focusedIn(shown)) {
			shown.section.remove()
			this.#shown.delete(page)
			this.#placeSoon()
		}
	}

	/** Reads a page's fields and draws them with PDF.js's annotation layer, showing the values kept. */
	async #show(page: number, pdf: OpenedPdf): Promise<void> {
		const Layer = this.#lib.AnnotationLayer
		if (!Layer || !this.#storage) return
		this.#busy.add(page)
		try {
			const pdfPage = await pdf.doc.getPage(page)
			const widgets = formWidgets((await pdfPage.getAnnotations({ intent: 'display' })) as unknown as WidgetData[])
			// (Another PDF opened while this one was read.)
			if (this.#pdf !== pdf) return
			if (!widgets.length) {
				this.#empty.add(page)
				return
			}
			const stored = storedFields(pdf.store.companion.annotations)
			for (const widget of widgets) {
				const value = stored.get(widget.fieldName!)?.value
				// (A value gone from the companion would still show from the storage: the PDF's own shows instead.)
				if (value === undefined) this.#storage.remove(widget.id)
				else this.#storage.setValue(widget.id, storedFor(widget, value))
			}
			const rotation = turnOf(pdf, page)
			const viewport = pdfPage.getViewport({ scale: 1, rotation })
			const section = this.#world.createDiv({ cls: 'oxidian-pdf-form-page', attr: { 'data-page': String(page) } })
			const div = section.createDiv({ cls: 'annotationLayer' })
			const shown: ShownPage = { section, widgets: new Map(widgets.map((w) => [w.id, w])), rotation }
			this.#shown.get(page)?.section.remove()
			this.#shown.set(page, shown)
			this.#position(page, shown)
			await new Layer({ div, page: pdfPage, viewport, accessibilityManager: null, annotationCanvasMap: null, annotationEditorUIManager: null, structTreeLayer: null }).render(
				layerParams(widgets, viewport, this.#storage)
			)
		} catch (error) {
			// One page's fields failing leaves the page (and the others' fields) as they are.
			console.error(`[Oxidian] PDF forms: page ${page}'s fields could not be shown`, error)
		} finally {
			this.#busy.delete(page)
		}
	}

	/** Draws the shown pages' fields again (their values changed elsewhere), but not the one being typed in. */
	#redraw(): void {
		for (const [page, shown] of this.#shown) {
			if (this.#focusedIn(shown)) continue
			shown.section.remove()
			this.#shown.delete(page)
		}
		this.#placeSoon()
	}

	/** Whether the person is in one of a page's fields (it isn't drawn again or taken away under them). */
	#focusedIn(shown: ShownPage): boolean {
		return shown.section.contains(this.#container.ownerDocument.activeElement)
	}

	/** Takes every page's fields away. */
	#clear(): void {
		for (const shown of this.#shown.values()) shown.section.remove()
		this.#shown.clear()
	}

	// ── Values typed in ─────────────────────────────────────────────────────────────────────────────

	/** Hears the controls: a change is kept at once, typing in a text field once it pauses; the wheel goes on. */
	#listen(): void {
		const container = this.#container
		const changed = (e: Event, typing: boolean) => {
			const found = this.#widgetOf(e.target)
			if (!found) return
			if (typing && found.widget.fieldType === 'Tx') return this.#typeLater(found.widget.id, found.page)
			this.#keep(found.widget.id, found.page)
		}
		const input = (e: Event) => changed(e, true)
		const change = (e: Event) => changed(e, false)
		const focusOut = () => this.#keepTyped()
		// The editor pans and zooms on its canvas: the wheel over a field goes there too.
		const wheel = (e: WheelEvent) => {
			const canvas = this.#ctx.el.querySelector('.oxidian-drawing-canvas')
			if (!canvas || !(e.target instanceof Element) || !e.target.closest('section')) return
			e.preventDefault()
			canvas.dispatchEvent(new WheelEvent('wheel', e))
		}
		container.addEventListener('input', input)
		container.addEventListener('change', change)
		container.addEventListener('focusout', focusOut)
		container.addEventListener('wheel', wheel, { passive: false })
		this.#offs.push(() => {
			container.removeEventListener('input', input)
			container.removeEventListener('change', change)
			container.removeEventListener('focusout', focusOut)
			container.removeEventListener('wheel', wheel)
		})
	}

	/** The widget a control belongs to, and its page. */
	#widgetOf(target: EventTarget | null): { widget: WidgetData; page: number } | null {
		const el = target instanceof Element ? target.closest('[data-element-id]') : null
		const id = el?.getAttribute('data-element-id')
		if (!id) return null
		for (const [page, shown] of this.#shown) {
			const widget = shown.widgets.get(id)
			if (widget) return { widget, page }
		}
		return null
	}

	/** Keeps a text field's value once the typing pauses; another field typed in keeps the first one's now. */
	#typeLater(id: string, page: number): void {
		if (this.#typing && this.#typing.id !== id) this.#keepTyped()
		if (this.#typing) window.clearTimeout(this.#typing.timer)
		this.#typing = { id, page, timer: window.setTimeout(() => this.#keepTyped(), typingMs) }
	}

	/** Keeps a text value still waiting for the typing to pause. */
	#keepTyped(): void {
		const typing = this.#typing
		if (!typing) return
		window.clearTimeout(typing.timer)
		this.#typing = null
		this.#keep(typing.id, typing.page)
	}

	/** Keeps a widget's value (as PDF.js stored it) in the companion; a refusal (read-only) is said, once. */
	#keep(id: string, page: number): void {
		const pdf = this.#pdf
		const widget = this.#shown.get(page)?.widgets.get(id)
		if (!pdf || !widget?.fieldName || !this.#storage) return
		// (PDF.js merges what it holds into the default given, so it must be an object.)
		const value = valueFrom(widget, this.#storage.getValue(id, {}))
		if (value === undefined) return
		const change = fieldChange(pdf.store.companion, widget.fieldName, value, page, () => newId())
		if (change.kind === 'none') return
		const kept = change.kind === 'add' ? pdf.store.add(change.field, this) : pdf.store.update(change.id, { value: change.value }, this)
		if (!kept) this.#ctx.refused()
	}
}

/** The page's turn on screen: its own `/Rotate` and the view's (which a page may have of its own). */
function turnOf(pdf: OpenedPdf, page: number): number {
	return ((pdf.geometries[page - 1]?.rotate ?? 0) + (pdf.turns?.[page - 1] ?? pdf.rotation ?? 0)) % 360
}

/**
 * A storage of the overlay's own, so values shown here never reach the document PDF.js shares with other
 * views and embeds (its `annotationStorage` is made by the same class).
 */
function storageFor(doc: PdfDocument): AnnotationStorageLike | null {
	const shared = (doc as PdfDocument & { annotationStorage?: AnnotationStorageLike }).annotationStorage
	if (!shared) return null
	const Storage = shared.constructor as new () => AnnotationStorageLike
	try {
		return new Storage()
	} catch (error) {
		console.error('[Oxidian] PDF forms: a storage of its own could not be made; the document’s is used', error)
		return shared
	}
}

/** What PDF.js's annotation layer is drawn with: the widgets only, as forms, without scripts or links. */
function layerParams(widgets: WidgetData[], viewport: PageViewport, storage: AnnotationStorageLike): Record<string, unknown> {
	return { annotations: widgets, viewport, linkService: noLinks, renderForms: true, annotationStorage: storage, enableScripting: false, hasJSActions: false, fieldObjects: null, imageResourcesPath: '' }
}
