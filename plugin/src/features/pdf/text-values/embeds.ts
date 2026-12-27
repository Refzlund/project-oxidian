import type { BoxElement } from '@oxidian/drawing/model'
import type OxidianPlugin from '../../../main'
import { plainDrawingText } from '../../drawings/text'
import type { DrawingValues } from '../../drawings/values'
import type { VariablesService } from '../../variables/service'
import { companionPathFor } from '../core/companion'
import type { Annotation, PageGeometry, PageNumber } from '../core/types'
import { pageGeometry } from '../render/pdfjs'
import type { PdfDocument } from '../render/pdfjs-types'
import { arrange, type Arrangement } from '../view/canvas-elements'
import { followTexts, type FollowedPdf, type Following } from './follow'
import { mayShowValue, textsOnCanvas } from './note'

/*
	──────────────────────────────
	   Values in embedded PDFs
	──────────────────────────────
	The text boxes and shape labels of an embedded PDF say what the PDF view shows: their values are followed as a
	view's are (`follow.ts`), read from the same companion note by the same Variables service, and written as a print
	writes them (`plainDrawingText`).

	→ KEY: worked out once for a document, however many embeds and pages show it, and only while one draws a text
	  that could show a value: a PDF without any reads nothing and listens to nothing.
	→ KEY: nothing waits for a value. A text is drawn as typed until its values are worked out, and an embed draws
	  its marks again only when something it drew says something else.
	→ NOTE: the texts are read with the pages in a column, the view's default. In a view set to rows, spreads or a turn,
	  a `$variable` assigned beside the text that reads it can be read in another order.
*/

/** What is read of a text box or shape label. */
export type TextElement = Pick<BoxElement, 'id' | 'text'>

/** The values of one embed's texts. */
export interface EmbedTexts {
	/** The PDF's annotations as the embed is about to draw them, given each time they were read. */
	update(annotations: readonly Annotation[]): void
	/** What a text box or shape label says now. */
	text(element: TextElement): string
	/** The embed is gone, or shows another document. */
	stop(): void
}

/** Where a page stands in for one that can't be read: a letter page. */
const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** The values of every embedded PDF's texts, each document's shared by its embeds. */
export class EmbedValues {
	#shared = new Map<PdfDocument, SharedTexts>()

	/** @param service - the Variables feature's, shared by every view showing values */
	constructor(
		private plugin: OxidianPlugin,
		private service: VariablesService
	) {}

	/**
	 * The values of an embed's texts, followed from the first text it draws that could show one.
	 * @param redraw - called when a text the embed drew says something else now
	 */
	follow(doc: PdfDocument, pdfPath: string, redraw: () => void): EmbedTexts {
		let annotations: readonly Annotation[] = []
		let shared: SharedTexts | null = null
		let stopped = false
		// (An embed giving its annotations draws them next anyway.)
		let updating = false
		const listener = () => void (updating || redraw())
		const give = () => {
			updating = true
			shared?.update(annotations)
			updating = false
		}
		const join = () => {
			shared = this.#shared.get(doc) ?? new SharedTexts(this.plugin, this.service, doc, companionPathFor(pdfPath))
			this.#shared.set(doc, shared)
			shared.listeners.add(listener)
			give()
		}
		const leave = () => {
			if (!shared) return
			shared.listeners.delete(listener)
			if (!shared.listeners.size) {
				shared.stop()
				this.#shared.delete(doc)
			}
			shared = null
		}
		return {
			update(now) {
				annotations = now
				if (now.some((a) => mayShowValue((a as { text?: unknown }).text))) give()
				else leave()
			},
			text(element) {
				const { text = '' } = element
				if (stopped || !mayShowValue(text)) return text
				if (!shared) join()
				return shared!.text(element)
			},
			stop() {
				stopped = true
				leave()
			}
		}
	}
}

/** One document's values, for every embed showing it. */
class SharedTexts {
	/** Each embed's, told when a text drawn says something else. */
	readonly listeners = new Set<() => void>()
	#annotations: readonly Annotation[] | null = null
	/** The annotations whose pages are read, with the pages' places: what the values are worked out from. */
	#placed: { annotations: readonly Annotation[]; arrangement: Arrangement } | null = null
	#geometries = new Map<PageNumber, PageGeometry>()
	#values: DrawingValues | null = null
	/** The text of each element the values are worked out for, by id: one changed since is as typed until it is worked out. */
	#worked = new Map<string, unknown>()
	/** What was drawn from these values, by element id: every embed draws the same, and it tells when that changes. */
	#drawn = new Map<string, { element: TextElement; shown: string }>()
	#following: Following
	#stopped = false

	/** @param path - the companion note's path */
	constructor(
		private plugin: OxidianPlugin,
		private service: VariablesService,
		private doc: PdfDocument,
		private path: string
	) {
		this.#following = followTexts(plugin, service, () => this.#now(), (values) => this.#show(values))
	}

	/** The annotations now, the same list for every embed giving it: worked out once. */
	update(annotations: readonly Annotation[]): void {
		if (annotations === this.#annotations) return
		this.#annotations = annotations
		this.#place(annotations).catch((error: unknown) => console.error('[Oxidian] PDFs: the values in an embed could not be worked out', error))
	}

	/** What a text says now. */
	text(element: TextElement): string {
		const drawn = this.#drawn.get(element.id)
		if (drawn?.element.text === element.text) return drawn!.shown
		const shown = this.#shown(element)
		this.#drawn.set(element.id, { element, shown })
		return shown
	}

	stop(): void {
		this.#stopped = true
		this.#following.stop()
	}

	/**
	 * Works the values out for these annotations: at once when their pages were read before, so an embed drawing a
	 * changed text next draws its value.
	 */
	async #place(annotations: readonly Annotation[]): Promise<void> {
		const { numPages } = this.doc
		const pages = new Set([1, ...annotations.filter((a) => typeof (a as { text?: unknown }).text === 'string').map((a) => a.page)])
		const unread = [...pages].filter((page) => page <= numPages && !this.#geometries.has(page))
		if (unread.length) {
			await Promise.all(unread.map((page) => this.#measure(page)))
			if (this.#stopped || annotations !== this.#annotations) return
		}
		const first = !this.#placed
		// (The other pages hold no text: page 1's size stands in for theirs.)
		const geometries = Array.from({ length: numPages }, (_, i) => this.#geometries.get(i + 1) ?? this.#geometries.get(1)!)
		this.#placed = { annotations, arrangement: arrange(geometries, 0, { mode: 'column' }, annotations) }
		if (first) this.#following.pdfChanged()
		else this.#following.textsChanged()
	}

	/** Reads a page's size and turn. */
	async #measure(page: PageNumber): Promise<void> {
		try {
			this.#geometries.set(page, pageGeometry(await this.doc.getPage(page)))
		} catch (error) {
			// (Recovered: its texts are read in the order they have on an upright page.)
			if (!this.#stopped) console.error(`[Oxidian] PDFs: page ${page}'s size could not be read for the values on it`, error)
			this.#geometries.set(page, letter)
		}
	}

	/** What `followTexts` follows; null until the pages are read. */
	#now(): FollowedPdf | null {
		const placed = this.#placed
		return placed && { pdf: this.doc, path: this.path, texts: () => textsOnCanvas(placed.annotations, placed.arrangement) }
	}

	/** New values: the embeds draw again when they change what one of them drew. */
	#show(values: DrawingValues | null): void {
		this.#values = values
		this.#worked = new Map(this.#placed?.annotations.map((a) => [a.id, (a as { text?: unknown }).text]))
		const before = this.#drawn
		this.#drawn = new Map()
		let changed = false
		for (const { element, shown } of before.values()) {
			// (Gone, or changed since it was drawn: drawn again with the annotations it changed in.)
			if (this.#worked.get(element.id) !== element.text) continue
			if (this.text(element) !== shown) changed = true
		}
		if (changed) for (const listener of [...this.listeners]) listener()
	}

	/** A text with its values, its Markdown as typed: an embed shows no Markdown. */
	#shown(element: TextElement): string {
		const { id, text = '' } = element
		if (this.#worked.get(id) !== text) return text
		return plainDrawingText(this.plugin, this.service, text, id, this.path, this.#values, (typed) => typed)
	}
}
