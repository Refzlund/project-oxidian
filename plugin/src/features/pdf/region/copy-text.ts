import { embedLayers, type EmbedLayer, type PdfTarget } from '../core/types'
import { layersFromSetting } from '../embed/plan'
import { safeFileName } from '../tools/naming'
import type { PageRegion } from './geometry'

/*
	──────────────────────────────
	   What the region tools copy
	──────────────────────────────
	The choices and texts behind *Copy embed* (Ctrl/Cmd+Shift+C), *Copy image* and *Save image* (design → Keys;
	Quotes → In other places → Images). Pure: the links themselves are written by `view/link-format.ts`.
*/

/** What *Copy embed* embeds, and the notice that says so. */
export interface EmbedChoice {
	target: PdfTarget
	/** The notice shown once it's copied. */
	what: string
}

/**
 * What Ctrl/Cmd+Shift+C embeds: the region just drawn with the *Region* tool, else the box around the text
 * selected (as the pop-up's *Copy region*), else the page the view is on.
 * @param region - the region the *Region* tool holds now; null when none is drawn
 * @param selected - the box around the selection's first part; null when nothing is selected
 * @param page - the page the view is on; null before the pages show
 * @returns null when there is nothing to embed (no PDF shown)
 */
export function embedChoice(region: PageRegion | null, selected: PageRegion | null, page: number | null): EmbedChoice | null {
	if (region) return { target: { page: region.page, rect: region.rect }, what: 'Region embed copied' }
	if (selected) return { target: { page: selected.page, rect: selected.rect }, what: 'Embed of the selection copied' }
	return page === null ? null : { target: { page }, what: `Embed of page ${page} copied` }
}

/**
 * A place to embed, saying whether its annotations show (*Copy embed link* and *Copy embed link without
 * annotations*). The link says only what differs from the `embedLayers` setting for its kind, as an embed's
 * own menu writes `&annotations=` (`embed/plan.ts` `withLayers`): with every layer on by default (the
 * setting's default), a link with annotations is the bare link, and one without ends in `&annotations=none`.
 * @param withAnnotations - true: every layer an embed can show; false: none of them
 * @param setting - the `embedLayers` setting for the target's kind (`embed/plan.ts` `embedKindOf`)
 * @example embedTarget({ page: 3 }, false, 'highlights,ink,shapes,text,comments,bookmarks,covers') // { page: 3, annotations: [] }
 */
export function embedTarget(target: PdfTarget, withAnnotations: boolean, setting: string): PdfTarget {
	const wanted: EmbedLayer[] = withAnnotations ? [...embedLayers] : []
	const fallback = layersFromSetting(setting)
	const rest = { ...target }
	delete rest.annotations
	// (Both are subsets of the same layers, so the same count is the same set: all of them, or none.)
	return fallback.length === wanted.length ? rest : { ...rest, annotations: wanted }
}

/**
 * Whether a key is *Copy embed*: Ctrl/Cmd+Shift+C, typed outside any field (a field keeps its keys).
 * @param mac - Cmd is the modifier on macOS, Ctrl elsewhere (Obsidian's `Mod`)
 */
export function isCopyEmbedKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'target'>, mac: boolean): boolean {
	const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
	if (!mod || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'c') return false
	const target = e.target as HTMLElement | null
	return !target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}

/**
 * The name *Save image* gives a picture: the PDF's name and the page as the PDF labels it, `Paper p2.png`, or
 * `Paper p. iv.png` for a label that isn't a number (`piv` would read as a word). Obsidian adds a number when
 * the name is taken. Made safe as every name from a PDF is (`safeFileName`: no control characters, direction
 * marks or forbidden ones, and cut to a length every file system takes).
 * @param pdfBase - the PDF's file name without `.pdf`
 * @param pageLabel - the page's label (`own/labels.ts` `labelOf`): its number when it has none
 */
export function imageFileName(pdfBase: string, pageLabel: string): string {
	const page = /^\d+$/.test(pageLabel) ? `p${pageLabel}` : `p. ${pageLabel}`
	// (The label is the PDF's own `/PageLabels`: untrusted text, cleaned as every name from a PDF is.)
	return `${safeFileName(`${pdfBase} ${page}`)}.png`
}

/**
 * What *Save image* copies: the saved picture's embed, then the source line a quote ends with (`— ` and the
 * link to the picture's place in the PDF, labelled with its source; `core/source.ts` `quoteCallout`).
 * @param imageEmbed - `![[Paper p2.png]]`, in the vault's link format
 * @param sourceLink - a link to the picture's region, its alias the source label
 */
export const savedImageText = (imageEmbed: string, sourceLink: string): string => `${imageEmbed}\n— ${sourceLink}`
