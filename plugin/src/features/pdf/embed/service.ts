import { Platform, TFile, type App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { imageUrl } from '../../drawings/media'
import { pdfPathForCompanion } from '../core/companion'
import { companionFiles, companionStamp, readCompanionFiles } from '../store/companion-files'
import { downloadQueued, isPlaceholder } from '../store/on-demand'
import type { Annotation, PdfTarget } from '../core/types'
import { acquireDocument, documentKey, loadPdfLib, openPdf, releaseDocument } from '../render/pdfjs'
import type { PdfDocument, PdfJsLib } from '../render/pdfjs-types'
import { placedAnnotations, type CommentLayer } from './layers'
import { currentLook, type EmbedLook } from './look'
import { canvasBudget, embedKindOf } from './plan'
import type { EmbedValues } from '../text-values/embeds'
import type { PdfEditorEmbed } from '../view/pdf-view'
import { chosenLook, loadMemory, onModeChosen } from '../view/view-memory'

/*
	──────────────────────────────
	   What every embed shares
	──────────────────────────────
	One per plugin: opening PDFs through the shared document cache (`render/pdfjs.ts`, 8 open on computers,
	3 on phones, least recently used closed first), reading each PDF's companion note once per change (read
	only: embeds never write it), and telling embeds when a PDF, its companion note or the theme changed,
	through one set of vault and workspace listeners however many embeds there are.

	→ KEY: a document is shared under the view's own key (path, size, mtime), so a PDF open in the view and
	  embedded in a note is parsed once, and a protected PDF the view unlocked opens in its embeds while the
	  cache still holds it.
	→ GOTCHA: an embed can't ask for a password: a protected PDF the view hasn't opened says so, with a
	  button that opens it in the view.
*/

/** A document opened for an embed. Call `release` once when done with it. */
export interface OpenedPdf {
	lib: PdfJsLib
	doc: PdfDocument
	key: string
	release(): void
}

/** What changed for a PDF's embeds. */
export type PdfChange = 'pdf' | 'companion'

/**
 * Puts the PDF editor in an embed's place, limited to its pages (`view/pdf-view.ts`, `mountPdfEditor`).
 * @returns `close`, which writes what's unsaved and takes the editor out
 */
export type EditInPlace = (el: HTMLElement, file: TFile, embed: PdfEditorEmbed) => { close(): Promise<void> }

export class PdfEmbeds {
	/** The comments system's pins in embeds; none until it registers (see `CommentLayer`). */
	commentLayer: CommentLayer | null = null
	/**
	 * Editing an embed in place; given by `registerPdf` (the view's editor isn't imported here, so embeds load
	 * without it). Null until then: the pencil opens the PDF view instead.
	 */
	editInPlace: EditInPlace | null = null
	/** The values of text boxes and shape labels, given by `registerPdf`; until then they show as typed. */
	values: EmbedValues | null = null
	#listeners = new Map<string, Set<(change: PdfChange) => void>>()
	/** Heard when how pages look changes: every one on a theme change, a PDF's own when its look is chosen. */
	#lookListeners = new Map<string, Set<() => void>>()
	/** Each PDF's annotations as read for embeds (`read` once they are), until its companion note changes. */
	#annotations = new Map<string, { stamp: string; annotations: Promise<Annotation[]>; read?: Annotation[] }>()
	/**
	 * Each PDF's own look as its companion note held it when last read (`CompanionHeader.look`, untrusted).
	 * → NOTE: kept apart from `#annotations`, which is dropped on every change of the note: a look asked for
	 *   before the note is read again (a theme change) stays the note's.
	 */
	#looks = new Map<string, unknown>()

	constructor(readonly plugin: OxidianPlugin) {
		const { app } = plugin
		const changed = (file: unknown, oldPath?: string) => {
			if (!(file instanceof TFile)) return
			for (const path of [file.path, oldPath]) {
				if (!path) continue
				if (/\.pdf$/i.test(path)) this.#tell(path, 'pdf')
				const pdf = pdfPathForCompanion(path)
				if (pdf) {
					this.#annotations.delete(pdf)
					this.#tell(pdf, 'companion')
				}
			}
		}
		plugin.registerEvent(app.vault.on('modify', (file) => changed(file)))
		plugin.registerEvent(app.vault.on('create', (file) => changed(file)))
		plugin.registerEvent(app.vault.on('delete', (file) => changed(file)))
		plugin.registerEvent(app.vault.on('rename', (file, oldPath) => changed(file, oldPath)))
		plugin.registerEvent(app.workspace.on('css-change', () => this.#lookListeners.forEach((set) => set.forEach((listener) => listener()))))
		plugin.register(onModeChosen((path) => this.#lookListeners.get(path)?.forEach((listener) => listener())))
	}

	get app(): App {
		return this.plugin.app
	}

	/** Whether embeds are Oxidian's (the PDFs setting). */
	get enabled(): boolean {
		return this.plugin.settings.data.pdf.enabled
	}

	/** The `embedLayers` setting for an embed's kind: the layers it shows when its link doesn't say. */
	layersSettingFor(target: PdfTarget): string {
		return this.plugin.settings.data.pdf.embedLayers[embedKindOf(target)]
	}

	/** The pixels a canvas may hold on this device. */
	get maxPixels(): number {
		return Platform.isMobile ? canvasBudget.mobile : canvasBudget.desktop
	}

	/**
	 * How a PDF's pages look now: its own look (its companion note's as last read here, else this device's,
	 * `chosenLook`), else the settings' for the theme in use.
	 */
	look(el: HTMLElement, pdfPath: string): EmbedLook {
		return currentLook(this.plugin.settings.data.pdf, el, chosenLook({ look: this.#looks.get(pdfPath) }, loadMemory(this.app, pdfPath)))
	}

	/** Keeps a PDF's look as its companion note was just read; embeds that show it hear when it changed. */
	#noteLook(pdfPath: string, look: unknown): void {
		if (this.#looks.get(pdfPath) === look) return
		if (look === undefined) this.#looks.delete(pdfPath)
		else this.#looks.set(pdfPath, look)
		this.#lookListeners.get(pdfPath)?.forEach((listener) => listener())
	}

	/** Hears how a PDF's pages look change (the theme, or the look chosen for it); returns a function that stops listening. */
	onLook(pdfPath: string, listener: () => void): () => void {
		const set = this.#lookListeners.get(pdfPath) ?? new Set()
		set.add(listener)
		this.#lookListeners.set(pdfPath, set)
		return () => {
			set.delete(listener)
			if (!set.size && this.#lookListeners.get(pdfPath) === set) this.#lookListeners.delete(pdfPath)
		}
	}

	/** Hears a PDF (or its companion note) change, by the PDF's path; returns a function that stops listening. */
	watch(pdfPath: string, listener: (change: PdfChange) => void): () => void {
		const set = this.#listeners.get(pdfPath) ?? new Set()
		set.add(listener)
		this.#listeners.set(pdfPath, set)
		return () => {
			set.delete(listener)
			if (!set.size) this.#listeners.delete(pdfPath)
		}
	}

	#tell(pdfPath: string, change: PdfChange): void {
		for (const listener of [...(this.#listeners.get(pdfPath) ?? [])]) listener(change)
	}

	/** Where a vault image is shown from (image annotations, snippets); null when it isn't in the vault. */
	imageUrl(src: string): string | null {
		return imageUrl(this.app, src, '')
	}

	/**
	 * Whether the PDF is only a placeholder of sync's on demand: then it's asked for, and `watch` hears it
	 * arrive (a `pdf` change).
	 */
	waitingForDownload(file: TFile): boolean {
		const engine = this.plugin.sync?.engine
		if (!engine?.placeholderOf(file.path)) return false
		void engine.downloadNow(file.path).then(
			// (On success the file's modify reaches `watch`; on failure the embed keeps saying it isn't here.)
			() => {},
			(error: unknown) => console.error(`[Oxidian] PDFs: ${file.path} could not be downloaded for its embed`, error)
		)
		return true
	}

	/**
	 * Opens a PDF through the shared cache.
	 * @throws PdfJsTooOld, PdfPasswordCancelled (protected and not unlocked by the view), PDF.js's errors
	 */
	async open(file: TFile): Promise<OpenedPdf> {
		const lib = await loadPdfLib()
		const key = documentKey(file.path, file.stat.size, file.stat.mtime)
		// The bytes are read only when the document isn't held already; PDF.js takes them over (a fresh buffer).
		const doc = await acquireDocument(key, async () => openPdf(lib, new Uint8Array(await this.app.vault.readBinary(file))))
		let released = false
		return {
			lib,
			doc,
			key,
			release: () => {
				if (released) return
				released = true
				releaseDocument(key)
			}
		}
	}

	/**
	 * The PDF's annotations from its companion note (all its parts, when it is split by pages), placed in the
	 * note's current page numbering; none when it has no note. Read once per change of the notes, shared by every
	 * embed of the PDF. A note sync keeps on demand is left out and asked for: its download's change reads them
	 * again, with it.
	 */
	annotations(pdf: TFile): Promise<Annotation[]> {
		const notes = companionFiles(this.app.vault, pdf.path)
		if (!notes.size) {
			this.#noteLook(pdf.path, undefined)
			return Promise.resolve([])
		}
		const stamp = companionStamp(notes)
		const held = this.#annotations.get(pdf.path)
		if (held?.stamp === stamp) return held.annotations
		for (const note of notes.values()) if (isPlaceholder(note.path)) this.#download(note.path)
		const annotations = readCompanionFiles(this.app.vault, pdf.path, (file) => this.app.vault.cachedRead(file), 'skip').then(({ companion }) => {
			this.#noteLook(pdf.path, companion?.header.look)
			return companion ? placedAnnotations(companion) : []
		})
		const entry: { stamp: string; annotations: Promise<Annotation[]>; read?: Annotation[] } = { stamp, annotations }
		// (A failed read is reported by the embeds awaiting it; it's forgotten here so the next one tries again.)
		annotations.then(
			(read) => (entry.read = read),
			() => {
				if (this.#annotations.get(pdf.path) === entry) this.#annotations.delete(pdf.path)
			}
		)
		this.#annotations.set(pdf.path, entry)
		return annotations
	}

	/**
	 * Asks sync for a note it keeps on demand (in its own queue). On success its change event reaches the
	 * listeners above, which read the annotations again; offline, embeds go on without it until the notes change.
	 */
	#download(path: string): void {
		downloadQueued(path).catch((error: unknown) => console.error(`[Oxidian] PDFs: ${path} could not be downloaded for its PDF’s embeds`, error))
	}

	/**
	 * The page of an annotation in a PDF's companion note, when embeds have read the note since it last changed;
	 * null otherwise. Reads nothing: for what an unaliased `#id=` link reads (`link-labels/label.ts`).
	 */
	annotationPage(pdf: TFile, id: string): number | null {
		return this.#annotations.get(pdf.path)?.read?.find((a) => a.id === id && !a.unplaced)?.page ?? null
	}
}
