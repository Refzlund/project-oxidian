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

	/**
	 * @param small - the picture as previewed (tests give their own)
	 * @throws when there's nothing in the picture: it would sign invisibly
	 */
	constructor(picture: RgbaImage, small = atMost(picture, mostPreviewed)) {
		if (!inkBounds(picture, 8)) throw new Error('This picture is clear all through: there’s nothing in it to see.')
		this.#picture = picture
		this.#small = small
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
		// (What the preview showed is what's saved: its ink, smaller, where the full picture is judged otherwise.)
		const shown = this.removePaper ? this.#ink : null
		const ink = shown && (extractInk(this.#picture, { strength: this.strength }) ?? shown)
		return ink ? { image: atMost(ink.image, mostSaved), ink: true } : { image: atMost(whole(this.#picture), mostSaved), ink: isCutOut(this.#picture) }
	}
}

/** The picture the dialog shows: the last one picked, being read, read, or why it couldn't be. */
export class PickedPicture {
	choice: PictureChoice | null = $state.raw(null)
	reading = $state(false)
	/** Why the picture can't be used, for the person; `''` for nothing wrong. */
	error = $state('')
	#picks = 0

	/** Shows a picture once it's read. One picked later wins, however long this one takes. */
	async use(read: Promise<RgbaImage>): Promise<void> {
		const pick = ++this.#picks
		this.reading = true
		this.error = ''
		try {
			const picture = await read
			if (pick === this.#picks) this.choice = new PictureChoice(picture)
		} catch (failure) {
			if (pick !== this.#picks) return
			console.error('[Oxidian] PDF snippets: the picture could not be used', failure)
			this.choice = null
			this.error = failure instanceof Error ? failure.message : String(failure)
		} finally {
			if (pick === this.#picks) this.reading = false
		}
	}
}

/** A picture as it is, less the clear room round a cut-out one (it would only make it small on the page). */
function whole(picture: RgbaImage): RgbaImage {
	const bounds = isCutOut(picture) ? inkBounds(picture, 8) : null
	return bounds ? cropImage(picture, bounds) : picture
}
