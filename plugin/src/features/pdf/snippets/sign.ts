import { formatDate } from '../../../shared/date-format'
import type { DrawingElement } from '../../drawings/model'
import { defaultSignature, type Snippet } from './model'
import { signInArea, type Box } from './place'
import { defaultDateFormat, resolveSnippetText, type SnippetTextContext } from './text'

/*
	──────────────────────────────
	           Sign
	──────────────────────────────
	The *Sign* command and the palette's first entry (design → Snippets and signatures): zoom to an area the
	person drags, place the default signature and the date in it, then go back to the zoom before. Where they only
	click, it goes there at its usual size. With no signature yet it asks for one first, then carries on. It
	drives the PDF view through `SignView`, so it knows nothing of the editor.
*/

/** What *Sign* needs from the PDF view. */
export interface SignView {
	/**
	 * Lets the person drag the area to sign in, and zooms to it (the view's *Zoom to area*).
	 * @returns the area in world units (empty, and not zoomed to, where they only clicked), or null when they gave
	 *   up (Escape, another tool)
	 */
	pickArea(): Promise<Box | null>
	/** The page an area is on, in world units, so what's placed stays on it; null beside the pages. */
	pageOf?(area: Box): Box | null
	/** Adds elements to the page under them (they become annotations, as if drawn), selected. */
	place(elements: DrawingElement[]): void
	/** Waits until the person is done with what was placed (moved or resized it); missing: not waited for. */
	done?(): Promise<void>
	/** Back to the zoom before the area. */
	back(): void
}

/** What *Sign* reads besides the view. */
export interface SignOptions {
	snippets: readonly Snippet[]
	/** The signature chosen in the settings (a note path), if any. */
	preferred?: string | null
	/** For `{{date}}` and the date placed with the signature. */
	text: SnippetTextContext
	/** Sign with this one, whatever the default is (picked from *Sign*'s menu). */
	using?: Snippet
	/** Makes a signature when there's none to place (the dialog); null when the person gave up. */
	make?: () => Promise<Snippet | null>
	/** How the date beside the signature is written; `{{date}}`'s format without one, and no date at all for null. */
	dateFormat?: string | null
	/** For new ids (tests). */
	random?: () => number
}

/** How *Sign* ended. */
export type SignResult = 'signed' | 'no-signature' | 'cancelled'

/**
 * Signs: area, signature and date, back.
 * @returns `no-signature` when there is none to place and none was made, `cancelled` when no area was chosen
 */
export async function sign(view: SignView, options: SignOptions): Promise<SignResult> {
	const signature = options.using ?? defaultSignature(options.snippets, options.preferred) ?? (await options.make?.()) ?? null
	if (!signature) return 'no-signature'
	const area = await view.pickArea()
	if (!area) return 'cancelled'
	const resolve = (text: string) => resolveSnippetText(text, options.text)
	const date = options.dateFormat === null ? '' : formatDate(options.text.now, options.dateFormat?.trim() || defaultDateFormat, options.text.locale)
	// (A text signature, `{{author}}` say, is worked out like any text snippet.)
	// Back to the zoom before, even when placing fails (the error still reaches the caller).
	try {
		view.place(signInArea(signature, date, area, { text: resolve, page: view.pageOf?.(area), random: options.random }))
		await view.done?.()
	} finally {
		// (A click zoomed to nothing: going back would undo a zoom of the person's own.)
		if (area.w || area.h) view.back()
	}
	return 'signed'
}
