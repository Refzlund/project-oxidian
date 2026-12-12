/*
	──────────────────────────────
	   Spreadsheets for variables
	──────────────────────────────
	Where spreadsheets meet the Variables feature, both ways:
	- other notes read cells: `{{Budget:A6}}` and `{{Budget:A1:C4}}` (`VariablesService.cellReader`)
	- a sheet's named cells (`$total =SUM(A1:A3)`, `{{$total = SUM(A1:A3)}}`) become the note's variables, which Variables' own
	  sync writes to `variables` (`addValueProvider`)
	- formulas in a sheet read `$names` and `{{…}}` they don't define through Variables, as any note's
	  text would (`resolver`); its own `$names` are only its named cells, never its saved `variables`

	→ KEY: one calculated workbook per spreadsheet note, kept per path and modification time, built
	  from the note's text as saved (not from an open view's unsaved changes).
	→ GOTCHA: the cell reader is synchronous but reading a note isn't. A note not read yet answers
	  "Loading…" (as does every workbook built from it meanwhile) until its text arrives. Then every
	  workbook is built again when next asked for (one of them may have read "Loading…"), and every note
	  is refreshed (`variables/refresh.ts`): Markdown panes redraw, and other views (the sheet view,
	  embeds, blocks, drawings, charts) hear `onValuesArrived` and ask again.
	→ NOTE: a cell whose answer is still being worked out (`#BUSY!`) reads in a note as a pending result
	  with its job, so the note is refreshed when the answer arrives; the workbooks waiting for it
	  calculate those cells again then (`refreshPending`), until none changes: one sheet note's cell may
	  read another's (`={{Budget:A1}}`), which may only be up to date after it.
	→ KEY: a spreadsheet note's workbook, and a block's, read RAND and NOW from the note's source, each cell
	  its own (`VariablesService.volatileAt`, `WorkbookOptions.volatileAt`): the first is built again on
	  every metadata change (saving its own named cells included), the second calculated again on every
	  evaluation of its note, each in its own order; with new random numbers, or numbers handed out in
	  calculation order, either would ask new jobs and save new values for ever.
	→ GOTCHA: two notes can read each other's cells (see `note-loops.ts`).
	→ NOTE: a range's error cells stay error values (`{error, message}`), so `SUM({{Budget:A1:A3}})` is
	  the error, a chart shows a gap, and a note's table shows the reason on hover.
*/

import type { App, TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { isRich } from '../math/value'
import { busyError, busyIn, cellErrorFromText, isCellError, type CellValue, type Spreadsheet } from './model'
import { hasSheetFlag, parseSheet, readSheetNote } from './format'
import { splitInput } from './engine/input'
import { Workbook, type ExternalResolver } from './engine/workbook'
import { NoteLoops } from './note-loops'
import { sortedSheets } from './tabs'
import type { SheetRangeReference } from './address'
import type { Resolver, Result } from '../variables/expression'
import { formatValue } from '../variables/expression'
import { variablesBefore } from '../variables/brace-suggest'
import { parseReference } from '../variables/reference'
import { isSavedVariablesProperty } from '../variables/saved-values'
import type { VariablesService } from '../variables/service'
import type { Scan } from '../variables/scan'
import { seedOf } from '../variables/volatile'

/** A spreadsheet note's text and its workbook (built when first asked for). */
interface Entry {
	mtime: number
	text: string
	workbook: Workbook | null
	/** Sheet ids by name (lower case), and the first sheet's id. */
	sheets: Map<string, string>
	first: string
}

/**
 * A calculated value as Variables reads it: errors as their code and reason. A value with an answer still
 * being worked out anywhere in it (a range's cell, a solution) is pending as a whole, with its job: a note
 * value never holds `#BUSY!`, which saving would write as text.
 */
function toResult(value: CellValue | CellValue[][], from: string): Result {
	const busy = busyIn(value)
	// (Its own words alone: read back into a cell, `busyError` makes it `#BUSY!` again.)
	if (busy?.job) return { error: busy.message ?? busy.error, job: busy.job }
	const error = busy ?? (isCellError(value) ? value : null)
	if (error) return { error: error.message ? `${error.error} ${error.message}` : error.error }
	return { value, from }
}

/** A note variable as a sheet's formulas read it: its value, an answer still being worked out as `#BUSY!`, else unknown. */
function variableValue(result: Result): CellValue | undefined {
	if ('error' in result) return result.job ? busyError(result.job, result.error) : undefined
	return toCellValue(result.value)
}

/** A value from Variables as a cell reads it: numbers, text, TRUE/FALSE, error and rich values as they are, anything else as text. */
function toCellValue(value: unknown): CellValue {
	if (value === null || value === undefined) return null
	if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value
	// Another sheet's error cell in a range (`{{Budget:A1:A3}}`): an error here too, so SUM gives the error.
	if (isCellError(value)) return value
	// A note's exact fraction or complex number (`=$z`) stays one in the cell.
	if (isRich(value)) return value
	return formatValue(value)
}

/** How many blocks' workbooks are kept between evaluations of their notes (the ones asked for last). */
const blockMemoLimit = 64

/** An `oxidian-sheet` block's workbook, kept between evaluations of its note while its text stays the same. */
interface BlockMemo {
	/** Null when the block names no cells, so it gives none and isn't calculated. */
	workbook: Workbook | null
	/** What its formulas read through: the evaluation asking now (its values above the block). */
	resolver: Resolver
}

/** Whether a sheet's text holds a named cell (`$total =SUM(A1:A3)`, `{{$total = SUM(A1:A3)}}`, also inside text). */
const namesCells = (spreadsheet: Spreadsheet) =>
	spreadsheet.cells.some((cell) => {
		const shape = splitInput(cell.input)
		if (shape.kind === 'template') return shape.parts.some((part) => part.name !== undefined)
		return shape.kind === 'formula' && shape.name !== undefined
	})

/** A `{{…}}` read through Variables as a formula takes it: a value, a range of them, or `#REF!` with the reason. */
function referenceValue(result: Result): CellValue | CellValue[][] {
	if ('error' in result && result.job) return busyError(result.job, result.error)
	if ('error' in result) {
		// Another sheet's error cell (`toResult` writes `#N/A Not found`) keeps its code, so `IFNA` and
		// `ERROR.TYPE` see what it is; anything else that can't be read is `#REF!`. (A `#REF!` read through
		// other notes says so once, not once per note.)
		const cellError = cellErrorFromText(result.error)
		if (cellError && cellError.error !== '#REF!') return cellError
		const message = result.error.replace(/^(#REF!(\s+|$))+/, '')
		return message ? { error: '#REF!', message } : { error: '#REF!' }
	}
	const value = result.value
	if (Array.isArray(value) && value.every((row) => Array.isArray(row))) return (value as unknown[][]).map((row) => row.map(toCellValue))
	if (Array.isArray(value)) return [value.map(toCellValue)]
	return toCellValue(value)
}

/** Spreadsheet notes' cells and named cells for Variables, and Variables' values for spreadsheets. */
export class SheetCells {
	#entries = new Map<string, Entry>()
	#loops = new NoteLoops<Workbook>()
	#loading = new Set<string>()
	/** Blocks' workbooks by note path and block text, the one asked for last at the end (`blockCells`). */
	#blocks = new Map<string, BlockMemo>()

	constructor(
		private plugin: OxidianPlugin,
		private service: VariablesService,
		private enabled: () => boolean
	) {}

	get #app(): App {
		return this.plugin.app
	}

	/** Whether a file is a spreadsheet note (by its frontmatter). */
	isSheet(file: TFile): boolean {
		return file.extension === 'md' && hasSheetFlag(this.#app.metadataCache.getFileCache(file)?.frontmatter)
	}

	/** Keeps the cache in step with the vault: new text on change, new paths on rename, nothing on delete. */
	register() {
		const { app } = this.plugin
		this.plugin.registerEvent(
			app.metadataCache.on('changed', (file, data) => {
				// Any note's values may be what a sheet's formulas read: workbooks are built again when next asked for.
				this.invalidateWorkbooks()
				if (!this.#entries.has(file.path) && !this.isSheet(file)) return
				this.#store(file, data)
			})
		)
		this.plugin.registerEvent(
			app.vault.on('rename', (file, old) => {
				const entry = this.#entries.get(old)
				if (!entry) return
				this.#entries.delete(old)
				this.#entries.set(file.path, { ...entry, workbook: null })
			})
		)
		this.plugin.registerEvent(app.vault.on('delete', (file) => void this.#entries.delete(file.path)))
		// Maths answers arrived: the workbooks waiting for them recalculate those cells (RAND and NOW kept);
		// for anything else every workbook is built again.
		this.plugin.register(
			this.service.refresh.onRefresh((scope) => {
				if (scope.all) this.invalidateWorkbooks()
				else this.#answersArrived(scope.keys)
			})
		)
	}

	/**
	 * Recalculates the cells waiting for these answers, again and again until nothing changes: a cell may
	 * read another sheet note's (`={{Budget:A1}}&"!"`), which carries the same job while it waits and may be
	 * recalculated only after it. Each pass needs a changed workbook, so a chain of notes ends within as
	 * many passes as there are workbooks.
	 */
	#answersArrived(keys: ReadonlySet<string>) {
		for (let pass = 0; pass <= this.#entries.size; pass++) {
			let changed = false
			for (const entry of this.#entries.values()) {
				if (entry.workbook?.waitsOn(keys) && entry.workbook.refreshPending().size) changed = true
			}
			if (!changed) return
		}
	}

	#store(file: TFile, text: string) {
		const { spreadsheet } = readSheetNote(text)
		const sheets = new Map(spreadsheet.sheets.map((s) => [s.name.toLowerCase(), s.sheet]))
		this.#entries.set(file.path, { mtime: file.stat.mtime, text, workbook: null, sheets, first: sortedSheets(spreadsheet)[0].sheet })
	}

	/** A note's entry when its text is known and current; starts reading it otherwise. */
	#entry(file: TFile): Entry | null {
		const entry = this.#entries.get(file.path)
		if (entry && entry.mtime === file.stat.mtime) return entry
		if (!this.#loading.has(file.path)) {
			this.#loading.add(file.path)
			this.#app.vault
				.cachedRead(file)
				.then((text) => {
					this.#store(file, text)
					// Workbooks built while this note was loading read "Loading…" from it (a chain: a note shows
					// `{{C:A1}}`, C's A1 reads `{{B:A1}}`): they are built again when next asked for.
					this.invalidateWorkbooks()
					this.service.refresh.all()
				})
				.catch((error: unknown) => console.error(`[Oxidian] Spreadsheet: could not read ${file.path}`, error))
				.finally(() => this.#loading.delete(file.path))
		}
		return entry ?? null
	}

	/** An entry's workbook, built now if needed; null for a loop between notes that can't be followed (`note-loops.ts`). */
	#workbook(path: string, entry: Entry): Workbook | null {
		if (entry.workbook) return entry.workbook
		return this.#loops.workbook(
			path,
			() => new Workbook(readSheetNote(entry.text).spreadsheet, this.resolver(path), { volatileAt: (place) => this.service.volatileAt(path, `sheet ${place}`) }),
			(workbook) => (entry.workbook = workbook)
		)
	}

	/** `{{Budget:A1:C4}}`: cells of a spreadsheet note, or null when the note isn't one (it reads a property then). */
	readCells(file: TFile, cells: SheetRangeReference): Result | null {
		if (!this.enabled() || !this.isSheet(file)) return null
		const entry = this.#entry(file)
		if (!entry) return { error: 'Loading the spreadsheet…' }
		const workbook = this.#workbook(file.path, entry)
		if (!workbook) return { error: 'These notes read each other’s cells in a circle' }
		const sheetId = cells.sheet === undefined ? entry.first : entry.sheets.get(cells.sheet.toLowerCase())
		if (!sheetId) return { error: `No sheet “${cells.sheet}” in ${file.basename}` }
		const { range } = cells
		if (range.start.row === range.end.row && range.start.col === range.end.col) return toResult(workbook.value(sheetId, range.start.row, range.start.col), file.path)
		// Error cells stay error values (with their reason): calculations over the range give the error, a
		// chart leaves a gap, and a note's table shows the code with the reason on hover. A cell still being
		// worked out makes the whole range pending (`toResult`).
		return toResult(workbook.range(sheetId, range), file.path)
	}

	/** A spreadsheet note's named cells as its variables (`total` → its value); empty for other notes. */
	namedCells(file: TFile, text: string): Map<string, Result> {
		const out = new Map<string, Result>()
		if (!this.enabled() || !hasSheetFlag(this.#app.metadataCache.getFileCache(file)?.frontmatter)) return out
		let entry = this.#entries.get(file.path)
		if (!entry || entry.text !== text) {
			this.#store(file, text)
			entry = this.#entries.get(file.path)!
		}
		const workbook = this.#workbook(file.path, entry)
		if (!workbook) return out
		for (const named of workbook.namedCells()) out.set(named.name, toResult(named.value, file.path))
		return out
	}

	/**
	 * The named cells of one `oxidian-sheet` block inside a note, for `VariablesService.sheetBlockReader`:
	 * the note's evaluation asks at the block's place, with a resolver that sees what's assigned above it,
	 * and the cells then count as assignments from the block's end (text below sees them, as do other
	 * notes through the saved `variables`). A spreadsheet note's own sheet gives none here: its named cells
	 * are `namedCells`, saved through `addValueProvider`.
	 *
	 * → NOTE: the note is evaluated on every keystroke, so a block's workbook is kept while its text stays
	 *   the same; each evaluation only recalculates the formulas reading the note or the clock
	 *   (`refreshExternal`), with this evaluation's `resolver`. A block naming no cells isn't calculated.
	 */
	blockCells(file: TFile, source: string, resolver: Resolver): { name: string; result: Result }[] {
		if (!this.enabled() || hasSheetFlag(this.#app.metadataCache.getFileCache(file)?.frontmatter)) return []
		const key = `${file.path}\n${source}`
		let memo = this.#blocks.get(key)
		if (memo) {
			// Asked for last, so kept longest.
			this.#blocks.delete(key)
			memo.resolver = resolver
			memo.workbook?.refreshExternal()
		} else {
			memo = this.#blockMemo(file.path, source, resolver)
			while (this.#blocks.size >= blockMemoLimit) this.#blocks.delete(this.#blocks.keys().next().value!)
		}
		this.#blocks.set(key, memo)
		if (!memo.workbook) return []
		return memo.workbook.namedCells().map((named) => ({ name: named.name, result: toResult(named.value, file.path) }))
	}

	/** A block's workbook, reading through whichever resolver the memo holds at the time (see `blockCells`). */
	#blockMemo(path: string, source: string, resolver: Resolver): BlockMemo {
		const memo: BlockMemo = { workbook: null, resolver }
		const spreadsheet = parseSheet(source)
		const blockSeed = seedOf(source)
		if (!namesCells(spreadsheet)) return memo
		memo.workbook = new Workbook(
			spreadsheet,
			{
				variable: (name) => variableValue(memo.resolver.variable(name)),
				// Nothing assigns it above the block: an unknown to a symbolic function (an assigned error stays that error).
				isUnknown: (name) => memo.resolver.isAssigned?.(name) === false,
				reference: (raw) => {
					const target = parseReference(raw)
					if (!target) return { error: '#REF!', message: `{{${raw}}} isn’t a reference.` }
					return referenceValue(memo.resolver.reference(target))
				}
			},
			// RAND and NOW from the note's source, each cell its own (see the header): the same until the note's are
			// drawn afresh. (The block's text tells two blocks of one note apart.)
			{ volatileAt: (place) => this.service.volatileAt(path, `block ${blockSeed} ${place}`) }
		)
		return memo
	}

	/**
	 * Where a spreadsheet note's formulas read `$names` and `{{…}}` it doesn't define: Variables, as from
	 * that note's text. Its own `$names` are only its named cells (the workbook looks those up before asking
	 * here), so a name it doesn't define is unknown. Its own saved `variables` are off limits, as in any note
	 * (`evaluateNote`): they are only what saving writes for other notes, and may have been edited by hand.
	 */
	resolver(path: string): ExternalResolver {
		return {
			variable: () => undefined,
			reference: (raw) => {
				const target = parseReference(raw)
				if (!target) return { error: '#REF!', message: `{{${raw}}} isn’t a reference.` }
				const context = this.service.contextFor(path)
				const own = !target.note || context.isThisNote(target.note)
				if (own && target.kind === 'variable') return { error: '#REF!', message: `This spreadsheet’s own variables are its named cells: write $${target.name}.` }
				if (own && target.kind === 'property' && isSavedVariablesProperty(target.name)) {
					return { error: '#REF!', message: 'This note’s saved variables can only be read from other notes.' }
				}
				return referenceValue(context.external(target))
			}
		}
	}

	/**
	 * Where the formulas of an `oxidian-sheet` block inside a note read `$names` and `{{…}}`: as seen at the
	 * block's place in the note (values assigned above it), as a calculation there would see them.
	 * @param noteText - the note's text now (its open editor's, which may not be saved)
	 * @param position - where the block starts in that text
	 */
	resolverAt(path: string, noteText: string, position: number): ExternalResolver {
		// (Scanned on first use: most blocks read nothing from the note.) The evaluation is asked for on every
		// read, never kept: the service keeps it while it is current, and a block recalculating as answers
		// arrive must read the note's evaluation from after they did, not the one it first read.
		let noteScan: Scan | null = null
		const seen = () => this.service.evaluate((noteScan ??= this.service.scan(noteText, path)), path)
		return {
			variable: (name) => variableValue(seen().valueAt(name, position)),
			isUnknown: (name) => seen().resolverAt(position).isAssigned?.(name) === false,
			reference: (raw) => {
				const target = parseReference(raw)
				if (!target) return { error: '#REF!', message: `{{${raw}}} isn’t a reference.` }
				return referenceValue(seen().resolve(target, position))
			},
			// What a `{{$x}}` in the block reads: the variables assigned above it.
			visibleVariables: () => variablesBefore(seen(), position)
		}
	}

	/** Forgets every workbook (formulas may read values that changed); each is built again when next asked for. */
	invalidateWorkbooks() {
		for (const entry of this.#entries.values()) entry.workbook = null
	}
}
