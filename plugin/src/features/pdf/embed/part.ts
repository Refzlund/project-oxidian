import { TFile } from 'obsidian'
import { parseLinkText } from '../core/link'
import type { Annotation, EmbedLayer, PdfTarget } from '../core/types'
import { PdfPasswordCancelled, TooManyPdfsOpen } from '../render/pdfjs'
import type { EmbedTexts } from '../text-values/embeds'
import { pageMarks } from './layers'
import { lookFilter, type EmbedLook } from './look'
import { isCancelled, PagePicture } from './picture'
import { embedPlan, shownLayers } from './plan'
import type { OpenedPdf, PdfEmbeds } from './service'

/*
	──────────────────────────────
	  PDF parts in other things
	──────────────────────────────
	A region or page of a PDF drawn inside something that isn't a note: a drawing's `pdf` element, a PDF part
	floating on a spreadsheet. The host gives a box (the picture fits inside it, keeping its shape) and says
	how many device pixels one of the box's CSS pixels covers (zoom × pixel ratio); the part renders at that
	density, so it's sharp at any zoom.

	→ KEY: the hosts reach this through `mountPdfPart` only, so drawings and sheets never depend on PDF.js;
	  without the PDFs feature (off, or not registered) a part is a box naming its link.
	→ NOTE: a part shows ONE picture: a region, or the first page a page link names (`#page=3-5` shows page 3).
*/

/** A part shown in a host's box. */
export interface PdfPart {
	/**
	 * The host's box is now shown at this scale (device pixels per CSS pixel of the box: zoom × pixel ratio);
	 * the part renders again when that changed the density it needs.
	 */
	update(scale: number): void
	destroy(): void
}

/** What the part shows of its PDF, as words (the box's label until the picture is drawn, and when it can't be). */
export interface PdfPartOptions {
	/** The label shown while the picture isn't drawn (`linkLabel`). */
	label: string
	/** Hears the shown part's size in points once it's known (a host may size a new box by it). */
	sized?(size: { w: number; h: number }): void
}

let service: PdfEmbeds | null = null

/** Makes parts draw through the PDFs feature (`register.ts`); null while it's off. */
export function setPdfPartService(embeds: PdfEmbeds | null): void {
	service = embeds
}

/**
 * Draws the PDF part a link names (`[[Paper.pdf#page=3&rect=…]]`) into `el`, which it fills.
 * @param sourcePath - the note holding it, for resolving the link
 */
export function mountPdfPart(el: HTMLElement, link: string, sourcePath: string, options: PdfPartOptions): PdfPart {
	el.addClass('oxidian-pdf-part')
	const label = el.createDiv({ cls: 'oxidian-pdf-part-label', text: options.label })
	const embeds = service
	const parsed = parseLinkText(link)
	const file = embeds && parsed ? embeds.app.metadataCache.getFirstLinkpathDest(parsed.linkpath, sourcePath) : null
	if (!embeds || !embeds.enabled || !parsed) return { update() {}, destroy: () => el.replaceChildren() }
	if (!(file instanceof TFile)) {
		label.setText(`Missing PDF: ${parsed.linkpath}`)
		return { update() {}, destroy: () => el.replaceChildren() }
	}
	return new LivePart(embeds, el, label, file, parsed.target, options)
}

class LivePart implements PdfPart {
	#opened: OpenedPdf | null = null
	#picture: PagePicture | null = null
	/** The page the picture shows. */
	#page = 0
	#annotations: Annotation[] = []
	/** What the text boxes and shape labels say, while a document is open. */
	#texts: EmbedTexts | null = null
	#layers: Set<EmbedLayer>
	#look: EmbedLook
	#filter: ReturnType<typeof lookFilter>
	/** Device pixels per CSS pixel of the host's box. */
	#scale = 0
	#loads = 0
	#destroyed = false
	#stops: (() => void)[] = []

	constructor(
		private embeds: PdfEmbeds,
		private el: HTMLElement,
		private label: HTMLElement,
		private file: TFile,
		private target: PdfTarget,
		private options: PdfPartOptions
	) {
		this.#layers = shownLayers(target, embeds.layersSettingFor(target))
		this.#filter = lookFilter(el.ownerDocument)
		el.appendChild(this.#filter.el)
		this.#look = embeds.look(el, file.path)
		this.#filter.update(this.#look)
		this.#stops.push(
			embeds.watch(file.path, (change) => (change === 'pdf' ? void this.#open() : void this.#marks())),
			embeds.onLook(file.path, () => {
				this.#look = embeds.look(el, file.path)
				this.#filter.update(this.#look)
				this.#picture?.setLook(this.#look)
			})
		)
		void this.#open()
	}

	update(scale: number): void {
		this.#scale = scale
		this.#render()
	}

	destroy(): void {
		this.#destroyed = true
		this.#close()
		for (const stop of this.#stops.splice(0)) stop()
		this.el.replaceChildren()
	}

	#close(): void {
		this.#picture?.destroy()
		this.#picture = null
		this.#texts?.stop()
		this.#texts = null
		this.#opened?.release()
		this.#opened = null
	}

	async #open(): Promise<void> {
		const load = ++this.#loads
		const current = () => load === this.#loads && !this.#destroyed
		this.#close()
		this.label.toggleClass('is-hidden', false)
		if (this.embeds.waitingForDownload(this.file)) return
		let opened: OpenedPdf
		try {
			opened = await this.embeds.open(this.file)
		} catch (error) {
			if (!current()) return
			if (error instanceof PdfPasswordCancelled) this.label.setText(`${this.options.label} (protected: open the PDF to unlock it)`)
			else if (error instanceof TooManyPdfsOpen) this.label.setText(`${this.options.label} (not shown: ${error.message})`)
			else console.error(`[Oxidian] PDFs: ${this.file.path} could not be opened for a part of it`, error)
			return
		}
		if (!current()) {
			opened.release()
			return
		}
		this.#opened = opened
		this.#texts = this.embeds.values?.follow(opened.doc, this.file.path, () => this.#drawMarks()) ?? null
		const plan = embedPlan(this.target, opened.doc.numPages)
		const page = plan.kind === 'region' ? plan.page : plan.pages[0]
		if (page === undefined) return
		this.#page = page
		const picture = new PagePicture(this.el, opened.lib, opened.doc, {
			page,
			region: plan.kind === 'region' ? plan.rect : null,
			maxPixels: this.embeds.maxPixels,
			filter: this.#filter.css,
			imageUrl: (src) => this.embeds.imageUrl(src),
			text: (el) => this.#texts?.text(el) ?? el.text ?? ''
		})
		this.#picture = picture
		picture.setLook(this.#look)
		let size: { w: number; h: number } | null
		try {
			size = await picture.load()
		} catch (error) {
			console.error(`[Oxidian] PDFs: page ${page} of ${this.file.path} could not be read`, error)
			return
		}
		if (!current() || !size) return
		this.options.sized?.(size)
		await this.#marks()
		this.#render()
	}

	async #marks(): Promise<void> {
		try {
			this.#annotations = await this.embeds.annotations(this.file)
		} catch (error) {
			// (Recovered: drawn without annotations until the companion note changes again.)
			console.error(`[Oxidian] PDFs: the annotations of ${this.file.path} could not be read`, error)
			this.#annotations = []
		}
		this.#texts?.update(this.#annotations)
		this.#drawMarks()
	}

	/** Draws the annotations as last read over the picture. */
	#drawMarks(): void {
		const picture = this.#picture
		const geometry = picture?.geometry
		if (!picture || !geometry || this.#destroyed) return
		picture.setMarks(pageMarks(this.#annotations, this.#page, geometry, this.#layers), this.#look)
	}

	#render(): void {
		const picture = this.#picture
		const box = picture?.box
		if (!picture || !box || this.#scale <= 0) return
		// Fitted inside the host's box, its own shape kept (a box resized out of shape, or pasted before the
		// page's turn was known, shows the region whole rather than stretched).
		const fit = Math.min(this.el.clientWidth / box.w, this.el.clientHeight / box.h)
		if (!(fit > 0)) return
		picture.el.style.width = `${box.w * fit}px`
		picture.el.style.height = `${box.h * fit}px`
		const density = fit * this.#scale
		picture.render(density, this.#look).then(
			() => this.label.toggleClass('is-hidden', !this.#destroyed),
			(error: unknown) => {
				if (!isCancelled(error)) console.error(`[Oxidian] PDFs: a part of ${this.file.path} could not be drawn`, error)
			}
		)
	}
}
