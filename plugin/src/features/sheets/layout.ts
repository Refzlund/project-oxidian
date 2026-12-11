/*
	──────────────────────────────
	      Where rows and columns are
	──────────────────────────────
	Positions along one axis of the grid (rows or columns), so the grid can draw only what is in view
	and find the cell under the pointer. Pure.

	→ KEY: a hidden row or column has size 0, so everything after it closes up and the pointer can
	  never land on it.
*/

/** Default sizes in pixels, as close to Sheets' as Obsidian's fonts allow. */
export const defaultColumnWidth = 100
export const defaultRowHeight = 24
/** The header strips: the column letters' height and the row numbers' width. */
export const headerHeight = 24
export const rowHeaderWidth = 46

/** How far the grid reaches: at least Sheets' new-sheet size, and always past the data. */
export function gridExtent(used: { rows: number; cols: number }): { rows: number; cols: number } {
	return { rows: Math.max(1000, used.rows + 100), cols: Math.max(26, used.cols + 5) }
}

/** Positions along one axis: where each row (or column) starts and how big it is. */
export class Axis {
	/** `offsets[i]` is where line i starts; `offsets[count]` is the total size. */
	readonly offsets: Float64Array

	constructor(
		readonly count: number,
		size: (index: number) => number
	) {
		this.offsets = new Float64Array(count + 1)
		for (let i = 0; i < count; i++) this.offsets[i + 1] = this.offsets[i] + Math.max(0, size(i))
	}

	/** Where line `index` starts (the end of the axis for indexes past it). */
	start(index: number): number {
		return this.offsets[Math.max(0, Math.min(this.count, index))]
	}

	/** How big line `index` is (0 when hidden). */
	size(index: number): number {
		return index < 0 || index >= this.count ? 0 : this.offsets[index + 1] - this.offsets[index]
	}

	/** Where line `index` ends. */
	end(index: number): number {
		return this.start(index + 1)
	}

	/** Everything together. */
	get total(): number {
		return this.offsets[this.count]
	}

	/**
	 * The line at a position: the last line starting at or before it (so a hidden line, size 0, is
	 * never found), kept within the axis.
	 */
	indexAt(position: number): number {
		let low = 0
		let high = this.count - 1
		while (low < high) {
			const mid = (low + high + 1) >> 1
			if (this.offsets[mid] <= position) low = mid
			else high = mid - 1
		}
		// Past hidden lines that start at the same place.
		while (low < this.count - 1 && this.size(low) === 0 && this.offsets[low + 1] <= position) low++
		return low
	}

	/** The lines overlapping [from, to), as a first and last index (last < first when none). */
	linesIn(from: number, to: number): { first: number; last: number } {
		if (to <= from || this.count === 0) return { first: 0, last: -1 }
		return { first: this.indexAt(from), last: this.indexAt(Math.max(from, to - 0.5)) }
	}
}
