import { cropImage, extractInk, inkBounds, isCutOut } from '../convert/ink-extract'
import type { RgbaImage } from '../convert/perspective'
import { atMost, mostSaved } from './picture-file'

/** The longest side the preview is worked out at, so the strength slider answers at once. */
const mostPreviewed = 800

/** A picture ready to be a snippet's. */
export interface SnippetPicture {
	image: RgbaImage
	/** It's ink alone, so it's turned light on dark paper (`drawings/ink-picture.ts`). */
	ink: boolean
}

/**
 * A picture picked for a snippet, and what's kept of it: its ink, or all of it (the dialog's state).
 *
 * → KEY: removing the paper is an aid: where no ink stands out, the picture is kept as it is, and can always be saved.
 */
export class PictureChoice {
	/** Keep only the ink. Starts off when there's none to find. */
	removePaper = $state(true)
	/** How faint a mark still counts as ink (`InkOptions.strength`). */
	strength = $state(0.5)

	readonly #picture: RgbaImage
	readonly #small: RgbaImage
	/** The small picture's ink at this strength; null when none stands out. */
	#ink = $derived.by(() => extractInk(this.#small, { strength: this.strength }))

	constructor(picture: RgbaImage) {
		this.#picture = picture
		this.#small = atMost(picture, mostPreviewed)
		this.removePaper = this.#ink !== null
	}

	/** Whether ink stands out from a paper at this strength. */
	get found(): boolean {
		return this.#ink !== null
	}

	/** What the snippet will be, small. */
	get preview(): RgbaImage {
		return (this.removePaper && this.#ink?.image) || whole(this.#small)
	}

	/** What the snippet will be, at the size it's saved. */
	result(): SnippetPicture {
		const ink = this.removePaper ? extractInk(this.#picture, { strength: this.strength }) : null
		return ink ? { image: atMost(ink.image, mostSaved), ink: true } : { image: atMost(whole(this.#picture), mostSaved), ink: isCutOut(this.#picture) }
	}
}

/** A picture as it is, less the clear room round a cut-out one (it would only make it small on the page). */
function whole(picture: RgbaImage): RgbaImage {
	const bounds = isCutOut(picture) ? inkBounds(picture, 8) : null
	return bounds ? cropImage(picture, bounds) : picture
}
