/*
	──────────────────────────────
	      Who reads which cells
	──────────────────────────────
	The reverse index of one sheet's dependencies: for a block of cells that changed, which
	formulas read any of them. Single cells are looked up directly; ranges sit in a bucket per
	column they cover (so a change in column A only checks ranges over column A), and very wide
	ranges (`2:2`) in one list checked every time.

	→ KEY: the index is keyed by what formulas WROTE (`A:A` covers every row, used or not), so a
	  cell typed far below the data still recalculates `=SUM(A:A)`.
*/

import { maxCols, type CellRange } from '../address'

/** A position's key within a sheet: row × columns + column, unique for every cell of the grid. */
export const positionKey = (row: number, col: number) => row * maxCols + col

/** Ranges at most this many columns wide go into column buckets; wider ones into one list. */
const bucketWidth = 64

/** A rectangle with this many cells or fewer is looked up cell by cell. */
const smallArea = 4096

/** One formula's dependency on one range. */
export interface RangeDependency<T> {
	reader: T
	range: CellRange
}

/** Whether two ranges share at least one cell. */
export function intersects(a: CellRange, b: CellRange): boolean {
	return a.start.row <= b.end.row && b.start.row <= a.end.row && a.start.col <= b.end.col && b.start.col <= a.end.col
}

/** The reverse dependency index of one sheet. `T` is whatever identifies a formula (a cell node). */
export class DependentIndex<T> {
	private readonly cells = new Map<number, Set<T>>()
	private readonly columns = new Map<number, Set<RangeDependency<T>>>()
	private readonly wide = new Set<RangeDependency<T>>()

	/** Records that `reader` reads the cell at a position. */
	addCell(reader: T, row: number, col: number): void {
		const key = positionKey(row, col)
		let readers = this.cells.get(key)
		if (!readers) this.cells.set(key, (readers = new Set()))
		readers.add(reader)
	}

	/** Forgets that `reader` reads the cell at a position. */
	removeCell(reader: T, row: number, col: number): void {
		const key = positionKey(row, col)
		const readers = this.cells.get(key)
		if (!readers) return
		readers.delete(reader)
		if (readers.size === 0) this.cells.delete(key)
	}

	/** Records a range dependency; keep the returned object to remove it again. */
	addRange(reader: T, range: CellRange): RangeDependency<T> {
		const dependency = { reader, range }
		if (range.end.col - range.start.col + 1 > bucketWidth) this.wide.add(dependency)
		else {
			for (let col = range.start.col; col <= range.end.col; col++) {
				let bucket = this.columns.get(col)
				if (!bucket) this.columns.set(col, (bucket = new Set()))
				bucket.add(dependency)
			}
		}
		return dependency
	}

	/** Removes a range dependency added with `addRange`. */
	removeRange(dependency: RangeDependency<T>): void {
		const { range } = dependency
		if (range.end.col - range.start.col + 1 > bucketWidth) {
			this.wide.delete(dependency)
			return
		}
		for (let col = range.start.col; col <= range.end.col; col++) {
			const bucket = this.columns.get(col)
			if (!bucket) continue
			bucket.delete(dependency)
			if (bucket.size === 0) this.columns.delete(col)
		}
	}

	/** Adds to `into` every reader of any cell in `area`. */
	readersOf(area: CellRange, into: Set<T>): void {
		const rows = area.end.row - area.start.row + 1
		const cols = area.end.col - area.start.col + 1
		if (rows * cols <= smallArea) {
			for (let row = area.start.row; row <= area.end.row; row++) {
				for (let col = area.start.col; col <= area.end.col; col++) {
					const readers = this.cells.get(positionKey(row, col))
					if (readers) for (const reader of readers) into.add(reader)
				}
			}
		} else {
			for (const [key, readers] of this.cells) {
				const row = Math.floor(key / maxCols)
				const col = key - row * maxCols
				if (row >= area.start.row && row <= area.end.row && col >= area.start.col && col <= area.end.col) {
					for (const reader of readers) into.add(reader)
				}
			}
		}

		const addOverlapping = (bucket: Set<RangeDependency<T>>) => {
			for (const dependency of bucket) if (intersects(dependency.range, area)) into.add(dependency.reader)
		}
		if (cols <= 256) {
			for (let col = area.start.col; col <= area.end.col; col++) {
				const bucket = this.columns.get(col)
				if (bucket) addOverlapping(bucket)
			}
		} else {
			for (const [col, bucket] of this.columns) if (col >= area.start.col && col <= area.end.col) addOverlapping(bucket)
		}
		addOverlapping(this.wide)
	}
}
