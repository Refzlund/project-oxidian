import { EditorView } from '@codemirror/view'
import { Component, Menu, Notice, setIcon, type TFile } from 'obsidian'
import type { EmbedContext } from '../../../shared/embeds'
import { parseTarget } from '../core/link'
import { embedLayers, type Annotation, type EmbedLayer, type PdfTarget, type UserRect } from '../core/types'
import { pageEdges } from '../render/glyph-edges'
import { matchRects, pageText, placeRuns, selectionRange } from '../render/page-text'
import { readGeometries, PdfPasswordCancelled, TooManyPdfsOpen } from '../render/pdfjs'
import { displaySize } from '../core/coords'
import type { EmbedTexts } from '../text-values/embeds'
import { pageMarks } from './layers'
import { lookFilter, type EmbedLook } from './look'
import { isCancelled, PagePicture } from './picture'
import { centredScroll, embedPlan, layerNames, locateEmbed, passageBoxes, percentOf, replaceEmbedSubpath, shownLayers, toggledLayers, withLayers, type EmbedHint, type EmbedPassage, type EmbedPlan } from './plan'
import { sectionHint } from './section-tags'
import type { OpenedPdf, PdfChange, PdfEmbeds } from './service'

/*
	──────────────────────────────
	     `![[Paper.pdf#…]]` embeds
	──────────────────────────────
	Oxidian's embed of a PDF (design → Rectangles, pages and page ranges), drawn for Reading view, Live Preview,
	hover previews and Canvas file cards through the wrapped `pdf` embed creator (`shared/embeds.ts`):
	- a region (`#page=3&rect=…`): exactly that part of the page, at its actual size (or `|N` wide), sharp;
	- one page (`#page=3`): the page, as wide as the note (or `|N`);
	- a range or list (`#page=3-5`, `#page=3,5,9-11`) or the whole PDF: a box scrolling through its pages,
	  `&height=` tall or one page tall, drawing only the pages near its view;
	- a passage (`#…&id=`, `#page=3&selection=`): its page with the passage marked, and in a hover preview
	  scrolled to it (`plan.ts` `embedPlan`).
	Annotations are drawn over the pages by layer (`&annotations=`, else the `embedLayers` setting for the embed's kind), follow the
	companion note live, and the right-click menu switches layers by rewriting the link in the note.

	→ KEY: the pencil puts the PDF view's editor in the picture's place (`PdfEmbeds.editInPlace`), limited to
	  the embed's pages and fitted to its region, until Done or Escape; it writes through the companion store a
	  view of the PDF shares. The picture itself only reads the note, and follows what the editor saved.
	→ GOTCHA: the embed's link is found in its note by Live Preview's position, or by Reading view's section
	  line (tagged on the embed by `register.ts`), never guessed between identical links. In Canvas, layer
	  changes last until the card is drawn again: the card's subpath is the canvas's own to save.
*/

/** Points to CSS pixels at actual size (96 dpi; a point is 1/72 inch). */
const actualSize = 96 / 72

/** What Obsidian passes an embed creator, beyond the container (see `shared/embeds.ts`). */
type Context = EmbedContext & { sourcePath?: string; linktext?: string }

export class PdfEmbed extends Component {
	readonly containerEl: HTMLElement
	#box: HTMLDivElement
	#status: HTMLDivElement
	#target: PdfTarget
	/** Layers shown now: the link's, or toggled here when the link couldn't be rewritten. */
	#layers: Set<EmbedLayer>
	#opened: OpenedPdf | null = null
	#plan: EmbedPlan | null = null
	#annotations: Annotation[] = []
	/** What the text boxes and shape labels say, while a document is open. */
	#texts: EmbedTexts | null = null
	#look: EmbedLook
	#filter: ReturnType<typeof lookFilter>
	/** The pictures shown, by their page's index in the plan. */
	#pictures = new Map<number, PagePicture>()
	/** In a scrolling box, the pages near its view (the only ones holding canvases). */
	#near = new Set<number>()
	#teardown: (() => void)[] = []
	#loads = 0
	#started = false
	/** Between `onload` and `onunload`. */
	#alive = false
	/** The editor in the picture's place, while the embed is edited there. */
	#editing: { el: HTMLElement; editor: { close(): Promise<void> } } | null = null
	#resizeTimer: number | null = null

	constructor(
		private embeds: PdfEmbeds,
		private ctx: Context,
		private file: TFile,
		private subpath: string
	) {
		super()
		this.containerEl = ctx.containerEl
		this.containerEl.addClass('oxidian-pdf-embed')
		this.#target = parseTarget(subpath)
		this.#layers = shownLayers(this.#target, embeds.layersSettingFor(this.#target))
		this.#filter = lookFilter(this.containerEl.ownerDocument)
		this.#look = embeds.look(this.containerEl, file.path)
		this.#filter.update(this.#look)
		this.#box = this.containerEl.createDiv({ cls: 'oxidian-pdf-embed-box' })
		this.#box.appendChild(this.#filter.el)
		this.#status = this.containerEl.createDiv({ cls: 'oxidian-pdf-embed-status' })
		this.#addActions()
	}

	onload(): void {
		this.#alive = true
		this.register(this.embeds.watch(this.file.path, (change) => this.#changed(change)))
		this.register(
			this.embeds.onLook(this.file.path, () => {
				this.#look = this.embeds.look(this.containerEl, this.file.path)
				this.#filter.update(this.#look)
				for (const picture of this.#pictures.values()) picture.setLook(this.#look)
			})
		)
		this.registerDomEvent(this.containerEl, 'contextmenu', (e) => this.#menu(e))
		const resize = new ResizeObserver(() => this.#resized())
		resize.observe(this.#box)
		this.register(() => resize.disconnect())
		// Asked for the file before it was loaded (no host does that today): drawn now.
		if (this.#started && !this.#opened) void this.#open()
	}

	/** Obsidian asks for the file to be drawn (again, after a change Obsidian noticed itself). */
	async loadFile(): Promise<void> {
		if (this.#started) return
		this.#started = true
		if (this.#alive) await this.#open()
	}

	onunload(): void {
		this.#alive = false
		void this.#done()
		this.#close()
		if (this.#resizeTimer !== null) window.clearTimeout(this.#resizeTimer)
	}

	/* ── Opening ─────────────────────────────────────────────────────────── */

	async #open(): Promise<void> {
		const load = ++this.#loads
		const current = () => load === this.#loads && this.#alive
		this.#close()
		if (this.embeds.waitingForDownload(this.file)) {
			this.#say('This PDF isn’t on this device yet. It’s downloading…')
			return
		}
		let opened: OpenedPdf
		try {
			opened = await this.embeds.open(this.file)
		} catch (error) {
			if (!current()) return
			if (error instanceof PdfPasswordCancelled) this.#say('This PDF is protected by a password.', ['Open it to unlock', () => this.#openHere(false)])
			else if (error instanceof TooManyPdfsOpen) this.#say(error.message, ['Try again', () => void this.#open()])
			else {
				console.error(`[Oxidian] PDFs: ${this.file.path} could not be opened for its embed`, error)
				this.#say(`This PDF couldn’t be shown: ${error instanceof Error ? error.message : String(error)}`)
			}
			return
		}
		if (!current()) {
			opened.release()
			return
		}
		this.#opened = opened
		const annotations = await this.#readAnnotations()
		if (!current()) return
		this.#texts = this.embeds.values?.follow(opened.doc, this.file.path, () => this.#redrawMarks()) ?? null
		this.#take(annotations)
		// `|N`: Live Preview sets the size only after making the embed, so it's read now, not when made. Obsidian
		// passes it as the embed's `width`, or only as its `alt` text (as the drawing and sheet embeds read it).
		const size = /^\s*(\d+)(?:\s*x\s*\d+)?\s*$/.exec(this.containerEl.getAttribute('alt') ?? '')
		const width = Number(this.containerEl.getAttribute('width')) || (size ? Number(size[1]) : 0)
		this.#box.style.width = width > 0 ? `${width}px` : ''
		const plan = embedPlan(this.#target, opened.doc.numPages, this.#annotations)
		this.#plan = plan
		this.#say(null)
		if (plan.kind === 'region') void this.#showOne(plan.page, plan.rect, true)
		else if (!plan.pages.length) this.#say(`This PDF has ${opened.doc.numPages} pages: the page this embed shows isn’t in it.`)
		else if (!plan.scroll) void this.#showOne(plan.pages[0], null, false).then(() => plan.passage && this.#markPassage(plan.passage))
		else this.#showPages(plan.pages)
	}

	/** Lets go of the document and everything drawn from it. */
	#close(): void {
		for (const picture of this.#pictures.values()) picture.destroy()
		this.#pictures.clear()
		this.#near.clear()
		for (const stop of this.#teardown.splice(0)) stop()
		this.#texts?.stop()
		this.#texts = null
		this.#box.querySelectorAll(':scope > :not(svg)').forEach((el) => el.remove())
		this.#opened?.release()
		this.#opened = null
		this.#plan = null
	}

	async #readAnnotations(): Promise<Annotation[]> {
		try {
			return await this.embeds.annotations(this.file)
		} catch (error) {
			// (Recovered: the pages show without their annotations, and the next change of the note tries again.)
			console.error(`[Oxidian] PDFs: the annotations of ${this.file.path} could not be read for its embed`, error)
			return []
		}
	}

	/** Takes the annotations as just read, before they're drawn. */
	#take(annotations: Annotation[]): void {
		this.#annotations = annotations
		this.#texts?.update(annotations)
	}

	#changed(change: PdfChange): void {
		if (!this.#started) return
		if (change === 'pdf') {
			void this.#open()
			return
		}
		void this.#readAnnotations().then((annotations) => {
			this.#take(annotations)
			this.#redrawMarks()
		})
	}

	/* ── Drawing ─────────────────────────────────────────────────────────── */

	/** A region, or one page: a single picture, as wide as the note (a region at its actual size), or `|N`. */
	async #showOne(page: number, rect: [number, number, number, number] | null, region: boolean): Promise<void> {
		const opened = this.#opened
		if (!opened) return
		const holder = this.#box.createDiv({ cls: ['oxidian-pdf-embed-single', region ? 'is-region' : 'is-page'] })
		const picture = this.#picture(holder, 0, page, rect)
		const size = await this.#load(picture, holder)
		if (this.#opened !== opened || size === 'failed') return
		if (!size) {
			this.#say(`The region this embed shows isn’t on page ${page}.`)
			return
		}
		holder.style.aspectRatio = `${size.w} / ${size.h}`
		if (region && !this.#box.style.width) holder.style.width = `${size.w * actualSize}px`
		this.#drawMarks(0, page)
		this.#render(0)
	}

	/** Several pages: a scrolling box, one page tall unless the link gives `&height=`; pages near its view drawn. */
	#showPages(pages: number[]): void {
		const opened = this.#opened
		if (!opened) return
		const scroller = this.#box.createDiv({ cls: 'oxidian-pdf-embed-scroller', attr: { tabindex: '0', 'aria-label': `${this.file.basename}, ${pages.length} pages` } })
		// (A set height, or one page tall: CSS stands in a letter page until the PDF's first page is read.)
		if (this.#target.height) Object.assign(scroller.style, { height: `${this.#target.height}px`, aspectRatio: 'auto' })
		const list = scroller.createDiv({ cls: 'oxidian-pdf-embed-pages' })
		const slots = pages.map((page) => list.createDiv({ cls: 'oxidian-pdf-embed-slot', attr: { 'data-page': String(page) } }))

		// Every page's shape, page 1's standing in until each is read (a 1,000-page PDF opens at once).
		void readGeometries(opened.doc, (geometries) => {
			if (this.#opened !== opened) return
			pages.forEach((page, i) => {
				const size = displaySize(geometries[page - 1] ?? geometries[0])
				slots[i].style.aspectRatio = `${size.w} / ${size.h}`
				if (i === 0 && !this.#target.height) scroller.style.aspectRatio = `${size.w} / ${size.h}`
			})
		}).then(
			(stop) => this.#teardown.push(stop),
			(error: unknown) => console.error(`[Oxidian] PDFs: the pages of ${this.file.path} could not be measured`, error)
		)

		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const index = slots.indexOf(entry.target as HTMLDivElement)
					if (index < 0) continue
					if (entry.isIntersecting) {
						this.#near.add(index)
						void this.#showSlot(index, pages[index], slots[index])
					} else {
						this.#near.delete(index)
						this.#pictures.get(index)?.clear()
					}
				}
			},
			{ root: scroller, rootMargin: '100% 0px' }
		)
		for (const slot of slots) observer.observe(slot)
		this.#teardown.push(() => observer.disconnect())
	}

	/** A page of the scrolling box came near its view: drawn (made the first time). */
	async #showSlot(index: number, page: number, slot: HTMLDivElement): Promise<void> {
		const held = this.#pictures.get(index)
		if (held) {
			this.#render(index)
			return
		}
		const picture = this.#picture(slot, index, page, null)
		const size = await this.#load(picture, slot)
		if (!size || size === 'failed') return
		this.#drawMarks(index, page)
		// (It may have scrolled away while its page was read.)
		if (this.#near.has(index)) this.#render(index)
	}

	#picture(parent: HTMLElement, index: number, page: number, rect: [number, number, number, number] | null): PagePicture {
		const { lib, doc } = this.#opened!
		const picture = new PagePicture(parent, lib, doc, {
			page,
			region: rect,
			maxPixels: this.embeds.maxPixels,
			filter: this.#filter.css,
			imageUrl: (src) => this.embeds.imageUrl(src),
			text: (el) => this.#texts?.text(el) ?? el.text ?? '',
			// The comments system draws its pins here once it registers a layer; until then, nothing.
			comments: (group) => {
				const layer = this.embeds.commentLayer
				return layer && this.#layers.has('comments') ? layer(this.file.path, page, group) : null
			}
		})
		picture.setLook(this.#look)
		this.#pictures.set(index, picture)
		return picture
	}

	/**
	 * Reads a picture's page; a page that can't be read says so in its own place (`where`), leaving the rest of
	 * the embed as it is.
	 * @returns the shown part's size, null when a region misses its page, or `failed`
	 */
	async #load(picture: PagePicture, where: HTMLElement): Promise<{ w: number; h: number } | null | 'failed'> {
		try {
			return await picture.load()
		} catch (error) {
			console.error(`[Oxidian] PDFs: page ${picture.page} of ${this.file.path} could not be read for its embed`, error)
			where.createDiv({ cls: 'oxidian-pdf-embed-page-problem', text: `Page ${picture.page} couldn’t be read.` })
			return 'failed'
		}
	}

	/** Draws a picture at the density it's shown at now. */
	#render(index: number): void {
		const picture = this.#pictures.get(index)
		const box = picture?.box
		if (!picture || !box) return
		const ratio = this.containerEl.ownerDocument.defaultView?.devicePixelRatio ?? 1
		const width = picture.el.clientWidth
		if (!width) return
		picture.render((width / box.w) * ratio, this.#look).catch((error: unknown) => {
			if (isCancelled(error)) return
			console.error(`[Oxidian] PDFs: a page of ${this.file.path} could not be drawn in its embed`, error)
		})
	}

	#resized(): void {
		if (this.#resizeTimer !== null) window.clearTimeout(this.#resizeTimer)
		this.#resizeTimer = window.setTimeout(() => {
			this.#resizeTimer = null
			// A scrolling box draws only the pages near its view; a single picture is always shown.
			const scrolling = this.#plan?.kind === 'pages' && this.#plan.scroll
			for (const index of this.#pictures.keys()) if (!scrolling || this.#near.has(index)) this.#render(index)
		}, 150)
	}

	#drawMarks(index: number, page: number): void {
		const picture = this.#pictures.get(index)
		const geometry = picture?.geometry
		if (!picture || !geometry) return
		picture.setMarks(pageMarks(this.#annotations, page, geometry, this.#layers), this.#look)
	}

	#redrawMarks(): void {
		const plan = this.#plan
		if (!plan) return
		for (const index of this.#pictures.keys()) this.#drawMarks(index, plan.kind === 'region' ? plan.page : plan.pages[index])
	}

	/**
	 * Marks a passage on the one page shown, and in a hover preview scrolls it to the middle of the preview
	 * (an embed in a note is left where the note has it).
	 */
	async #markPassage(passage: EmbedPassage): Promise<void> {
		const picture = this.#pictures.get(0)
		const geometry = picture?.geometry
		const shown = picture?.box
		if (!picture || !geometry || !shown) return
		const rects = 'selection' in passage ? await this.#selectionRects(passage.page, passage.selection) : null
		if (this.#pictures.get(0) !== picture) return
		const marks = passageBoxes(passage, geometry, rects).map((box) => {
			const at = percentOf(box, shown)
			const mark = picture.el.createDiv({ cls: 'oxidian-pdf-embed-passage' })
			Object.assign(mark.style, { left: `${at.left}%`, top: `${at.top}%`, width: `${at.width}%`, height: `${at.height}%` })
			return mark
		})
		const popover = this.containerEl.closest('.hover-popover')
		if (!popover || !marks.length) return
		// (Obsidian gives the preview its height only after showing it, so until then nothing scrolls: tried again
		// for three seconds. Once scrolled, it's the person's to scroll.)
		const scroll = (tries: number) => {
			if (!this.#alive || scrollToMark(marks[0], popover) || tries <= 0) return
			window.setTimeout(() => scroll(tries - 1), 100)
		}
		scroll(30)
	}

	/**
	 * The rectangles Obsidian's `selection=` names on a page (user space), on its glyphs as the view marks text
	 * (`render/glyph-edges.ts`); none when its text can't be read.
	 */
	async #selectionRects(page: number, selection: [number, number, number, number]): Promise<UserRect[]> {
		const { doc, lib } = this.#opened!
		try {
			const pdfPage = await doc.getPage(page)
			// (With its glyphs' boxes where PDF.js gives them, so `pageEdges` needn't read the page's drawing.)
			const content = await pdfPage.getTextContent({ includeChars: true })
			let text = pageText(content)
			const range = selectionRange(text, selection)
			if (!range) return []
			try {
				text = placeRuns(text, await pageEdges(pdfPage, content, lib.OPS))
			} catch (error) {
				// (Recovered: the passage is marked with its runs spread evenly, as before edges.)
				console.error(`[Oxidian] PDFs: where page ${page} of ${this.file.path}'s characters sit couldn't be read; the passage is marked approximately`, error)
			}
			return matchRects(text, range.start, range.end)
		} catch (error) {
			// (Recovered: the page shows without the passage marked.)
			console.error(`[Oxidian] PDFs: page ${page} of ${this.file.path} could not be read to mark the passage`, error)
			return []
		}
	}

	/** Says why nothing (or not everything) is shown; null hides the message. */
	#say(text: string | null, action?: [string, () => void]): void {
		this.#status.replaceChildren()
		this.containerEl.toggleClass('is-waiting', !!text)
		if (!text) return
		this.#status.createEl('p', { text })
		if (action) this.#status.createEl('button', { text: action[0] }).addEventListener('click', action[1])
	}

	/* ── Actions ─────────────────────────────────────────────────────────── */

	#addActions(): void {
		const actions = this.containerEl.createDiv({ cls: 'oxidian-pdf-embed-actions' })
		const pencil = actions.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Edit here', type: 'button' } })
		setIcon(pencil, 'lucide-pencil')
		// (Live Preview would put the cursor into the embed's line on a press.)
		pencil.addEventListener('mousedown', (e) => e.stopPropagation())
		pencil.addEventListener('click', (e) => {
			e.preventDefault()
			e.stopPropagation()
			// (Ctrl/Cmd-click: the PDF view in a new tab, as before editing here existed.)
			if (e.ctrlKey || e.metaKey) this.#openHere(true)
			else this.#edit()
		})
	}

	/**
	 * Puts the PDF editor in the picture's place, sized as the drawing embeds' editor is: the embed's pages, its
	 * region framed. Without an editor to put there (or pages to show), the PDF opens in the view instead.
	 */
	#edit(): void {
		const plan = this.#plan
		const edit = this.embeds.editInPlace
		const pages = plan?.kind === 'region' ? [plan.page] : (plan?.pages ?? [])
		if (this.#editing) return
		if (!plan || !edit || !pages.length) {
			this.#openHere(false)
			return
		}
		const height = Math.max(320, Math.min(700, this.#box.clientHeight || 400))
		const el = this.containerEl.createDiv({ cls: 'oxidian-pdf-embed-editor' })
		el.style.height = `${height}px`
		this.containerEl.addClass('is-editing')
		const region = plan.kind === 'region' ? { page: plan.page, rect: plan.rect } : null
		this.#editing = { el, editor: edit(el, this.file, { pages, region, height, done: () => void this.#done() }) }
	}

	/** Done editing: the editor writes what's unsaved and goes; the picture shows again, drawn at its size. */
	async #done(): Promise<void> {
		const editing = this.#editing
		if (!editing) return
		this.#editing = null
		try {
			await editing.editor.close()
		} catch (error) {
			// REPORT: Done is a boundary. The store keeps what it couldn't write and says so itself.
			console.error(`[Oxidian] PDFs: the editor in the embed of ${this.file.path} could not close`, error)
		}
		editing.el.remove()
		this.containerEl.removeClass('is-editing')
		if (this.#alive) this.#resized()
	}

	/** Opens the PDF in the view at this embed's target. */
	#openHere(newTab: boolean): void {
		void this.embeds.app.workspace.openLinkText(`${this.file.path}${this.subpath}`, this.ctx.sourcePath ?? '', newTab)
	}

	#menu(e: MouseEvent): void {
		e.preventDefault()
		e.stopPropagation()
		const menu = new Menu()
		menu.addItem((item) => item.setTitle('Edit here').setIcon('lucide-pencil').setSection('open').onClick(() => this.#edit()))
		menu.addItem((item) => item.setTitle('Open in the PDF view').setIcon('lucide-file-text').setSection('open').onClick(() => this.#openHere(false)))
		for (const layer of embedLayers) {
			menu.addItem((item) =>
				item
					.setTitle(layerNames[layer])
					.setChecked(this.#layers.has(layer))
					.setSection('layers')
					.onClick(() => void this.#toggle(layer))
			)
		}
		menu.showAtMouseEvent(e)
	}

	/** Shows or hides a layer, writing `annotations=` into the link in the note (only here, where it can't). */
	async #toggle(layer: EmbedLayer): Promise<void> {
		const layers = toggledLayers(this.#layers, layer)
		this.#layers = new Set(layers)
		this.#redrawMarks()
		const subpath = withLayers(this.subpath, layers, this.embeds.layersSettingFor(this.#target))
		const { app } = this.embeds
		const source = this.ctx.sourcePath ? app.vault.getFileByPath(this.ctx.sourcePath) : null
		if (!source || source.extension !== 'md') {
			new Notice('Oxidian: these layers show until this is drawn again. Only an embed in a note can keep them.')
			return
		}
		const src = (this.ctx.linktext ?? this.containerEl.getAttribute('src') ?? '').trim()
		const hint = this.#hint()
		let found = false
		try {
			await app.vault.process(source, (text) => {
				const at = locateEmbed(text, src, hint)
				found = !!at
				return at ? replaceEmbedSubpath(text, at, subpath) : text
			})
		} catch (error) {
			console.error(`[Oxidian] PDFs: the embed's layers could not be saved in ${source.path}`, error)
			new Notice('Oxidian: the layers couldn’t be saved in the note.')
			return
		}
		if (!found) new Notice('Oxidian: this embed couldn’t be told apart from another like it in the note, so its layers weren’t saved.')
	}

	/** Where this embed's link is in its note, as far as the view it's in can tell. */
	#hint(): EmbedHint {
		const editor = EditorView.findFromDOM(this.containerEl)
		if (editor) {
			try {
				return { pos: editor.posAtDOM(this.containerEl) }
			} catch (error) {
				// (Recovered: the widget left the editor meanwhile; the section's line, if any, is used instead.)
				console.warn('[Oxidian] PDFs: the embed’s place in the editor could not be read', error)
			}
		}
		return sectionHint(this.containerEl)
	}
}

/**
 * Scrolls the nearest scrolling box between a mark and its hover preview so the mark is in its middle.
 * @returns whether there was one to scroll
 */
function scrollToMark(mark: HTMLElement, popover: Element): boolean {
	for (let el = mark.parentElement; el && el !== popover.parentElement; el = el.parentElement) {
		const overflow = el.ownerDocument.defaultView?.getComputedStyle(el).overflowY
		if (el.scrollHeight <= el.clientHeight + 1 || (overflow !== 'auto' && overflow !== 'scroll')) continue
		const view = el.getBoundingClientRect()
		const at = mark.getBoundingClientRect()
		el.scrollTop = centredScroll(el.scrollTop, { top: view.top, height: view.height }, { top: at.top, height: at.height })
		return true
	}
	return false
}
