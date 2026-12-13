import { Menu, Notice, type App, type TFile } from 'obsidian'
import { newId } from '@oxidian/drawing/model'
import type OxidianPlugin from '../../../main'
import { companionPathFor } from '../core/companion'
import type { DisplayPoint } from '../core/coords'
import type { PdfTarget } from '../core/types'
import { quoteBadges } from '../render/page-marks'
import { quotedCounts, quotedIn, splitCachedLink, type NoteLink } from './backlinks'
import type { PdfSelectionItem, PdfViewContext, PdfViewExtension } from './extensions'
import { pdfLink } from './link-format'
import { anchorParts, fillCopyFormat, footnoteMarkdown, footnotePaste, labelFor, pagesLabel, pagesOf, parseCopyFormats, passageTarget, quoteMarkdown, type QuoteSource } from './quote-text'
import type { PdfTextSelection } from './text-selection'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Quotes that remember their source
	──────────────────────────────
	The selection pop-up's *Copy quote*, *Copy link*, *Copy as footnote* and the custom *Link and quote
	formats* (`quote-text.ts` makes the text), each writing an anchor into the companion note first; pasting a
	copied footnote into a note reuses that note's footnote for the passage; and, in the view, the passages
	quoted in notes: a faint underline and a *quoted in N notes* badge beside the page, which lists the notes.

	→ KEY: who quotes what is read from Obsidian's metadata cache whenever it settles (`resolved`), never
	  stored: the notes linking the PDF (`resolvedLinks`), their links' `id=`. The companion note itself
	  doesn't count.
*/

/** What a copy reads about the open PDF. */
function sourceOf(ctx: PdfViewContext, file: TFile): QuoteSource {
	const meta = ctx.pdf?.meta ?? {}
	return { linkpath: ctx.app.metadataCache.fileToLinktext(file, '', false), template: ctx.plugin.settings.data.pdf.sourceLabel, file: file.name, ...meta, labels: ctx.pdf?.labels ?? null }
}

/**
 * The selection anchored in the companion, on each page it runs over (`anchorParts`), and where links to it
 * point: its first page. When the note can't be changed (it waits for its PDF) the link goes without an anchor.
 */
function anchored(selection: PdfTextSelection, ctx: PdfViewContext): { target: PdfTarget; file: TFile } | null {
	const part = selection.parts[0]
	const pdf = ctx.pdf
	const file = ctx.file
	if (!part || !pdf || !file) return null
	let id: string | null = null
	const accepted = pdf.store.change((companion) => {
		const made = anchorParts(companion, selection, newId)
		id = made?.id ?? null
		return made?.companion ?? companion
	})
	if (!accepted) new Notice('These annotations wait for the new version of this PDF: the link was copied without its anchor.')
	const target: PdfTarget = accepted && id ? passageTarget(part, id) : { page: part.page, ...(part.selection ? { selection: part.selection } : {}) }
	return { target, file }
}

const copyQuote: PdfSelectionItem = {
	id: 'copy-quote',
	label: 'Copy quote (with its source)',
	icon: 'lucide-quote',
	order: 20,
	when: (selection) => !!selection.text.trim(),
	run: (selection, ctx) => {
		const at = anchored(selection, ctx)
		if (at) ctx.copy(quoteMarkdown(selection, at.target, sourceOf(ctx, at.file)), 'Quote copied')
	}
}

const copyLink: PdfSelectionItem = {
	id: 'copy-link',
	label: 'Copy link',
	icon: 'lucide-link',
	order: 30,
	run: (selection, ctx) => {
		const at = anchored(selection, ctx)
		if (at) ctx.copy(pdfLink(ctx.app, at.file, at.target, labelFor(sourceOf(ctx, at.file), pagesOf(selection))), 'Link copied')
	}
}

const copyFootnote: PdfSelectionItem = {
	id: 'copy-footnote',
	label: 'Copy as footnote',
	icon: 'lucide-superscript',
	order: 40,
	when: (selection) => !!selection.text.trim(),
	run: (selection, ctx) => {
		const at = anchored(selection, ctx)
		if (at) ctx.copy(footnoteMarkdown(selection, at.target, sourceOf(ctx, at.file)), 'Footnote copied')
	}
}

/* ── Quoted passages in the view ─────────────────────────────────────── */

/** Every note's links to a PDF (except its companion note's), from the metadata cache. */
function linksTo(app: App, pdf: TFile): NoteLink[] {
	const companion = companionPathFor(pdf.path)
	const links: NoteLink[] = []
	for (const [source, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
		if (!targets[pdf.path] || source === companion) continue
		const cache = app.metadataCache.getCache(source)
		for (const link of [...(cache?.links ?? []), ...(cache?.embeds ?? [])]) links.push({ source, ...splitCachedLink(link.link) })
	}
	return links
}

/** Follows which notes quote the open PDF, draws it on the pages, and lists the notes when a badge is clicked. */
function mountQuoted(ctx: PdfViewContext): () => void {
	let quoted = new Map<string, string[]>()
	let timer: number | null = null
	const refresh = () => {
		const pdf = ctx.pdf
		if (!pdf) return
		quoted = quotedIn(linksTo(ctx.app, pdf.file), (linkpath, source) => ctx.app.metadataCache.getFirstLinkpathDest(linkpath, source) === pdf.file)
		pdf.layer.setQuoted(quotedCounts(quoted))
	}
	const later = () => {
		if (timer !== null) window.clearTimeout(timer)
		timer = window.setTimeout(() => {
			timer = null
			refresh()
		}, 400)
	}

	/** The badge under a world point: its annotation's id. */
	const badgeAt = (world: DisplayPoint): string | null => {
		const pdf = ctx.pdf
		if (!pdf || !quoted.size) return null
		const counts = quotedCounts(quoted)
		const { slots, matrices } = pdf.arrangement
		for (let i = 0; i < slots.length; i++) {
			const slot = slots[i].page
			const matrix = matrices[i]
			if (!matrix || world.x < slot.x + slot.w || world.y < slot.y - 20 || world.y > slot.y + slot.h + 20) continue
			for (const badge of quoteBadges(pdf.store.companion.annotations, i + 1, matrix, slot.w, counts)) {
				const { x, y, w, h } = badge.box
				if (world.x >= slot.x + x && world.x <= slot.x + x + w && world.y >= slot.y + y && world.y <= slot.y + y + h) return badge.id
			}
		}
		return null
	}

	/** The notes quoting a passage, as a menu that opens them (in a new tab: the PDF stays). */
	const showNotes = (e: MouseEvent, id: string) => {
		const notes = quoted.get(id) ?? []
		const menu = new Menu()
		menu.addItem((item) => item.setTitle(`Quoted in ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`).setIsLabel(true))
		for (const path of notes)
			menu.addItem((item) =>
				item
					.setTitle(path.replace(/^.*\//, '').replace(/\.md$/, ''))
					.setIcon('lucide-file-text')
					.onClick(() => void ctx.app.workspace.openLinkText(path, '', 'tab'))
			)
		menu.showAtMouseEvent(e)
	}

	const stopWatching = watch(
		() => ctx.pdf,
		() => refresh()
	)
	const ref = ctx.app.metadataCache.on('resolved', later)
	const stopPointer = ctx.onPagePointer({
		hover: (_e, world) => !!badgeAt(world),
		click: (e, world) => {
			const id = badgeAt(world)
			if (!id) return false
			showNotes(e, id)
			return true
		}
	})
	return () => {
		stopWatching()
		stopPointer()
		ctx.app.metadataCache.offref(ref)
		if (timer !== null) window.clearTimeout(timer)
	}
}

/** The quote items and the quoted passages (see the file's notes). */
export const quotesExtension: PdfViewExtension = { id: 'pdf-quotes', selectionItems: [copyQuote, copyLink, copyFootnote], mount: mountQuoted }

/** The custom *Link and quote formats* from the settings, as pop-up items (made again when the setting changes). */
export function copyFormatsExtension(setting: string): PdfViewExtension {
	const items = parseCopyFormats(setting).map(
		(format, i): PdfSelectionItem => ({
			id: `copy-format-${i}`,
			label: `Copy as ${format.name}`,
			icon: 'lucide-clipboard-copy',
			order: 45,
			run: (selection, ctx) => {
				const at = anchored(selection, ctx)
				if (!at) return
				const source = sourceOf(ctx, at.file)
				const pages = pagesOf(selection)
				const label = labelFor(source, pages)
				const link = pdfLink(ctx.app, at.file, at.target, label)
				ctx.copy(fillCopyFormat(format.template, { text: selection.text, link, source: label, page: pagesLabel(source.labels, pages), file: source.file, title: source.title, author: source.author }), `Copied as ${format.name}`)
			}
		})
	)
	return { id: 'pdf-copy-formats', selectionItems: items }
}

/**
 * Pasting what *Copy as footnote* copied into a note: the reference at the cursor, and the definition at the
 * note's end, unless the note already has a footnote for that passage, which is reused.
 */
export function registerFootnotePaste(plugin: OxidianPlugin): void {
	plugin.registerEvent(
		plugin.app.workspace.on('editor-paste', (evt, editor) => {
			if (evt.defaultPrevented) return
			const text = evt.clipboardData?.getData('text/plain')
			const paste = text ? footnotePaste(text, editor.getValue()) : null
			if (!paste) return
			evt.preventDefault()
			editor.replaceSelection(paste.inline)
			if (!paste.definition) return
			const end = editor.lastLine()
			const last = editor.getLine(end)
			editor.replaceRange(`${last.trim() ? '\n\n' : '\n'}${paste.definition}\n`, { line: end, ch: last.length })
		})
	)
}
