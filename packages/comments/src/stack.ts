/** A card to place in a gutter: its thread id, the y of the text or pin it belongs to, and its height. */
export interface StackItem {
	id: string;
	/** Where the card would like to sit: level with the first line of its text (same units as `height`). */
	anchorY: number;
	height: number;
}

/**
 * Places gutter cards in one column so none overlap, as Google Docs does. Cards keep the order of their
 * anchors (ties keep the input order). Each sits at its anchor unless the card above pushes it down.
 * With an open card, that card sits exactly at its anchor: the cards below it are pushed down from it, and
 * the cards above it are pushed up just enough to clear it (which can put them above 0).
 * Shared by the notes gutter and the PDF gutter.
 * @param gap - the space kept between two cards
 * @param openId - the open card's id, if any
 * @returns each card's top, in anchor order
 * @example stackCards([{ id: 'a', anchorY: 0, height: 50 }, { id: 'b', anchorY: 10, height: 50 }], 8)
 *   // [{ id: 'a', y: 0 }, { id: 'b', y: 58 }]
 */
export function stackCards(items: readonly StackItem[], gap: number, openId?: string): { id: string; y: number }[] {
	const sorted = items.map((item, index) => ({ item, index })).sort((a, b) => a.item.anchorY - b.item.anchorY || a.index - b.index).map(({ item }) => item);
	const ys = sorted.map((item) => item.anchorY);
	const open = openId === undefined ? -1 : sorted.findIndex((item) => item.id === openId);

	// Downwards from the top, or from the open card: each card clears the one above it.
	for (let i = Math.max(open, 0) + 1; i < sorted.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + sorted[i - 1].height + gap);

	if (open > 0) {
		// The cards above the open one stack among themselves as usual, then move up to clear the card below.
		for (let i = 1; i < open; i++) ys[i] = Math.max(ys[i], ys[i - 1] + sorted[i - 1].height + gap);
		for (let i = open - 1; i >= 0; i--) ys[i] = Math.min(ys[i], ys[i + 1] - gap - sorted[i].height);
	}
	return sorted.map((item, i) => ({ id: item.id, y: ys[i] }));
}
