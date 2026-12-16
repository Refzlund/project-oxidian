/*
	──────────────────────────────
	   Two structural changes, both
	──────────────────────────────
	Two structural changes made at the same moment on one sheet (`sheet-ops.ts`): what each becomes when done after
	the other, so both apply and the two orders agree (operational transformation: `a` then `b'` gives the same
	lines as `b` then `a'`). Exact:
	  - for changes on two sheets, and for inserted and deleted rows or columns against each other;
	  - for an insertion, deletion or move against a change of the other axis, except a sort against a column move
	    whose lines reach into the sort's columns (`colsThrough`: the sorted columns wouldn't be one span any more).
	    A sort whose columns are all deleted is simply dropped;
	  - for a move or a sort against a change of its own axis wholly outside the lines it moves (`touched`): an
	    insertion at either edge of them is outside, a deletion only when it ends at or before their first line or
	    starts after their last;
	  - for two sorts whose rows, or whose columns, don't overlap (meeting at an edge is apart).
	Anything else (a sort racing a sort over the same cells, a move racing a change inside the lines it moves, a sort
	against a column move through its columns) has no exact composition: null, and `own-changes.ts` undoes the
	loser's change instead.

	→ KEY: ties go to the winner: rows both inserted at one place put the winner's first.
	→ NOTE: "the same lines" is every cell in the same place, not always every formula's text: a range reference can
	  read differently in the two orders by the engine's range rules, when one change inserts lines inside it where
	  the other deletes, or moves some of its lines out while the other deletes the rest. `line-transform.test.ts`
	  (`raceOver`) names both races and counts them.
	→ KEY: inverting a change (`inverseOp`) maps every line it kept back where it was; a line it created has nowhere
	  to go back to (`movedAddress` through the inverse is null).
*/

import type { LineOp } from './sheet-ops'

/** The axis a change moves lines along (a sort moves rows). */
const axisOf = (op: LineOp): 'row' | 'col' => (op.kind === 'rows' ? 'row' : op.axis)

/** `[from, to)`: the lines a change can move, delete or create; every index outside it stays. */
function span(op: LineOp): [number, number] {
	if (op.kind === 'rows') return [op.first, op.first + op.order.length]
	if (op.kind === 'move') return [Math.min(op.at, op.to), Math.max(op.at, op.to) + op.count]
	return [op.at, Infinity]
}

/** `[from, to)`: the lines a change itself touches (an insertion touches none, only the place it goes in). */
const touched = (op: LineOp): [number, number] => (op.kind === 'lines' ? [op.at, op.count > 0 ? op.at : op.at - op.count] : span(op))

/** How far a change of lines wholly before `index` shifts it (inserted lines push it on, deleted ones pull it back). */
const shiftBefore = (op: LineOp): number => (op.kind === 'lines' ? op.count : 0)

/** `op` with every index it names moved by `by` (it lies wholly after the change that moved them). */
function shifted(op: LineOp, by: number): LineOp {
	if (!by) return op
	if (op.kind === 'rows') return { ...op, first: op.first + by, order: op.order.map((row) => (row < 0 ? row : row + by)) }
	if (op.kind === 'move') return { ...op, at: op.at + by, to: op.to + by }
	return { ...op, at: op.at + by }
}

/** Where index `index` goes when `count` lines are deleted from `at`: to `at` when it is one of them. */
const throughDelete = (index: number, at: number, count: number) => (index < at ? index : index < at + count ? at : index - count)

/** A sort's columns after a change of columns: null when it isn't one span any more in a way that is exact (a move through it). */
function colsThrough(rows: Extract<LineOp, { kind: 'rows' }>, col: LineOp): LineOp[] | null {
	const [c0, c1] = rows.cols
	if (col.kind === 'move') {
		const [lo, hi] = span(col)
		return hi <= c0 || lo > c1 ? [rows] : null
	}
	if (col.kind !== 'lines') return null
	if (col.count > 0) return [{ ...rows, cols: [c0 < col.at ? c0 : c0 + col.count, c1 < col.at ? c1 : c1 + col.count] }]
	const at = col.at
	const count = -col.count
	const first = c0 >= at && c0 < at + count ? at + count : c0
	const last = c1 >= at && c1 < at + count ? at - 1 : c1
	return first > last ? [] : [{ ...rows, cols: [throughDelete(first, at, count), throughDelete(last, at, count)] }]
}

/**
 * `a` done after `b`, and `b` after `a` (both made from the same lines), or null when there is no exact way.
 * @param aWins - `a` is the winning change: at a tie its inserted lines come first
 */
export function transformPair(a: LineOp, b: LineOp, aWins: boolean): [LineOp[], LineOp[]] | null {
	if (a.sheet !== b.sheet) return [[a], [b]]
	if (axisOf(a) !== axisOf(b)) {
		if (a.kind === 'rows') return withOther(colsThrough(a, b), [b])
		if (b.kind === 'rows') return withOther([a], colsThrough(b, a))
		return [[a], [b]]
	}
	if (a.kind === 'lines' && b.kind === 'lines') return linesPair(a, b, aWins)
	// A move or a sort: exact only against a change wholly outside the lines it moves.
	const [aLo, aHi] = touched(a)
	const [bLo, bHi] = touched(b)
	if (a.kind === 'rows' && b.kind === 'rows') {
		const apart = aHi <= bLo || bHi <= aLo || a.cols[1] < b.cols[0] || b.cols[1] < a.cols[0]
		return apart ? [[a], [b]] : null
	}
	if (aHi <= bLo) return [[a], [shifted(b, shiftBefore(a))]]
	if (bHi <= aLo) return [[shifted(a, shiftBefore(b))], [b]]
	return null
}

/** Both sides of a pair, or null when one side has no exact way. */
const withOther = (a: LineOp[] | null, b: LineOp[] | null): [LineOp[], LineOp[]] | null => (a && b ? [a, b] : null)

/** Inserted and deleted lines against each other (see `transformPair`). */
function linesPair(a: Extract<LineOp, { kind: 'lines' }>, b: Extract<LineOp, { kind: 'lines' }>, aWins: boolean): [LineOp[], LineOp[]] {
	if (a.count > 0 && b.count > 0) {
		const aFirst = a.at < b.at || (a.at === b.at && aWins)
		return [[aFirst ? a : { ...a, at: a.at + b.count }], [aFirst ? { ...b, at: b.at + a.count } : b]]
	}
	if (a.count > 0) return insertAndDelete(a, b)
	if (b.count > 0) {
		const [bThen, aThen] = insertAndDelete(b, a)
		return [aThen, bThen]
	}
	return [deleteAfterDelete(a, b), deleteAfterDelete(b, a)]
}

/** Lines inserted (`ins`) and lines deleted (`del`) at the same moment: each after the other. */
function insertAndDelete(ins: Extract<LineOp, { kind: 'lines' }>, del: Extract<LineOp, { kind: 'lines' }>): [LineOp[], LineOp[]] {
	const at = del.at
	const count = -del.count
	// Inserted inside the deleted lines: the new ones stay, where the deleted block was, and the deletion splits round them.
	if (ins.at > at && ins.at < at + count) {
		return [[{ ...ins, at }], [{ ...del, count: -(ins.at - at) }, { ...del, at: at + ins.count, count: -(at + count - ins.at) }]]
	}
	if (ins.at <= at) return [[ins], [{ ...del, at: at + ins.count }]]
	return [[{ ...ins, at: ins.at - count }], [del]]
}

/** Lines `a` deletes, once `b`'s deletion is done: those `b` left, where they went (none: nothing left to do). */
function deleteAfterDelete(a: Extract<LineOp, { kind: 'lines' }>, b: Extract<LineOp, { kind: 'lines' }>): LineOp[] {
	const [p, n, q, m] = [a.at, -a.count, b.at, -b.count]
	const overlap = Math.max(0, Math.min(p + n, q + m) - Math.max(p, q))
	return n - overlap > 0 ? [{ ...a, at: throughDelete(p, q, m), count: -(n - overlap) }] : []
}

/**
 * Two runs of changes made at the same moment from the same lines: `as` done after `bs`, and `bs` after `as`, or null
 * when some pair has no exact way.
 * @param aWins - `as` are the winner's
 */
export function transformRuns(as: readonly LineOp[], bs: readonly LineOp[], aWins: boolean): [LineOp[], LineOp[]] | null {
	if (!as.length || !bs.length) return [[...as], [...bs]]
	if (as.length === 1 && bs.length === 1) return transformPair(as[0], bs[0], aWins)
	if (as.length > 1) {
		const head = transformRuns([as[0]], bs, aWins)
		const rest = head && transformRuns(as.slice(1), head[1], aWins)
		return head && rest ? [[...head[0], ...rest[0]], rest[1]] : null
	}
	const head = transformRuns(as, [bs[0]], aWins)
	const rest = head && transformRuns(head[0], bs.slice(1), aWins)
	return head && rest ? [rest[0], [...head[1], ...rest[1]]] : null
}

/** Whether two changes do the same to the same lines (`transformRuns` may hand one back as it was, or as a copy). */
export function sameLineOp(a: LineOp, b: LineOp): boolean {
	const fields = ['kind', 'sheet', 'axis', 'at', 'count', 'to', 'first', 'cols', 'order']
	return JSON.stringify(a, fields) === JSON.stringify(b, fields)
}

/** The change that puts back what `op` did to its lines' places: a line `op` created goes nowhere through it. */
export function inverseOp(op: LineOp): LineOp {
	if (op.kind === 'lines') return { ...op, count: -op.count }
	if (op.kind === 'move') return { ...op, at: op.to, to: op.at }
	const order = op.order.map(() => -1)
	op.order.forEach((to, i) => {
		if (to >= 0) order[to - op.first] = op.first + i
	})
	return { ...op, order }
}
