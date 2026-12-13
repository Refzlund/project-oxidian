import type { PdfTarget } from '../core/types'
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
 * Whether a key is *Copy embed*: Ctrl/Cmd+Shift+C, typed outside any field (a field keeps its keys).
 * @param mac - Cmd is the modifier on macOS, Ctrl elsewhere (Obsidian's `Mod`)
 */
export function isCopyEmbedKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'target'>, mac: boolean): boolean {
	const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
	if (!mod || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'c') return false
	const target = e.target as HTMLElement | null
	return !target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}

/** Characters a vault file name can't hold, or that break a link to it. */
const unsafeInName = /[\\/:*?"<>|#^[\]]/g
/** Control characters (C0, DEL, C1): a line break would split the embed `![[…]]` copied with the picture. */
const controlInName = /[\u0000-\u001f\u007f-\u009f]/g
/** The marks that change which way text runs: U+202E would show `x\u202Egnp.exe` as `xexe.png`. */
const directionInName = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
/** The most characters a picture's name has before `.png`: a PDF's page label may be kilobytes long. */
const longestName = 120

/**
 * The name *Save image* gives a picture: the PDF's name and the page as the PDF labels it, `Paper p2.png`, or
 * `Paper p. iv.png` for a label that isn't a number (`piv` would read as a word). Obsidian adds a number when
 * the name is taken. Control characters become spaces, direction marks go, and the name is cut at
 * `longestName` characters.
 * @param pdfBase - the PDF's file name without `.pdf`
 * @param pageLabel - the page's label (`own/labels.ts` `labelOf`): its number when it has none
 */
export function imageFileName(pdfBase: string, pageLabel: string): string {
	// (The label is the PDF's own `/PageLabels`: untrusted text.)
	const label = pageLabel.replace(controlInName, ' ').replace(directionInName, '')
	const page = /^\d+$/.test(label) ? `p${label}` : `p. ${label}`
	const name = `${pdfBase} ${page}`.replace(unsafeInName, '-').replace(/\s+/g, ' ').trim()
	// (Cut by characters, never between the halves of one.)
	return Array.from(name).slice(0, longestName).join('').trim() + '.png'
}

/**
 * What *Save image* copies: the saved picture's embed, then the source line a quote ends with (`— ` and the
 * link to the picture's place in the PDF, labelled with its source; `core/source.ts` `quoteCallout`).
 * @param imageEmbed - `![[Paper p2.png]]`, in the vault's link format
 * @param sourceLink - a link to the picture's region, its alias the source label
 */
export const savedImageText = (imageEmbed: string, sourceLink: string): string => `${imageEmbed}\n— ${sourceLink}`
