/**
 * A list with one entry moved: the entry at `from` taken out and put back so it ends up at index `to`.
 * Out-of-range indexes are clamped; the old list is left as it was.
 * @example moveItem(['a', 'b', 'c'], 0, 2) // ['b', 'c', 'a']
 */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
	const next = [...list]
	if (from < 0 || from >= next.length) return next
	const [item] = next.splice(from, 1)
	next.splice(Math.max(0, Math.min(next.length, to)), 0, item)
	return next
}

/**
 * Where a dragged entry lands when dropped on the row at `over`: before that row when dropped on its upper
 * half, after it on its lower half. Returned as the index `moveItem` takes (counted after the entry is taken
 * out), so dropping an entry next to itself leaves it where it was.
 * @param from - the dragged entry's index
 * @param over - the index of the row it was dropped on
 * @param lowerHalf - whether it was dropped on that row's lower half
 */
export function dropIndex(from: number, over: number, lowerHalf: boolean): number {
	const slot = over + (lowerHalf ? 1 : 0)
	return slot > from ? slot - 1 : slot
}
