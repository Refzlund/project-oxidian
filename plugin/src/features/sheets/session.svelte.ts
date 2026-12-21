/*
	──────────────────────────────
	       A spreadsheet session
	──────────────────────────────
	The state shared by the host (the sheet view) and the grid's components: the spreadsheet, its
	calculated values (the engine's `Workbook`), the tab shown, the selection, the cell being typed in,
	and undo and redo. The components draw it; every change goes through `apply`, so undo, saving and
	recalculation can't be skipped.

	→ KEY: undo keeps whole snapshots (spreadsheets are immutable values, so a snapshot is one
	  reference), with the tab and selection of the moment, as drawings' History does.
	→ KEY: a change from another device keeps the history when it only changed cells: each step taken back
	  gets those cells as they are now (`arrived-cells.ts`), so undo never writes over someone else's work. One
	  that moved rows or columns keeps it too, but a step from before it isn't made, told (`undo-past-moves.ts`).
	→ KEY: the workbook follows the spreadsheet by the cells that changed (`setInput`), and is loaded
	  afresh only when sheets or named ranges change, so typing in a big sheet stays quick.
	→ GOTCHA: `version` goes up after every recalculation; anything showing values must read it, or
	  it shows values from before.
*/

import type { LiveLink } from '../../shared/live-view'
import type { App, PaneType, Scope } from 'obsidian'
import { formatCell, formatRange, inRange, parseCell, rangeOf, type CellPosition, type CellRange } from './address'
import type { NoticeOptions } from './sheet-notice'
import { cellMap, clipToUsed, linesExtent, mergesOf, setInput, updateCells } from './edit'
import { editQuote, isQuoteCell, storeQuote } from './quote-words'
import { editCaret, keepingEmphasis } from './emphasis'
import { isUnknownTo, Workbook, type ExternalResolver } from './engine/workbook'
import { History } from '../drawings/edit'
import { gridExtent } from './layout'
import { emptySpreadsheet, isSheetPlot, type CellData, type CellValue, type SheetData, type Spreadsheet } from './model'
import { editText } from './number-format'
import { advance, currentRange, extendTo, keepSelection, move, selectCell, type CommitKey, type Direction, type GridInfo, type Selection } from './selection'
import { apartThrough, arrivedCells, arrivedThrough, cellKey, cellsSinceStep, changedCells, changedParts, changesNotMade, changesNotMadeNotice, commentedAwayNotice, commentedAwayThrough, commentedCells, leftAsItIsNotice, leftAsTheyAre, readsApartNotice, stepInputsBack, takenAwayNotice, takenAwayThrough, threadsChanged, typedCells, withArrivedCells } from './arrived-cells'
import { beyondCellsNotice, beyondCellsRefusedNotice, besidesCells, carriedThrough, cellsBesides, changedBeyondCells, changedSettings, filledBeside, filledBesideNotice, judgeArrival, movedPast, movedPastNotice, onlyItsCells, reachOf, tabOfKey, type JudgedMove, type LineFrame, type MoveElsewhere, type StepReach } from './undo-past-moves'
import { inverseOp } from './line-transform'
import { lineOpBetween, madeBy, type LineOp } from './sheet-ops'
import { movedAddress, opShift, replayOp } from './op-replay'
import { cellsMoveBetween, inverseMove, type CellsMove } from './move'
import { canPoint, finishFormula, insertReference, referenceText } from './formula-editing'
import type { SyncNotice } from '../../shared/sync-notice'
import type { ColorHost } from '../../shared/color-tabs'
import { effectiveFormat, shownText, shownValue } from './display'
import { seededSource, seedOf, type VolatileSource } from '../variables/volatile'
import { selectionStats, statusText } from './stats'
import { savedRanges, type SavedSheetView } from './view-store'
import { sortedSheets } from './tabs'
import type { CopiedCells } from './copy'
import type { CellCommenting } from './comment-host'
import type { FormulaBarChoice } from './formula-bar.svelte'
import { cellThreadsMoved, withoutThread } from './comment-cells'
import { MarkdownCells } from './markdown-cells.svelte'
import { defaultSheetOptions, type SheetOptions } from './sheet-options'
import type { SortChoice } from './sort-modal'
import type { SeriesSettings } from './fill'
import type { LinkTarget } from './link-suggest'
import type { BraceSource } from '../variables/brace-suggest'
import { filterHiddenRows } from './filter'
import { isNewerFormat } from './format'
import { cellShift, followedSelection, type SheetShift } from './line-shift'
import { enteredInput, typedText, typeIntoList, typeIntoSelection } from './typed-entry'

/** A rendered cell text, kept for as long as it is cached. */
export interface RenderedMarkdown {
	/** The rendered Markdown, detached; the grid shows copies of it. */
	el: HTMLElement
	/** Settles once rendering (which may be asynchronous) is done. */
	done: Promise<void>
	dispose(): void
}

/** What the grid asks of the place it's shown in (the sheet view). */
export interface SheetHost {
	/** Renders a cell's text as Markdown (links, tags, bold, `{{…}}`); missing, text shows as it is. */
	renderMarkdown?(text: string): RenderedMarkdown
	/** Opens a link from a cell (`[[Note]]` or a web address). */
	openLink(href: string, newTab: PaneType | boolean): void
	/** Shows Obsidian's page preview for an internal link being hovered. */
	hoverLink?(event: MouseEvent, target: HTMLElement, linktext: string): void
	/** Opens Obsidian's properties panel for the note. */
	openProperties?(): void
	/** Draws the note's properties, editable, into `el`; returns a cleanup. */
	renderProperties?(el: HTMLElement): () => void
	openAsMarkdown?(): void
	/** This device's last view of the note (`view-store.ts`). */
	loadView?(): SavedSheetView | null
	saveView?(view: SavedSheetView): void
	/**
	 * The selection's sum, average and count show at the right end of the tabs, as in Sheets: the view's
	 * own sheet only (an embed edited in place has no room for it).
	 */
	showsSum?: boolean
	/** A link that embeds a range or sheet of this note in another (`![[Budget#A1:C4]]`). */
	embedLink?(target: string): string
	/** The vault's files, as `[[` suggestions while typing in a cell (`link-suggest.ts`); none without it. */
	linkTargets?(): LinkTarget[]
	/** The note's own properties with their values, as `{{` suggestions while typing in a cell (`variables/brace-suggest.ts`); none without it. */
	properties?(): BraceSource[]
	/** A sheet was renamed: links and references to it in other notes follow. */
	sheetRenamed?(from: string, to: string): void
	/**
	 * "Sort range…": asks for the columns to sort a range by and whether it has a header row (null when
	 * cancelled); absent, the menu offers only the quick sorts.
	 * @param names - a column's header text, for the choices
	 */
	askSort?(range: CellRange, header: boolean, names: (col: number) => string): Promise<SortChoice | null>
	/**
	 * "Fill series…": asks for a series' step, stop value and type for `range` (`series-modal.ts`); null when
	 * cancelled. Absent, the menus don't offer it.
	 * @param dated - whether the range starts with a date
	 */
	askSeries?(range: CellRange, dated: boolean): Promise<SeriesSettings | null>
	/**
	 * "Custom…" in the number format picker: asks for an Excel format code (`format-code-modal.ts`),
	 * starting from `code` and previewing `value`; null when cancelled. Absent, the picker has no "Custom…".
	 */
	askFormatCode?(code: string, value: CellValue): Promise<string | null>
	/** Editing in place (an embed or a block in a note): goes back to showing the table, saving. */
	done?(): void
	/** A block in a note: moves the spreadsheet into a note of its own, leaving an embed in its place. */
	moveToNote?(): void
	/** Where formulas read `$variables` and `{{…}}` the spreadsheet doesn't define. */
	external?: ExternalResolver
	/**
	 * A short message for the person (Obsidian's Notice: `sheetNotice`). `options.copy`: text they typed and lost,
	 * carried apart from the sentence so the notice can offer it whole to copy; a host may leave it unused.
	 */
	notify(message: string, options?: NoticeOptions): void
	/** Obsidian, for the dialogs the cleanup commands open (`cleanup-commands.ts`); absent, they are not offered. */
	app?: App
	/** Comments on cells (`comment-host.ts`); absent where none are shown, and then copies carry none. */
	comments?: CellCommenting
	/**
	 * The colour pickers' tabs (`shared/color-tabs.ts`): the tab last shown and the person's own palette.
	 * Absent, the pickers offer the theme's colours only.
	 */
	colors?: ColorHost
	/** This device's choice to show the formula bar (`formula-bar.svelte.ts`); absent, it always shows and can't be hidden. */
	formulaBar?: FormulaBarChoice
}

/** What the command palette asks of the grid shown (its charts and filter panel live there). */
export interface GridActions {
	/** "Insert chart" from the selection. */
	insertChart(): void
	/** "Insert plot" (on a formula cell, "Plot this formula"). */
	insertPlot(): void
	/** The filter panel of the active cell's column. */
	openFilter(): void
}

/** What is known of a change from elsewhere besides the spreadsheet it made (`SheetSession.load`). */
export interface Arrival {
	/**
	 * Other devices' changes of rows and columns that came with it, oldest first: known only live. None at rest, nor for a
	 * change no device named (an older version's, or a sort of very many rows): then only what the lines hold says so.
	 */
	ops?: readonly LineOp[]
	/**
	 * It isn't from elsewhere but this device's own write, read back: its cells are noted as any arrival's, but moved
	 * nothing, whatever they look like.
	 */
	own?: boolean
}

/** A cell another device changed, noted for undo and redo (`SheetSession.#arrived`). */
interface ArrivedCell {
	/** The cell as it is now; null when it says nothing. */
	cell: CellData | null
	/** The count (`SheetSession.#arrivals`) when it last arrived changed in anything: its input, style, format or comments. */
	at: number
	/**
	 * The count when its input last arrived changed (`typedCells`); 0 when only its style, format or comments ever did.
	 * Decides whether its formula went through a command (`Snapshot.opArrivals`).
	 * → GOTCHA: not `at`. A formula there before a sort, only made bold since, went through the sort as copied: taken
	 *   for one typed since, its references followed the cells they read through the undo instead, and a running total
	 *   skipped the duplicate row the undo restored (`arrived-formula-refs.test.ts`).
	 */
	typedAt: number
	/**
	 * The count when a comment last arrived on it (`commentedCells`: a thread anchored there that wasn't before); 0 when
	 * none ever did. An undo or redo of a cut that would paste over a cell commented since its step isn't made, said
	 * (`commentedAwayThrough`).
	 */
	commentedAt: number
	/**
	 * The count each part of it (`cellParts`: its input, each style or number-format key, any other field) last arrived
	 * changed at. An undo or redo of a step that isn't a structural change or a cut puts in the parts changed since the
	 * step as they are now, and the step's own for the rest (`cellSinceStep`).
	 * → GOTCHA: not `at`. Taken whole, a cell only commented, restyled or given a format elsewhere kept this person's own
	 *   value through the undo of their typing, unsaid, the step used up (O-arrived-undo-noop, 0.6.1).
	 */
	partsAt: ReadonlyMap<string, number>
}

/** A comment thread another device's change moved (`threadsChanged`), as `SheetSession.#threads` notes it. */
interface ThreadMoved {
	/** The count (`SheetSession.#arrivals`) when it last moved. */
	at: number
	/** Whether it was on a cell after: false when it was taken off every cell. */
	on: boolean
}

/** One undo step: the spreadsheet with the tab and selection of that moment. */
interface Snapshot {
	spreadsheet: Spreadsheet
	sheetId: string
	selection: Selection
	/** How many changes from other devices had arrived (`SheetSession.#arrivals`): later ones are put into it when it is gone back to. */
	arrivals: number
	/**
	 * The structural change between this step and the next one (`lineOpBetween`), when that was one: made from this
	 * one (a step to undo), or leading to it (a step to redo). Undo and redo do it, or its inverse, as a structural
	 * change of their own (`#travel`).
	 */
	op?: LineOp
	/**
	 * The cut and paste between this step and the next one (`cellsMoveBetween`), when that was one, as `op` says a
	 * structural change: an undo or redo of it takes the cells changed elsewhere since through it (`#travel`), or its
	 * inverse (`inverseMove`). The step itself carries no op: a cut goes to the others as cells, unasked (`gate`).
	 * → GOTCHA: before 0.6.1 nothing said so, and those cells were put in where they had arrived, as typed: Basia's
	 *   `=F2*10`, reading a's qty where Arthur's cut had put it, read an empty cell once he undid the cut, on every
	 *   device and unsaid (`arrived-cut-refs.test.ts`).
	 */
	move?: CellsMove
	/**
	 * How many changes from other devices had arrived (`arrivals`) when the structural change between this step and the
	 * next one (`op`), or the cut (`move`), was first made, as a command; absent on the step a command records, whose own count it is. Kept
	 * on every step an undo or redo of it records afresh at its own count (`#travel`): a cell whose input arrived after
	 * the command (`ArrivedCell.typedAt`) never went through it, and its references follow the cells they read through
	 * every undo and redo of it (`arrivedThrough`); one from before has them rewritten as the command did, made bold or
	 * given a format or a comment since or not.
	 * → GOTCHA: not the step's own count. A cell typed elsewhere between the command and its undo is older than the
	 *   redo's step, and read so, the redo shifted its formula, which the undo had followed, as copied: a later step
	 *   redone then put it in reading another row (`arrived-formula-refs.test.ts`).
	 */
	opArrivals?: number
	/**
	 * The cells that arrived from elsewhere (`SheetSession.#arrived`), all of them, as they were when the structural
	 * change or the cut from this step was made (or redone), by `cellKey` as this step has them: when this step is gone back to,
	 * those that arrived before it are noted from here, not taken through the change's inverse, so a step further back
	 * puts them in as they were. The inverse can't give back a cell the change took out with the lines it deleted, nor a
	 * reference into such a line, which the change rewrote to `#REF!` (0.6.0 hotfix review, 🟡1). Only on a step to
	 * undo, and only when something had arrived.
	 * → NOTE: whole, not only what the change took out or rewrote. An undo then takes every cell that arrived before the
	 *   step from here and only those that arrived since through the inverse, the two apart by their count (`at`): later
	 *   take-ins note cells at a greater count, and later steps, undone before this one, only moved these. A cell
	 *   changed again since meets its kept self on the same key: those since are spread last, so the newer wins; don't
	 *   reorder. It costs one map of the cells that arrived per structural step; each step already keeps the
	 *   spreadsheet's cells.
	 */
	arrivedOut?: ReadonlyMap<string, ArrivedCell>
	/**
	 * The cells the change between this step and the next one changed, by `cellKey`, each as that change left it (null:
	 * emptied; `changedCells`), when it was neither a structural change nor a cut: those its undo or redo would change.
	 * Only they can be left as they are by it, said (`leftAsTheyAre`); and an input whose emphasis alone changed elsewhere
	 * since is merged mark by mark against the cell as that change left it (`cellSinceStep`).
	 * → GOTCHA: not every cell the step differs from now in. One typed elsewhere since, which this change never touched, is
	 *   in the step as it was and now as it is: told as left by an undo of an older step, the person read that the undo
	 *   meant to change a cell it never did (O-arrived-undo-noop, Call 2).
	 * → GOTCHA: the change as last made, never the step's first. An undo or redo records afresh the cells it changed
	 *   itself, so one it left as they are isn't touched by the step it records. Carried over from the step it went to,
	 *   a cell the redo had left as hers was named again by the next undo, after she changed it again, though that undo
	 *   would only have put back her own earlier value (the checked fuzz's premise, 55 notices at 47089487; coordinator:
	 *   class A, the step as last done).
	 */
	touched?: ReadonlyMap<string, CellData | null>
	/**
	 * On a step to undo a structural change or a cut: the spreadsheet the command made when it was made or last redone.
	 * Its undo names a cell it couldn't give back, changed elsewhere since, only where the command changed that cell's
	 * input then (`changesNotMade`). Set by the command and afresh by every redo of it, as `undoneTo` is by every undo.
	 * → GOTCHA: not what `movedCell` re-derives. A redo follows the cells a formula typed after the command reads (a sort
	 *   or Remove duplicates would shift it as copied: `followedCell`); judged as copied, her formula the redo had only
	 *   moved, retyped since, was named by the undo as not given back (the checked fuzz, fr seeds 174 and 183 at
	 *   47089487; coordinator: defect B, 🔴1's mirror).
	 */
	madeTo?: Spreadsheet
	/**
	 * On a step to redo a structural change or a cut: the spreadsheet its undo gave, the cells the command is made from
	 * again. Its redo names a cell it couldn't make the command's change to, changed elsewhere since (`changesNotMade`).
	 * Set afresh by every undo of the command; a step made here meanwhile clears what was left to redo, so it never
	 * outlives the redo it is for.
	 */
	undoneTo?: Spreadsheet
	/** Where the lines stood (`SheetSession.#frame`): this step's own, before the structural change from it. */
	frame: LineFrame
	/** What the change between this step and the next one changed besides cells (`changedSettings`); absent: nothing. */
	settings?: ReadonlySet<string>
}

/** A press on the page, in the window's coordinates, as a mouse or touch event gives them (`clientX`, `clientY`). */
export interface PressPoint {
	x: number
	y: number
}

/** The cell being typed in. */
export interface EditState {
	/** The sheet, row and column of the cell (the tab shown may change while a formula picks cells elsewhere). */
	sheetId: string
	row: number
	col: number
	text: string
	/**
	 * The cell's text the editor opened on (its input, or a spilled value as text), left unchanged nothing is
	 * written; null when typing replaced the cell, which writes whatever was typed unless the input already is that.
	 */
	original: string | null
	/**
	 * `enter`: typing replaced the cell, so arrows finish and move (or pick cells into a formula);
	 * `edit`: F2 or a double-click, so arrows move the caret. F2 switches between them.
	 */
	mode: 'enter' | 'edit'
	/** Which editor has the focus: the one over the cell or the formula bar. */
	place: 'cell' | 'bar'
	caret: number
	caretEnd: number
	/** The reference picked last by a click or an arrow (its span), which the next pick replaces. */
	picked: { start: number; end: number } | null
	/** The cell or range being pointed at by arrows, while picking. */
	point: { sheetId: string; anchor: CellPosition; focus: CellPosition } | null
	/** The AutoComplete shown (`editor-assist.svelte.ts`): the text with it, and the column entry's input as stored, saved instead while the text is unchanged. */
	completion?: { text: string; entry: string } | null
	/**
	 * A maths field in the editor has the focus (`cell-text-editor.ts`): the caret is in the formula, not in the
	 * text, so no cell is picked into the text (`isPointing`) and no look is put round the input
	 * (`heldInMathsField`).
	 */
	inField?: boolean
	/**
	 * Where a press opened the edit (a double-click on the cell), in the window's coordinates (`clientX`,
	 * `clientY`). A cell holding one formula opens with the caret in its field, there (`FormulaInput.svelte`), once
	 * (`takePress`); the text has no use for it, since the grid draws Markdown where the editor shows its source.
	 */
	press?: PressPoint
	/**
	 * The `source` of the quote cell the edit opened on (its words, not typed over): decided as it opened, so the
	 * text, which is the PDF's words (`editQuote`), is stored as a quote's (`storeQuote`) and keeps this source,
	 * though a sync or a merge takes the cell's own source while the editor is open.
	 */
	quote?: string
}

/** What was copied, kept beside the clipboard so pasting it again keeps formulas and styles. */
export interface Copied {
	cells: CopiedCells
	/** The text put on the clipboard, to recognise the same copy when pasted. */
	text: string
	/** Cut, not copied: pasting moves the cells (once). */
	cut: boolean
}

/** Shown at the top while the note may only be read (`SheetSession.notice`). */
const readOnlyNotice: SyncNotice = { icon: 'lucide-eye', label: 'Read only', detail: 'Read only: you can look and copy, but not change this spreadsheet' }
/** Shown at the top while the note is in a format newer than this version knows (`SheetSession.newerFormat`). */
const newerFormatNotice: SyncNotice = { icon: 'lucide-eye', label: 'Read only', detail: 'Read only: a newer version of Oxidian saved this spreadsheet. Update Oxidian to change it.' }

/** No rows. */
const noRows: ReadonlySet<number> = new Set()

/** A fresh selection at A1. */
const selectionAtA1 = (): Selection => ({ ranges: [{ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }], active: { row: 0, col: 0 }, focus: { row: 0, col: 0 } })

/** Past this many changed cells, the workbook is loaded afresh rather than told cell by cell. */
const reloadAfter = 2000

/** State shared by the host and the grid; the host updates it, the grid follows. */
export class SheetSession {
	/** The saved spreadsheet. */
	spreadsheet: Spreadsheet = $state.raw(emptySpreadsheet())
	/** The note shown; when it changes, the history starts afresh. */
	file: string | null = $state(null)
	/** The note's path now (follows renames, which keep the history). */
	path: string | null = $state(null)
	/** The id of the tab shown. */
	sheetId: string = $state('s1')
	selection: Selection = $state.raw(selectionAtA1())
	editing: EditState | null = $state.raw(null)
	/** Goes up whenever values were recalculated. */
	version = $state(0)
	/** Goes up whenever undo or redo may have become possible or impossible. */
	historyVersion = $state(0)
	/** Sync needs attention, or runs a big download: shown at the top. */
	syncNotice: SyncNotice | null = $state.raw(null)
	#live: LiveLink | null = $state.raw(null)
	/** The note's live link while sync has it bound (other people's places, and this one's), or null. Reactive. */
	get live(): LiveLink | null {
		return this.#live
	}
	/**
	 * @description Binds the note's live link (`SheetView.liveAttach`; a new one when this person's level came or changed).
	 * One that makes this person a reader only, while they type, ends the edit at once, told with what was typed: it
	 * could never be written now.
	 * → GOTCHA: left open, the edit's editors turned read only, Enter cleared it, `apply` refused, and the text was gone;
	 *   only the "Read only" label at the top said anything.
	 * @sideeffect may end the edit and tell the person
	 */
	set live(link: LiveLink | null) {
		this.#live = link
		// (An edit open under a reader's link was begun before it came: none starts while read only, `startEdit`.)
		if (link?.readOnly) this.#endEdit('This spreadsheet became read only for you while you were typing')
	}
	/**
	 * This person may only read the note (its live link says so, or it is in a newer format: `newerFormat`): every
	 * change is refused where they all pass (`apply`, undo and redo), and no cell editor opens (`startEdit`), so
	 * nothing typed vanishes unsaved.
	 * Selecting, scrolling, copying and their place for others go on. Reactive.
	 */
	get readOnly(): boolean {
		return !!this.live?.readOnly || this.newerFormat
	}
	/**
	 * The spreadsheet shown was saved in a format newer than this version knows (`isNewerFormat`, read on every
	 * `load`): it may only be read here, as `readOnly` says, and the person is told once it is. Reactive.
	 */
	newerFormat = $state(false)
	/** What shows at the top middle: sync's notice while it needs attention, else "Read only" while the note is. */
	get notice(): SyncNotice | null {
		return this.syncNotice ?? (this.newerFormat ? newerFormatNotice : this.readOnly ? readOnlyNotice : null)
	}
	/** The copied (or cut) cells, shown with a dashed outline until something else happens. */
	copied: Copied | null = $state.raw(null)
	/** A scroll position to go to once the grid is there (from this device's saved view). */
	pendingScroll: { top: number; left: number } | null = $state.raw(null)
	/** The settings the sheet follows (`sheet-options.ts`): the style bar's, and the fill handle's and Flash Fill's. */
	options: SheetOptions = $state(defaultSheetOptions())
	#commentArmed = $state(false)
	/**
	 * The Comment tool is armed: the next click on a cell places a comment there (Escape disarms it). Never while
	 * comments are off (`commenting`): the tool would stay picked with its button hidden, and clicks do nothing.
	 */
	get commentTool(): boolean {
		return this.#commentArmed && !!this.commenting
	}
	set commentTool(armed: boolean) {
		this.#commentArmed = armed
	}
	/** Rows in one screen, set by the grid (Page Up and Page Down). */
	pageRows = 20
	/** Set by the grid: whether the keyboard focus is in it (its cells or its editors). */
	hasFocus: () => boolean = () => false
	/** F2 on a focused sheet tab: starts renaming it; false when no tab has the focus (set by the component). */
	renameFocusedTab: () => boolean = () => false
	/** What runs first whenever an edit is committed or dropped (`beforeEditEnds`). */
	#beforeEditEnds = new Set<() => void>()

	readonly workbook: Workbook
	readonly history = new History<Snapshot>()
	/** Changes from other devices taken in while there was history to keep, counted (`Snapshot.arrivals`). */
	#arrivals = 0
	/**
	 * The cells those changes touched, by `cellKey` in the spreadsheet shown now, each as it is now, with the count when it
	 * last changed and the count when its input last did (`ArrivedCell`).
	 * → GOTCHA: by address, so every change made here that moves lines takes them through its op: a command (`apply`),
	 *   an undo or a redo (`#travel`). Left where they arrived as a command moved lines, the command's own undo read them
	 *   one command out of date: one standing where a column went in read as in the column its undo takes away, and was
	 *   dropped from what had arrived, then lost by an undo of an older step, on every device; one beyond it was taken
	 *   through that deletion from the column before its own, its formula's references rewritten for it
	 *   (`arrived-follows-commands.test.ts`).
	 */
	#arrived = new Map<string, ArrivedCell>()
	/**
	 * Per comment thread those changes moved (put on a cell, taken off, moved), the count of the last that did, and
	 * whether it was on a cell after (`ThreadMoved`). One taken off since stays off in every step gone back to, as a cell
	 * cleared elsewhere stays cleared; one moved since is where it is now in a cell put in part by part (`#travel`).
	 * → GOTCHA: by thread, never by cell. A cut puts a comment on a cell it pastes over onto the cell landing there
	 *   (`moveCells`), so the step before it has the thread on another cell than the one it was taken off: by cell, a
	 *   cut's undo or redo brought back a comment taken off since, on every device, unsaid (review 1, 🟡D1).
	 */
	#threads = new Map<string, ThreadMoved>()
	/** Those changes that moved rows or columns, or may have, oldest first: they decide whether a step can be gone to (`movedPast`). */
	#moves: MoveElsewhere[] = []
	/** The count when anything besides cells last arrived changed (`changedSettings`), but by a change of lines named. */
	#settingsAt = 0
	/** Where the lines stand, for reading `#moves`: another once this device changes them itself, and back once that is undone. */
	#frame: LineFrame = {}

	/**
	 * The comments host while comments are on (the setting, `options.comments`), else undefined: the toolbar's
	 * comment buttons, the menu's comment items and Shift+F2 are offered only then. Reactive.
	 */
	get commenting(): CellCommenting | undefined {
		return this.options.comments ? this.host.comments : undefined
	}
	/**
	 * The formula bar is drawn: as this device chose (`SheetHost.formulaBar`), and always while the typing is in it.
	 * → GOTCHA: a formula picking cells on another tab moves the typing into the bar (`editIn('bar')`: the cell's own
	 *   editor stays with its tab). Hidden then, the formula would have nowhere to be typed.
	 */
	get formulaBarShown(): boolean {
		return (this.host.formulaBar?.shown ?? true) || this.editing?.place === 'bar'
	}
	/** Rows each sheet's filter hides, worked out once per spreadsheet, recalculation and sheet. */
	#filtered: { spreadsheet: Spreadsheet; version: number; rows: Map<string, ReadonlySet<number>> } | null = null
	/** Cell texts rendered as Markdown, kept between scroll frames. */
	readonly markdown: MarkdownCells
	#indexed: { spreadsheet: Spreadsheet; sheets: Map<string, Map<string, CellData>> } | null = null

	constructor(
		public host: SheetHost,
		/** Called with each change made here, for the host to save. */
		public onChange: (spreadsheet: Spreadsheet) => void = () => {}
	) {
		this.markdown = new MarkdownCells(host.renderMarkdown ? (text) => host.renderMarkdown!(text) : undefined)
		this.workbook = new Workbook(this.spreadsheet, this.#external())
	}

	/** Where this spreadsheet's formulas read `$names` and `{{…}}` it doesn't define: the host's outside values. */
	#external(): ExternalResolver {
		const host = this.host
		return {
			variable: (name) => host.external?.variable(name),
			isUnknown: (name) => isUnknownTo(host.external, name),
			reference: (raw) => host.external?.reference(raw) ?? { error: '#REF!', message: `{{${raw}}} can't be read here.` }
		}
	}

	/**
	 * @description What RAND and NOW read in this spreadsheet's plots at `place` (`sheet-plots.ts`): the same
	 * until the spreadsheet changes, as a note's are until it does.
	 */
	volatileAt(place: string): VolatileSource {
		return seededSource(seedOf(this.#volatile.seed, place), this.#volatile.now)
	}

	/** Drawn afresh with every change to the spreadsheet (`#setSpreadsheet`). */
	#volatile = { seed: Math.floor(Math.random() * 2 ** 32), now: new Date() }

	/**
	 * A separate workbook, reading the same outside values: one a function plot can put values into
	 * (`$x in A2`, `sheet-plots.ts`) without changing this one or the cells.
	 * @param spreadsheet - what it holds: this spreadsheet as it is now, or the part of it a plot reads
	 */
	copyWorkbook(spreadsheet: Spreadsheet = this.spreadsheet): Workbook {
		// RAND and NOW from this spreadsheet's source, a new run of it for each copy: a plot's copy is made again
		// whenever the spreadsheet's values change (each arriving answer), and samples in the same order, so it
		// reads the same numbers and asks for the same jobs. (A run, not one per cell: a cell standing in each
		// sample's value draws anew for each, as a recalculation would.)
		const source = this.volatileAt('copy')
		return new Workbook(spreadsheet, this.#external(), { random: () => source.random(), now: () => source.now() })
	}

	/*
		──────────────────────────────
		      Loading and changing
		──────────────────────────────
	*/

	/**
	 * Shows a spreadsheet read from the note. `fresh` (another note, or the first read): the history
	 * starts afresh and this device's last view is restored. Otherwise (a change from elsewhere) the
	 * view is kept: the tab; the selection (with no draft open, following its cells best effort where rows or
	 * columns were inserted, deleted or moved; with one open, judged on the edit's own tab whichever tab is shown,
	 * a multi-cell selection kept only when all of it stayed, else collapsed: `followedSelection`), kept inside
	 * the grid and round whole merges; and the cell
	 * being typed in with what was typed, written when the edit is committed only if it is certainly still its
	 * own cell (see `#editFollowing`). The history is kept
	 * past a change it can still be gone past (see `#keepHistory`), else ended, and the person told: undo must never write
	 * an older sheet over work that arrived from another device.
	 * @param arrival - what is known of a change from elsewhere besides the spreadsheet it made
	 */
	load(spreadsheet: Spreadsheet, fresh: boolean, arrival: Arrival = {}) {
		const newer = isNewerFormat(spreadsheet)
		// (Another note in this pane: what was being typed was the closed one's. Its pane commits an edit as it lets the
		// note go, `SheetView.onUnloadFile`, but one begun after that, while the note was being saved, is told.)
		if (fresh) this.#endEdit('The spreadsheet you were typing in was closed')
		if (newer && !this.newerFormat) this.#tellNewerFormat()
		this.newerFormat = newer
		if (fresh) {
			// (The note this pane let go is gone: this one takes input as usual, `noteClosing`.)
			this.#closing = false
			this.#clearHistory()
			this.copied = null
			this.#setSpreadsheet(spreadsheet, true)
			this.#restoreView()
			return
		}
		if (spreadsheet === this.spreadsheet) return
		const before = this.spreadsheet
		this.#keepHistory(before, spreadsheet, arrival)
		this.#setSpreadsheet(spreadsheet, false)
		this.#followInto(before, spreadsheet)
	}

	/** Set by `noteClosing` until the next note loads: no more input is taken in. */
	#closing = false

	/**
	 * @description The pane has taken the note's text for its last save, as it lets the note go (`SheetView` saving
	 * with `clear`): from now until another note loads here (`load`, fresh), no edit starts, no change is made by this
	 * person (`apply` asked here, undo and redo pressed), so nothing can be taken in that would never be saved.
	 * Changes made later for the others' agreement (`apply` not asked here, an undo or redo held back) still go: they
	 * finish what was agreed.
	 * → GOTCHA: before, what was typed or changed after that text was taken reached the spreadsheet shown and was then
	 *   thrown away by the next note's load, unsaid.
	 * @sideeffect stops taking input until the next fresh `load`
	 */
	noteClosing() {
		this.#closing = true
	}

	/**
	 * @description The note's last save failed: input is taken in again, as before `noteClosing`. Switching to another
	 * spreadsheet, Obsidian cancels the switch and the pane keeps the note; closing, or opening another kind of note
	 * there, the view is gone anyway (`SheetView.#tellNotSaved`).
	 * @sideeffect takes input again
	 */
	noteResumed() {
		this.#closing = false
	}

	/**
	 * @description The spreadsheet just read is in a format newer than this version knows, so it is read only from now
	 * on: told once. Typing, the edit can never be written now, so it ends at once, the notice quoting what was typed
	 * in place of the plain one.
	 * → GOTCHA: left open, the edit took Enter and wrote nothing (`apply` refuses while read only), and the plain notice
	 *   never said the text was lost.
	 * @sideeffect may end the edit; tells the person
	 */
	#tellNewerFormat() {
		const told = this.#endEdit('A newer version of Oxidian saved this spreadsheet while you were typing, so it opens read only here', " and your text wasn't saved")
		if (!told) this.host.notify('a newer version of Oxidian saved this spreadsheet, so it opens read only here. Update Oxidian to change it.')
	}

	/**
	 * @description The tab, the selection and the cell being typed in, followed from `before` into `spreadsheet` (just
	 * shown), as a change from elsewhere moves them (see `load`); also for a change of this person's own made later,
	 * once the others agreed it (`gate`), when they may have selected or begun typing meanwhile.
	 * @param own - that own change's rows or columns (`lineOpBetween`), when it is one: the edit goes through it exactly
	 * (`#editThroughOwn`), not by reading where its cell's content went
	 * @sideeffect may end the edit, telling the person what was typed and not saved
	 */
	#followInto(before: Spreadsheet, spreadsheet: Spreadsheet, own?: LineOp) {
		// Where cells went (`line-shift.ts`), worked out once per sheet: the edit's is usually the tab shown.
		const editing = this.editing
		const shown = this.sheetId
		const filling = this.#fillingSelection()
		const shifts = new Map<string, SheetShift>()
		// (This device's own change is known exactly: the selection goes through it as the edit does, `#editThroughOwn`,
		// so the two can never part ways beside a twin row.)
		const shiftOn = (sheetId: string) => {
			let shift = shifts.get(sheetId)
			if (!shift) shifts.set(sheetId, (shift = own ? opShift(before, own, sheetId) : cellShift(before, spreadsheet, sheetId)))
			return shift
		}
		// The tab shown was deleted elsewhere: the first one, from A1 (its selection was the deleted tab's). Typing, the
		// selection goes back to the cell typed in, once the edit has followed the change (below).
		const shownGone = !spreadsheet.sheets.some((s) => s.sheet === shown)
		if (shownGone) {
			this.sheetId = sortedSheets(spreadsheet)[0].sheet
			this.selection = selectionAtA1()
			if (editing) this.#selectionElsewhere = this.sheetId !== editing.sheetId
		} else {
			// (Typing, the selection Ctrl+Enter fills is on the edit's tab, whichever tab picking shows: judged there,
			// strictly. Otherwise, on the tab shown, best effort.)
			const strict = !!editing && !this.#selectionElsewhere && spreadsheet.sheets.some((s) => s.sheet === editing.sheetId)
			const on = strict ? editing.sheetId : shown
			const followed = followedSelection(this.selection, shiftOn(on), strict)
			// (A selection that had to collapse can't take Ctrl+Enter: `commitToSelection`.)
			if (strict && followed.collapsed) this.#selectionLost = true
			this.selection = keepSelection(followed.selection, this.gridInfo(on))
		}
		if (!editing) return
		this.#endEditOnTabGone(spreadsheet)
		if (!this.editing) return
		if (own) this.#editThroughOwn(own, before)
		else this.#editFollowing(shiftOn(this.editing.sheetId))
		if (!shownGone || !this.editing) return
		// (The selection Ctrl+Enter was to fill follows the change on the edit's tab strictly, as the else branch's does.)
		let followedFilling: Selection | null = null
		if (filling) {
			const followed = followedSelection(filling, shiftOn(this.editing.sheetId), true)
			if (followed.collapsed) this.#selectionLost = true
			followedFilling = keepSelection(followed.selection, this.gridInfo(this.editing.sheetId))
		}
		this.#selectionBackToEdit(followedFilling)
	}

	/**
	 * @description Typing, the selection Ctrl+Enter would fill: the selection, unless it is said to be on another tab
	 * than the edit's (`#selectionElsewhere`: a tab shown without picking). Null when not typing.
	 */
	#fillingSelection(): Selection | null {
		return this.editing && !this.#selectionElsewhere ? this.selection : null
	}

	/**
	 * @description Typing, the selection put back on what the edit was filling, after a change of tabs forced it away:
	 * the tab shown deleted (here or elsewhere), or a tab this pane made shown (New sheet, Duplicate). The selection
	 * Ctrl+Enter would have filled comes back when it holds the cell being typed in; otherwise the cell alone. Ctrl+Enter
	 * then fills that, and Enter moves on from the cell.
	 * → GOTCHA: left from the forced tab's A1, Ctrl+Enter filled the edit's tab at A1, over what was there, unsaid; and
	 *   Enter wrote the right cell but moved to A2. Put back as the cell alone, it filled one cell of C5:C8, unsaid.
	 * @param filling - the selection Ctrl+Enter would have filled before (`#fillingSelection`, followed through any
	 * change), or null when there was none on the edit's tab
	 * @sideeffect sets the selection, and takes back a selection said to be on another tab (`#selectionElsewhere`)
	 */
	#selectionBackToEdit(filling: Selection | null) {
		const editing = this.editing
		if (!editing) return
		const cell = { row: editing.row, col: editing.col }
		const holdsCell = !!filling && filling.ranges.some((range) => inRange(range, cell))
		this.selection = filling && holdsCell ? filling : selectCell(cell, this.gridInfo(editing.sheetId))
		this.#selectionElsewhere = false
	}

	/**
	 * @description The edit through a change of rows or columns this pane made itself (`op`). The change is known
	 * exactly, unlike one arriving (`#editFollowing`), so the edit moves with its cell, or ends, told, when `op`
	 * deleted its row or column: "The row you were typing in was deleted" (or column).
	 * → GOTCHA: the cell's own menu keeps the edit open (a right-press on its row's header moves the focus to the grid,
	 *   which commits nothing), and the edit used to stay where it was: Delete row wrote the draft over the next
	 *   record's cell, and Insert row above into the new empty row, both without a word.
	 * @param op - the change, as `lineOpBetween` read it
	 * @param sheets - the spreadsheet `op` was done on (only its tabs are read)
	 * @sideeffect may move the edit, or end it and tell the person
	 */
	#editThroughOwn(op: LineOp, sheets: Spreadsheet) {
		const editing = this.editing
		if (!editing || op.sheet !== editing.sheetId) return
		const moved = movedAddress(sheets, op.sheet, formatCell(editing), op)
		const at = moved === null ? null : parseCell(moved)
		if (!at) {
			const axis = op.kind === 'rows' ? 'row' : op.axis
			return this.#endEdit(`The ${axis === 'row' ? 'row' : 'column'} you were typing in was deleted`)
		}
		if (at.row === editing.row && at.col === editing.col) return
		// (Moved: picking cells for a formula starts again from there, as after a change arriving.)
		this.editing = { ...editing, row: at.row, col: at.col, point: null }
	}

	/**
	 * @description Ends the edit without writing it: what `beforeEditEnds` asked runs first (a maths field with the
	 * focus writes its text into the edit), then what was typed, if anything, is told.
	 * @param what - why it ended, the notice's start
	 * @param tail - what joins it to the text quoted (`#notSaved`)
	 * @returns whether the person was told (not when nothing was open, or nothing typed)
	 * @sideeffect ends the edit; may tell the person
	 */
	#endEdit(what: string, tail?: string): boolean {
		this.#editEnding()
		const ended = this.editing
		if (!ended) return false
		this.editing = null
		return this.#notSaved(ended, what, tail)
	}

	/**
	 * @description Ends the edit when `spreadsheet` no longer has the tab it is on, telling what was typed and not saved:
	 * "The sheet you were typing in was deleted", never where. A change arriving can take that tab away, and so can
	 * this pane's own Delete in the tab's menu: the menu keeps the edit open (`Tabs.svelte` keeps the focus in the
	 * editor, and Obsidian's menu takes none).
	 * → GOTCHA: left open there, the edit stayed on a tab gone: Enter threw (`setInput: no sheet`) and wrote nothing, the
	 *   typed text lost with no notice; unchanged, it showed the tab gone. Ended only as a change arrived, it was told
	 *   "deleted elsewhere" to the person who had deleted it.
	 * @param spreadsheet - the spreadsheet just shown
	 * @sideeffect may end the edit, and tell the person; runs what `beforeEditEnds` asked first, as every end does
	 */
	#endEditOnTabGone(spreadsheet: Spreadsheet) {
		const editing = this.editing
		if (!editing || spreadsheet.sheets.some((s) => s.sheet === editing.sheetId)) return
		this.#endEdit('The sheet you were typing in was deleted')
	}

	/**
	 * @description The cell being typed in, once another device's change has come in: on its own cell for
	 * certain (`line-shift.ts`, rule v5: it stays, or follows a line found once before and once after), or the
	 * edit ends, as every edit ends unsaved (`#endEdit`: what `beforeEditEnds` asked runs first). Never written onto a
	 * cell that may be another record's.
	 * @param shift - what the arrival did to the cells of the edit's sheet (`cellShift`)
	 * @sideeffect may move the edit, or end it and tell the person what was typed and not saved
	 */
	#editFollowing(shift: SheetShift) {
		const editing = this.editing
		if (!editing) return
		const followed = shift.cell({ row: editing.row, col: editing.col })
		if (!('at' in followed)) return this.#endEdit(`The sheet changed around the cell you were typing in (${formatCell(editing)})`)
		const { at } = followed
		if (at.row === editing.row && at.col === editing.col) return
		// (Moved: picking cells for a formula starts again from there.)
		this.editing = { ...editing, ...at, point: null }
	}

	/**
	 * Typing, a change arrived that the multi-cell selection couldn't STAY through (`followedSelection`), so
	 * Ctrl+Enter refuses rather than fill cells of other records. Reset by `startEdit`.
	 */
	#selectionLost = false

	/**
	 * Typing, another tab was shown without picking a cell, so the selection is that tab's (from its A1), not the
	 * edit's: Ctrl+Enter refuses rather than fill the edit's tab at those places. Reset by `startEdit`.
	 */
	#selectionElsewhere = false

	/**
	 * @description An edit ended without being written: what was typed (if anything), told in full, so it can be typed
	 * again: "<what><tail>: <text>".
	 * @param what - why it ended
	 * @param tail - what joins `what` to the text: ", so your text wasn't saved" unless the sentence needs another
	 * @returns whether the person was told: not when nothing was typed
	 */
	#notSaved(editing: EditState, what: string, tail = ", so your text wasn't saved"): boolean {
		const typed = editing.original === null ? editing.text !== '' : editing.text !== editing.original
		// (The text also apart, so the notice can offer it to copy, whole: `NoticeOptions.copy`. A cell emptied has nothing
		// to copy: its notice is an ordinary one, not one kept with an empty Copy.)
		if (typed) this.host.notify(`${what}${tail}: ${editing.text}`, editing.text ? { copy: editing.text } : undefined)
		return typed
	}

	/**
	 * Another device's change, from `before` to `after`, is being taken in. The cells it changed are noted, to be put
	 * into any step gone back to (`#travel`), and the rows and columns it moved, or may have, to hold back a step from
	 * before them (`undo-past-moves.ts`). The history ends, told, only for a change besides cells that no step can be
	 * gone past (`BeyondCells`).
	 */
	#keepHistory(before: Spreadsheet, after: Spreadsheet, { ops = [], own = false }: Arrival) {
		// (Nothing to undo: nothing to note, and nothing to compare.)
		if (!this.history.canUndo && !this.history.canRedo) return this.#forgetArrived()
		// (What was named is done first: what is left is what else changed.)
		const named = this.#noteNamed(before, ops)
		const settings = changedSettings(named, after)
		const changed = arrivedCells({ ...after, cells: named.cells }, after) ?? new Map<string, CellData | null>()
		const judged = own ? new Map<string, JudgedMove>() : judgeArrival(named, after, changed)
		const beyond = changedBeyondCells(settings, judged)
		if (beyond && beyond !== 'settings') return this.#endHistory(beyondCellsNotice(beyond))
		if (!changed.size && !settings.size) return
		this.#arrivals++
		if (settings.size) this.#settingsAt = this.#arrivals
		for (const [sheet, by] of judged) this.#moves.push({ at: this.#arrivals, sheet, by })
		before = named
		// (A style, format or comment alone keeps the count its input arrived at: `ArrivedCell.typedAt`. A comment's own:
		// `ArrivedCell.commentedAt`. Each part its own: `ArrivedCell.partsAt`.)
		const typed = typedCells(before, changed)
		const commented = commentedCells(before, changed)
		const parts = changedParts(before, changed)
		for (const [key, cell] of changed) {
			const was = this.#arrived.get(key)
			const typedAt = typed.has(key) ? this.#arrivals : (was?.typedAt ?? 0)
			const commentedAt = commented.has(key) ? this.#arrivals : (was?.commentedAt ?? 0)
			const partsAt = new Map(was?.partsAt)
			for (const part of parts.get(key) ?? []) partsAt.set(part, this.#arrivals)
			this.#arrived.set(key, { cell, at: this.#arrivals, typedAt, commentedAt, partsAt })
		}
		for (const [thread, on] of threadsChanged(before, after)) this.#threads.set(thread, { at: this.#arrivals, on })
	}

	/**
	 * @description Notes changes of rows and columns another device named (`#moves`), and takes the cells that had arrived
	 * through them. A formula on another tab reading the lines is rewritten by one: noted as a cell changed elsewhere, its
	 * input not typed there anew (`ArrivedCell.typedAt`).
	 * @returns the spreadsheet with them done; one on a tab it hasn't got does nothing
	 */
	#noteNamed(before: Spreadsheet, ops: readonly LineOp[]): Spreadsheet {
		return ops.reduce((spreadsheet, op) => {
			if (!spreadsheet.sheets.some(({ sheet }) => sheet === op.sheet)) return spreadsheet
			const at = ++this.#arrivals
			this.#moves.push({ at, sheet: op.sheet, by: new Map([[this.#frame, op]]) })
			const next = replayOp(spreadsheet, op)
			this.#arrived = arrivedThrough(this.#arrived, spreadsheet, op)
			for (const [key, cell] of changedCells(spreadsheet, next)) {
				if (tabOfKey(key) === op.sheet) continue
				const was = this.#arrived.get(key)
				this.#arrived.set(key, { cell, at, typedAt: was?.typedAt ?? 0, commentedAt: was?.commentedAt ?? 0, partsAt: new Map(was?.partsAt).set('input', at) })
			}
			return next
		}, before)
	}

	/** Ends the history, the person told why: called only with something to undo or redo. */
	#endHistory(notice: string) {
		this.#clearHistory()
		this.host.notify(notice)
	}

	#clearHistory() {
		this.history.clear()
		this.historyVersion++
		this.#forgetArrived()
	}

	/** Forgets what arrived from other devices: with no step to undo or redo, nothing asks. */
	#forgetArrived() {
		this.#arrived.clear()
		this.#threads.clear()
		this.#moves = []
	}

	/**
	 * Makes a change: `change` gets the spreadsheet and returns the next one. Records an undo step,
	 * recalculates, and tells the host. Optionally moves to a tab or selection afterwards (kept with the
	 * undo step, so undo goes back to where the change was made). The copied range is forgotten unless
	 * `keepCopied` (a paste of it). While the note is read only (`readOnly`), nothing happens at all.
	 *
	 * @returns Whether anything changed.
	 */
	apply(change: (spreadsheet: Spreadsheet) => Spreadsheet, after: { sheetId?: string; selection?: Selection; keepCopied?: boolean } = {}, gated = true): boolean {
		// (Every command's change passes here: refusing it here refuses them all, menus and keys alike.)
		if (this.readOnly) return false
		// (The note is being let go: nothing asked here now could be saved, `noteClosing`.)
		if (gated && this.#closing) return false
		const before = this.spreadsheet
		const next = change(before)
		if (next === before) {
			if (after.sheetId) this.sheetId = after.sheetId
			if (after.selection) this.selection = after.selection
			return false
		}
		// Held back (a structural change agreed with the others first): made later, from what is there then.
		if (gated && this.gate && !this.gate(before, next, () => this.apply(change, after, false))) return false
		// (Made later, the place it left the person at is gone by: what they selected or began typing meanwhile follows.)
		const later = !gated
		// As in Sheets, the copied range's outline goes with any change but pasting it again.
		if (!after.keepCopied) this.copied = null
		// Anchors this edit takes away: their threads no longer follow them through undo (`comment-host.ts`).
		const comments = this.host.comments
		if (comments?.following) {
			const { gone } = cellThreadsMoved(before, next)
			if (gone.length) comments.anchorsTaken(gone)
		}
		const op = lineOpBetween(before, next) ?? undefined
		const move = op ? undefined : (cellsMoveBetween(before, next) ?? undefined)
		const relocating = op ?? move
		// (What had arrived, whole, as it was before the op or the cut: `Snapshot.arrivedOut`.)
		const arrivedOut = relocating && this.#arrived.size ? new Map(this.#arrived) : undefined
		// (The cells any other change touched: `Snapshot.touched`.)
		const touched = relocating ? undefined : changedCells(before, next)
		const settings = changedSettings(before, next)
		this.history.push({ ...this.#snapshot(), op, ...(move && { move }), ...(arrivedOut && { arrivedOut }), ...(touched && { touched }), ...(relocating && { madeTo: next }), ...(settings.size && { settings }) })
		if (op) this.#frame = {}
		if (relocating) this.#arrived = arrivedThrough(this.#arrived, before, relocating)
		this.historyVersion++
		this.#setSpreadsheet(next, false)
		if (later) this.#followInto(before, next, op)
		else {
			// (This command took away the tab being typed in, its menu keeping the edit open: the edit ends as it does.)
			this.#endEditOnTabGone(next)
			// (Or its rows or columns, from the cell's menu: the edit goes with its cell, or ends where it was deleted.)
			if (op) this.#editThroughOwn(op, before)
			if (after.sheetId) this.sheetId = after.sheetId
			if (after.selection) this.selection = after.selection
		}
		if (!next.sheets.some((s) => s.sheet === this.sheetId)) {
			this.sheetId = sortedSheets(next)[0].sheet
			this.#selectionBackToEdit(this.#fillingSelection())
		}
		this.onChange(next)
		return true
	}

	/**
	 * Asked before a change is made (`apply`, and undo or redo over a structural change: `#travel`): false holds it
	 * back, and `retry` makes it later, unasked, from the spreadsheet as it is then (the view agrees structural
	 * changes with the others first: `barrier.ts`). `travel`: an undo or redo, which can only be gone as it was.
	 */
	gate: ((before: Spreadsheet, next: Spreadsheet, retry: () => boolean, travel?: boolean) => boolean) | null = null

	/**
	 * @description Undo, pressed (the toolbar's button; the keys while typing are the cell editor's own). While typing it
	 * drops only the typing, as Escape does, and makes no step: the next press undoes. Nothing is told: the person asked
	 * to undo, and the typing is the smallest thing to undo.
	 * → GOTCHA: it used to end the edit and make the step at once, so a step that took the edit's tab or row away (a
	 *   redo of Delete) went with what was typed, unsaid.
	 */
	undo() {
		if (this.editing) return this.cancelEdit()
		if (this.#closing) return
		this.#travel(true)
	}

	/** @description Redo, pressed: while typing it drops only the typing, as `undo` does, and makes no step. */
	redo() {
		if (this.editing) return this.cancelEdit()
		if (this.#closing) return
		this.#travel(false)
	}

	/** Outside values changed (other notes, variables, the clock): formulas reading them are calculated again. */
	refreshExternal() {
		const changed = this.workbook.refreshExternal()
		if (changed.size) this.version++
	}

	/**
	 * Maths answers arrived: the cells waiting for them are calculated again, RAND and NOW kept
	 * (`Workbook.refreshPending`). A sheet with plots is drawn again regardless: a plot's own samples may be
	 * what was waiting.
	 */
	refreshPending() {
		const changed = this.workbook.refreshPending()
		if (changed.size || this.spreadsheet.charts.some(isSheetPlot)) this.version++
	}

	/**
	 * Goes one step back (undo) or on (redo). A step over a structural change is that change's inverse (or the change
	 * again), made as one: told to the view as such (`madeBy`), agreed with the others first like any (`gate`), and
	 * cells changed elsewhere since follow their records through it.
	 * @param held - the step asked for, when gone later, once agreed (the gate's `retry`): it goes only if it is still
	 *   the next one, else nothing does, said (an edit made meanwhile is the next one to undo, and leaves nothing to redo)
	 * @returns whether it went
	 */
	#travel(back: boolean, held?: Snapshot): boolean {
		// (Undo writes the note as any change does.)
		if (this.readOnly) return false
		const current = this.#snapshot()
		const stepped = back ? this.history.undo(current) : this.history.redo(current)
		if (held && stepped !== held) {
			if (stepped) this.#putBack(back, stepped)
			// (The history ended while the others were answering, told then: there is nothing to try again.)
			else if (!this.history.canUndo && !this.history.canRedo) return false
			this.host.notify(`your ${back ? 'undo' : 'redo'} wasn't made: the spreadsheet changed here while the others with it open were answering. Try again.`)
			return false
		}
		if (!stepped) return false
		// (Pushed onto the other stack: the change between the two, whichever way it is gone.)
		const opArrivals = stepped.opArrivals ?? stepped.arrivals
		current.op = stepped.op
		current.move = stepped.move
		current.opArrivals = opArrivals
		current.settings = stepped.settings
		const op = stepped.op && (back ? inverseOp(stepped.op) : stepped.op)
		// (The step's cut and paste, or its undo: what arrived since goes through it as through `op`, but it is asked of
		// nobody and goes to the others as cells, so it is never `op`.)
		const relocating = op ?? (stepped.move && (back ? inverseMove(stepped.move) : stepped.move))
		// (Rows or columns moved elsewhere since, or something besides cells changed: gone to only where it takes nothing of
		// that back and puts nothing beside another record, else said, and it stays for later: `undo-past-moves.ts`.)
		const moves = this.#moves.filter(({ at }) => at > stepped.arrivals)
		const settingsSince = this.#settingsAt > stepped.arrivals
		const reach = moves.length || settingsSince ? this.#reachOf(stepped, back, op) : null
		const past = reach && movedPast(reach, moves, this.#frame)
		if (past || (settingsSince && reach?.settings.size)) {
			this.#putBack(back, stepped)
			this.host.notify(past ? movedPastNotice(back, past) : beyondCellsRefusedNotice(back), { refreshed: true })
			return false
		}
		// (A sort or Remove duplicates, and a column filled in elsewhere beside its rows since: undone or done again, it would
		// leave that column's values beside other records.)
		const left = back ? stepped.madeTo : stepped.undoneTo
		const beside = op && left ? filledBeside(this.spreadsheet, left, op) : []
		if (stepped.op && beside.length) {
			this.#putBack(back, stepped)
			this.host.notify(filledBesideNotice(back, beside, this.spreadsheet.sheets.find(({ sheet }) => sheet === op!.sheet)!.name, stepped.op), { refreshed: true })
			return false
		}
		const besides = reach && besidesCells(this.spreadsheet, stepped.spreadsheet, op, reach.settings, moves, this.#frame)
		// (A cell whose input arrived after the step's command was first made never went through it: its references follow
		// the cells they read, never shifted as the command shifted those it moved. `Snapshot.opArrivals`.)
		const follows = ({ typedAt }: ArrivedCell) => typedAt > opArrivals
		// (Of what arrived since the step, which the step takes through its op: one whose formula it would leave nowhere to
		// read the same cells (a range over rows it scatters, a cell it takes away, a name over rows it moves, a range over
		// some of the cells a cut moves or any its paste lands on), and a value typed after its command that it would take
		// away. Format v1 holds nothing aside, so the step isn't made, said, the formulas' reason first; nothing changes.)
		const newer = relocating ? new Map([...this.#arrived].filter(([, { at }]) => at > stepped.arrivals)) : new Map<string, ArrivedCell>()
		const apart = relocating ? [...apartThrough(newer, this.spreadsheet, relocating, follows)] : []
		const taken = relocating ? [...takenAwayThrough(newer, this.spreadsheet, relocating, follows)] : []
		// (And a cut's undo or redo that would paste over a cell commented since its step: the comment would be left on no
		// cell, where the cut itself moves a comment onto the cell it pastes there. Not made, said; carrying it as the cut
		// does is open item O-cut-comment-carry.)
		const commentedSince = ({ commentedAt }: ArrivedCell) => commentedAt > stepped.arrivals
		const pastedOver = relocating && !op ? [...commentedAwayThrough(newer, this.spreadsheet, relocating, commentedSince)] : []
		if (apart.length || taken.length || pastedOver.length) {
			this.#putBack(back, stepped)
			const sheetName = (id: string) => this.spreadsheet.sheets.find((sheet) => sheet.sheet === id)?.name ?? id
			const named = (cells: readonly [string, ArrivedCell][]) => cells.map(([, { cell }]) => ({ value: cell!.input ?? '', at: `${sheetName(cell!.sheet)}!${cell!.cell}` }))
			if (apart.length) this.host.notify(readsApartNotice(back, named(apart)))
			if (taken.length) this.host.notify(takenAwayNotice(back, named(taken)))
			if (pastedOver.length) this.host.notify(commentedAwayNotice(back, named(pastedOver).map(({ at }) => at)))
			return false
		}
		// (Pressed, there is no edit: `undo` and `redo` drop the typing instead of going. Gone later, what was typed
		// meanwhile follows: `#followInto`.)
		// (A redo keeps on the step it leaves what had arrived, whole, as it was before its op, for that step's undo, as a
		// command does: `apply`, `Snapshot.arrivedOut`.)
		// → GOTCHA: whole, those that arrived since the undo it redoes included. Left out, one typed elsewhere between that
		//   undo and this redo was no longer among what had arrived once the redo was undone, and an undo of an older step
		//   wrote over it, on every device (0.6.0 hotfix review, 🔴1, a value in the column the redo deleted: that redo is now
		//   refused, and the cases kept are a value beside it and one anywhere a cut's redo leaves alone,
		//   `arrived-follows-commands.test.ts`, `arrived-cut-refs.test.ts`). Kept on `current`, whose count is this one's, it
		//   is never among what its own undo puts in, only what older steps do.
		if (!back && relocating && this.#arrived.size) current.arrivedOut = new Map(this.#arrived)
		// Cells changed elsewhere since this step was recorded, as they are now (`arrived-cells.ts`): through a
		// structural step or a cut, where their records or cells go. An undo of one takes those that arrived before the step
		// as the step kept them, not through its inverse: one taken out by the lines it deleted is noted again, and a
		// reference it rewrote to #REF! reads its line again, for the steps further back.
		const through = relocating ? arrivedThrough(this.#arrived, this.spreadsheet, relocating, follows) : this.#arrived
		const arrived = back && relocating ? new Map([...(stepped.arrivedOut ?? []), ...[...through].filter(([, { at }]) => at > stepped.arrivals)]) : through
		// (An undo: a cell that arrived since only restyled or commented, its input still the one the command made of the
		// step's own, gets the step's back where the inverse can't give it, a reference the command made #REF!: `stepInputsBack`.)
		const command = stepped.op ?? stepped.move
		const inputsBack = back && relocating && command ? stepInputsBack(this.#arrived, this.spreadsheet, relocating, stepped.spreadsheet, command, stepped.arrivals) : new Map<string, string>()
		for (const [key, input] of inputsBack) {
			const entry = arrived.get(key)
			if (entry?.cell) arrived.set(key, { ...entry, cell: { ...entry.cell, input } })
		}
		// (Any other step's: part by part, those changed since as they are now and the rest the step's, so this person's own
		// change goes back where another device only commented, restyled or formatted the cell: `cellSinceStep`.)
		const threadsAt = new Map([...this.#threads].map(([thread, { at }]) => [thread, at]))
		const since = relocating ? new Map<string, CellData | null>() : cellsSinceStep(arrived, stepped.spreadsheet, threadsAt, stepped.arrivals, stepped.touched)
		if (relocating) for (const [key, { cell, at }] of arrived) if (at > stepped.arrivals) since.set(key, cell)
		// (Past lines moved, or settings changed, elsewhere: a step of cells puts back its own cells alone, and any other
		// leaves the tabs it doesn't write on as they are now.)
		if (relocating && reach) for (const [key, cell] of cellsBesides(this.spreadsheet, stepped.spreadsheet, reach.tabs)) since.set(key, cell)
		let spreadsheet =
			besides && !relocating
				? onlyItsCells(this.spreadsheet, stepped.spreadsheet, stepped.touched?.keys() ?? [], since, besides)
				: withArrivedCells(besides ? { ...besides, cells: stepped.spreadsheet.cells } : stepped.spreadsheet, since, this.spreadsheet)
		// (And a comment taken off since stays off: `#threads`.)
		for (const [thread, { at, on }] of this.#threads) if (!on && at > stepped.arrivals) spreadsheet = withoutThread(spreadsheet, thread)
		const target = { ...stepped, spreadsheet: op ? madeBy(spreadsheet, this.spreadsheet, op) : spreadsheet }
		// (The cells it can't change as it would, changed elsewhere since: told, the rest made. One list for the step, so one
		// notice: a cell step's, left wholly as they are (`leftAsTheyAre`); a structural change's or a cut's, not changed as
		// the command would (`changesNotMade`), its redo reading what its undo gave, `Snapshot.undoneTo`, and its undo what
		// its last doing made, `Snapshot.madeTo`.)
		const from = back ? stepped.spreadsheet : stepped.undoneTo
		const made = back ? stepped.madeTo : stepped.spreadsheet
		const told = !relocating
			? leftAsTheyAre(since, stepped.touched ?? new Set(), stepped.spreadsheet, this.spreadsheet)
			: from && made
				? changesNotMade(this.#arrived, this.spreadsheet, relocating, from, back, target.spreadsheet, stepped.arrivals, made)
				: []
		if (back && relocating) current.undoneTo = target.spreadsheet
		if (!back && relocating) current.madeTo = target.spreadsheet
		// (The cells this undo or redo changes itself, as `apply` notes a change's, never those of the step it went to:
		// `Snapshot.touched`.)
		if (!relocating) current.touched = changedCells(this.spreadsheet, target.spreadsheet)
		// Held back (agreed with the others first): the step stays where it was, and is gone later if still next.
		if (op && !held && this.gate && !this.gate(this.spreadsheet, target.spreadsheet, () => this.#travel(back, stepped), true)) {
			this.#putBack(back, stepped)
			return false
		}
		// (What moved elsewhere since, as it reads once this is gone: for the steps behind it.)
		if (op) for (const { by } of moves) {
			const theirs = by instanceof Map && by.get(this.#frame)
			const there = theirs && carriedThrough(theirs, op)
			if (there) by.set(stepped.frame, there)
		}
		this.#frame = stepped.frame
		if (relocating) this.#arrived = arrived
		// (Put in part by part, every cell noted is noted as the step now shows it, its counts kept: `cellSinceStep` reads only
		// the parts changed since from it, and a structural change's or a cut's undo or redo takes it whole.)
		// → GOTCHA: every one, not only those put in. Noting only those, his typing redone (a cell not in the redo's `since`)
		//   kept the record of its undo, `**old**`; a cut he undid before her bold, redone, wrote it back over his redone
		//   `**mine**`, on every device, unsaid (review 1-noop, 🔴1).
		else {
			const shown = new Map<string, CellData>()
			for (const cell of target.spreadsheet.cells) if (!shown.has(cellKey(cell))) shown.set(cellKey(cell), cell)
			for (const [key, entry] of this.#arrived) this.#arrived.set(key, { ...entry, cell: shown.get(key) ?? null })
		}
		// The threads whose anchors this takes away or brings back: their lines follow (`comment-host.ts`).
		const moved = this.host.comments?.following ? cellThreadsMoved(this.spreadsheet, target.spreadsheet) : null
		const before = this.spreadsheet
		this.historyVersion++
		this.#setSpreadsheet(target.spreadsheet, false)
		// (Held and made later: its lines are known exactly, `op`, so the edit and the selection go through them, as for a
		// held command, `apply`; read by content, beside a twin row the edit ended for nothing.)
		if (held) this.#followInto(before, target.spreadsheet, op)
		else {
			this.sheetId = target.spreadsheet.sheets.some((s) => s.sheet === target.sheetId) ? target.sheetId : sortedSheets(target.spreadsheet)[0].sheet
			this.selection = target.selection
		}
		this.onChange(target.spreadsheet)
		if (moved && (moved.gone.length || moved.back.length)) this.host.comments?.travelled(moved.gone, moved.back)
		// (Each cell named with its tab, as the refusals name theirs: `Sheet 1!B2`.)
		const shownAt = (key: string) => {
			const sheet = key.slice(0, key.lastIndexOf('!'))
			const name = target.spreadsheet.sheets.find((s) => s.sheet === sheet)?.name ?? sheet
			return `${name}!${key.slice(key.lastIndexOf('!') + 1)}`
		}
		if (told.length) this.host.notify((relocating ? changesNotMadeNotice : leftAsItIsNotice)(back, told.map(shownAt)))
		return true
	}

	/**
	 * @description What going to `stepped` changes (`reachOf`), read from the other side of the change between it and what
	 * is shown: as a command left it, or its undo (`Snapshot.madeTo`, `Snapshot.undoneTo`), else with the cells it touched.
	 * @param op - the change of lines going to it makes, if it is one
	 */
	#reachOf(stepped: Snapshot, back: boolean, op: LineOp | undefined): StepReach {
		const { spreadsheet, move, settings, touched } = stepped
		const made = back ? stepped.madeTo : stepped.undoneTo
		const other = op || move ? (made ?? this.spreadsheet) : withArrivedCells(spreadsheet, touched ?? new Map(), this.spreadsheet)
		return reachOf(spreadsheet, other, { ...(op && { own: op }), ...(move && { move }), ...(settings && { settings }) })
	}

	/** A step just taken off one stack put back as it was (`#travel`, which didn't go): the other stack's top undone. */
	#putBack(back: boolean, stepped: Snapshot) {
		if (back) this.history.redo(stepped)
		else this.history.undo(stepped)
	}

	#snapshot(): Snapshot {
		return { spreadsheet: this.spreadsheet, sheetId: this.sheetId, selection: this.selection, arrivals: this.#arrivals, frame: this.#frame }
	}

	/** Replaces the spreadsheet and brings the workbook up to date with it. */
	#setSpreadsheet(next: Spreadsheet, reload: boolean) {
		const previous = this.spreadsheet
		this.spreadsheet = next
		this.#volatile = { seed: Math.floor(Math.random() * 2 ** 32), now: new Date() }
		if (reload || !sameStructure(previous, next)) this.workbook.load(next)
		else {
			const changes = changedInputs(previous, next)
			if (changes.length > reloadAfter) this.workbook.load(next)
			else for (const { sheet, cell, input } of changes) this.workbook.setInput(sheet, cell, input)
		}
		this.version++
	}

	/*
		──────────────────────────────
		       Reading the sheet
		──────────────────────────────
	*/

	/** The tab shown. */
	get sheet(): SheetData {
		return this.spreadsheet.sheets.find((s) => s.sheet === this.sheetId) ?? sortedSheets(this.spreadsheet)[0]
	}

	/** A cell's stored line on a sheet (the tab shown by default). */
	cellAt(row: number, col: number, sheetId = this.sheetId): CellData | undefined {
		return this.#cellsOf(sheetId).get(formatCell({ row, col }))
	}

	/** One sheet's cell lines by address (built once per spreadsheet). */
	#cellsOf(sheetId: string): Map<string, CellData> {
		if (this.#indexed?.spreadsheet !== this.spreadsheet) this.#indexed = { spreadsheet: this.spreadsheet, sheets: new Map() }
		let cells = this.#indexed.sheets.get(sheetId)
		if (!cells) this.#indexed.sheets.set(sheetId, (cells = cellMap(this.spreadsheet, sheetId)))
		return cells
	}

	/** A cell's calculated value on the tab shown. */
	value(row: number, col: number, sheetId = this.sheetId): CellValue {
		return this.workbook.value(sheetId, row, col)
	}

	/** The text a cell shows on a sheet (the tab shown by default): its value in its number format, typed maths as written. */
	shown(row: number, col: number, sheetId = this.sheetId): string {
		const cell = this.cellAt(row, col, sheetId)
		return shownValue(cell?.input, this.value(row, col, sheetId), effectiveFormat(cell, (r, c) => this.cellAt(r, c, sheetId))).text
	}

	/**
	 * The text a cell draws on a sheet (the tab shown by default), for sizing rows and columns to it: as
	 * `shown`, except that a named cell draws what is written, and its answer after a closing ` =`.
	 */
	drawn(row: number, col: number, sheetId = this.sheetId): string {
		const cell = this.cellAt(row, col, sheetId)
		const shown = shownText(cell?.input, this.value(row, col, sheetId), effectiveFormat(cell, (r, c) => this.cellAt(r, c, sheetId)))
		return shown.answer === undefined ? shown.text : `${shown.text} ${shown.answer}`
	}

	/** The rows a sheet's filter hides (the tab shown by default); empty without a filter. */
	filterHidden(sheetId = this.sheetId): ReadonlySet<number> {
		const version = this.version
		const sheet = this.spreadsheet.sheets.find((s) => s.sheet === sheetId)
		if (!sheet?.filter) return noRows
		if (this.#filtered?.spreadsheet !== this.spreadsheet || this.#filtered.version !== version) this.#filtered = { spreadsheet: this.spreadsheet, version, rows: new Map() }
		let rows = this.#filtered.rows.get(sheetId)
		if (!rows) {
			rows = filterHiddenRows(sheet, { value: (r, c) => this.value(r, c, sheetId), shown: (r, c) => this.shown(r, c, sheetId) })
			this.#filtered.rows.set(sheetId, rows)
		}
		return rows
	}

	/** Whether a row is out of sight: hidden by hand or by the filter. */
	isRowHidden(row: number, sheetId = this.sheetId): boolean {
		const sheet = this.spreadsheet.sheets.find((s) => s.sheet === sheetId)
		return !!sheet?.hiddenRows?.includes(row) || this.filterHidden(sheetId).has(row)
	}

	/**
	 * What the editor shows for a cell: what was typed, or a spilled value written so it can be typed. A quote cell
	 * shows the words it shows in the grid, not their stored form (`editQuote`); `commitEdit` stores them again.
	 */
	inputText(row: number, col: number, sheetId = this.sheetId): string {
		const cell = this.cellAt(row, col, sheetId)
		if (isQuoteCell(cell) && cell?.input) return editQuote(cell.input)
		return editText(this.value(row, col, sheetId), cell?.input)
	}

	/** The used area of a sheet (the tab shown by default) as a size, styled cells included: a fill out at Z200 can be reached. */
	usedSize(sheetId = this.sheetId): { rows: number; cols: number } {
		const used = this.workbook.usedRange(sheetId)
		// (The cell lines' reach is worked out once per spreadsheet, not on each of the grid's several asks per key.)
		const lines = linesExtent(this.spreadsheet, sheetId)
		return { rows: Math.max(used ? used.end.row + 1 : 0, lines.rows), cols: Math.max(used ? used.end.col + 1 : 0, lines.cols) }
	}

	/** What navigation needs to know about a sheet (the tab shown by default). */
	gridInfo(sheetId = this.sheetId): GridInfo {
		const sheet = this.spreadsheet.sheets.find((s) => s.sheet === sheetId) ?? this.sheet
		const extent = gridExtent(this.usedSize(sheet.sheet))
		const hiddenRows = new Set([...(sheet.hiddenRows ?? []), ...this.filterHidden(sheet.sheet)])
		const hiddenCols = new Set(sheet.hiddenCols ?? [])
		const merges = mergesOf(sheet)
		return {
			rows: extent.rows,
			cols: extent.cols,
			isEmpty: (row, col) => this.value(row, col, sheet.sheet) === null,
			isRowHidden: (row) => hiddenRows.has(row),
			isColHidden: (col) => hiddenCols.has(col),
			mergeAt: (row, col) => merges.find((m) => row >= m.start.row && row <= m.end.row && col >= m.start.col && col <= m.end.col) ?? null,
			used: this.workbook.usedRange(sheet.sheet),
			pageRows: this.pageRows
		}
	}

	/** The selected ranges cut down to the cells in use (for styling whole rows or columns). */
	targetRanges(): CellRange[] {
		const used = this.workbook.usedRange(this.sheetId)
		const info = this.gridInfo()
		return clipToUsed(this.selection.ranges, used, info)
	}

	/** The text for the selection's sum, average and count (beside the tabs), or null for none. */
	selectionStatus(): string | null {
		const ranges = this.targetRanges()
		const several = ranges.length > 1 || ranges.some((r) => r.start.row !== r.end.row || r.start.col !== r.end.col)
		if (!several) return null
		const values: CellValue[] = []
		let firstNumber: CellPosition | null = null
		const seen = new Set<string>()
		const hidden = new Set([...(this.sheet.hiddenRows ?? []), ...this.filterHidden()])
		for (const range of ranges) {
			for (let row = range.start.row; row <= range.end.row; row++) {
				// Rows out of sight don't count, as in Sheets with a filter.
				if (hidden.has(row)) continue
				for (let col = range.start.col; col <= range.end.col; col++) {
					const key = `${row},${col}`
					if (seen.has(key)) continue
					seen.add(key)
					const value = this.value(row, col)
					if (typeof value === 'number' && !firstNumber) firstNumber = { row, col }
					values.push(value)
				}
			}
		}
		const format = firstNumber ? effectiveFormat(this.cellAt(firstNumber.row, firstNumber.col), (r, c) => this.cellAt(r, c)) : undefined
		return statusText(selectionStats(values), format)
	}

	/*
		──────────────────────────────
		       Moving around
		──────────────────────────────
	*/

	/**
	 * @description Shows a tab a command of this pane just made (New sheet, Duplicate), from its A1; while typing, the
	 * selection stays on the cell being typed in instead (`#selectionBackToEdit`), the new tab shown as picking shows one.
	 * @param sheetId - the tab made
	 */
	showMadeSheet(sheetId: string) {
		this.sheetId = sheetId
		if (this.editing) this.#selectionBackToEdit(this.#fillingSelection())
		else this.select({ row: 0, col: 0 })
	}

	/** Shows another tab (its selection starts at A1). */
	showSheet(sheetId: string) {
		if (sheetId === this.sheetId) return
		this.sheetId = sheetId
		if (this.editing && this.isPointing()) return
		this.selection = selectionAtA1()
		if (this.editing) this.#selectionElsewhere = sheetId !== this.editing.sheetId
	}

	/** Selects one cell. */
	select(at: CellPosition) {
		this.selection = selectCell(at, this.gridInfo())
	}

	/** This device's last view, if any: its tab, selection and scroll position. */
	#restoreView() {
		const sheets = this.spreadsheet.sheets
		const saved = this.host.loadView?.() ?? null
		const sheet = saved && sheets.some((s) => s.sheet === saved.sheet) ? saved.sheet : sortedSheets(this.spreadsheet)[0].sheet
		this.sheetId = sheet
		if (saved && sheet === saved.sheet) {
			const ranges = savedRanges(saved)
			this.selection = ranges.length ? { ranges, active: saved.active, focus: saved.active } : selectCell(saved.active, this.gridInfo())
			this.pendingScroll = { top: saved.scrollTop, left: saved.scrollLeft }
		} else {
			this.selection = selectionAtA1()
			this.pendingScroll = { top: 0, left: 0 }
		}
	}

	/*
		──────────────────────────────
		      Typing in a cell
		──────────────────────────────
	*/

	/**
	 * Starts typing in the active cell: `text` replaces what it holds (a key typed on the grid), or
	 * without it the cell's own input is edited in place (F2, a double-click, the formula bar). `press`: where a
	 * press started it (a double-click on the cell), for a maths field's caret (`EditState.press`). Refused while
	 * the note is read only: what was typed could never be saved.
	 */
	startEdit(options: { text?: string; place?: 'cell' | 'bar'; caret?: number; press?: PressPoint } = {}) {
		if (this.readOnly || this.#closing) return
		const { row, col } = this.selection.active
		// (A spilled cell shows its value: leaving it unchanged mustn't write that value into it.) Its line breaks as
		// `\n`, as the cell's editor holds them (a CSV from Windows brings `\r\n`: `cell-text-editor.ts`); the cell
		// keeps its own unless the text is changed, since `original` is read the same way.
		const shown = this.inputText(row, col).replace(/\r\n?/g, '\n')
		const text = options.text ?? shown
		const source = this.cellAt(row, col)?.source
		// Editing a cell's own input, the caret goes inside its emphasis (`**=SUM(A1:A3)|**`), where typing and picking cells extend it.
		const caret = options.caret ?? (options.text === undefined ? editCaret(text) : text.length)
		this.#selectionLost = false
		this.#selectionElsewhere = false
		this.editing = {
			sheetId: this.sheetId,
			row,
			col,
			text,
			original: options.text === undefined ? shown : null,
			mode: options.text === undefined ? 'edit' : 'enter',
			place: options.place ?? 'cell',
			caret,
			caretEnd: caret,
			picked: null,
			point: null,
			...(options.press === undefined ? {} : { press: options.press }),
			...(options.text === undefined && typeof source === 'string' ? { quote: source } : {})
		}
	}

	/** The editor's text or caret changed. Typing ends any picking (the next pick goes at the caret). */
	updateEdit(text: string, caret: number, caretEnd = caret) {
		const editing = this.editing
		if (!editing) return
		const typed = text !== editing.text
		this.editing = { ...editing, text, caret, caretEnd, picked: typed ? null : editing.picked, point: typed ? null : editing.point }
	}

	/**
	 * The press the edit opened with, once: the field of the cell's one formula, opening for it, puts its caret
	 * there (`FormulaInput.svelte`); null when no press did (a key, F2), or it was taken.
	 */
	takePress(): PressPoint | null {
		const editing = this.editing
		if (editing?.press === undefined) return null
		const { press, ...rest } = editing
		this.editing = rest
		return press
	}

	/** A maths field in the cell's editor took the focus (true), or lost it to anything that is no field (`editor-host.ts`). */
	editInField(on: boolean) {
		const editing = this.editing
		if (editing && !!editing.inField !== on) this.editing = { ...editing, inField: on }
	}

	/**
	 * The caret left a maths field in the cell's editor for the text beside it: from then on the arrows move the
	 * caret, as after F2, since they brought it out of the formula.
	 */
	leaveField() {
		if (this.editing) this.editing = { ...this.editing, mode: 'edit' }
	}

	/**
	 * Moves the focus between the cell's editor and the formula bar. A press the edit opened with and nothing has
	 * taken goes (`EditState.press`): it was the other place's.
	 */
	editIn(place: 'cell' | 'bar') {
		if (!this.editing || this.editing.place === place) return
		const { press: _before, ...editing } = this.editing
		this.editing = { ...editing, place }
	}

	/** F2 while typing: between moving the caret and picking cells with the arrows. */
	toggleEditMode() {
		if (this.editing) this.editing = { ...this.editing, mode: this.editing.mode === 'enter' ? 'edit' : 'enter', point: null }
	}

	/** Whether a click or an arrow would now pick a cell into the formula being typed. */
	isPointing(): boolean {
		const editing = this.editing
		return !!editing && !editing.inField && canPoint(editing.text, editing.caret, editing.picked)
	}

	/**
	 * Picks a cell (or a range, from `anchor` to `focus`) into the formula being typed, on the tab shown.
	 * Returns false when the formula can't take one here.
	 */
	pick(anchor: CellPosition, focus: CellPosition = anchor): boolean {
		const editing = this.editing
		if (!editing || !this.isPointing()) return false
		const range = rangeOf(anchor, focus)
		const sheetName = this.sheetId === editing.sheetId ? null : this.sheet.name
		const inserted = insertReference(editing.text, editing.caret, editing.picked, referenceText(range, sheetName))
		this.editing = { ...editing, text: inserted.text, caret: inserted.caret, caretEnd: inserted.caret, picked: inserted.picked, point: { sheetId: this.sheetId, anchor, focus } }
		return true
	}

	/** An arrow while picking: the picked cell moves (or, with Shift, the picked range grows). */
	pickStep(direction: Direction, extend: boolean): boolean {
		const editing = this.editing
		if (!editing) return false
		const info = this.gridInfo()
		const start = editing.point ?? { sheetId: this.sheetId, anchor: { row: editing.row, col: editing.col }, focus: { row: editing.row, col: editing.col } }
		const from = extend ? start.focus : start.anchor
		const moved = move(selectCell(from, info), direction, info).active
		return extend ? this.pick(start.anchor, moved) : this.pick(moved)
	}

	/**
	 * Saves what was typed (formulas tidied: `=sum(a1` → `=SUM(A1)`) and moves on: by a commit key, an
	 * arrow, or not at all. Back on the cell's own tab if picking had shown another.
	 * @param also - a further change made in the same undo step (an accepted Flash Fill preview)
	 */
	commitEdit(then: CommitKey | Direction | null = 'enter', also?: (spreadsheet: Spreadsheet) => Spreadsheet) {
		this.#editEnding()
		const editing = this.editing
		if (!editing) return
		this.editing = null
		const stored = this.cellAt(editing.row, editing.col, editing.sheetId)?.input ?? ''
		// Typed over (not opened on its input), the cell keeps its emphasis, as Sheets keeps its formatting.
		// (An AutoComplete keeps its entry's case; `today`, `10/12` and `1 1/2` typed now become what they mean: `typed-entry.ts`.)
		// (With an accepted Flash Fill preview, the example is saved as typed, as the cells it fills are.)
		const entered = also ? { text: typedText(editing), format: undefined } : enteredInput(editing, this.cellAt(editing.row, editing.col, editing.sheetId)?.format)
		const typed = finishFormula(entered.text)
		// (A quote cell's words edited in place are stored as a quote's again, and it stays a quote cell.)
		const quote = editing.quote
		const text = quote !== undefined ? storeQuote(editing.text) : editing.original === null ? keepingEmphasis(stored, typed) : typed
		const at = { row: editing.row, col: editing.col }
		const backHome = this.sheetId !== editing.sheetId
		const keep = backHome ? selectCell(at, this.gridInfo(editing.sheetId)) : this.selection
		const next = then === null ? keep : then === 'up' || then === 'down' || then === 'left' || then === 'right' ? move(keep, then, this.gridInfo(editing.sheetId)) : advance(keep, then, this.gridInfo(editing.sheetId))
		// Opened on the cell's text and left as it was: nothing to write (typed over, it's written unless it equals the input).
		if (!entered.format && (text === stored || text === editing.original)) {
			// (A further change still made is its own undo step, which puts the selection back on this cell.)
			if (also) return void this.apply(also, { sheetId: editing.sheetId, selection: next })
			this.sheetId = editing.sheetId
			this.selection = next
			return
		}
		// (Typed right under a list, the row takes the list's look and repeated formulas, in the same undo step.)
		const cols = this.gridInfo(editing.sheetId).cols
		const written = (s: Spreadsheet) => typeIntoList(s, editing.sheetId, at, text, cols, quote === undefined ? entered.format : undefined)
		const write = (s: Spreadsheet) => (quote === undefined ? written(s) : updateCells(written(s), editing.sheetId, [at], (cell) => cell && { ...cell, source: quote }))
		this.apply((s) => (also ? also(write(s)) : write(s)), { sheetId: editing.sheetId, selection: next })
	}

	/** Ctrl/Cmd+Enter while typing: what was typed goes into every selected cell, formulas shifted to each. */
	commitToSelection(fill: (spreadsheet: Spreadsheet, sheetId: string, ranges: CellRange[], input: string, origin: CellPosition, edited: boolean) => Spreadsheet) {
		this.#editEnding()
		const editing = this.editing
		if (!editing) return
		this.editing = null
		if (this.#selectionLost) return void this.#notSaved(editing, 'The sheet changed around the cells you were typing into')
		if (this.#selectionElsewhere) return void this.#notSaved(editing, 'The selected cells are on another tab than the cell you were typing in')
		const ranges = this.selection.ranges
		// (A quote cell's words edited in place go in as a quote's stored words, never as the words they show.)
		const quote = editing.quote !== undefined
		const write = (s: Spreadsheet, input: string) => fill(s, editing.sheetId, ranges, finishFormula(quote ? storeQuote(input) : input), { row: editing.row, col: editing.col }, editing.original !== null)
		// (Read once as typed, but a target formatted as text keeps what was typed: `typed-entry.ts`.)
		this.apply((s) => typeIntoSelection(s, editing.sheetId, ranges, editing, write), { sheetId: editing.sheetId })
	}

	/** Escape: drops what was typed. */
	cancelEdit() {
		this.#editEnding()
		const editing = this.editing
		if (!editing) return
		this.editing = null
		this.sheetId = editing.sheetId
	}

	/**
	 * @description Runs `listener` first whenever an edit is committed or dropped, however it ends (a key, a press on
	 * the grid, Ctrl+Enter, the phone's Done, another tab), before the edit's text is read: a cell's editor leaves a
	 * maths field with the focus for its text there (`CellTextEditor.leaveField`).
	 * @param listener - what runs; it may change the edit's text
	 * @returns what stops it
	 */
	beforeEditEnds(listener: () => void): () => void {
		this.#beforeEditEnds.add(listener)
		return () => void this.#beforeEditEnds.delete(listener)
	}

	/** An edit is about to end: what was asked to run first runs (`beforeEditEnds`). */
	#editEnding() {
		if (!this.editing) return
		for (const listener of this.#beforeEditEnds) listener()
	}

	/*
		──────────────────────────────
		          Keys
		──────────────────────────────
	*/

	/** Set by the grid: handles a shortcut Obsidian would otherwise take. True when it was handled. */
	handleShortcut: ((key: string, shift: boolean, alt: boolean) => boolean) | null = null

	/** Set by the grid while it's shown: what the command palette asks of it beyond the session. */
	gridActions: GridActions | null = null

	/** A cell to scroll into view once the grid has its size (a link to `Budget#B12` opened the note). */
	pendingReveal: CellPosition | null = $state.raw(null)
	/** A chart to pick once the grid is shown (a link to `Budget#Spending` opened the note). */
	pendingChart: string | null = $state(null)

	/** The view to remember for this device. */
	savedView(scroll: { top: number; left: number }): SavedSheetView {
		return {
			sheet: this.sheetId,
			scrollTop: Math.round(scroll.top),
			scrollLeft: Math.round(scroll.left),
			active: this.selection.active,
			ranges: this.selection.ranges.map(formatRange)
		}
	}

	/** The range copying and the context menu act on: the current one. */
	get range(): CellRange {
		return currentRange(this.selection)
	}

	/** Extends the current range to a cell (Shift+click, drags). */
	extendSelection(to: CellPosition) {
		this.selection = extendTo(this.selection, to, this.gridInfo())
	}
}

/** Whether two spreadsheets have the same sheets (ids, names, order) and named ranges: what the workbook is built around. */
function sameStructure(a: Spreadsheet, b: Spreadsheet): boolean {
	if (a.sheets.length !== b.sheets.length || a.names.length !== b.names.length) return false
	const sheetKey = (s: SheetData) => `${s.sheet}|${s.name}|${s.order}`
	const sheetsA = a.sheets.map(sheetKey).sort()
	const sheetsB = b.sheets.map(sheetKey).sort()
	if (sheetsA.some((key, i) => key !== sheetsB[i])) return false
	const namesA = a.names.map((n) => `${n.name.toLowerCase()}|${n.range}`).sort()
	const namesB = b.names.map((n) => `${n.name.toLowerCase()}|${n.range}`).sort()
	return namesA.every((key, i) => key === namesB[i])
}

/** The cells whose input differs between two spreadsheets (cell lines kept as the same objects are skipped quickly). */
function changedInputs(a: Spreadsheet, b: Spreadsheet): { sheet: string; cell: string; input: string | undefined }[] {
	const kept = new Set<CellData>(b.cells)
	const before = new Map<string, string | undefined>()
	for (const cell of a.cells) if (!kept.has(cell)) before.set(`${cell.sheet}!${cell.cell}`, cell.input)
	const changes: { sheet: string; cell: string; input: string | undefined }[] = []
	const previous = new Set<CellData>(a.cells)
	for (const cell of b.cells) {
		if (previous.has(cell)) continue
		const key = `${cell.sheet}!${cell.cell}`
		const old = before.get(key)
		before.delete(key)
		if ((old ?? '') !== (cell.input ?? '')) changes.push({ sheet: cell.sheet, cell: cell.cell, input: cell.input })
	}
	for (const [key, old] of before) {
		if (!old) continue
		const bang = key.indexOf('!')
		changes.push({ sheet: key.slice(0, bang), cell: key.slice(bang + 1), input: undefined })
	}
	return changes
}

/**
 * Gives the grid Ctrl/Cmd + Z, Y, C, X, V, A, B, I, U, D, R, H, F, \, ;, arrows, Home, End, Enter and Space (and
 * Alt+Shift+5, and F2, which is Obsidian's "Rename file", and Shift+F2) before Obsidian's own hotkeys, while it has the focus.
 *
 * → GOTCHA: in Obsidian a handler registered for a key ends the search whatever it returns, so a key the
 *   grid doesn't take (the focus is elsewhere, or it means nothing here) is passed on to Obsidian's own
 *   scope by hand, through its `handleKey` (not in Obsidian's typings). Returning false is what cancels
 *   the key's default.
 *
 * @param obsidian - Obsidian's own scope (`app.scope`), which the view's scope sits on.
 */
export function registerShortcuts(scope: Scope, session: SheetSession, obsidian: Scope) {
	const parent = obsidian as unknown as { handleKey?(evt: KeyboardEvent, ctx: unknown): unknown }
	if (typeof parent.handleKey !== 'function') {
		console.error("[Oxidian] Spreadsheet: Obsidian's Scope has no handleKey; while a spreadsheet is active, hotkeys on the keys it uses won't reach Obsidian")
	}
	const handler = (key: string, shift: boolean, alt: boolean) => (evt: KeyboardEvent, ctx: unknown) => {
		if (session.handleShortcut?.(key, shift, alt)) return false
		return typeof parent.handleKey === 'function' ? parent.handleKey(evt, ctx) : true
	}
	const keys = ['z', 'y', 'c', 'x', 'v', 'a', 'b', 'i', 'u', 'd', 'r', 'e', 'h', 'f', '\\', ';', 'Enter', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ']
	for (const key of keys) {
		for (const shift of [false, true]) scope.register(shift ? ['Mod', 'Shift'] : ['Mod'], key, handler(key, shift, false))
	}
	// Strikethrough, as in Sheets.
	scope.register(['Alt', 'Shift'], '5', handler('5', true, true))
	// Edit the cell, as in Sheets (Obsidian's hotkeys would rename the note).
	scope.register([], 'F2', handler('F2', false, false))
	// Comment on the cell, as in Excel (and not "edit the cell" as F2 is).
	scope.register(['Shift'], 'F2', handler('F2', true, false))
}
