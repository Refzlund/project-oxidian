/*
	──────────────────────────────
	     Flash Fill: learning
	──────────────────────────────
	Finds the cheapest program (`flash-fill-rank.ts`) that writes every example from its row:

	1. Candidates: every source atom that writes, on every example row, text found in that
	   example's output. Slices come from the lead example (the shortest output): each piece of its
	   output found in a source cell gives the positions falling at the piece's two ends, grouped
	   by where they fall on the other example rows, so positions agreeing on every example are one
	   candidate with the cheapest name kept. Atoms writing the same texts from the same column
	   are one candidate too.
	2. Search: a cheapest-path search (Dijkstra) over states "how much of each example's output is
	   written, and which column the last atom read", stepping by a candidate or by a constant every
	   example shows at its current place. The first complete state popped is the program.

	→ KEY: this is FlashFill's intersection of the examples' version spaces, built lazily: a state
	  holds one position per example, so only programs consistent with every example get extended.
	→ KEY: the constants rule, so fixed text is never passed off as a pattern (filling a constant is
	  the fill handle's job; Excel's Flash Fill refuses it too):
	  - a program reads at least one source cell;
	  - letters and digits written as fixed text are "confirmed" when two examples with different
	    outputs all show them, and are then free. Unconfirmed (one example, or the same text typed
	    twice), they must be whole words of two or more characters: every run of letters and digits
	    in the constant starts and ends at a space, punctuation, or the start or end of the output,
	    never glued to a piece read from a source inside a word. So `john.smith@company.com` from
	    one example fixes `company` and `com`, while `Done` beside `Apple pie` can't be `Don` plus
	    the last letter of the first word (the next rows would get `Donx`, `Donw`), nor `Food` be
	    `Foo` plus a read `d`. The two-character floor keeps a lone letter, far more likely an
	    initial, from being fixed: `Opera, P.` reads the `P` (`Don, S.`) instead of writing `P.`
	    on every row, which two atoms fewer would otherwise win.
	  Punctuation and spaces may always be fixed text (`, ` in `Opera, Priyanka`).
	→ NOTE: both steps are bounded (`SearchBudget`); over budget gives no program, not a cut-short guess.
	→ NOTE: atoms writing '' on an example aren't candidates, so an optional middle name needs
	  examples that all have one, or all lack it.
*/

import { dateOrderOf, inferDateFormats, inferNumberFormats, readDates, readNumber, type DateOrder } from './flash-fill-formats'
import { RowScans, runAtom, wholeToken, type Atom, type EachAtom, type KeepAtom, type Program, type SliceAtom, type SourceAtom } from './flash-fill-program'
import { columnSwitchCost, constCost, costOf, dateOrderGuessCost, sliceCost } from './flash-fill-rank'
import { caseChanges, changeCase, evalPosition, initialOf, isMark, positionsAt, Scan, tokenClasses, type CaseChange, type Position, type TokenClass } from './flash-fill-text'

/** Bounds on one learning run, so a pathological example (`aaaa…` against `aaaa…`) can't stall the sheet. */
export interface SearchBudget {
	/** The most candidate atoms tried plus date and number formats inferred; past it, no program is learnt. */
	work: number
	/** The most search states expanded; past it, no program is learnt. */
	states: number
}

/** An example: the row it was typed on and the text typed. */
export interface LearnExample {
	/** The row's index in `sources`. */
	row: number
	/** The text the program must write for that row; never ''. */
	output: string
}

/** An example row ready to learn from. */
interface ExampleRow {
	/** The row's source cells. */
	scans: RowScans
	/** The text typed for it. */
	output: string
}

/** A source atom that fits every example somewhere. */
interface Candidate {
	/** The atom. */
	atom: SourceAtom
	/** Its cost (`costOf`, plus a date-order guess). */
	cost: number
	/** What it writes on each example row, in example order; each found in that example's output. */
	outputs: string[]
}

/** The positions falling at one place of the lead example's cell that fall at the same places on every other example row. */
interface PositionGroup {
	/** Where they fall on each example row, in example order. */
	at: number[]
	/** The positions, in no order of preference (`cheapestSlice` picks). */
	positions: Position[]
}

/** What the candidate generators share. */
interface Context {
	/** All source rows, for reading a column's date order. */
	sources: readonly (readonly string[])[]
	/** The example rows. */
	rows: ExampleRow[]
	/** The index in `rows` of the example slices, parts, dates and numbers are found in. */
	lead: number
	/** How many source columns the example rows have. */
	columnCount: number
	/** Where candidates go. */
	pool: Pool
}

/*
	→ GOTCHA: the pool keeps the first of two equal-cost atoms writing the same texts, so the lists
	  below are tried AGAINST their order of preference on purpose: a preference then holds only
	  because `flash-fill-rank.ts` prices it, and a test that removes the price sees it go.
*/

/** The case changes, least preferred first (see the GOTCHA above). */
const changesTried: readonly CaseChange[] = [...caseChanges].reverse()

/** The token classes, least preferred first (see the GOTCHA above). */
const classesTried: readonly TokenClass[] = [...tokenClasses].reverse()

/** The token classes an `each` atom joins, least preferred first; `number` is left out, its tokens being `digits` and `alnum` ones with a mark. */
const eachClasses: readonly TokenClass[] = ['digits', 'alnum', 'letters', 'word']

/** The classes a `keep` atom keeps, most preferred first: they cost the same, so when two keep the same characters this order alone decides ("the digits" over "the letters and digits"). */
const keepClasses: readonly KeepAtom['cls'][] = ['digits', 'letters', 'alnum']

/** The most punctuation an `each` atom writes between items (`. ` in `P. O.`). */
const maxEachGap = 3

/** The longest piece of an output tried as a date or a number. */
const maxFormatPiece = 40

/** How many rows a column's date order is read from (`dateOrderOf`), so the preview stays quick on a long sheet. */
const dateOrderSample = 2_000

/** An output split into digit runs, letter runs and single other characters, for finding date and number pieces. */
const pieceRuns = /[0-9]+|\p{L}+|[^0-9\p{L}]/gu

/**
 * Candidates, kept unique by column and output texts, the cheaper one winning; also the keeper of
 * the work budget, since trying atoms is most of a learning run's work.
 */
class Pool {
	/** The example rows each atom is checked against. */
	readonly #rows: ExampleRow[]
	/** Work units left (`SearchBudget.work`). */
	#workLeft: number
	/** Candidates by column and output texts. */
	readonly #byKey = new Map<string, Candidate>()
	/** Whether the work budget ran out; the run then learns nothing, and generators stop early. */
	overflowed = false

	/**
	 * @param rows - The example rows.
	 * @param work - The work budget (`SearchBudget.work`).
	 */
	constructor(rows: ExampleRow[], work: number) {
		this.#rows = rows
		this.#workLeft = work
	}

	/**
	 * Counts work against the budget.
	 * @returns false, and marks the pool `overflowed`, once the budget is spent.
	 */
	spend(units = 1): boolean {
		this.#workLeft -= units
		if (this.#workLeft < 0) this.overflowed = true
		return !this.overflowed
	}

	/**
	 * Adds an atom if, on every example row, it writes text found in that example's output, and no
	 * cheaper atom from the same column writes the same texts. Each offer is one unit of work.
	 * @param extraCost - Cost on top of `costOf` (a date-order guess).
	 */
	offer(atom: SourceAtom, extraCost = 0): void {
		if (!this.spend()) return
		const outputs: string[] = []
		for (const row of this.#rows) {
			const out = runAtom(atom, row.scans)
			if (out === null || !row.output.includes(out)) return
			outputs.push(out)
		}

		const key = `${atom.col}\u0000${outputs.join('\u0000')}`
		const cost = costOf(atom) + extraCost
		const known = this.#byKey.get(key)
		if (known && known.cost <= cost) return
		this.#byKey.set(key, { atom, cost, outputs })
	}

	/** The candidates, in the order first found. */
	candidates(): Candidate[] {
		return [...this.#byKey.values()]
	}
}

/**
 * Learns the simplest program that writes every example from its row's source cells.
 * @param sources - Every row's source cell texts (also read for a column's date order).
 * @param examples - At least one example, outputs non-empty.
 * @returns The program, or null when none fits every example, or the search ran over budget.
 */
export function learnProgram(sources: readonly (readonly string[])[], examples: readonly LearnExample[], budget: SearchBudget): Program | null {
	if (examples.length === 0) return null
	const rows = examples.map((example) => ({ scans: new RowScans(sources[example.row] ?? []), output: example.output }))
	let lead = 0
	rows.forEach((row, index) => {
		if (row.output.length < rows[lead].output.length) lead = index
	})
	const columnCount = Math.max(0, ...examples.map((example) => sources[example.row]?.length ?? 0))

	const pool = new Pool(rows, budget.work)
	const context: Context = { sources, rows, lead, columnCount, pool }
	addSlices(context)
	addParts(context)
	addEach(context)
	addKeeps(context)
	addDates(context)
	addNumbers(context)
	if (pool.overflowed) return null

	const atoms = cheapestProgram(
		rows.map((row) => row.output),
		lead,
		pool.candidates(),
		budget.states
	)
	return atoms ? { atoms } : null
}

/*
	──────────────────────────────
	          Candidates
	──────────────────────────────
*/

/** Slices: every piece of the lead output found in a lead source cell, under every case change. */
function addSlices(context: Context): void {
	const leadRow = context.rows[context.lead]
	const output = leadRow.output
	for (let col = 0; col < context.columnCount; col++) {
		const scan = leadRow.scans.cell(col)
		const text = scan.text
		if (!text) continue

		const groupCache = new Map<number, PositionGroup[]>()
		const groupsAt = (at: number): PositionGroup[] => {
			let groups = groupCache.get(at)
			if (!groups) {
				groups = positionGroups(context.rows, col, scan, at)
				groupCache.set(at, groups)
			}
			return groups
		}

		for (let from = 0; from < text.length && !context.pool.overflowed; from++) {
			// A place no position names (mid-word deep in a long cell), or whose names land nowhere on
			// another example row, can't start a slice.
			if (groupsAt(from).length === 0) continue
			for (const change of changesTried) {
				const rest = changeCase(text.slice(from), change)
				// A change that alters the length (`ß` → `SS`) can't be matched character by character.
				if (rest.length !== text.length - from) continue
				// Every shorter piece of a found piece is found too, so the longest match gives them all.
				const longest = longestMatch(rest, output)
				for (let size = 1; size <= longest; size++) offerSlices(context.pool, col, groupsAt(from), groupsAt(from + size), change)
			}
		}
	}
}

/** The length of the longest start of `text` found anywhere in `output`. */
function longestMatch(text: string, output: string): number {
	const reachable = Math.min(text.length, output.length)
	let longest = 0
	for (let at = 0; at + longest < output.length && longest < reachable; at++) {
		let length = 0
		while (length < text.length && at + length < output.length && text[length] === output[at + length]) length++
		longest = Math.max(longest, length)
	}
	return longest
}

/** The positions falling at `at` in a lead source cell, grouped by where they fall on every example row. */
function positionGroups(rows: ExampleRow[], col: number, scan: Scan, at: number): PositionGroup[] {
	const groups = new Map<string, PositionGroup>()
	for (const position of positionsAt(scan, at)) {
		const places: number[] = []
		for (const row of rows) {
			const place = evalPosition(position, row.scans.cell(col))
			if (place === null) break
			places.push(place)
		}
		if (places.length < rows.length) continue
		const key = places.join(',')
		const group = groups.get(key)
		if (group) group.positions.push(position)
		else groups.set(key, { at: places, positions: [position] })
	}
	return [...groups.values()]
}

/** Offers the cheapest slice for every pair of start and end groups that keeps the start before the end on every row. */
function offerSlices(pool: Pool, col: number, fromGroups: PositionGroup[], toGroups: PositionGroup[], change: CaseChange): void {
	for (const fromGroup of fromGroups) {
		for (const toGroup of toGroups) {
			if (pool.overflowed) return
			if (fromGroup.at.some((from, index) => from >= toGroup.at[index])) continue
			pool.offer(cheapestSlice(col, fromGroup.positions, toGroup.positions, change))
		}
	}
}

/**
 * The cheapest slice between two groups of interchangeable positions: the cheapest of each, unless
 * a token's start and end are both there, which costs that token once (rank rule 4) and wins a tie.
 */
function cheapestSlice(col: number, froms: Position[], tos: Position[], change: CaseChange): SliceAtom {
	let best: Pick<SliceAtom, 'from' | 'to'> = { from: froms[0], to: tos[0] }
	let bestCost = sliceCost(best)
	for (const from of froms) {
		for (const to of tos) {
			const pair = { from, to }
			const cost = sliceCost(pair)
			// A whole token wins a tie: "the 1st word" also skips a row's leading spaces, where "from the start" wouldn't.
			if (cost < bestCost || (cost === bestCost && wholeToken(pair) && !wholeToken(best))) {
				best = pair
				bestCost = cost
			}
		}
	}
	return { kind: 'slice', col, from: best.from, to: best.to, case: change }
}

/** Parts: the first or last few characters of every lead token, when the lead output holds them. */
function addParts(context: Context): void {
	const leadRow = context.rows[context.lead]
	const output = leadRow.output
	for (let col = 0; col < context.columnCount; col++) {
		const scan = leadRow.scans.cell(col)
		for (const cls of classesTried) {
			const spans = scan.tokens(cls)
			for (let index = 0; index < spans.length; index++) {
				if (context.pool.overflowed) return
				const token = scan.text.slice(spans[index].start, spans[index].end)
				for (const change of changesTried) {
					const changed = changeCase(token, change)
					if (changed.length !== token.length) continue
					for (let length = 1; length < token.length; length++) {
						for (const side of ['start', 'end'] as const) {
							const piece = side === 'start' ? changed.slice(0, length) : changed.slice(token.length - length)
							if (!output.includes(piece)) continue
							for (const k of [index - spans.length, index + 1]) context.pool.offer({ kind: 'part', col, cls, k, side, length, case: change })
						}
					}
				}
			}
		}
	}
}

/**
 * Each: every token of a class joined, read off any example holding two or more such tokens: the
 * first two items in its output and the punctuation between them give `after` and `sep`.
 */
function addEach(context: Context): void {
	const atoms = new Map<string, EachAtom>()
	for (const row of context.rows) {
		const output = row.output
		for (let col = 0; col < context.columnCount; col++) {
			const scan = row.scans.cell(col)
			for (const cls of eachClasses) {
				const spans = scan.tokens(cls)
				if (spans.length < 2) continue
				for (const take of ['whole', 'initial'] as const) {
					const words = spans.map((span) => scan.text.slice(span.start, span.end))
					const items = take === 'whole' ? words : words.map(initialOf)
					for (const change of changesTried) {
						const first = changeCase(items[0], change)
						const second = changeCase(items[1], change)
						for (let at = output.indexOf(first); at !== -1; at = output.indexOf(first, at + 1)) {
							const firstEnd = at + first.length
							for (let gap = 0; gap <= maxEachGap && firstEnd + gap <= output.length; gap++) {
								if (gap > 0 && !isMark(output[firstEnd + gap - 1])) break
								if (!output.startsWith(second, firstEnd + gap)) continue
								const between = output.slice(firstEnd, firstEnd + gap)
								for (let split = 0; split <= gap; split++) {
									const atom: EachAtom = { kind: 'each', col, cls, take, after: between.slice(0, split), sep: between.slice(split), case: change }
									atoms.set(JSON.stringify(atom), atom)
								}
							}
						}
					}
				}
			}
		}
	}
	for (const atom of atoms.values()) context.pool.offer(atom)
}

/** Keeps: only the digits, letters, or letters and digits of every column the lead row has text in. */
function addKeeps(context: Context): void {
	const leadRow = context.rows[context.lead]
	for (let col = 0; col < context.columnCount; col++) {
		if (!leadRow.scans.cell(col).text) continue
		for (const cls of keepClasses) for (const change of changesTried) context.pool.offer({ kind: 'keep', col, cls, case: change })
	}
}

/** Dates: every date in a lead source cell, in every format that writes it as a piece of the lead output. */
function addDates(context: Context): void {
	const leadRow = context.rows[context.lead]
	const output = leadRow.output
	const pieces = outputPieces(output).filter(([start, end]) => /^[\p{L}0-9]/u.test(output[start]) && /[\p{L}0-9]$/u.test(output[end - 1]))
	for (let col = 0; col < context.columnCount; col++) {
		const text = leadRow.scans.cell(col).text
		if (!/[0-9]/.test(text)) continue
		let preferred: DateOrder | undefined
		for (const order of ['dmy', 'mdy'] as const) {
			const dates = readDates(text, order)
			for (let index = 0; index < dates.length; index++) {
				for (const [start, end] of pieces) {
					if (!context.pool.spend()) return
					for (const format of inferDateFormats(output.slice(start, end), dates[index])) {
						preferred ??= dateOrderOf(context.sources.slice(0, dateOrderSample).map((row) => row[col] ?? ''))
						const guessCost = order === preferred ? 0 : dateOrderGuessCost
						for (const k of [index - dates.length, index + 1]) context.pool.offer({ kind: 'date', col, k, order, format }, guessCost)
					}
				}
			}
		}
	}
}

/** Numbers: every number in a lead source cell, in every format that writes it as a piece of the lead output. */
function addNumbers(context: Context): void {
	const leadRow = context.rows[context.lead]
	const output = leadRow.output
	const pieces = outputPieces(output).filter(([start, end]) => /^-?[0-9]/.test(output.slice(start, end)) && /[0-9]$/.test(output[end - 1]))
	if (pieces.length === 0) return
	for (let col = 0; col < context.columnCount; col++) {
		const scan = leadRow.scans.cell(col)
		const spans = scan.tokens('number')
		for (let index = 0; index < spans.length; index++) {
			const value = readNumber(scan.text.slice(spans[index].start, spans[index].end))
			if (value === null) continue
			for (const [start, end] of pieces) {
				if (!context.pool.spend()) return
				for (const format of inferNumberFormats(output.slice(start, end), value)) {
					for (const k of [index - spans.length, index + 1]) context.pool.offer({ kind: 'number', col, k, format })
				}
			}
		}
	}
}

/** Every stretch of an output from the start of one run (`pieceRuns`) to the end of a later one, up to `maxFormatPiece` long. */
function outputPieces(output: string): [number, number][] {
	const runs = [...output.matchAll(pieceRuns)].map((match) => [match.index, match.index + match[0].length])
	const pieces: [number, number][] = []
	for (let first = 0; first < runs.length; first++) {
		for (let last = first; last < runs.length && runs[last][1] - runs[first][0] <= maxFormatPiece; last++) pieces.push([runs[first][0], runs[last][1]])
	}
	return pieces
}

/*
	──────────────────────────────
	           Search
	──────────────────────────────
*/

/** A search state: how much of each example's output is written, and how. */
interface State {
	/** The state's identity: its positions and last column. */
	key: string
	/** Characters written so far, per example. */
	positions: number[]
	/** The column the last source atom read, -1 before any. */
	lastCol: number
	/** The cheapest cost found to get here. */
	cost: number
	/** The state this one was reached from, null for the start. */
	previous: State | null
	/** The atom that led here from `previous`. */
	atom: Atom | null
}

/** A binary min-heap of states by cost, ties going to the state pushed first, so the search is deterministic. */
class StateHeap {
	/** Heap-ordered entries. */
	readonly #items: { cost: number; order: number; state: State }[] = []
	/** Pushes so far, the tie-break. */
	#pushed = 0

	/** How many entries wait. */
	get size(): number {
		return this.#items.length
	}

	/** Adds a state at a cost. */
	push(state: State): void {
		const items = this.#items
		items.push({ cost: state.cost, order: this.#pushed++, state })
		let at = items.length - 1
		while (at > 0) {
			const parent = (at - 1) >> 1
			if (!this.#before(items[at], items[parent])) break
			;[items[at], items[parent]] = [items[parent], items[at]]
			at = parent
		}
	}

	/** Removes and returns the cheapest state. Call only when `size` > 0. */
	pop(): State {
		const items = this.#items
		const top = items[0]
		const last = items.pop() as (typeof items)[number]
		if (items.length > 0) {
			items[0] = last
			let at = 0
			for (;;) {
				const left = at * 2 + 1
				const right = left + 1
				let least = at
				if (left < items.length && this.#before(items[left], items[least])) least = left
				if (right < items.length && this.#before(items[right], items[least])) least = right
				if (least === at) break
				;[items[at], items[least]] = [items[least], items[at]]
				at = least
			}
		}
		return top.state
	}

	/** Whether entry `a` comes out before `b`. */
	#before(a: { cost: number; order: number }, b: { cost: number; order: number }): boolean {
		return a.cost < b.cost || (a.cost === b.cost && a.order < b.order)
	}
}

/**
 * The cheapest atom list writing every output: Dijkstra over states (`State`), stepping by a
 * candidate whose texts sit at every example's current position, or by a constant every example
 * shows there.
 * @param outputs - The examples' outputs.
 * @param lead - The example the candidates are indexed by.
 * @param stateLimit - The most states expanded before giving up.
 * @returns The atoms, or null when no program fits the rules below or the search ran over budget.
 */
function cheapestProgram(outputs: string[], lead: number, candidates: Candidate[], stateLimit: number): Atom[] | null {
	const leadOutput = outputs[lead]
	const byStart: Candidate[][] = Array.from({ length: leadOutput.length + 1 }, () => [])
	for (const candidate of candidates) {
		const text = candidate.outputs[lead]
		for (let at = leadOutput.indexOf(text); at !== -1; at = leadOutput.indexOf(text, at + 1)) byStart[at].push(candidate)
	}
	// Fixed letters and digits are free once two differing examples confirm them (the constants rule, above).
	const confirmed = new Set(outputs).size > 1
	const runs = wordRunLengths(leadOutput)

	const states = new Map<string, State>()
	const heap = new StateHeap()
	const reach = (previous: State | null, positions: number[], lastCol: number, cost: number, atom: Atom | null): void => {
		const key = `${positions.join(',')}|${lastCol}`
		const known = states.get(key)
		if (known && known.cost <= cost) return
		const state: State = { key, positions, lastCol, cost, previous, atom }
		states.set(key, state)
		heap.push(state)
	}
	reach(
		null,
		outputs.map(() => 0),
		-1,
		0,
		null
	)

	const done = new Set<State>()
	let expanded = 0
	while (heap.size > 0) {
		const state = heap.pop()
		if (states.get(state.key) !== state || done.has(state)) continue
		done.add(state)
		if (++expanded > stateLimit) return null

		// A program reading no source cell (`lastCol` still -1) is fixed text, never a pattern.
		const complete = state.positions.every((position, index) => position === outputs[index].length)
		if (complete && state.lastCol >= 0) return atomsTo(state)

		const leadAt = state.positions[lead]
		const shared = sharedLength(outputs, state.positions)
		for (let length = 1; length <= shared; length++) {
			if (!confirmed && !wholeWords(leadOutput, runs, leadAt, leadAt + length)) continue
			const text = leadOutput.slice(leadAt, leadAt + length)
			const positions = state.positions.map((position) => position + length)
			reach(state, positions, state.lastCol, state.cost + constCost(text), { kind: 'const', text })
		}

		for (const candidate of byStart[leadAt]) {
			if (!candidate.outputs.every((text, index) => outputs[index].startsWith(text, state.positions[index]))) continue
			const col = candidate.atom.col
			const switchCost = state.lastCol >= 0 && state.lastCol !== col ? columnSwitchCost : 0
			const positions = state.positions.map((position, index) => position + candidate.outputs[index].length)
			reach(state, positions, col, state.cost + candidate.cost + switchCost, candidate.atom)
		}
	}
	return null
}

/** How many characters, from each output's current position on, are the same in every output: the longest constant that can be written there. */
function sharedLength(outputs: string[], positions: number[]): number {
	const first = outputs[0]
	let length = 0
	for (;;) {
		const char = first[positions[0] + length]
		if (char === undefined) return length
		for (let index = 1; index < outputs.length; index++) if (outputs[index][positions[index] + length] !== char) return length
		length++
	}
}

/** For each code unit of an output, the length of the run of letters and digits (`alnum` token) it belongs to; 0 for anything else. */
function wordRunLengths(output: string): number[] {
	const lengths = new Array<number>(output.length).fill(0)
	for (const span of new Scan(output).tokens('alnum')) lengths.fill(span.end - span.start, span.start, span.end)
	return lengths
}

/**
 * Whether the stretch `start`–`end` of an output, written as a constant, holds its letters and
 * digits only as whole words of two or more characters (the unconfirmed half of the constants rule):
 * no run of them crosses either end of the stretch, and none is a single character.
 * @param runs - `wordRunLengths(output)`.
 */
function wholeWords(output: string, runs: number[], start: number, end: number): boolean {
	if (start > 0 && runs[start] > 0 && runs[start - 1] > 0) return false
	if (end < output.length && runs[end - 1] > 0 && runs[end] > 0) return false
	for (let at = start; at < end; at++) if (runs[at] === 1) return false
	return true
}

/** The atoms on the path to a state, first to last. */
function atomsTo(state: State): Atom[] {
	const atoms: Atom[] = []
	for (let at: State | null = state; at?.atom; at = at.previous) atoms.push(at.atom)
	return atoms.reverse()
}
