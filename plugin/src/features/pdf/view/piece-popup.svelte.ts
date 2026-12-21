import type { Edges } from './popup-place'

/** What the moved parts' pop-up does. */
export interface PiecePopupActions {
	/** Shows the originals of the parts selected too, or covers them. */
	showOriginal(on: boolean): void
	/** Deletes the parts selected, which brings their originals back. */
	remove(): void
}

/** What the pop-up by selected moved parts shows (`PiecePopup.svelte`), kept by `pieces.ts`. */
export class PiecePopupState {
	/** Where it points, in its container's pixels; null while it's closed. */
	anchor: Edges | null = $state.raw(null)
	/** The container's size. */
	bounds: { w: number; h: number } = $state.raw({ w: 0, h: 0 })
	/** How many parts are selected. */
	count = $state(0)
	/** The original shows too (of all of them). */
	original = $state(false)

	constructor(readonly actions: PiecePopupActions) {}
}
