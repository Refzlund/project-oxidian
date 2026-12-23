/*
	──────────────────────────────
	           Workbook
	──────────────────────────────
	A spreadsheet's calculated values, kept up to date as inputs change. The grid, charts and
	variables read values here; nothing else evaluates cells.

	How a change flows:
	1. `setInput` re-parses one cell and re-registers what its formula reads.
	2. Everything that reads the changed cells (exactly: cells, ranges incl. whole columns,
	   named ranges, other sheets, `$variables`) is marked dirty, transitively.
	3. The dirty cells are ordered by their dependencies (Tarjan's algorithm) and calculated in
	   that order; a group that depends on itself is a cycle, and every cell in it gets `#REF!`
	   "Circular dependency detected".
	4. A formula whose result is an array spills it to the right and down, unless a cell there has
	   input or another spill, which gives `#REF!` as in Sheets. A spill that would feed its own
	   formula (directly or through other formulas and spills) is a cycle too; between two spills
	   that feed each other, the earlier anchor (tab order, then row-major) wins (`setArray`).

	→ KEY: dependencies are read from the formula text, not from evaluation, so a branch IF didn't
	  take still counts. That keeps the order right when the branch is taken later.
	→ KEY: the exception is OFFSET and INDIRECT (and `A1:OFFSET(…)`), whose cells are known only
	  while calculating. Each calculation records the ranges they resolved to as the cell's
	  "dynamic" dependencies, registered like the static ones, so editing a cell they point at
	  recalculates them and the next ordering sees the edge (`compute`). A cell that resolved to a
	  cell not yet calculated in this pass (or to itself) is calculated again in a follow-up pass,
	  where a cycle through it shows up as one. A cycle can also be an artefact of an OLD
	  resolution, so after marking one, its dynamic members are resolved again against the
	  cycle's errors (`resolveAgain`); if a target moved, the members are calculated again.
	→ KEY: the result of any sequence of `setInput` calls equals a fresh `load` of the same inputs,
	  change sets included; `workbook-differential.test.ts` checks that on random edits.
	→ GOTCHA: a spill can grow into (or leave) cells a formula read earlier in the same pass
	  (nothing said it depended on the anchor). Those readers are calculated again in a follow-up
	  pass; passes repeat until nothing moves (at most 20).
	→ NOTE: whole columns (`A:A`) are read up to the last row with input on the sheet (or the end
	  of a spill in those columns), so `SUM(A:A)` costs the used rows, not a million.
	→ NOTE: still decided by calculation order, as in Sheets: two spills crossing each other, and a
	  cycle that exists only for some spill sizes (A's size reads B's spill and B's size reads A's).
	→ KEY: a formula that met an answer still being worked out (asked a maths job, or read a `#BUSY!`
	  value: `math/jobs.ts` `watching`) is `#BUSY!` itself, whatever its functions did with it (COUNT
	  skips errors, MATCH looks past one), and waits in `busyCells` until the answer arrives:
	  `refreshPending` calculates those again, with the random numbers and clock their last calculation
	  drew (a new RAND would ask a new job, for ever). `refreshExternal` draws new ones: by place with
	  `volatileAt` (each cell its own), so a seeded source gives the same ones whatever order the cells
	  are calculated in, until it is drawn afresh.
	→ KEY: typed maths (`$\int_0^1 x^2\,dx$`, `typed-maths.ts`) is read the same way (`typedValue`): in a job
	  watch, with the cell's own RAND and NOW, so one a job answers is `#BUSY!` in `busyCells` until it
	  arrives and is calculated again then. It reads no cells, so it is calculated only then, or when its
	  input changes; one that needs no job is its value from the moment it is typed or loaded, as before.
	→ KEY: a template (text with `{{=…}}`, `{{$x = …}}` or `{{$x}}` in it: `Total: {{=SUM(A1:A3)}}`) is
	  calculated like a formula whose value is its text with each expression's value joined in, as `&`
	  joins it ("6", "TRUE", blank as ""; an array or range gives its top-left value). It never spills.
	  An error in any part is the cell's value, as `="Total: "&1/0` is. A `{{$x = …}}` in it sets `$x` to
	  that part's value (the first one, if several: a cell defines one name), and a `$x` in a later part
	  reads that value, as text further on in a note does (`a {{$x = 1}} b {{$x}}` is "a 1 b 1"). Its own
	  name is no dependency of the cell, so that is no cycle; read before the part that sets it, it is
	  `#NAME?`.
*/

import { formatCell, maxCols, maxRows, parseCell, parseSheetRangeReference, quoteSheetName, type CellRange } from '../address'
import { recordingJobs, type RecordedJob } from '../../math/job-record'
import { jobWatch, notePending, watching, workingMessage } from '../../math/jobs'
import { busyError, busyIn, isCellError, type CellError, type CellValue, type Spreadsheet } from '../model'
import { DependentIndex, intersects, positionKey, type RangeDependency } from './dependents'
import { evaluate, type EvalContext } from './evaluate'
import { functionDefinitions } from './functions/registry'
import { comparesAtTop, expressionText, splitInput, type InputShape } from './input'
import { reportOnce } from '../one-cell'
import { childNodes, parseExpression, parseFormula, type Node, type ParseResult } from './parse'
import { referenceRange } from './reference-text'
import { tokenize } from './tokens'
import { askedLatex, calculateTypedValue, canBeTypedMaths, formulaMathsValue, isTypedFormula, mathsVariables, readTypedInput } from './typed-maths'
import { withVolatile, type VolatileSource } from '../../variables/volatile'
import { err, isRange, sameValue, simplify, solutionsColumn, toMatrix, toText, type Matrix, type RangeValue, type Scalar, type Value } from './values'

/** Where a spreadsheet reads values it doesn't define itself. */
export interface ExternalResolver {
	/** A `$name` this spreadsheet doesn't define itself. */
	variable(name: string): CellValue | undefined
	/**
	 * Whether a `$name` this spreadsheet doesn't define has no value at all out there, so a symbolic function
	 * (SIMPLIFY) takes it as an unknown (Math Q1). Absent: a name `variable` doesn't answer is unknown. Give it
	 * where `variable` also answers nothing for a name that is assigned but an error (a note's variables).
	 */
	isUnknown?(name: string): boolean
	/** The inside of a `{{…}}`: one value or a 2D range. */
	reference(raw: string): CellValue | CellValue[][]
	/**
	 * The `$names` `variable` answers, each with its value as text, for the editor's `{{` list
	 * (`variables/brace-suggest.ts`). Absent where it answers none (a spreadsheet note's own formulas read
	 * only its named cells).
	 */
	visibleVariables?(): { name: string; value: string }[]
}

/**
 * @description Whether a `$name` has no value at all from outside a spreadsheet (see `ExternalResolver.isUnknown`).
 * @param external - where the spreadsheet reads outside values; none means every outside name is unknown
 */
export function isUnknownTo(external: ExternalResolver | undefined, name: string): boolean {
	if (!external) return true
	return external.isUnknown ? external.isUnknown(name) : external.variable(name) === undefined
}

/** Clock and randomness, replaceable for tests. */
export interface WorkbookOptions {
	/** The current moment (TODAY, NOW). Default: the system clock. */
	now?: () => Date
	/** A number in [0, 1) (RAND, RANDBETWEEN). Default: `Math.random`. */
	random?: () => number
	/**
	 * RAND and NOW by place, in place of `random` and `now`: a cell's n-th draw reads the source for
	 * `<sheet>!<row>:<col> <n>`, so its values don't depend on the order cells are calculated in (a load
	 * and a later `refreshExternal` calculate different cells, in a different order). Seeded sources
	 * (`VariablesService.volatileAt`) give a cell the same values until they are drawn afresh.
	 */
	volatileAt?: (place: string) => { random(): number; now(): Date }
}

/** One tab's cells and indexes. */
interface SheetState {
	id: string
	name: string
	order: number
	/** Cells with input, by position key. */
	cells: Map<number, CellNode>
	/** Positions covered by a spill (the anchor itself excluded) → the anchor. */
	spillOwners: Map<number, CellNode>
	/** Cells whose result is an array, spilled or blocked. */
	anchors: Set<CellNode>
	/** Which formulas read which cells of this sheet. */
	readers: DependentIndex<CellNode>
	/** The size the inputs use (last row and column with input + 1); null when it must be measured again. */
	inputExtent: { rows: number; cols: number } | null
	/** Range dependencies that run to the grid's edge (`A:A`, `2:2`), whose clipped size follows the used area. */
	openReaders: Set<RangeDependency<CellNode>>
}

/** What one formula reads, as registered in the indexes (kept to unregister it). */
interface Dependencies {
	cells: { sheet: SheetState; row: number; col: number }[]
	ranges: { sheet: SheetState; dependency: RangeDependency<CellNode> }[]
	variables: string[]
	/** The ranges OFFSET and INDIRECT resolved to on the last calculation. */
	dynamic: { sheet: SheetState; dependency: RangeDependency<CellNode> }[]
}

/** A cell with input. */
interface CellNode {
	sheet: SheetState
	row: number
	col: number
	/** Exactly what was typed. */
	input: string
	/** Whether the input is a formula (including a named cell); otherwise a literal. */
	isFormula: boolean
	/** A literal that may be typed maths (`canBeTypedMaths`): its value is calculated as a formula's is (`typedValue`). */
	typed?: boolean
	/** The variable a named cell defines. */
	name?: string
	/** The parsed formula; absent for literals and formulas that don't parse. */
	formula?: Node
	/** Why the formula doesn't parse. */
	parseError?: CellError
	/** A template's text and expressions, in order (`templatePieces`); its value is them joined. */
	template?: TemplatePiece[]
	/** The value its name has when that isn't the cell's own value: a template's `{{$x = …}}` part's. */
	nameValue?: Scalar | Matrix
	/** The value shown in this cell (an array result's top-left value, or the spill error). */
	value: CellValue
	/** The maths jobs whose answers its last calculation used, for its step-by-step working (`math/steps`). */
	jobs?: RecordedJob[]
	/** An array result (2 or more cells), spilled or blocked. */
	array?: Matrix
	/** The cells the array covers, anchor included, while it is spilled. */
	spill?: CellRange
	/** Reads outside values whatever happens (TODAY, RAND, `{{…}}`). */
	volatile: boolean
	/** Read an outside variable on its last calculation. */
	readsExternal: boolean
	/** Read text from outside on its last calculation that could fetch or run something (`risksMarkdown`). */
	readsOutsideText: boolean
	/** Calls OFFSET or INDIRECT, so it has dynamic dependencies once calculated. */
	resolvesReferences: boolean
	dependencies: Dependencies
	/** The maths jobs its last calculation waited for (`busyCells`). */
	waits?: ReadonlySet<string>
	/** The random numbers its last calculation drew, in order (`refreshPending` gives them again). */
	draws?: number[]
	/** The moment its last calculation read (`refreshPending` gives it again). */
	clock?: Date
}

/** A piece of a template: text as written, or an expression as parsed (`sets` the cell's name). */
type TemplatePiece = string | { parsed: ParseResult; sets: boolean }

/** State of one ordering-and-calculation pass over dirty cells. */
interface Pass {
	dirty: Set<CellNode>
	computed: Set<CellNode>
	/** Dirty cells per sheet and column, sorted by row, for range lookups. */
	dirtyColumns: Map<SheetState, Map<number, CellNode[]>>
	/** Dirty cells with a spill at the start of the pass, per sheet. */
	dirtyAnchors: Map<SheetState, CellNode[]>
	/** Dirty cells inside a range, by range, computed once per pass. */
	rangeCache: Map<string, CellNode[]>
	/** Cells to calculate again in a follow-up pass. */
	late: Set<CellNode>
	/** The members of the cycle being marked circular, if any. */
	cyclic: Set<CellNode>
}

/** A position whose value may change, with its value before the change. */
interface Touched {
	sheet: SheetState
	row: number
	col: number
	before: CellValue
}

/** How many formulas `spillCyclePath` looks through before giving up. */
const cycleSearchLimit = 10_000

/** The value of every cell in a cycle, in Sheets' words. */
const circular = () => err('#REF!', 'Circular dependency detected')

/**
 * Functions whose argument (by index) only gives a position or a size, never a value: a plain reference
 * there is not something the formula reads, so it adds no dependency and can't make a cycle.
 */
const positionOnlyArguments = new Map<string, readonly number[]>([
	['ROW', [0]],
	['COLUMN', [0]],
	['ROWS', [0]],
	['COLUMNS', [0]],
	['OFFSET', [0]]
])

/** The calculated values of a spreadsheet, recalculated incrementally as inputs change. */
export class Workbook {
	private sheets: SheetState[] = []
	private readonly sheetsById = new Map<string, SheetState>()
	private readonly sheetsByName = new Map<string, SheetState>()
	private readonly namedRanges = new Map<string, { sheet: SheetState; range: CellRange } | CellError>()
	/** Named cells by variable name. */
	private readonly nameDefinitions = new Map<string, Set<CellNode>>()
	/** The cell that owns each name (the first one in tab and row order); cached. */
	private readonly owners = new Map<string, CellNode | null>()
	/** Formulas reading each `$variable`. */
	private readonly variableReaders = new Map<string, Set<CellNode>>()
	/** Formulas that read outside values (refreshed by `refreshExternal`). */
	private readonly externalReaders = new Set<CellNode>()
	/**
	 * Formulas waiting for maths answers (see the header): nothing in the sheet changes when an answer
	 * arrives, so `refreshPending` (and `refreshExternal`) calculates them again.
	 */
	private readonly busyCells = new Set<CellNode>()
	/** Set while `refreshPending` runs: RAND and NOW give what each cell's last calculation drew. */
	private replaying = false
	/** How many of the cell being calculated's recorded random numbers were given out. */
	private drawn = 0
	/** Positions whose values may change during `setInput`, by key; null outside one. */
	private touched: Map<string, Touched> | null = null
	/** The cell being calculated. */
	private current: CellNode | null = null
	/** The ranges OFFSET and INDIRECT resolved to while calculating `current`. */
	private dynamicReads: { sheet: SheetState; range: CellRange }[] = []
	/** The cells `readsOutsideText` answers true for, worked out once after each calculation; null until asked. */
	private keptText: Set<CellNode> | null = null
	private readonly now: () => Date
	private readonly random: () => number
	private readonly volatileAt: WorkbookOptions['volatileAt']
	private readonly context: EvalContext
	/** What typed maths' RAND and NOW read: the cell being calculated's, as a formula's (`draw`, `clock`). */
	private readonly cellVolatile: VolatileSource = { random: () => this.draw(), now: () => this.clock() }

	constructor(
		spreadsheet: Spreadsheet,
		private readonly external?: ExternalResolver,
		options: WorkbookOptions = {}
	) {
		this.now = options.now ?? (() => new Date())
		this.random = options.random ?? Math.random
		this.volatileAt = options.volatileAt
		this.context = this.createContext()
		this.load(spreadsheet)
	}

	/*
		──────────────────────────────
		          Public API
		──────────────────────────────
	*/

	/** Replace the whole spreadsheet (outside change), recalculating everything. */
	load(spreadsheet: Spreadsheet): void {
		this.keptText = null
		this.sheets = []
		this.sheetsById.clear()
		this.sheetsByName.clear()
		this.namedRanges.clear()
		this.nameDefinitions.clear()
		this.owners.clear()
		this.variableReaders.clear()
		this.externalReaders.clear()
		this.busyCells.clear()

		for (const data of [...spreadsheet.sheets].sort((a, b) => a.order - b.order)) {
			const sheet: SheetState = {
				id: data.sheet,
				name: data.name,
				order: this.sheets.length,
				cells: new Map(),
				spillOwners: new Map(),
				anchors: new Set(),
				readers: new DependentIndex(),
				inputExtent: null,
				openReaders: new Set()
			}
			this.sheets.push(sheet)
			this.sheetsById.set(sheet.id, sheet)
			this.sheetsByName.set(sheet.name.toLowerCase(), sheet)
		}

		for (const named of spreadsheet.names) {
			const parsed = parseSheetRangeReference(named.range)
			const sheet = parsed && (parsed.sheet === undefined ? this.sheets[0] : this.sheetsByName.get(parsed.sheet.toLowerCase()))
			this.namedRanges.set(
				named.name.toLowerCase(),
				parsed && sheet ? { sheet, range: parsed.range } : err('#REF!', `Named range ${named.name} points to '${named.range}', which doesn't exist.`)
			)
		}

		const formulas: CellNode[] = []
		for (const data of spreadsheet.cells) {
			const sheet = this.sheetsById.get(data.sheet)
			const position = parseCell(data.cell)
			if (!sheet || !position || !data.input) continue
			const key = positionKey(position.row, position.col)
			const previous = sheet.cells.get(key)
			if (previous) this.removeNode(previous)
			const node = this.createNode(sheet, position.row, position.col, data.input)
			if (node.isFormula) formulas.push(node)
		}
		this.recalculate(formulas.filter((node) => node.sheet.cells.get(positionKey(node.row, node.col)) === node))
	}

	/** One cell's input changed (undefined clears it). Returns the keys ("sheetId!A1") whose values changed, spills included. */
	setInput(sheetId: string, address: string, input: string | undefined): Set<string> {
		const sheet = this.sheetsById.get(sheetId)
		if (!sheet) throw new Error(`setInput: no sheet with id ${sheetId}`)
		const position = parseCell(address)
		if (!position) throw new Error(`setInput: ${address} is not a cell address`)
		const { row, col } = position
		const text = input === '' ? undefined : input
		const key = positionKey(row, col)
		const existing = sheet.cells.get(key)
		if (existing?.input === text) return new Set()

		this.touched = new Map()
		this.touch(sheet, row, col)
		const seeds = new Set<CellNode>()
		const inputsBefore = { ...this.inputExtentOf(sheet) }
		const changedArea = existing?.spill ?? cellArea(row, col)
		const names = new Set<string>()
		if (existing) {
			if (existing.name !== undefined) names.add(existing.name)
			const freed = this.removeNode(existing)
			if (freed) this.blockedAnchorsIn(sheet, freed, seeds)
		}

		if (text !== undefined) {
			const node = this.createNode(sheet, row, col, text)
			if (node.isFormula) seeds.add(node)
			if (node.name !== undefined) names.add(node.name)
			const owner = sheet.spillOwners.get(key)
			if (owner) seeds.add(owner)
		}
		// Blocked arrays over this cell try again: to spill when it was cleared, or to name the first blocker.
		this.blockedAnchorsIn(sheet, cellArea(row, col), seeds)

		sheet.readers.readersOf(changedArea, seeds)
		this.openReadersAfterResize(sheet, inputsBefore, seeds)
		for (const name of names) {
			for (const definer of this.nameDefinitions.get(name) ?? []) seeds.add(definer)
			for (const reader of this.variableReaders.get(name) ?? []) seeds.add(reader)
		}
		this.recalculate(seeds)
		return this.collectChanges()
	}

	/**
	 * Whether a cell's value may carry text read from OUTSIDE the workbook that could fetch or run as Markdown
	 * (`risksMarkdown`: another note's cells `{{Quotes:A1}}`, its variables `{{Quotes$x}}`, a note's `$x` read
	 * by a block), on its last calculation: the cell read it, or its formula reads such a cell through any chain
	 * of references, ranges, OFFSET/INDIRECT targets, spills or named cells. Such a value is words: drawn as
	 * written and written escaped as words (`display.ts` `cellDrawnAsMarkdown`, the values section, a converted
	 * table, a copy).
	 *
	 * → KEY: only outside text. A PDF quote pasted into this workbook is stored in a safe form instead
	 *   (`quote-words.ts`), which a copy, a join or a table writer leaves safe; a formula that cuts or decodes it
	 *   is the person's own. The other note's text is that note's own Markdown, and the resolver answers values only. Ordinary links
	 *   and bold read from another note are drawn as Markdown, as before (the owner's ruling). Asking whether a
	 *   free `$x` is an unknown (SOLVE, SIMPLIFY, D: `isUnknown`) reads no value, and never counts.
	 */
	readsOutsideText(sheetId: string, row: number, col: number): boolean {
		const sheet = this.sheetsById.get(sheetId)
		const key = positionKey(row, col)
		const node = sheet?.cells.get(key) ?? sheet?.spillOwners.get(key)
		return !!node && (this.keptText ??= this.keptTextCells()).has(node)
	}

	/**
	 * Every cell carrying outside text, worked out forward from the cells that read it (`readsOutsideText`),
	 * through the readers indexes recalculation uses (cells, ranges, OFFSET/INDIRECT targets, spills, named
	 * cells), with a worklist.
	 *
	 * → GOTCHA: never by recursion, nor walked again per cell asked: the values section asks of every cell on
	 *   every save, and a running balance thousands of rows long overflowed V8's stack (so the save threw)
	 *   and took time growing with the square of its length.
	 */
	private keptTextCells(): Set<CellNode> {
		const kept = new Set<CellNode>()
		const stack: CellNode[] = []
		for (const sheet of this.sheets) for (const node of sheet.cells.values()) if (node.readsOutsideText) stack.push(node)
		const readers = new Set<CellNode>()
		while (stack.length > 0) {
			const node = stack.pop() as CellNode
			if (kept.has(node) || node.sheet.cells.get(positionKey(node.row, node.col)) !== node) continue
			kept.add(node)
			readers.clear()
			node.sheet.readers.readersOf(node.spill ?? cellArea(node.row, node.col), readers)
			if (node.name !== undefined) for (const reader of this.variableReaders.get(node.name) ?? []) readers.add(reader)
			for (const reader of readers) if (!kept.has(reader)) stack.push(reader)
		}
		return kept
	}

	/** The value shown in a cell: its own value, a spilled value, or null for blank. */
	value(sheetId: string, row: number, col: number): CellValue {
		const sheet = this.sheetsById.get(sheetId)
		return sheet ? this.valueAt(sheet, row, col) : null
	}

	/** The maths jobs a cell's own formula used when it was last calculated (none for a spilled or literal cell). */
	jobs(sheetId: string, row: number, col: number): readonly RecordedJob[] {
		return this.sheetsById.get(sheetId)?.cells.get(positionKey(row, col))?.jobs ?? []
	}

	/** For a spilled cell, the anchor that produced it (null for the anchor itself and every other cell). */
	spillSource(sheetId: string, row: number, col: number): { row: number; col: number } | null {
		const owner = this.sheetsById.get(sheetId)?.spillOwners.get(positionKey(row, col))
		return owner ? { row: owner.row, col: owner.col } : null
	}

	/** Values of a range on a sheet; whole columns and rows stop at the sheet's used area. */
	range(sheetId: string, range: CellRange): CellValue[][] {
		const sheet = this.sheetsById.get(sheetId)
		if (!sheet) return [[err('#REF!', `No sheet with id ${sheetId}.`)]]
		return this.rangeValues(sheet, range)
	}

	/**
	 * Values of a range written as text: `A1:B3`, `'Sheet 2'!A:A`, or a named range.
	 * @param defaultSheetId - the sheet for unqualified ranges; the first sheet when left out
	 */
	rangeByText(text: string, defaultSheetId?: string): CellValue[][] | CellError {
		const tokens = tokenize(text)
		const named = this.namedRanges.get(text.trim().toLowerCase())
		if (named) return isCellError(named) ? named : this.rangeValues(named.sheet, named.range)
		const token = tokens[0]
		if (tokens.length !== 1 || token.kind !== 'reference') return err('#REF!', `'${text}' is not a range.`)
		const sheet =
			token.ref.sheet === undefined
				? defaultSheetId === undefined
					? this.sheets[0]
					: this.sheetsById.get(defaultSheetId)
				: this.sheetsByName.get(token.ref.sheet.toLowerCase())
		if (!sheet) return err('#REF!', `Unresolved sheet name '${token.ref.sheet ?? defaultSheetId}'.`)
		return this.rangeValues(sheet, referenceRange(token.ref))
	}

	/** The used area of a sheet (from A1 to the last row and column with input or a spill), or null when it is empty. */
	usedRange(sheetId: string): CellRange | null {
		const sheet = this.sheetsById.get(sheetId)
		if (!sheet) return null
		let { rows, cols } = this.inputExtentOf(sheet)
		for (const anchor of sheet.anchors) {
			if (!anchor.spill) continue
			rows = Math.max(rows, anchor.spill.end.row + 1)
			cols = Math.max(cols, anchor.spill.end.col + 1)
		}
		return rows === 0 ? null : { start: { row: 0, col: 0 }, end: { row: rows - 1, col: cols - 1 } }
	}

	/** Named cells: `$total =SUM(A1:A3)` → total. In tab order, then row-major. A name defined twice is listed once, for its first cell. */
	namedCells(): { name: string; sheetId: string; row: number; col: number; value: CellValue }[] {
		const owners: CellNode[] = []
		for (const name of this.nameDefinitions.keys()) {
			const owner = this.ownerOf(name)
			if (owner) owners.push(owner)
		}
		owners.sort(byPosition)
		return owners.map((node) => ({ name: node.name as string, sheetId: node.sheet.id, row: node.row, col: node.col, value: nameScalar(node) }))
	}

	/**
	 * Recalculate everything that reads outside values (external variables/references, TODAY/NOW/RAND, with
	 * new random numbers and time), and every cell waiting for maths answers. Returns changed keys.
	 */
	refreshExternal(): Set<string> {
		this.touched = new Map()
		this.recalculate(new Set([...this.externalReaders, ...this.busyCells]))
		return this.collectChanges()
	}

	/**
	 * Recalculate the cells waiting for maths answers (and what reads them), as answers arrived: RAND and
	 * NOW give what each cell's last calculation drew. Returns changed keys.
	 */
	refreshPending(): Set<string> {
		if (this.busyCells.size === 0) return new Set()
		this.touched = new Map()
		this.replaying = true
		try {
			this.recalculate(new Set(this.busyCells))
		} finally {
			this.replaying = false
		}
		return this.collectChanges()
	}

	/**
	 * Whether any cell waits for a maths answer: what it shows now (`#BUSY!`) isn't its value yet, so nothing
	 * written from it may be kept for good (Turn into Markdown table refuses: `sheet-blocks.ts`).
	 */
	get waiting(): boolean {
		return this.busyCells.size > 0
	}

	/** Whether a cell waits for the answer of any of these jobs (`MathJobs.onChange`'s keys). */
	waitsOn(keys: ReadonlySet<string>): boolean {
		for (const node of this.busyCells) for (const key of node.waits ?? []) if (keys.has(key)) return true
		return false
	}

	/*
		──────────────────────────────
		         Cells and values
		──────────────────────────────
	*/

	/**
	 * Creates a cell from its input, registers it and its dependencies, and sets a literal's value. One whose input throws
	 * as it is read (a formula nested thousands deep, more than the stack holds) is `#ERROR!`, and the rest of the sheet as ever.
	 */
	private createNode(sheet: SheetState, row: number, col: number, input: string): CellNode {
		const node: CellNode = {
			sheet,
			row,
			col,
			input,
			isFormula: false,
			value: null,
			volatile: false,
			readsExternal: false,
			readsOutsideText: false,
			resolvesReferences: false,
			dependencies: { cells: [], ranges: [], variables: [], dynamic: [] }
		}
		const orError = (read: () => void) => {
			try {
				read()
			} catch (error) {
				// (Calculated all the same, it would show a value that doesn't follow every cell it reads.)
				node.typed = node.formula = node.template = undefined
				node.value = thrown(node, error)
				if (node.isFormula) node.parseError = node.value as CellError
			}
		}
		orError(() => this.readInput(node))
		sheet.cells.set(positionKey(row, col), node)
		if (sheet.inputExtent) {
			sheet.inputExtent.rows = Math.max(sheet.inputExtent.rows, row + 1)
			sheet.inputExtent.cols = Math.max(sheet.inputExtent.cols, col + 1)
		}
		orError(() => {
			if (node.formula) this.register(node, node.formula)
			// (The variables of maths asking for its answer, recorded as a `maths` part's are, so it is worked out again when
			// one changes.)
			const asked = node.typed ? askedLatex(input) : null
			if (asked !== null) this.register(node, { type: 'maths', latex: asked, start: 0, end: 0 })
			for (const piece of node.template ?? []) if (typeof piece !== 'string' && piece.parsed.ok) this.register(node, piece.parsed.node, node.name)
		})
		if (node.name !== undefined) {
			let definers = this.nameDefinitions.get(node.name)
			if (!definers) this.nameDefinitions.set(node.name, (definers = new Set()))
			definers.add(node)
			this.owners.delete(node.name)
		}
		return node
	}

	/** Reads a cell's input into its node: its formula, template or typed maths, its name, or a literal's value. */
	private readInput(node: CellNode): void {
		const { input } = node
		const shape = splitInput(input)
		node.isFormula = shape.kind === 'formula'
		// Maths asking for its answer (`$x^2=$`) reads the sheet's variables, so it is calculated in the pass too.
		const asked = shape.kind === 'literal' && canBeTypedMaths(input) ? askedLatex(input) : null
		if (shape.kind === 'literal' && canBeTypedMaths(input)) {
			node.typed = true
			// A typed formula (`$\operatorname{SOLVE}(x^2=4, x)$`) is calculated in the pass, as a formula is, so a
			// list it answers can spill; other typed maths has its value at once, as before.
			if (isTypedFormula(input) || asked !== null) node.isFormula = true
			// (Only a typed formula answers a list: `calculateTypedValue`.)
			else node.value = this.typedValue(node) as CellValue
		} else if (shape.kind === 'literal') node.value = readTypedInput(input).value
		else if (shape.kind === 'template') {
			node.isFormula = true
			node.name = shape.parts.find((part) => part.name !== undefined)?.name
			node.template = templatePieces(input, shape)
		} else if (shape.refused) node.parseError = node.value = err('#ERROR!', shape.refused)
		else {
			node.name = shape.name
			const parsed = parseExpression(expressionText(input, shape), shape.start, { comparesAtTop: comparesAtTop(shape) })
			if (parsed.ok) node.formula = parsed.node
			else node.parseError = node.value = parsed.error
		}
	}

	/** Removes a cell and everything registered for it. Returns the area its spill freed, if it had one. */
	private removeNode(node: CellNode): CellRange | null {
		const { sheet } = node
		sheet.cells.delete(positionKey(node.row, node.col))
		this.unregister(node)
		const freed = this.clearSpill(node)
		sheet.anchors.delete(node)
		this.externalReaders.delete(node)
		this.busyCells.delete(node)
		if (node.name !== undefined) {
			const definers = this.nameDefinitions.get(node.name)
			definers?.delete(node)
			if (definers?.size === 0) this.nameDefinitions.delete(node.name)
			this.owners.delete(node.name)
		}
		sheet.inputExtent = null
		return freed
	}

	/** The value at a position: the cell's own, a spilled one, or null. */
	private valueAt(sheet: SheetState, row: number, col: number): CellValue {
		const key = positionKey(row, col)
		const node = sheet.cells.get(key)
		if (node) return node.value
		const owner = sheet.spillOwners.get(key)
		return owner ? (owner.array as Matrix)[row - owner.row][col - owner.col] : null
	}

	/** A range's values; ranges running to the grid's edge stop at the used area. */
	private rangeValues(sheet: SheetState, range: CellRange): Matrix {
		const area = this.clip(sheet, range)
		const out: Matrix = []
		for (let row = area.start.row; row <= area.end.row; row++) {
			const line: CellValue[] = []
			for (let col = area.start.col; col <= area.end.col; col++) line.push(this.valueAt(sheet, row, col))
			out.push(line)
		}
		return out
	}

	/**
	 * A range that runs to the last row or column of the grid, cut where the sheet is used: the
	 * last row (column) with input anywhere on the sheet, or the end of a spill in the range's own
	 * columns (rows). Never empty.
	 *
	 * → GOTCHA: only spills inside the range's own columns count. Counting every spill would let
	 *   `C2 =A:A` feed on itself: its spill ends one row below the data, which would lengthen A:A,
	 *   which would lengthen the spill… A formula that spills into the columns it reads is
	 *   circular anyway (see `setArray`).
	 */
	private clip(sheet: SheetState, range: CellRange): CellRange {
		const openRows = range.end.row === maxRows - 1
		const openCols = range.end.col === maxCols - 1
		if (!openRows && !openCols) return range
		const input = this.inputExtentOf(sheet)
		let lastRow = input.rows - 1
		let lastCol = input.cols - 1
		for (const anchor of sheet.anchors) {
			const spill = anchor.spill
			if (!spill) continue
			if (openRows && spill.start.col <= range.end.col && spill.end.col >= range.start.col) lastRow = Math.max(lastRow, spill.end.row)
			if (openCols && spill.start.row <= range.end.row && spill.end.row >= range.start.row) lastCol = Math.max(lastCol, spill.end.col)
		}
		const endRow = openRows ? Math.max(range.start.row, lastRow) : range.end.row
		const endCol = openCols ? Math.max(range.start.col, lastCol) : range.end.col
		return { start: range.start, end: { row: endRow, col: endCol } }
	}

	/** The size a sheet's inputs use, measured again after an input was removed. */
	private inputExtentOf(sheet: SheetState): { rows: number; cols: number } {
		if (sheet.inputExtent) return sheet.inputExtent
		let rows = 0
		let cols = 0
		for (const node of sheet.cells.values()) {
			rows = Math.max(rows, node.row + 1)
			cols = Math.max(cols, node.col + 1)
		}
		sheet.inputExtent = { rows, cols }
		return sheet.inputExtent
	}

	/*
		──────────────────────────────
		         Dependencies
		──────────────────────────────
	*/

	/**
	 * Registers everything a formula reads, from its text.
	 * @param ownName - A variable read inside the cell itself (a template's own name), so not a dependency.
	 */
	private register(node: CellNode, formula: Node, ownName?: string): void {
		const dependencies = node.dependencies
		const readsVariable = (name: string) => {
			if (name === ownName) return
			dependencies.variables.push(name)
			let readers = this.variableReaders.get(name)
			if (!readers) this.variableReaders.set(name, (readers = new Set()))
			readers.add(node)
		}
		const visit = (part: Node): void => {
			switch (part.type) {
				case 'reference': {
					const sheet = part.ref.sheet === undefined ? node.sheet : this.sheetsByName.get(part.ref.sheet.toLowerCase())
					if (!sheet) return
					const { start, end } = part.ref
					if (!end && start.row !== undefined && start.col !== undefined) {
						sheet.readers.addCell(node, start.row, start.col)
						dependencies.cells.push({ sheet, row: start.row, col: start.col })
					} else this.addRange(node, sheet, referenceRange(part.ref))
					return
				}
				case 'name': {
					const named = this.namedRanges.get(part.name.toLowerCase())
					if (named && !isCellError(named)) this.addRange(node, named.sheet, named.range)
					return
				}
				case 'variable':
					readsVariable(part.name)
					return
				case 'maths':
					// Its letters are the sheet's variables (`typed-maths.ts` `formulaMathsValue`), but for its calculus'.
					for (const name of mathsVariables(part.latex)) readsVariable(name)
					return
				case 'external':
					node.volatile = true
					return
				case 'call': {
					const definition = functionDefinitions.get(part.name)
					if (definition?.volatile) node.volatile = true
					if (definition?.dynamicReference) node.resolvesReferences = true
					// A plain reference in a position-only argument (`ROW(B1)`, `OFFSET(B2, -1, 0)`) doesn't read
					// the cell, so `B2 =OFFSET(B2,-1,0)+A2` (a running total) isn't a cycle, as in Sheets. OFFSET's
					// real target is still tracked, as it resolves.
					const positional = positionOnlyArguments.get(part.name)
					part.args.forEach((arg, index) => {
						if (positional?.includes(index) && (arg.type === 'reference' || arg.type === 'name')) return
						visit(arg)
					})
					return
				}
				case 'array':
					for (const row of part.rows) row.forEach(visit)
					return
				case 'unary':
				case 'percent':
					visit(part.operand)
					return
				case 'binary':
					visit(part.left)
					visit(part.right)
					return
				case 'range':
					// Which cells `A1:INDEX(…)` covers is known only when evaluated, so it depends on the
					// box around every reference that could become one of its ends.
					for (const [sheet, box] of this.boxesWithin(part, node.sheet)) this.addRange(node, sheet, box)
					visit(part.left)
					visit(part.right)
					return
				default:
					// An equation's sides (`SOLVE(A1 == 0, …)`) and any other part with parts read what they read.
					childNodes(part).forEach(visit)
			}
		}
		visit(formula)
		if (node.volatile) this.externalReaders.add(node)
	}

	/**
	 * The smallest range around every reference (or named range) that a formula part can return as
	 * a range end, per sheet: references themselves, INDEX's range, and the values IF, CHOOSE and
	 * friends pass through.
	 *
	 * → GOTCHA: only those. INDEX's row argument is read, not returned; boxing it too made
	 *   `B1 =SUM(A1:INDEX(A:A, C1))` depend on column B, i.e. on itself.
	 */
	private boxesWithin(part: Node, ownSheet: SheetState): Map<SheetState, CellRange> {
		const boxes = new Map<SheetState, CellRange>()
		const include = (sheet: SheetState | undefined, range: CellRange) => {
			if (!sheet) return
			const box = boxes.get(sheet)
			boxes.set(
				sheet,
				box
					? {
							start: { row: Math.min(box.start.row, range.start.row), col: Math.min(box.start.col, range.start.col) },
							end: { row: Math.max(box.end.row, range.end.row), col: Math.max(box.end.col, range.end.col) }
						}
					: range
			)
		}
		const walk = (child: Node): void => {
			if (child.type === 'reference') {
				include(child.ref.sheet === undefined ? ownSheet : this.sheetsByName.get(child.ref.sheet.toLowerCase()), referenceRange(child.ref))
			} else if (child.type === 'name') {
				const named = this.namedRanges.get(child.name.toLowerCase())
				if (named && !isCellError(named)) include(named.sheet, named.range)
			} else rangeEndsOf(child).forEach(walk)
		}
		walk(part)
		return boxes
	}

	/**
	 * Registers one range a formula reads; ranges running to the grid's edge are also open readers.
	 * @param kind - `ranges` for what the formula text says, `dynamic` for what OFFSET/INDIRECT resolved to
	 */
	private addRange(node: CellNode, sheet: SheetState, range: CellRange, kind: 'ranges' | 'dynamic' = 'ranges'): void {
		const dependency = sheet.readers.addRange(node, range)
		node.dependencies[kind].push({ sheet, dependency })
		if (range.end.row === maxRows - 1 || range.end.col === maxCols - 1) sheet.openReaders.add(dependency)
	}

	/**
	 * Replaces a cell's dynamic dependencies with the ranges its last evaluation resolved to.
	 * Returns whether they changed.
	 */
	private replaceDynamic(node: CellNode, reads: { sheet: SheetState; range: CellRange }[]): boolean {
		const key = (sheet: SheetState, range: CellRange) => `${sheet.id}\u0000${range.start.row},${range.start.col},${range.end.row},${range.end.col}`
		const wanted = new Map(reads.map((read) => [key(read.sheet, read.range), read]))
		const old = node.dependencies.dynamic
		if (old.length === wanted.size && old.every(({ sheet, dependency }) => wanted.has(key(sheet, dependency.range)))) return false
		for (const { sheet, dependency } of old) {
			sheet.readers.removeRange(dependency)
			sheet.openReaders.delete(dependency)
		}
		node.dependencies.dynamic = []
		for (const { sheet, range } of wanted.values()) this.addRange(node, sheet, range, 'dynamic')
		return true
	}

	/** Adds the formulas whose open ranges are cut differently now that the sheet's inputs use `before` → its current size. */
	private openReadersAfterResize(sheet: SheetState, before: { rows: number; cols: number }, into: Set<CellNode>): void {
		const after = this.inputExtentOf(sheet)
		const rowsChanged = after.rows !== before.rows
		const colsChanged = after.cols !== before.cols
		if (!rowsChanged && !colsChanged) return
		for (const { reader, range } of sheet.openReaders) {
			if ((rowsChanged && range.end.row === maxRows - 1) || (colsChanged && range.end.col === maxCols - 1)) into.add(reader)
		}
	}

	/** Removes everything `register` recorded for a cell. */
	private unregister(node: CellNode): void {
		const { cells, ranges, variables, dynamic } = node.dependencies
		for (const cell of cells) cell.sheet.readers.removeCell(node, cell.row, cell.col)
		for (const range of [...ranges, ...dynamic]) {
			range.sheet.readers.removeRange(range.dependency)
			range.sheet.openReaders.delete(range.dependency)
		}
		for (const name of variables) {
			const readers = this.variableReaders.get(name)
			readers?.delete(node)
			if (readers?.size === 0) this.variableReaders.delete(name)
		}
		node.dependencies = { cells: [], ranges: [], variables: [], dynamic: [] }
	}

	/** The cell that owns a name: the first defining cell in tab order, then row-major. */
	private ownerOf(name: string): CellNode | null {
		const cached = this.owners.get(name)
		if (cached !== undefined) return cached
		let owner: CellNode | null = null
		for (const definer of this.nameDefinitions.get(name) ?? []) if (!owner || byPosition(definer, owner) < 0) owner = definer
		this.owners.set(name, owner)
		return owner
	}

	/*
		──────────────────────────────
		        Recalculation
		──────────────────────────────
	*/

	/** Recalculates the seeds and everything that reads them, repeating for spills that moved under readers. */
	private recalculate(seeds: Iterable<CellNode>): void {
		this.keptText = null
		let pending = new Set(seeds)
		for (let round = 0; pending.size > 0 && round < 20; round++) pending = this.calculate(this.dirtyFrom(pending))
	}

	/** The seeds plus every formula that reads them, transitively. */
	private dirtyFrom(seeds: Set<CellNode>): Set<CellNode> {
		const dirty = new Set<CellNode>()
		const stack = [...seeds]
		const readers = new Set<CellNode>()
		while (stack.length > 0) {
			const node = stack.pop() as CellNode
			if (dirty.has(node) || !(node.isFormula || node.typed) || node.sheet.cells.get(positionKey(node.row, node.col)) !== node) continue
			dirty.add(node)
			readers.clear()
			node.sheet.readers.readersOf(node.spill ?? cellArea(node.row, node.col), readers)
			if (node.name !== undefined) for (const reader of this.variableReaders.get(node.name) ?? []) readers.add(reader)
			for (const reader of readers) if (!dirty.has(reader)) stack.push(reader)
		}
		return dirty
	}

	/**
	 * Orders the dirty cells by dependency (Tarjan's strongly connected components, iteratively,
	 * so long chains don't overflow the stack) and calculates each as soon as its precedents are
	 * done. Returns cells to calculate again because a spill moved under them.
	 */
	private calculate(dirty: Set<CellNode>): Set<CellNode> {
		const pass: Pass = { dirty, computed: new Set(), dirtyColumns: new Map(), dirtyAnchors: new Map(), rangeCache: new Map(), late: new Set(), cyclic: new Set() }
		for (const node of dirty) {
			let columns = pass.dirtyColumns.get(node.sheet)
			if (!columns) pass.dirtyColumns.set(node.sheet, (columns = new Map()))
			pushTo(columns, node.col, node)
			if (node.spill) pushTo(pass.dirtyAnchors, node.sheet, node)
		}
		for (const columns of pass.dirtyColumns.values()) for (const list of columns.values()) list.sort((a, b) => a.row - b.row)

		const index = new Map<CellNode, number>()
		const low = new Map<CellNode, number>()
		const stack: CellNode[] = []
		const onStack = new Set<CellNode>()
		const selfLoops = new Set<CellNode>()
		let counter = 0
		const work: { node: CellNode; precedents: CellNode[]; next: number }[] = []
		const enter = (node: CellNode) => {
			index.set(node, counter)
			low.set(node, counter)
			counter++
			stack.push(node)
			onStack.add(node)
			work.push({ node, precedents: this.precedentsOf(node, pass), next: 0 })
		}

		for (const root of dirty) {
			if (index.has(root)) continue
			enter(root)
			while (work.length > 0) {
				const frame = work[work.length - 1]
				if (frame.next < frame.precedents.length) {
					const precedent = frame.precedents[frame.next++]
					if (precedent === frame.node) selfLoops.add(precedent)
					else if (!index.has(precedent)) enter(precedent)
					else if (onStack.has(precedent)) low.set(frame.node, Math.min(low.get(frame.node) as number, index.get(precedent) as number))
					continue
				}
				work.pop()
				const node = frame.node
				const parent = work[work.length - 1]?.node
				if (parent) low.set(parent, Math.min(low.get(parent) as number, low.get(node) as number))
				if (low.get(node) !== index.get(node)) continue

				const component: CellNode[] = []
				let member: CellNode
				do {
					member = stack.pop() as CellNode
					onStack.delete(member)
					component.push(member)
				} while (member !== node)
				if (component.length > 1 || selfLoops.has(node)) {
					pass.cyclic = new Set(component)
					for (const cyclic of component) this.setValue(cyclic, circular(), pass)
					pass.cyclic = new Set()
					// The cycle may run through an OFFSET/INDIRECT target that is gone: resolved earlier,
					// or from values of the cycle itself. If one moves, the cycle is ordered again.
					if (this.resolveAgain(component)) for (const member of component) pass.late.add(member)
				} else this.compute(node, pass)
				for (const done of component) pass.computed.add(done)
			}
		}
		return pass.late
	}

	/** The dirty cells a formula reads directly: cells and anchors spilling into its references, and its variables' cells. */
	private precedentsOf(node: CellNode, pass: Pass): CellNode[] {
		const out: CellNode[] = []
		const { cells, ranges, variables, dynamic } = node.dependencies
		for (const { sheet, row, col } of cells) {
			const key = positionKey(row, col)
			const own = sheet.cells.get(key)
			if (own && pass.dirty.has(own)) out.push(own)
			const owner = sheet.spillOwners.get(key)
			if (owner && pass.dirty.has(owner)) out.push(owner)
		}
		for (const { sheet, dependency } of ranges) out.push(...this.dirtyIn(sheet, dependency.range, pass))
		for (const { sheet, dependency } of dynamic) out.push(...this.dirtyIn(sheet, dependency.range, pass))
		for (const name of variables) {
			const owner = this.ownerOf(name)
			if (owner && pass.dirty.has(owner)) out.push(owner)
		}
		return out
	}

	/** The dirty cells inside a range, plus dirty anchors whose spill reaches into it; cached per pass. */
	private dirtyIn(sheet: SheetState, range: CellRange, pass: Pass): CellNode[] {
		const cacheKey = `${sheet.id}\u0000${range.start.row},${range.start.col},${range.end.row},${range.end.col}`
		const cached = pass.rangeCache.get(cacheKey)
		if (cached) return cached

		const found: CellNode[] = []
		const columns = pass.dirtyColumns.get(sheet)
		const collect = (list: CellNode[]) => {
			for (let i = firstAtOrBelow(list, range.start.row); i < list.length && list[i].row <= range.end.row; i++) found.push(list[i])
		}
		if (columns && range.end.col - range.start.col + 1 <= columns.size) {
			for (let col = range.start.col; col <= range.end.col; col++) {
				const list = columns.get(col)
				if (list) collect(list)
			}
		} else if (columns) {
			for (const [col, list] of columns) if (col >= range.start.col && col <= range.end.col) collect(list)
		}
		for (const anchor of pass.dirtyAnchors.get(sheet) ?? []) {
			if (anchor.spill && intersects(anchor.spill, range) && !found.includes(anchor)) found.push(anchor)
		}
		pass.rangeCache.set(cacheKey, found)
		return found
	}

	/**
	 * A literal that may be typed maths, read as typing reads it (`calculateTypedValue`) as the cell's own
	 * calculation: in a job watch, so its jobs count against a watch's budget and one still working makes it
	 * `#BUSY!` and waits in `busyCells`, and with its own RAND and NOW, which `refreshPending` gives again.
	 * Side effects: records the jobs it waits for and the numbers it drew on the node.
	 */
	private typedValue(node: CellNode): Value {
		this.busyCells.delete(node)
		this.current = node
		this.drawn = 0
		if (!this.replaying) {
			node.draws = undefined
			node.clock = undefined
		}
		const watch = jobWatch()
		let value: Value
		try {
			// (Pending whatever its functions did with an answer still working: note maths sees to that, per call.)
			// The jobs it used are its step-by-step working, as a formula's are.
			const recorded = recordingJobs(() => watching(watch, () => withVolatile(this.cellVolatile, () => calculateTypedValue(node.input, this.context))))
			value = recorded.value
			node.jobs = recorded.jobs.length > 0 ? recorded.jobs : undefined
		} catch (error) {
			value = thrown(node, error)
			node.jobs = undefined
		} finally {
			this.current = null
		}
		node.waits = watch.waiting.size ? watch.waiting : undefined
		if (node.waits || busyIn(value)) this.busyCells.add(node)
		return value
	}

	/** Calculates one cell's formula and stores the result (spilling arrays). */
	private compute(node: CellNode, pass: Pass): void {
		this.busyCells.delete(node)
		if (node.typed) {
			// A typed formula's list spills as a formula's does (SOLVE's solutions down the column).
			const value = this.typedValue(node)
			const matrix = solutionsColumn(value) ?? (isRange(value) || Array.isArray(value) ? toMatrix(value) : null)
			const simple = matrix ? simplify(matrix) : (value as CellValue)
			if (Array.isArray(simple)) this.setArray(node, simple, pass)
			else this.setValue(node, simple, pass)
			return
		}
		if (!node.formula && !node.template) {
			this.setValue(node, node.parseError ?? null, pass)
			return
		}
		if (node.name !== undefined) {
			const owner = this.ownerOf(node.name)
			if (owner && owner !== node) {
				// It isn't calculated, so it reads nothing: OFFSET/INDIRECT targets from an earlier
				// calculation must go, or they keep a cycle a fresh load wouldn't have.
				this.replaceDynamic(node, [])
				this.setValue(node, err('#REF!', `$${node.name} is already defined in ${location(owner)}.`), pass)
				return
			}
		}
		node.readsExternal = false
		node.readsOutsideText = false
		const watch = jobWatch()
		const { result } = watching(watch, () => this.evaluateTracked(node))
		if (node.volatile || node.readsExternal) this.externalReaders.add(node)
		else this.externalReaders.delete(node)
		// A target not calculated yet in this pass (or this cell itself) was read before it was
		// ready, or closes a cycle: calculate again once the new edges are in the ordering.
		for (const { sheet, dependency } of node.dependencies.dynamic) {
			if (this.dirtyIn(sheet, dependency.range, pass).some((target) => !pass.computed.has(target))) pass.late.add(node)
		}

		// A list of solutions spills down a column, a solution a cell; an empty one shows as `{}` in its own cell.
		const matrix = solutionsColumn(result) ?? (isRange(result) || Array.isArray(result) ? toMatrix(result) : null)
		let simple = matrix ? simplify(matrix) : (result as CellValue)
		// Met a pending answer, but its functions dropped it (COUNT, a lookup): pending all the same.
		if (watch.first && !busyIn(simple)) simple = busyError(watch.first.job, watch.first.message)
		node.waits = watch.waiting.size ? watch.waiting : undefined
		if (node.waits || busyIn(simple)) this.busyCells.add(node)
		if (Array.isArray(simple)) this.setArray(node, simple, pass)
		else this.setValue(node, simple, pass)
	}

	/**
	 * Evaluates a cell's formula, then replaces its dynamic dependencies with the ranges OFFSET and
	 * INDIRECT resolved to. A formula that throws is `#ERROR!`: passed on, one cell kept the whole note from being opened,
	 * saved and taken in, on every device.
	 * @returns the result, and whether the dynamic dependencies moved
	 */
	private evaluateTracked(node: CellNode): { result: Value; moved: boolean } {
		this.current = node
		this.dynamicReads = []
		this.drawn = 0
		if (!this.replaying) {
			node.draws = undefined
			node.clock = undefined
		}
		let result: Value
		try {
			const recorded = recordingJobs(() => (node.template ? this.evaluateTemplate(node, node.template) : evaluate(node.formula as Node, this.context)))
			result = recorded.value
			node.jobs = recorded.jobs.length > 0 ? recorded.jobs : undefined
		} catch (error) {
			result = thrown(node, error)
			node.jobs = undefined
		} finally {
			this.current = null
		}
		const moved = this.replaceDynamic(node, this.dynamicReads)
		this.dynamicReads = []
		return { result, moved }
	}

	/**
	 * After a cycle is marked: resolves the OFFSET/INDIRECT targets of its members again, with the
	 * cycle's errors in place. An edge from an earlier calculation may be gone, and a target
	 * computed from a value that has since turned out circular is no target at all (that value is
	 * an error), which is the same answer whatever order the cells were first calculated in.
	 * Returns whether any target moved, in which case the cycle may not exist.
	 *
	 * → NOTE: not limited per cell: a stable cycle resolves to the same targets and stops moving.
	 *   Should targets keep moving, `recalculate`'s round limit ends it with the members showing
	 *   the circular error (they are marked before they are queued again).
	 */
	private resolveAgain(component: CellNode[]): boolean {
		let moved = false
		for (const member of component) {
			// Members never calculated (circular from the start) are resolved too, or a fresh load
			// would miss edges an edited workbook keeps from an earlier calculation.
			if (!member.resolvesReferences || (!member.formula && !member.template)) continue
			// A named cell that doesn't own its name is never calculated (see `compute`), so it reads nothing.
			const owner = member.name !== undefined ? this.ownerOf(member.name) : undefined
			if (owner && owner !== member) {
				if (this.replaceDynamic(member, [])) moved = true
				continue
			}
			if (this.evaluateTracked(member).moved) moved = true
		}
		return moved
	}

	/**
	 * A template's text with its expressions' values joined in (see the header); every part is calculated,
	 * so a `{{$x = …}}` part sets its name's value even when another part fails.
	 */
	private evaluateTemplate(node: CellNode, pieces: TemplatePiece[]): Scalar {
		// (Unset until its part is reached: a `$x` read before that is `#NAME?`, see the context's `variable`.)
		node.nameValue = undefined
		let text = ''
		let failed: CellError | null = null
		for (const piece of pieces) {
			if (typeof piece === 'string') {
				text += piece
				continue
			}
			const result = piece.parsed.ok ? evaluate(piece.parsed.node, this.context) : piece.parsed.error
			const matrix = isRange(result) || Array.isArray(result) ? toMatrix(result) : null
			if (piece.sets) node.nameValue = matrix ? simplify(matrix) : (result as Scalar)
			const shown = toText(matrix ? matrix[0][0] : (result as Scalar))
			if (isCellError(shown)) failed ??= shown
			else text += shown
		}
		return failed ?? text
	}

	/** Stores a single value in a cell, removing any spill it had. */
	private setValue(node: CellNode, value: CellValue, pass: Pass): void {
		this.touch(node.sheet, node.row, node.col)
		this.freeSpill(node, pass)
		node.array = undefined
		node.sheet.anchors.delete(node)
		node.value = value
	}

	/** Stores an array result: spills it, or gives `#REF!` when something is in the way. */
	private setArray(node: CellNode, array: Matrix, pass: Pass): void {
		const { sheet } = node
		const area: CellRange = {
			start: { row: node.row, col: node.col },
			end: { row: node.row + array.length - 1, col: node.col + array[0].length - 1 }
		}
		// Note the values before anything changes: spilled cells are read from `node.array`.
		const old = node.spill
		this.touch(sheet, node.row, node.col)
		if (old) this.touchArea(sheet, old)

		const blocker = this.spillBlocker(node, area)
		if (blocker) {
			const message =
				typeof blocker === 'string' ? blocker : `Array result was not expanded because it would overwrite data in ${formatCell(blocker)}.`
			this.holdArray(node, array, err('#REF!', message), pass)
			return
		}

		// A result spilling into cells its own formula reads, directly or through other formulas
		// and spills, depends on itself, as in Sheets. Checked here, not only by the ordering, so the
		// verdict doesn't depend on which spills existed before (which made passes flip back and
		// forth). Between spills, the earlier anchor (tab order, then row-major) wins, whichever was
		// calculated first: a cycle through this area and earlier spills makes this one give way; a
		// cycle that needs a later spill makes that later one give way (it is checked again and then
		// gives way by the first rule). A blocked array never spills, so it can't close a cycle.
		if (this.spillCyclePath(node, area, false)) {
			this.holdArray(node, array, circular(), pass)
			return
		}
		for (let path = this.spillCyclePath(node, area, true); path; path = this.spillCyclePath(node, area, true)) {
			let loser: CellNode | null = null
			for (const step of path) if (step.spill && byPosition(step, node) > 0 && (!loser || byPosition(step, loser) > 0)) loser = step
			if (!loser) {
				this.holdArray(node, array, circular(), pass)
				return
			}
			this.holdArray(loser, loser.array as Matrix, circular(), pass)
			// Both may have read the spill that just went away: calculate them again.
			pass.late.add(loser)
			pass.late.add(node)
		}

		this.touchArea(sheet, area)
		if (old) {
			this.forEachPosition(old, (row, col) => {
				if (!inArea(area, row, col)) sheet.spillOwners.delete(positionKey(row, col))
			})
		}
		this.forEachPosition(area, (row, col) => {
			if (row !== node.row || col !== node.col) sheet.spillOwners.set(positionKey(row, col), node)
		})
		sheet.anchors.add(node)
		node.array = array
		node.spill = area
		node.value = array[0][0]

		if (!old || !containsArea(old, area)) {
			const readers = new Set<CellNode>()
			sheet.readers.readersOf(area, readers)
			for (const reader of readers) if (reader !== node && (!pass.dirty.has(reader) || pass.computed.has(reader))) pass.late.add(reader)
		}
		if (old && !containsArea(area, old)) this.blockedAnchorsIn(sheet, old, pass.late, node)
	}

	/**
	 * Keeps an array result that can't spill (blocked, or closing a cycle): the cell shows `value`,
	 * and it keeps the array so an edit inside the area it wants makes it try again.
	 */
	private holdArray(node: CellNode, array: Matrix, value: CellValue, pass: Pass): void {
		this.touch(node.sheet, node.row, node.col)
		this.freeSpill(node, pass)
		node.sheet.anchors.add(node)
		node.array = array
		node.value = value
	}

	/**
	 * Removes a cell's spill during a pass. Blocked arrays wanting the freed cells try again, and
	 * readers that already read the spill (calculated earlier in this pass, outside it, or caught in
	 * the same cycle) are calculated again in a follow-up pass.
	 */
	private freeSpill(node: CellNode, pass: Pass): void {
		const freed = this.clearSpill(node)
		if (!freed) return
		this.blockedAnchorsIn(node.sheet, freed, pass.late, node)
		const readers = new Set<CellNode>()
		node.sheet.readers.readersOf(freed, readers)
		for (const reader of readers) {
			if (reader !== node && (!pass.dirty.has(reader) || pass.computed.has(reader) || pass.cyclic.has(reader))) pass.late.add(reader)
		}
	}

	/**
	 * The formulas through which spilling into `area` would close a cycle back to `node` (some
	 * formula reading the area feeds it, directly or through others), or null when it wouldn't.
	 * Spills of anchors later than `node` count only when `withLaterSpills`. Looks through at most
	 * `cycleSearchLimit` formulas (past that it assumes no cycle).
	 */
	private spillCyclePath(node: CellNode, area: CellRange, withLaterSpills: boolean): CellNode[] | null {
		// Breadth-first over "is read by", remembering where each formula was reached from.
		const cameFrom = new Map<CellNode, CellNode | null>()
		const queue: CellNode[] = []
		const readers = new Set<CellNode>()
		node.sheet.readers.readersOf(area, readers)
		for (const reader of readers) {
			cameFrom.set(reader, null)
			queue.push(reader)
		}
		for (let i = 0; i < queue.length && !cameFrom.has(node) && cameFrom.size < cycleSearchLimit; i++) {
			const current = queue[i]
			const spill = current.spill && (withLaterSpills || byPosition(current, node) < 0) ? current.spill : null
			readers.clear()
			current.sheet.readers.readersOf(spill ?? cellArea(current.row, current.col), readers)
			if (current.name !== undefined) for (const reader of this.variableReaders.get(current.name) ?? []) readers.add(reader)
			for (const reader of readers) {
				if (cameFrom.has(reader)) continue
				cameFrom.set(reader, current)
				queue.push(reader)
			}
		}
		if (!cameFrom.has(node)) return null
		const path: CellNode[] = []
		for (let step = cameFrom.get(node); step; step = cameFrom.get(step)) path.push(step)
		return path
	}

	/** Where a spill would collide: a cell with input or another spill (a position), past the grid (a message), or null. */
	private spillBlocker(node: CellNode, area: CellRange): { row: number; col: number } | string | null {
		if (area.end.row >= maxRows || area.end.col >= maxCols) return 'Array result was not expanded because it would extend past the edge of the grid.'
		const { sheet } = node
		for (let row = area.start.row; row <= area.end.row; row++) {
			for (let col = area.start.col; col <= area.end.col; col++) {
				if (row === node.row && col === node.col) continue
				const key = positionKey(row, col)
				if (sheet.cells.has(key)) return { row, col }
				const owner = sheet.spillOwners.get(key)
				if (owner && owner !== node) return { row, col }
			}
		}
		return null
	}

	/** Removes a cell's spill. Returns the area it covered, or null when it had none. */
	private clearSpill(node: CellNode): CellRange | null {
		const area = node.spill
		if (!area) return null
		this.touchArea(node.sheet, area)
		this.forEachPosition(area, (row, col) => {
			const key = positionKey(row, col)
			if (node.sheet.spillOwners.get(key) === node) node.sheet.spillOwners.delete(key)
		})
		node.spill = undefined
		return area
	}

	/** Adds anchors whose blocked array would cover part of `area` (so they try to spill again). */
	private blockedAnchorsIn(sheet: SheetState, area: CellRange, into: Set<CellNode>, except?: CellNode): void {
		for (const anchor of sheet.anchors) {
			if (anchor === except || anchor.spill || !anchor.array) continue
			const wanted = { start: { row: anchor.row, col: anchor.col }, end: { row: anchor.row + anchor.array.length - 1, col: anchor.col + anchor.array[0].length - 1 } }
			if (intersects(wanted, area)) into.add(anchor)
		}
	}

	/** Calls `fn` for every position of an area, row by row. */
	private forEachPosition(area: CellRange, fn: (row: number, col: number) => void): void {
		for (let row = area.start.row; row <= area.end.row; row++) for (let col = area.start.col; col <= area.end.col; col++) fn(row, col)
	}

	/*
		──────────────────────────────
		        Change tracking
		──────────────────────────────
	*/

	/** Remembers a position's value before it may change (only while tracking a change). */
	private touch(sheet: SheetState, row: number, col: number): void {
		if (!this.touched) return
		const key = `${sheet.id}!${formatCell({ row, col })}`
		if (!this.touched.has(key)) this.touched.set(key, { sheet, row, col, before: this.valueAt(sheet, row, col) })
	}

	/** `touch` for every position of an area. */
	private touchArea(sheet: SheetState, area: CellRange): void {
		if (!this.touched) return
		this.forEachPosition(area, (row, col) => this.touch(sheet, row, col))
	}

	/** The keys of touched positions whose value changed; stops tracking. */
	private collectChanges(): Set<string> {
		const changed = new Set<string>()
		for (const [key, entry] of this.touched ?? []) {
			if (!sameValue(entry.before, this.valueAt(entry.sheet, entry.row, entry.col))) changed.add(key)
		}
		this.touched = null
		return changed
	}

	/*
		──────────────────────────────
		      Evaluation context
		──────────────────────────────
	*/

	/** The context formulas are evaluated in; it reads the cell being calculated from `current`. */
	/**
	 * A value a formula reads: a pending answer in it is recorded (`notePending`), so the reading cell waits
	 * for that job too. Cells are only looked through while some cell is waiting; outside values always.
	 * @param outside - read from outside the sheet (a note's variable, a `{{…}}`)
	 */
	private read<T>(value: T, outside = false): T {
		if (!outside && this.busyCells.size === 0) return value
		const busy = busyIn(value)
		if (busy?.job) notePending(busy.job, busy.message ?? workingMessage)
		return value
	}

	/** RAND's number for the cell being calculated: drawn and recorded, or the recorded one while replaying (`refreshPending`). */
	private draw(): number {
		const node = this.current
		if (!node) return this.volatileAt ? this.volatileAt('outside a cell').random() : this.random()
		if (this.replaying && node.draws && this.drawn < node.draws.length) return node.draws[this.drawn++]
		const value = this.volatileAt ? this.volatileAt(`${placeOf(node)} ${this.drawn}`).random() : this.random()
		node.draws ??= []
		node.draws.push(value)
		this.drawn++
		return value
	}

	/** NOW's moment for the cell being calculated: read and recorded, or the recorded one while replaying. */
	private clock(): Date {
		const node = this.current
		if (this.replaying && node?.clock) return node.clock
		const moment = this.volatileAt ? this.volatileAt(node ? placeOf(node) : 'outside a cell').now() : this.now()
		if (node) node.clock = moment
		return moment
	}

	private createContext(): EvalContext {
		const book = this
		const cell = () => book.current as CellNode
		return {
			get sheetId() {
				return cell().sheet.id
			},
			get row() {
				return cell().row
			},
			get col() {
				return cell().col
			},
			sheet: (name) => {
				if (name === undefined) return cell().sheet.id
				return book.sheetsByName.get(name.toLowerCase())?.id ?? err('#REF!', `Unresolved sheet name '${name}'.`)
			},
			range: (sheetId, range) => {
				const sheet = book.sheetsById.get(sheetId) as SheetState
				return { kind: 'range', sheetId, range, values: book.read(book.rangeValues(sheet, range)) } satisfies RangeValue
			},
			dynamicRange: (sheetId, range) => {
				const sheet = book.sheetsById.get(sheetId) as SheetState
				book.dynamicReads.push({ sheet, range })
				return { kind: 'range', sheetId, range, values: book.read(book.rangeValues(sheet, range)) } satisfies RangeValue
			},
			isFormula: (sheetId, row, col) => book.sheetsById.get(sheetId)?.cells.get(positionKey(row, col))?.isFormula ?? false,
			namedRange: (name) => {
				const named = book.namedRanges.get(name.toLowerCase())
				if (!named || isCellError(named)) return named
				return { kind: 'range', sheetId: named.sheet.id, range: named.range, values: book.read(book.rangeValues(named.sheet, named.range)) }
			},
			variable: (name) => {
				const reader = cell()
				// A template reading its own name: the value its own `{{$x = …}}` part gave, once that part is reached.
				if (reader.template && reader.name === name) return reader.nameValue ?? err('#NAME?', `$${name} is read before it is set in this cell.`)
				const owner = book.ownerOf(name)
				if (owner) return book.read(owner.template ? (owner.nameValue ?? null) : owner.spill && owner.array ? owner.array : owner.value)
				cell().readsExternal = true
				const value = book.external?.variable(name)
				if (risksMarkdown(value)) cell().readsOutsideText = true
				return value === undefined ? err('#NAME?', `Unknown variable: '$${name}'.`) : book.read(value, true)
			},
			// The maths is the cell's own calculation, so RAND and NOW in it draw as the cell's do.
			maths: (latex) => formulaMathsValue(latex, book.cellVolatile, book.context),
			isUnknown: (name) => {
				// A named cell is never an unknown (a template reading its own name owns it too).
				if (book.ownerOf(name)) return false
				// Whether it is unknown is read from outside: when a note assigns it, the cell is worked out again.
				cell().readsExternal = true
				return isUnknownTo(book.external, name)
			},
			reference: (raw) => {
				cell().readsExternal = true
				if (!book.external) return err('#REF!', `{{${raw}}} can't be read here.`)
				const value = book.external.reference(raw)
				if (risksMarkdown(value)) cell().readsOutsideText = true
				return externalValue(book.read(value, true))
			},
			now: () => book.clock(),
			random: () => book.draw()
		}
	}
}

/*
	──────────────────────────────
	    Formulas without cells
	──────────────────────────────
*/

/** Evaluate a formula with no cells of its own (for `=…` in notes and drawings). */
export function evaluateStandalone(formula: string, external: ExternalResolver): CellValue | CellValue[][] {
	const parsed = parseFormula(formula)
	if (!parsed.ok) return parsed.error
	const noCells = (sheetId: string, range: CellRange): RangeValue => ({ kind: 'range', sheetId, range, values: [[err('#REF!', 'This formula has no cells to refer to.')]] })
	const context: EvalContext = {
		sheetId: null,
		row: 0,
		col: 0,
		sheet: (name) => err('#REF!', name === undefined ? 'This formula has no cells to refer to.' : `Unresolved sheet name '${name}'.`),
		range: noCells,
		dynamicRange: noCells,
		isFormula: () => false,
		namedRange: () => undefined,
		variable: (name) => external.variable(name) ?? err('#NAME?', `Unknown variable: '$${name}'.`),
		reference: (raw) => externalValue(external.reference(raw)),
		now: () => new Date(),
		random: Math.random
	}
	const result = evaluate(parsed.node, context)
	return isRange(result) || Array.isArray(result) ? simplify(toMatrix(result)) : result
}

/*
	──────────────────────────────
	           Helpers
	──────────────────────────────
*/

/**
 * A template's pieces: the text between its expressions as written (inside any emphasis round the whole
 * input), and each expression parsed.
 */
function templatePieces(input: string, shape: Extract<InputShape, { kind: 'template' }>): TemplatePiece[] {
	const pieces: TemplatePiece[] = []
	let at = shape.start
	let named = false
	for (const part of shape.parts) {
		if (part.from > at) pieces.push(input.slice(at, part.from))
		// (`{{$x = …}}` assigns, as in a note: only `{{=…}}` is a formula whose top-level `=` compares.)
		const parsed: ParseResult = part.refused
			? { ok: false, error: err('#ERROR!', part.refused), at: part.start }
			: parseExpression(input.slice(0, part.end), part.start, { comparesAtTop: part.name === undefined })
		// (Only the first `{{$x = …}}` names the cell; a later one shows its value without setting it.)
		const sets = part.name !== undefined && !named
		if (sets) named = true
		pieces.push({ parsed, sets })
		at = part.to
	}
	if (shape.end > at) pieces.push(input.slice(at, shape.end))
	return pieces
}

/**
 * What a cell shows whose input threw as it was read or calculated: `#ERROR!` for a formula, text as it is written.
 * Reported by its kind and place, once each.
 */
function thrown(node: CellNode, error: unknown): CellError | string {
	reportOnce('a cell could not be worked out, so it shows #ERROR!, or its text as written.', error)
	return node.isFormula ? err('#ERROR!', 'This formula can’t be worked out.') : node.input
}

/** The value a named cell gives its name, as one value: a template's part's, else the cell's own. */
function nameScalar(node: CellNode): CellValue {
	if (!node.template) return node.value
	const value = node.nameValue ?? null
	return Array.isArray(value) ? value[0][0] : value
}

/** A resolver's answer as a value: a 2D range becomes an array (an empty one a blank). */
function externalValue(value: CellValue | CellValue[][]): Value {
	if (!Array.isArray(value)) return value
	if (value.length === 0 || value[0].length === 0) return null
	return value
}

/** The parts of a formula part that it can return unchanged as a reference (the candidates for a range end). */
function rangeEndsOf(node: Node): Node[] {
	if (node.type === 'range') return [node.left, node.right]
	if (node.type !== 'call') return []
	const { args } = node
	switch (node.name) {
		case 'INDEX':
		case 'ARRAYFORMULA':
			return args.slice(0, 1)
		case 'IF':
			return args.slice(1, 3)
		case 'IFERROR':
		case 'IFNA':
			return args.slice(0, 2)
		case 'CHOOSE':
			return args.slice(1)
		case 'IFS':
			return args.filter((_, i) => i % 2 === 1)
		case 'SWITCH':
			return args.filter((_, i) => i > 0 && (i % 2 === 0 || i === args.length - 1))
		default:
			return []
	}
}

/** The one-cell area at a position. */
const cellArea = (row: number, col: number): CellRange => ({ start: { row, col }, end: { row, col } })

/** Whether a position is inside an area. */
const inArea = (area: CellRange, row: number, col: number) =>
	row >= area.start.row && row <= area.end.row && col >= area.start.col && col <= area.end.col

/** Whether `outer` covers all of `inner`. */
const containsArea = (outer: CellRange, inner: CellRange) =>
	inner.start.row >= outer.start.row && inner.end.row <= outer.end.row && inner.start.col >= outer.start.col && inner.end.col <= outer.end.col

/** Tab order, then row-major: the order named cells are listed and owned in. */
const byPosition = (a: CellNode, b: CellNode) => a.sheet.order - b.sheet.order || a.row - b.row || a.col - b.col

/** A cell's address with its sheet, as shown in messages: `'Sheet 1'!B3`. */
const location = (node: CellNode) => `${quoteSheetName(node.sheet.name)}!${formatCell({ row: node.row, col: node.col })}`

/** The index of the first cell at or below a row in a list sorted by row (binary search). */
function firstAtOrBelow(list: CellNode[], row: number): number {
	let low = 0
	let high = list.length
	while (low < high) {
		const middle = (low + high) >>> 1
		if (list[middle].row < row) low = middle + 1
		else high = middle
	}
	return low
}

/** Appends to a list in a map of lists. */
function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
	const list = map.get(key)
	if (list) list.push(value)
	else map.set(key, [value])
}

/** A cell's place for `WorkbookOptions.volatileAt`: its sheet, row and column. */
function placeOf(node: CellNode): string {
	return `${node.sheet.id}!${node.row}:${node.col}`
}

/**
 * Whether a value read from outside holds text that could fetch or run something drawn as Markdown: HTML or a
 * Templater command (`<`), an embed (`![`), a code span (a backtick: Dataview's inline queries), a `{{…}}`
 * reference, or a fenced block (`~~~`). Checked in every cell of a range.
 *
 * → KEY: checked in the text as DRAWN, not only as written: Markdown's backslash escapes and numeric character
 *   references are read away first (`asDrawn`), so `\{\{`, `{\{` and `&#123;&#123;` count as the `{{` they show.
 *   A NAMED reference (`&lbrace;`, `&lt;`, `&grave;`) always counts: no table of the HTML names is kept here,
 *   and any of them may stand for one of those characters. So text from another note holding `&amp;` is drawn
 *   as plain text too, which only costs it its Markdown.
 */
export function risksMarkdown(value: CellValue | CellValue[][] | undefined): boolean {
	if (Array.isArray(value)) return value.some((row) => row.some((cell) => risksMarkdown(cell)))
	return typeof value === 'string' && (namedReference.test(value) || markdownRisk.test(value) || markdownRisk.test(asDrawn(value)))
}

/** What `risksMarkdown` looks for in text as drawn. */
const markdownRisk = /<|!\[|`|\{\{|~~~/
/** A named character reference, with or without its `;` (`&lbrace;`, `&lt`). */
const namedReference = /&[A-Za-z][A-Za-z0-9]*/

/**
 * Text as Markdown draws it, as far as `risksMarkdown` needs: a backslash before ASCII punctuation dropped
 * (`\{` is `{`), then numeric character references decoded (`&#123;`, `&#x7B;`, with or without `;`). A
 * reference to no character is left as written.
 */
function asDrawn(text: string): string {
	return text
		.replace(/\\([!-/:-@[-`{-~])/g, '$1')
		.replace(/&#(?:([0-9]{1,7})|[xX]([0-9A-Fa-f]{1,6}));?/g, (whole, decimal: string | undefined, hex: string | undefined) => {
			const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? '', 16)
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
		})
}
