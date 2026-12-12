/*
	──────────────────────────────
	      Gutter card stacking
	──────────────────────────────
	Comment cards sit in a column beside the pages, each lined up with its anchor's height on screen and
	moved just enough not to overlap (design → Comments in the gutter), as in Google Docs or Word.

	→ KEY: cards keep their anchors' order (ties: the order given), and among all non-overlapping placements in
	  that order this picks the one that moves cards least (smallest sum of squared moves). It is isotonic
	  regression: shifting each card by the heights above it turns "no overlap" into "non-decreasing", which
	  pool-adjacent-violators solves exactly in linear time. A pile of cards with one anchor therefore spreads
	  above and below it rather than only downwards.
	→ NOTE: with `focus`, that card sits exactly at its anchor (the card being read or typed in) and the others
	  make room around it.
*/

/** One card to place, in screen space (pixels, y down). */
export interface CardInput {
	/** The anchor's height on screen: where the card's top would like to be. */
	anchor: number
	/** The card's height. */
	height: number
}

/** Stacking settings. */
export interface StackOptions {
	/** Space kept between cards, in pixels. */
	gap?: number
	/** The highest a card may sit (the gutter's top); no limit when missing. */
	top?: number
	/** The index (in the input) of the card to keep exactly at its anchor. */
	focus?: number
}

/** The default space between cards, in pixels. */
export const defaultCardGap = 8

/**
 * The non-decreasing sequence closest (least squares) to `values`: pool-adjacent-violators.
 * @returns one value per input, non-decreasing
 */
function nonDecreasingFit(values: readonly number[]): number[] {
	/** Pooled blocks: their total, size and the first index they cover. */
	const sums: number[] = []
	const sizes: number[] = []
	for (const value of values) {
		sums.push(value)
		sizes.push(1)
		// Merge while a block's mean is above the next one's.
		while (sums.length > 1 && sums[sums.length - 2] * sizes[sizes.length - 1] > sums[sums.length - 1] * sizes[sizes.length - 2]) {
			const sum = sums.pop()!
			const size = sizes.pop()!
			sums[sums.length - 1] += sum
			sizes[sizes.length - 1] += size
		}
	}
	const out: number[] = []
	sums.forEach((sum, i) => {
		for (let k = 0; k < sizes[i]; k++) out.push(sum / sizes[i])
	})
	return out
}

/**
 * Where each card's top goes so none overlap, keeping the anchors' order and moving cards as little as
 * possible (see the file's notes).
 * @param cards - anchors and heights, in any order
 * @returns each card's top, in the input's order
 * @example stackCards([{ anchor: 100, height: 50 }, { anchor: 100, height: 50 }], { gap: 10 }) // [70, 130]
 */
export function stackCards(cards: readonly CardInput[], options: StackOptions = {}): number[] {
	const gap = options.gap ?? defaultCardGap
	const floor = options.top ?? -Infinity
	const order = cards.map((_, i) => i).sort((a, b) => cards[a].anchor - cards[b].anchor || a - b)

	// Shifted by everything stacked above it, "no overlap" becomes "non-decreasing".
	const offsets: number[] = []
	let offset = 0
	for (const i of order) {
		offsets.push(offset)
		offset += cards[i].height + gap
	}
	const targets = order.map((i, k) => cards[i].anchor - offsets[k])

	let shifted: number[]
	const focusAt = options.focus === undefined ? -1 : order.indexOf(options.focus)
	if (focusAt < 0) {
		shifted = nonDecreasingFit(targets).map((s) => Math.max(s, floor))
	} else {
		// The focused card stays put (unless the gutter's top forbids it); the rest fit either side of it.
		const pinned = Math.max(targets[focusAt], floor)
		const above = nonDecreasingFit(targets.slice(0, focusAt)).map((s) => Math.min(Math.max(s, floor), pinned))
		const below = nonDecreasingFit(targets.slice(focusAt + 1)).map((s) => Math.max(s, pinned))
		shifted = [...above, pinned, ...below]
	}

	const tops = new Array<number>(cards.length)
	order.forEach((i, k) => (tops[i] = shifted[k] + offsets[k]))
	return tops
}
