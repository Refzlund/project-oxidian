import type { DrawingElement } from '../../drawings/model'
import { defaultSignature, type Snippet } from './model'
import { signInArea, type Box } from './place'
import { defaultDateFormat, resolveSnippetText, type SnippetTextContext } from './text'

/*
	──────────────────────────────
	           Sign
	──────────────────────────────
	The *Sign* command and the palette's first entry (design → Snippets and signatures): zoom to an area the
	person drags, place the default signature and the date in it, then go back to the zoom before. It drives
	the PDF view through `SignView`, so it knows nothing of the editor.
*/

/** What *Sign* needs from the PDF view. */
export interface SignView {
	/**
	 * Lets the person drag the area to sign in, and zooms to it (the view's *Zoom to area*).
	 * @returns the area in world units, or null when they gave up (Escape, another tool)
	 */
	pickArea(): Promise<Box | null>
	/** Adds elements to the page under them (they become annotations, as if drawn), selected. */
	place(elements: DrawingElement[]): void
	/** Waits until the person is done with what was placed (moved or resized it); missing: not waited for. */
	done?(): Promise<void>
	/** Back to the zoom before the area. */
	back(): void
	/** Tells the person something (no signature yet). */
	say(message: string): void
}

/** What *Sign* reads besides the view. */
export interface SignOptions {
	snippets: readonly Snippet[]
	/** The signature chosen in the settings (a note path), if any. */
	preferred?: string | null
	/** For `{{date}}` and the date placed with the signature. */
	text: SnippetTextContext
	/** How the date is written; `{{date}}`'s format without one. */
	dateFormat?: string
	/** For new ids (tests). */
	random?: () => number
}

/** How *Sign* ended. */
export type SignResult = 'signed' | 'no-signature' | 'cancelled'

/**
 * Signs: area, signature and date, back.
 * @returns `no-signature` (and says so) when there is none to place, `cancelled` when no area was chosen
 */
export async function sign(view: SignView, options: SignOptions): Promise<SignResult> {
	const signature = defaultSignature(options.snippets, options.preferred)
	if (!signature) {
		view.say('There’s no signature to place yet. Make a snippet named “Signature” in the snippets folder (draw it, or use a photo).')
		return 'no-signature'
	}
	const area = await view.pickArea()
	if (!area) return 'cancelled'
	const resolve = (text: string) => resolveSnippetText(text, options.text)
	const date = resolve(`{{date:${options.dateFormat ?? defaultDateFormat}}}`)
	// (A text signature, `{{author}}` say, is worked out like any text snippet.)
	// Back to the zoom before, even when placing fails (the error still reaches the caller).
	try {
		view.place(signInArea(signature, date, area, { text: resolve, random: options.random }))
		await view.done?.()
	} finally {
		view.back()
	}
	return 'signed'
}
