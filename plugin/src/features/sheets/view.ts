/*
	──────────────────────────────
	       The spreadsheet view
	──────────────────────────────
	A spreadsheet note shown as its sheet, the way `DrawingView` shows a drawing: the note's text stays
	the source, and changes are written back into its `oxidian-sheet` block and values section, leaving
	the rest of the note as it was.

	→ KEY: the values section is written afresh from the block on every save, never merged
	  ("Engine and file format for spreadsheets": rules for the generated section).
	→ KEY: a change made elsewhere while this view has unsaved changes is merged cell by cell
	  (`mergeSheets`) against the text last read or written, so neither side's work is lost.
	→ KEY: saves and outside changes take turns (`#serial`): a save never writes over a change being
	  read in, and a change landing during a save is looked at once the save is done.
	→ NOTE: without sync, the note's text is only written out when Obsidian saves (`getViewData`), not on
	  every change: building the values section of a big sheet on each keystroke would be wasted. Bound live
	  (`LiveHost`, by sync), it is written on every change (each committed edit), since that's what goes to
	  everyone else with the note open.
	→ KEY: bound live, the live document is the base for merging (`#onDisk` holds its text), and Obsidian's
	  own saves coming back as `modify` are ignored (`#diskChange`); only a real edit of the file from
	  elsewhere (the properties sidebar) is merged in, against the text last read or written on disk.
	→ KEY: a save goes only over what this view knows to be in the file, and what another program saved there since is taken in first (`writeData`). What
	  a program saved may be a change of an older text, read before the last save: it's taken in as if it had read the last one (`#ofLast`).
	→ KEY: comment threads live in the note's comments section and are written by `writeComments`, in turn
	  with saves (`#serial`): unsaved cell changes go out in their own save first, so a reply is never held
	  back by them; only a thread's anchor (created or deleted) is saved together with its lines.
	→ KEY: bound live, structural changes made here go out beside the text (`liveOps`), and those another
	  device made at the same moment as this device's own edits move the edits to their records when they
	  arrive (`#takeIn` → `own-changes.ts`), before the merged text is shown.
	→ KEY: with others present that take part, a structural change is AGREED first (`barrier.ts`, the session's
	  `gate` → `#agree`): it is made only once each has sent all it had and holds what it types (`liveText`
	  hands back `#agreed` meanwhile), so no edit of theirs races it. A second one asked meanwhile waits its turn
	  (`#asked`); an undo or redo then is refused, said. Refused, said, while someone present may write and doesn't
	  take part (the note open as text, or in an earlier version). One that doesn't answer in time is taken as away
	  (`intentWait`), and the change made without it. With nobody present (or only those offline), it is made at
	  once, and the race machinery below settles what meets it later. See `barrier.ts` for what it doesn't cover.
	→ KEY: when this device's structural change WINS a race with another device's, what arrives is held, not
	  shown, until the loser's answer comes (`#held`): the loser takes its change out of the text and does it
	  again after ours, and the text until then holds both rewrites of the same lines. Shown, the parser would
	  keep whichever line of each came first, and the next send would delete the rest (rows vanished on both
	  sides). Meanwhile this device shows what it had and sends nothing (`liveHeld`); what it types then waits,
	  and is moved with the answer's changes like any other own edit not yet sent.
	→ KEY: bound live, the sheet is written by `writtenLive`. Its lines keep the order the text has them, so a send
	  rewrites only the lines whose records changed. And when two people wrote one record at the same moment and the
	  other's line is the one read, this device's own stays in the text: that other line may be an edit made before
	  a structural change of ours reached it, about to move, and ours a value whose record is right there. If not,
	  the device whose line is read takes ours out when it next writes. A structural change of ours meanwhile puts
	  ours in the record's place, shown (see `withOwnPassedOver` in format.ts).
	→ GOTCHA: only this device's own are kept so. A third device that writes anything in that moment takes ours out,
	  and nothing tells anyone: it can't tell an edit about to move from a line that lost.
*/

import { Component, debounce, Notice, Scope, TextFileView, type Menu, type TFile, type WorkspaceLeaf } from 'obsidian'
import { sheetNotice } from './sheet-notice'
import type OxidianPlugin from '../../main'
import { renderProperties } from '../../shared/properties'
import { frameEmbedLink } from '../drawings/host-helpers'
import { syncOf, watchSync } from '../../shared/sync-notice'
import { refreshLiveViews, type LiveArrival, type LiveHost, type LiveLink } from '../../shared/live-view'
import { frontmatterBlock, isPrivate, readFacts } from '@oxidian/metadata'
import { kindAndPlace } from '@oxidian/protocol'
import { plainBreaks } from '@oxidian/content'
import { copyOffer, NotSaved } from '../../shared/not-saved'
import { reported } from '../../shared/reported'
import { saveOnQuit } from '../../shared/quit-saves'
import { boundHere, changedFrom, endSaving, letGoHere, missedHere, newerHere, savingHere, tookHere, turnsOf } from '../../shared/disk-seen'
import { lastSavedOf, mergeAround, noteFilesOf, readFilled, saveViewFile } from '../../shared/save-over'
import { renameNotice } from '../drawings/rename-notice'
import { renderCellMarkdown } from './cell-markdown'
import { resolveEmbedTarget } from './embed-target'
import { cellLine, findSheetBlocks, parseSheet, readSheetNote, serializeSheet, sheetProperty, valuesSectionEnd, valuesSectionPattern, valuesSectionStart, writeSheetNote, writtenLive } from './format'
import { applyEdits, endsInsideCodeFence } from '@oxidian/comments/section'
import { mergeAroundSheet } from './around-sheet'
import { SheetComments, type SheetCommentWrite } from './comment-host'
import { hasSheet } from './edit'
import { mergeSheets } from './merge'
import type { Spreadsheet } from './model'
import { mountSheet } from './mount'
import { linesOf, OwnChanges } from './own-changes'
import { isLostLine, isSheetOp, lineOpBetween, madeBy, type LineOp, type LostLine, type RaceAnswer, type SheetOp } from './sheet-ops'
import { sameLineOp, transformRuns } from './line-transform'
import { movedCell, replayOp } from './op-replay'
import { awayAfter, isBarrierEntry, Barrier, deviceAnswers, holdWait, intentWait, peersOf, sheetLiveField, type BarrierEntry, type Peers, type SheetLiveState } from './barrier'
import { sheetValuesSection, writeSheetWithValues } from './note-values'
import { followSheetRename } from './rename-links'
import { anchorCell } from './sheet-charts'
import { askSort } from './sort-modal'
import { askSeries } from './series-modal'
import { askFormatCode } from './format-code-modal'
import { registerShortcuts, SheetSession, type RenderedMarkdown } from './session.svelte'
import { vaultLinkTargets } from './link-suggest'
import { propertySources } from '../variables/brace-suggest'
import { appLocale, sheetOptionsFrom } from './sheet-options'
import { openLink } from '../../shared/open-link'
import { pluginColorHost } from '../../shared/color-host'
import type { SheetCells } from './cells-service'
import { loadSheetView, saveSheetView } from './view-store'
import { formulaBarOf } from './formula-bar.svelte'
import { addViewItems } from './view-menu'
import { onValuesArrived } from '../../shared/values-arrived'
import { openCommentsPanel } from '../comments/components/open-panel'

export const sheetViewType = 'oxidian-sheet'

/** What the view needs from the note-kind switch. */
export interface SheetViewModes {
	/** Opens the leaf's note as Markdown, and remembers that for this leaf. */
	openAsMarkdown(leaf: WorkspaceLeaf): void
}

/** Shown once per device: the values table is written from the sheet. */
const valuesNoticeKey = 'oxidian-sheet-values-notice'
/** So many of the texts that its file held last are known: a program that changes a cell brings along the table that it had read (`#noticeHandEditedValues`). */
const keptTexts = 5
/** Where `#heldAtSave` keeps the notes saved while holding (this device's storage), by sync id: what `HeldSave` says. */
const heldKey = 'oxidian-sheet-held'
/** A note saved while holding for another device's change (`#heldAtSave`). */
interface HeldSave {
	/** The plugin's run that saved it: one of this run is never told of (another pane may be holding still). */
	run: string
	/** The note's name when saved. */
	name: string
	/** The cells typed while holding (`Sheet!A1`), saved where they were before the change. */
	cells: string[]
}
/** This run of the plugin (see `HeldSave.run`). */
const thisRun = Math.random().toString(36).slice(2)

/** The notes this device saved while holding, by sync id (`#heldAtSave`). */
function heldSaves(app: { loadLocalStorage(key: string): unknown }): Record<string, HeldSave> {
	return (app.loadLocalStorage(heldKey) as Record<string, HeldSave> | null) ?? {}
}

/**
 * At the plugin's start: each note an earlier run saved while holding for another device's change, as Obsidian
 * closed (`SheetView.#heldAtSave`), named with the cells it may have put beside the wrong record, and forgotten.
 */
export function tellHeldSaves(app: { loadLocalStorage(key: string): unknown; saveLocalStorage(key: string, value: unknown): void }): void {
	const all = heldSaves(app)
	const earlier = Object.entries(all).filter(([, held]) => held.run !== thisRun)
	if (!earlier.length) return
	for (const [fileId, held] of earlier) {
		delete all[fileId]
		new Notice(`Oxidian: ${held.name} was last saved while it waited for another device's change of rows or columns, and Obsidian closed before that change came. What you typed in ${held.cells.join(', ')} was saved where those cells were before the change, which may have moved their records: check them.`, 0)
	}
	app.saveLocalStorage(heldKey, Object.keys(all).length ? all : null)
}

/** What the console is told of a sheet that can't be written into its note's text: its changes wait (`reported`). */
const notWritten = 'Spreadsheet: its changes could not be written into the note\u2019s text.'

/** How long a race's winner waits for the loser's answer before showing what arrived as it is (a loser that went away). */
const maxAnswerWait = 3000

/** What arrived live while waiting for a race's answer (see `SheetView`'s section note). */
interface Held {
	/** The latest text. */
	text: string
	/** Every change that came with any text since the wait began, oldest first. */
	arrived: LiveArrival[]
	/** Ends the wait without an answer (`maxAnswerWait`). */
	timer: ReturnType<typeof setTimeout>
	/** This device's text as the wait began: what it typed since is told of if sync stops meanwhile (`liveLeaving`). */
	base: string
}

/** A values section with nothing in it, for a note whose sheet was just merged: it's written afresh from that, in this one's place (`#writeData`). */
const noValues = `${valuesSectionStart}\n${valuesSectionEnd}`

/** The cells `theirs` had that a merge kept this device's version of (`SheetMergeResult.conflicts`): their lines, which lost. */
function lostCells(conflicts: readonly string[], theirs: Spreadsheet): string[] {
	const lines = new Map(theirs.cells.map((cell) => [`cell ${cell.sheet}!${cell.cell}`, cellLine(cell)]))
	return conflicts.flatMap((conflict) => lines.get(conflict) ?? [])
}

/** A wait of `SheetView.#agreedBeforeLeaving`, ended (`settle`) once the view holds its sends no more (`#settled`). */
function waitToSettle(): { settled: Promise<void>; settle: () => void } {
	let settle = () => {}
	const settled = new Promise<void>((resolve) => (settle = resolve))
	return { settled, settle }
}

/** This device's structural change, agreed with the others before it is made (`barrier.ts`). */
interface Waiting {
	/** The change as asked for. */
	op: LineOp
	/** Its tab's name when it was asked for; null once the person deleted that tab. */
	tab: string | null
	/** Makes it as asked, from the spreadsheet as it is then: when no other change of rows or columns came meanwhile. */
	retry: () => boolean
	/** An undo or redo (`SheetSession.#travel`): only ever gone as it was, never made again through others' changes. */
	travel: boolean
	/** Others' changes of rows or columns that came meanwhile: it is made through them (`transformRuns`), or not at all, said. */
	landed: LineOp[]
	/** Gives it up (`intentWait`) once asked; null while it waits to be asked, this device having answered another's change that hasn't arrived yet (`Barrier.answered`). */
	timer: ReturnType<typeof setTimeout> | null
}

/** What a properties block says of `private`, as the server reads it. */
function saysPrivate(block: string): boolean {
	const read = readFacts('note.md', block)
	return read.ok && isPrivate(read.value.properties)
}

/** A line of a properties block that sets `private`. */
const isPrivateLine = (line: string) => /^(["']?)private\1\s*:/i.test(line)
/** A text's lines, each with its line break. */
const wholeLines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

/**
 * `agreed` with what `own` says of `private`, that line alone: the other properties are merged once the change is there.
 */
function withOwnPrivate(own: string, agreed: string): string {
	const [ours, theirs] = [frontmatterBlock(own), frontmatterBlock(agreed)]
	if (ours === theirs || saysPrivate(ours) === saysPrivate(theirs)) return agreed

	const [opening = '', ...rest] = wholeLines(theirs).filter((line) => !isPrivateLine(line))
	// (First of them all: anywhere else it could come to stand in the middle of a list.)
	const block = [opening, ...wholeLines(ours).filter(isPrivateLine), ...rest].join('')
	// (Written in a way that is more than a line, or no block there yet: the whole one.)
	return (saysPrivate(block) === saysPrivate(ours) ? block : ours) + agreed.slice(theirs.length)
}

/** A spreadsheet note, shown as its sheet. */
export class SheetView extends TextFileView implements LiveHost {
	#session: SheetSession
	#unmount: (() => void) | null = null
	/**
	 * The base for merging outside changes: the note's text as last read from or written to disk, or while
	 * bound live, as last agreed with the live document.
	 */
	#onDisk = ''
	/** Changes not yet saved to disk, or while bound live, not yet sent to the live document. */
	#pending = false
	/** The note's text as last read from or written to disk (the base for a real outside edit while bound live). */
	#diskText = ''
	/** What the file held lately, the latest last. */
	#lately: string[] = []
	/** What the file holds after a save, as far as this view knows, where that isn't just what was to be saved (`writeData`). */
	#inFile: string | null = null
	/** The awareness of the note let go of last, which has `#agreed`; or null. */
	#leftNote: object | null = null
	/** The awareness of the note that has all that is just being saved (`#savesNow`), or null. */
	#savingNote: object | null = null
	/** The file of the note that `#live` is of: this view may show another one already. */
	#boundTo: TFile | null = null
	/** Closed, with nothing left to save. */
	#closed = false
	/** What the file changed to as this view wrote over it, and from what, where the note lacks that (`missedHere`). */
	#missed: { from: string; now: string } | null = null
	/** The view is closing (`onClose`): already gone from its pane, so a failed last save can't keep the note here. */
	#leaving = false
	/** It closed and its last save failed: the next is the only other try (`#saveLate`). */
	#late = false
	/** Until then, ends its being asked for as Obsidian quits (`saveOnQuit`). */
	#notOnQuit: (() => void) | null = null
	/** Bound to the note's live document by sync, or null. */
	#live: LiveLink | null = null
	/** The spreadsheet changed since `data` was last written from it. */
	#dirty = false
	/** A link's subpath that arrived before its note was read (`setEphemeralState`), with that note's path (null: not known yet). */
	#pendingSubpath: { path: string | null; subpath: string } | null = null
	/** The file changed elsewhere and that isn't taken in yet (it failed): no save writes over it (`#fileChanged`). */
	#unread = false
	/** How many changes of the file it was told of are still to be looked at (`onModify`). */
	#toRead = 0
	/** Tells the person of a sheet that can't be saved for a while. */
	readonly #notSaved = new NotSaved(() => this.file?.basename ?? 'This spreadsheet', 'typed', () => {
		this.#live?.changed()
		return this.save()
	})
	/** The last save or outside change under way; the next one waits for it (`#serial`). */
	#queue: Promise<unknown> = Promise.resolve()
	/** The comments on the cells, once the view is open and comments are set up (`comment-host.ts`). */
	#comments: SheetComments | null = null
	#detachComments: (() => void) | null = null
	/** This device's recent edits and structural changes while bound live, for other devices' changes to move (`own-changes.ts`). */
	readonly #own = new OwnChanges()
	/** What arrived live since this device's structural change won a race, held until the loser's answer comes. */
	#held: Held | null = null
	/** Changes that arrived and are followed already: one handed over again (`LiveText`, after an error) isn't followed twice. */
	readonly #followed = new WeakSet<LiveArrival>()
	/** Structural changes agreed with the others first, while bound live (`barrier.ts`). */
	#barrier: Barrier | null = null
	/** This device's structural change waiting for every answer: made once they're in. */
	#waiting: Waiting | null = null
	/** Its changes asked for while one waited, in order: each asked for in turn, made through those before it. */
	#asked: Waiting[] = []
	/** Ends holding sends for a change answered whose author went away (`holdWait`). */
	#holdTimer: ReturnType<typeof setTimeout> | null = null
	/** The note's text as last agreed with the live document (sent, or taken in). */
	#agreed = ''
	/** Stops listening to the note's awareness. */
	#unwatchPeers: (() => void) | null = null
	/** Others' lines this device took out or wrote over, values that lost, to go out beside the text (`LostLine`). */
	#lost: string[] = []
	/** Lines others said lost, to tell the person of once what came with them is taken in (`#tellLost`). */
	#lostIn: string[] = []
	/**
	 * This device's structural changes since `data` was last written: a line the next write drops as lost was named
	 * as `data` has it, before them, and is moved through them before it goes out (`#writeData`).
	 */
	#opsSinceWrite: LineOp[] = []
	/** Letting the note go, waiting for the change this view holds its sends for (`#agreedBeforeLeaving`). */
	#settling: { settled: Promise<void>; settle: () => void } | null = null
	/** The note (sync id) whose cells `#heldAtSave` recorded in this run, until the hold ends. */
	#heldRecorded: string | null = null
	/** What the binding waits for to let the note go: the wait, and what was being typed committed after it (`onUnloadFile`). */
	#letGo: { done: Promise<void>; go: () => void } | null = null

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: OxidianPlugin,
		private cells: SheetCells,
		private modes: SheetViewModes
	) {
		super(leaf)
		const path = () => this.file?.path ?? ''
		const app = this.app
		this.#session = new SheetSession(
			{
				renderMarkdown: (text) => this.#renderMarkdown(text),
				openLink: (href, newTab) => openLink(this.app, href, this.file?.path ?? '', newTab),
				hoverLink: (event, target, linktext) => this.app.workspace.trigger('hover-link', { event, source: sheetViewType, hoverParent: this, targetEl: target, linktext, sourcePath: path() }),
				linkTargets: () => vaultLinkTargets(this.app, path()),
				properties: () => (this.file ? propertySources(this.app.metadataCache.getFileCache(this.file)?.frontmatter) : []),
				openProperties: () => {
					const commands = (this.app as unknown as { commands?: { executeCommandById(id: string): boolean } }).commands
					commands?.executeCommandById('properties:open-local')
				},
				renderProperties: (el) => (this.file ? renderProperties(this.app, el, this.file.path, [sheetProperty]) : () => {}),
				openAsMarkdown: () => this.modes.openAsMarkdown(this.leaf),
				loadView: () => (this.file ? loadSheetView(this.app, this.file.path) : null),
				saveView: (view) => this.file && saveSheetView(this.app, this.file.path, view),
				showsSum: true,
				embedLink: (target) => (this.file ? frameEmbedLink(this.app, this.file, target) : ''),
				sheetRenamed: (from, to) => void this.#sheetRenamed(from, to),
				askSort: (range, header, names) => askSort(this.app, range, header, names),
				askSeries: (range, dated) => askSeries(this.app, range, dated),
				askFormatCode: (code, value) => askFormatCode(this.app, code, value),
				external: {
					variable: (name) => this.cells.resolver(path()).variable(name),
					reference: (raw) => this.cells.resolver(path()).reference(raw)
				},
				notify: sheetNotice,
				app: this.app,
				colors: pluginColorHost(plugin),
				// (A getter, read once the grid is drawn: made here, its `$state` would run uncompiled where `view.test.ts`
				// builds the view around a stand-in session.)
				get formulaBar() {
					return formulaBarOf(app)
				}
			},
			(next) => this.#changed(next)
		)
		this.#session.gate = (before, next, retry, travel) => this.#agree(before, next, retry, travel)
		this.#applyOptions()
		this.scope = new Scope(this.app.scope)
		registerShortcuts(this.scope, this.#session, this.app.scope)
	}

	getViewType() {
		return sheetViewType
	}

	getIcon() {
		return 'lucide-sheet'
	}

	getDisplayText() {
		return this.file?.basename ?? 'Spreadsheet'
	}

	async onOpen() {
		this.contentEl.addClass('oxidian-sheet-view')
		this.#openComments()
		this.#unmount = mountSheet(this.contentEl, this.#session)
		this.registerEvent(this.app.metadataCache.on('changed', () => this.#refreshValues()))
		// Another spreadsheet read in the background (`={{Rates:A1}}*2` while Rates was "Loading…"): no
		// metadata changes for that, so formulas reading it would keep the error.
		// Maths answers that arrived: only the cells waiting for them, keeping RAND and NOW.
		this.registerEvent(onValuesArrived(this.app, (answers) => (answers ? this.#session.refreshPending() : this.#refreshValues())))
		this.register(watchSync(syncOf(this.plugin), (notice) => (this.#session.syncNotice = notice)))
		this.register(this.plugin.settings.onChange(() => this.#applyOptions()))
		// (Obsidian's own save as it quits knows of no cell that is still being typed.)
		this.register(
			saveOnQuit(
				() => {
					this.#session.commitEdit(null)
					return this.save()
				},
				// (And a change of rows or columns that waits for the other devices.)
				() => this.#pending || !!this.#session.editing || this.#waiting !== null || this.#asked.length > 0
			)
		)
	}

	async onUnloadFile(file: TFile) {
		try {
			await this.#agreedBeforeLeaving()
			// What is being typed belongs in the save Obsidian makes now: begun before the wait, or during it (a pane
			// switching to another note still shows this one while it waits, and can be typed in).
			this.#session.commitEdit(null)
		} finally {
			// (The binding lets the note go now, sending that first: `liveSettling`. Failed, it lets go all the same.)
			this.#letGo?.go()
			this.#letGo = null
		}
		await super.onUnloadFile(file)
	}

	/**
	 * The view is letting its note go (Obsidian's `loadFile`: the pane closes, or shows another note) while it holds
	 * its sends: for a change another device asked for (`barrier.ts`), or for the answer to a race this device won
	 * (`#held`). It stays bound until that came, or the change was withdrawn, or the hold gave up (`holdWait` from its
	 * answer, `maxAnswerWait` for a race), and takes it in, carrying what was typed meanwhile to where its records
	 * went. It answers no other change meanwhile (`Barrier.leave`), so nothing starts the wait again. What it then
	 * has goes out with the binding's last send (`liveSettling`), before Obsidian's save can clear the view.
	 * → GOTCHA: only Obsidian's own letting go waits. Sync stopping (the plugin unloading or updating) or the note
	 *   closed under the view lets go at once (`ViewBindings.unbind`'s `now`): what was typed then goes with the last
	 *   send, racing the change (`liveLeaving`). Obsidian quitting unbinds nothing: it saves open views, and a pane
	 *   closed just before is saved only by the save before this wait. Either way the cells typed while holding are
	 *   saved where they were before the change, and the plugin's next start names them (`#heldAtSave`).
	 * → KEY: two panes of one note on this device share its awareness, and so its part in the agreement (`barrier.ts`):
	 *   one letting go clears that part, and the binding has the other advertise it again in the same task
	 *   (`ViewBindings.unbind`), which goes out with the clear as one awareness frame (`live-notes.ts`). What another
	 *   pane answered meanwhile holds this one too, once its own wait is over (`Barrier.adopt`): it then waits for that
	 *   change as well, since its last send would race it. (That pane answers in the same task as the change this one
	 *   waited for arrives, so it is known by then.)
	 */
	async #agreedBeforeLeaving(): Promise<void> {
		if (!this.#settling && this.#holds()) {
			this.#settling = waitToSettle()
			let go = () => {}
			this.#letGo = { done: new Promise<void>((resolve) => (go = resolve)), go }
			this.#barrier?.leave()
			// (On disk before the wait: Obsidian quitting just after a pane closed saves it no more, as the pane's leaf is
			// gone before the view closes. Saved where the cells are before the change: `#heldAtSave`.)
			this.#session.commitEdit(null)
			await this.save()
		}
		// (Obsidian letting go again meanwhile waits for the same, the changes taken on too.)
		for (let settling = this.#settling; settling; settling = this.#settling) {
			await settling.settled
			if (this.#settling || !this.#live || !this.#barrier?.adopt()) continue
			this.#startHoldTimer()
			this.#settling = waitToSettle()
		}
	}

	/** Whether, bound, this view holds its sends (for a change it answered, or a race's answer): see `#agreedBeforeLeaving`. */
	#holds(): boolean {
		return !!this.#live && (!!this.#barrier?.answered || this.#held !== null)
	}

	liveSettling(): Promise<void> | null {
		return this.#letGo?.done ?? null
	}

	/** Ends `#agreedBeforeLeaving`'s wait once this view holds its sends no more, or isn't bound any more. */
	#settled() {
		if (this.#holds()) return
		this.#forgetHeldAtSave()
		if (!this.#settling) return
		this.#settling.settle()
		this.#settling = null
	}

	async onClose() {
		// (Obsidian has detached the view already, `View.close`: whatever its last save does, this note won't stay here.)
		this.#leaving = true
		this.#unmount?.()
		this.#unmount = null
		this.#detachComments?.()
		this.#detachComments = null
		this.#session.markdown.clear()
		// Obsidian's own close makes the last save (`loadFile(null)` → `onUnloadFile`, which commits what is
		// being typed, → `save(true)`): without it, finished edits waited for the 2 s timer and quitting lost them.
		// (Nothing that waits runs any more once Obsidian quits, and it doesn't wait for this save by itself.)
		this.#notOnQuit = saveOnQuit(() => this.save())
		try {
			await super.onClose()
		} catch (error) {
			// (Failed, as when another program holds the file for a while. Counted from now: the save Obsidian has waiting counts from
			// her first change not saved, so it could come at once.)
			;(this as unknown as { _pendingSave?: { cancel(): unknown } })._pendingSave?.cancel()
			this.#late = true
			this.requestSave()
			throw error
		} finally {
			this.#notSaved.end()
			if (!this.#late) this.#endsHere()
		}
	}

	getViewData(): string {
		this.#writeData()
		return this.data
	}

	setViewData(data: string, clear: boolean): void {
		this.data = data
		this.#onDisk = data
		this.#forgetLeft()
		this.#lately = []
		this.#fileHolds(data)
		if (this.#bound) this.#joins(this.#bound)
		this.#pending = false
		this.#dirty = false
		this.#unread = false
		const path = this.file?.path ?? null
		const fresh = clear || this.#session.file !== path
		this.#session.file = path
		this.#session.path = path
		this.#session.load(readSheetNote(data).spreadsheet, fresh)
		this.#own.seen(this.#session.spreadsheet)
		const pending = this.#pendingSubpath
		this.#pendingSubpath = null
		// (Only for the note the link opened: never carried over to the next note shown here.)
		if (pending && (pending.path === null || pending.path === path)) this.#goTo(pending.subpath)
		this.#comments?.textChanged()
		refreshLiveViews(this.plugin)
	}

	async onRename(file: TFile) {
		await super.onRename(file)
		// The same spreadsheet under its new name: undo is kept, and links into it and its properties follow.
		if (file === this.file) {
			this.#session.file = file.path
			this.#session.path = file.path
			// Its comments are the renamed note's (`comment-host.ts`).
			this.#comments?.textChanged()
		}
	}

	clear(): void {
		this.data = ''
		this.#dirty = false
		this.#notSaved.end()
		this.#session.file = null
		this.#session.path = null
		this.#comments?.textChanged()
		refreshLiveViews(this.plugin)
	}

	async save(clear?: boolean) {
		await this.#serial(() => (this.#late ? this.#saveLate() : this.#saveNow(clear)))
	}

	/**
	 * The last save of a view that closed without it, two seconds after. The view hears of no change of the file any more, so
	 * that is read first. Failing too, it is said, once; with nothing here that isn't in the note or sent, nothing is written.
	 */
	async #saveLate() {
		if (!this.file || !this.#pending) return this.#endsHere()
		this.#unread = true
		try {
			await this.#saveNow()
			// (Nothing threw, and it isn't in the file all the same: a program wrote there at every try, or another file is there by now.)
			if (!this.#allInFile) this.#tellNotSaved(true)
		} catch (error) {
			this.#tellNotSaved(true)
			throw error
		} finally {
			this.#pending = false
			this.#notSaved.end()
			this.#endsHere()
		}
	}

	/** Saves now; only from inside `#serial`. */
	async #saveNow(clear?: boolean) {
		// Obsidian's last save as this view lets the note go (`onUnloadFile`): what is being typed now goes into it,
		// begun after `onUnloadFile` committed or not, and nothing after it is taken in, as nothing after it would be
		// saved before the next note loads here (`SheetSession.noteClosing`).
		if (clear) {
			this.#session.commitEdit(null)
			this.#session.noteClosing()
		}
		// (Whether the text to write was made: a failure after that is Obsidian's write, which tells it itself.)
		let made = false
		let written = ''
		// (Let go of with nothing to write, the note is left as the file has it: a change there that can't be taken in would
		// only keep her on it.)
		const left = !!clear && this.#unread && this.#allInFile
		try {
			// (Written over, what somebody else saved in the file would be gone: taken in first, or nothing is written.)
			if (this.#unread && this.file && !left) await this.#fileChanged(this.file)
			this.#writeData()
			made = true
			this.#notSaved.tell('file', false)
			// (Its live binding failing, the note is let go without the changes since: said, after one more try.)
			if (clear && this.#notSaved.unsent) {
				this.#live?.changed()
				await Promise.resolve()
				if (this.#notSaved.unsent && this.data !== this.#onDisk) this.#tellNotSaved(true)
			}
			// Obsidian writes the text as it is now; changes made while that write is under way are still unsaved.
			written = this.data
			// Bound live, text written straight into `data` (comments) goes to the live document too.
			if (this.#bound && written !== this.#onDisk) {
				this.#pending = true
				this.#bound.changed()
			}
			this.#inFile = null
			this.#savesNow(left ? null : written)
			const had = lastSavedOf(this)
			await super.save(clear)
			// (An older Obsidian saves by itself, without `writeData`, over whatever is there. So nobody knows what it held.)
			if (this.#inFile === null && had !== null && had !== written) this.#saved(null, written)
			written = this.#inFile ?? written
		} catch (error) {
			// (What another program saved couldn't be taken in as this was to be saved: nothing was written.)
			if (this.#unread) made = false
			// A last save that fails, switching to another spreadsheet, keeps the note here: Obsidian cancels the switch
			// (`loadFile` awaits `onUnloadFile` outside its try). So the person can go on: input comes back, and they are
			// told, unless Obsidian was (`#tellNotSaved`).
			// → GOTCHA: left stopped, every key, change, undo and redo did nothing on the note still shown, unsaid.
			if (!made) this.#notSaved.tell('file', true)
			if (clear) {
				this.#session.noteResumed()
				// (Closing, there is one more try, `#saveLate`.)
				if (!made && !this.#leaving) this.#tellNotSaved(false)
			}
			throw error
		} finally {
			this.#savesNow(null)
		}
		// (This view's reads of the file wait for its save, `#serial`: one telling of a change that landed mid-write comes
		// after this.)
		this.#fileHolds(written)
		this.#heldAtSave(written)
		this.#takeMissed()
		if (!this.#bound) {
			this.#onDisk = written
			this.#pending = this.#dirty || this.data !== written
		}
		this.#comments?.textChanged()
	}

	/**
	 * What is just being saved, said to the note's other panes here (`disk-seen.ts`), or null once that is over. Let go of the
	 * note, only what that had by then is in it: anything after that is for the others to take in from the file.
	 */
	#savesNow(text: string | null) {
		if (this.#savingNote) endSaving(this.#savingNote, this)
		this.#savingNote = null
		if (text === null) return
		if (this.#bound) this.#savingNote = this.#notSaved.unsent ? null : this.#bound.awareness
		else if (text === this.#agreed) this.#savingNote = this.#leftNote
		if (this.#savingNote) savingHere(this.#savingNote, this, text)
	}

	/** The file holds `text` now, and held `before`: said to the note's other panes here, where the note has all of it. */
	#saved(before: string | null, text: string) {
		const note = this.#savingNote
		if (!note) return
		const missed = before === null ? null : missedHere(note, this, before, text)
		// (Let go of, the others take what is new in it from the file, and what went.)
		if (missed !== null && !this.#bound) return
		if (missed !== null) this.#missed = { from: missed, now: before! }
		tookHere(note, this, text)
	}

	/** The live note this view shows: none while it shows another one already, which sync hasn't bound yet. */
	get #bound(): LiveLink | null {
		return this.file === this.#boundTo ? this.#live : null
	}

	/** Lets go of the live note: its last save may still come, unless this view shows another one already or has closed. */
	#leaves() {
		this.#forgetLeft()
		// (Let go of before anything was sent or taken in, what was agreed would be none, or an earlier note's.)
		if (this.#bound && !this.#closed) [this.#leftNote, this.#agreed] = [this.#bound.awareness, this.#onDisk]
		else if (this.#live) letGoHere(this.#live.awareness, this)
	}

	/** Nothing of the note let go of last is to be saved here any more. */
	#forgetLeft() {
		if (this.#leftNote) letGoHere(this.#leftNote, this)
		this.#leftNote = null
	}

	/** Closed, and all of it saved, or told that it isn't. */
	#endsHere() {
		this.#closed = true
		this.#forgetLeft()
		this.#notOnQuit?.()
	}

	/** Bound to `link`: a change in the file as this view loaded it, which the note hasn't, is taken in. No other pane may be able to. */
	#joins({ awareness }: LiveLink) {
		const { file } = this
		if (!boundHere(awareness, this, this.#diskText) && file) this.onModify(file)
	}

	/** Obsidian's own write of a save (`TextFileView.save`), so only from inside `#serial`: over what this view knows to be in the file, and nothing else. */
	async writeData(file: TFile, text: string, before: string | null): Promise<void> {
		await saveViewFile(this, noteFilesOf(this.plugin), file, text, before, () => this.#fileChanged(file), (saving) => this.#savesNow(saving), (before, text) => this.#saved(before, text))
		this.#inFile = lastSavedOf(this)
	}

	/**
	 * @description The last save, as the note was let go, couldn't make the note's text (`#writeData` threw), so
	 * Obsidian's write never ran and told nothing. Switching to another spreadsheet, Obsidian cancels the switch and the
	 * note stays here with the changes. Closing, or opening another kind of note in the pane, the view is gone already
	 * (`View.close` detaches it before `onClose`; `WorkspaceLeaf.open` replaces it even when its close fails), so once the
	 * try after it (`#saveLate`) failed too, the changes are lost from it: the note as it would have read is offered to copy,
	 * or, when even that can't be made, the notice says only that they aren't in the note, and stays until dismissed all the
	 * same.
	 * → GOTCHA: told "stays open here with your changes" on every path, the sentence was false on these two, as the
	 *   changes were lost (0.6.1 review, 3-delta 🟡A). And with nothing to copy, its Copy clause was false, and it went
	 *   after 4 s (3-delta 🟡C).
	 * @param gone - the note is let go without the changes, rather than kept here with them
	 * @sideeffect tells the person
	 */
	#tellNotSaved(gone: boolean) {
		if (!gone) return void new Notice('Oxidian: this spreadsheet couldn\u2019t be saved, so it stays open here with your changes.')
		const name = this.file ? `\u201c${this.file.basename}\u201d` : 'This spreadsheet'
		const lost = `${name} couldn\u2019t be saved as it closed, so your latest changes aren\u2019t in the note.`
		const copy = this.#unsavedText()
		if (copy !== undefined) return void sheetNotice(`${lost} ${copyOffer(this.#notSaved.unsent || this.#unread)}`, { copy })
		// (0: kept until dismissed, as a notice of changes lost should be, though there is nothing to copy.)
		new Notice(`Oxidian: ${lost}`, 0)
	}

	/**
	 * @description The note's text with the spreadsheet as it stands written in, its values section left out (making
	 * that is what can fail): what the person can take the changes from. Undefined when even that can't be made, the
	 * cause logged.
	 * → NOTE: not offered as text to paste over the note: that would write over what other devices changed in it since.
	 */
	#unsavedText(): string | undefined {
		try {
			return writeSheetNote(this.data ?? '', this.#session.spreadsheet, '')
		} catch (error) {
			// (The notice then leaves out its Copy clause and offers nothing, `#tellNotSaved`; the cause goes to the console.)
			console.error('[Oxidian] Could not write out the spreadsheet\u2019s unsaved changes to copy:', error)
			return undefined
		}
	}

	/**
	 * Writes comments into the note, in turn with saves and outside changes, and saves at once. Unsaved cell
	 * changes are saved first, on their own; then the section edits are worked out against the text as it is
	 * then (a reply from another device may have arrived) and saved. A thread's anchor (`cells`) is the one
	 * cell change saved together with its lines. Rejects, writing nothing, when the note can't take comments.
	 */
	writeComments(change: SheetCommentWrite): Promise<void> {
		return this.#serial(async () => {
			const refusal = this.#commentsRefusal()
			if (refusal) throw new Error(refusal)
			if (this.#pending) await this.#saveNow()
			const cells = change.cells
			if (cells) this.#session.apply((spreadsheet) => cells(spreadsheet))
			this.#writeData()
			this.data = applyEdits(this.data, change.section(this.data))
			// (A comments-only write still differs from what Obsidian last saved: `save` writes it.)
			await this.#saveNow()
		})
	}

	/** Why the note can't take comments now, or null. */
	#commentsRefusal(): string | null {
		if (!this.file) return 'This spreadsheet is no longer open.'
		// The server takes no change from a reader, comments included: one written here would vanish.
		if (this.#live?.readOnly) return 'You can only read this spreadsheet, so you can’t comment on it.'
		// Writing the sheet drops everything after an unclosed block (`writeSheetNote`), the comments too.
		if (findSheetBlocks(this.data)[0]?.closed === false) return "The sheet's block in this note has no closing ``` line, so comments can't be saved. Close it first (Open as Markdown)."
		// A comments section written inside a code block left open would be read by nobody.
		if (endsInsideCodeFence(this.data)) return "This note ends inside a code block that is never closed, so comments can't be saved. Close it first (Open as Markdown)."
		return null
	}

	/** Shows comments on the cells, when comments are set up (`plugin.comments`). */
	#openComments() {
		const ui = this.plugin.comments
		if (!ui) return
		const doc = this.contentEl.ownerDocument
		const content = doc.createElement('div')
		content.className = 'oxidian-sheet-comments'
		const pane = doc.createElement('div')
		pane.className = 'oxidian-sheet-comments-pane'
		this.contentEl.appendChild(pane)
		const comments = new SheetComments({
			ui,
			session: this.#session,
			layers: { content, pane },
			// The note shown (none before Obsidian has read it, or after it is let go), following renames.
			path: () => this.#session.path ?? '',
			text: () => this.data ?? '',
			cannotWrite: () => this.#commentsRefusal(),
			write: (change) => this.writeComments(change),
			notify: (message) => new Notice(`Oxidian: ${message}`),
			openPanel: () => openCommentsPanel(this.app, this.plugin.manifest.id)
		})
		this.#comments = comments
		this.#session.host.comments = comments
		const stop = comments.showIn(this.leaf)
		this.#detachComments = () => {
			stop()
			pane.remove()
			this.#session.host.comments = undefined
			this.#comments = null
		}
	}

	/**
	 * Runs `task` after the save or outside change under way, so they never overlap: a save during
	 * `#outsideChange`'s read would write over the change being read, and its base for merging would be
	 * wrong. Returns the task's own outcome.
	 */
	#serial(task: () => Promise<void>): Promise<void> {
		const run = this.#queue.then(task)
		// The next task waits for this one either way; a failure reaches this task's caller through `run`.
		this.#queue = run.then(
			() => undefined,
			() => undefined
		)
		return run
	}

	onPaneMenu(menu: Menu, source: string) {
		menu.addItem((item) =>
			item
				.setTitle('Open as Markdown')
				.setIcon('lucide-file-text')
				.setSection('pane')
				.onClick(() => this.modes.openAsMarkdown(this.leaf))
		)
		menu.addItem((item) =>
			item
				.setTitle('Insert chart')
				.setIcon('lucide-chart-column')
				.setSection('action')
				.onClick(() => this.#session.gridActions?.insertChart())
		)
		// Excel's View tab: gridlines and headings of the sheet shown, and this device's formula bar, ticked while shown.
		addViewItems(menu, this.#session, 'view')
		super.onPaneMenu(menu, source)
	}

	/**
	 * A link with a subpath opened this note (`[[Budget#A1:C8]]`, `#Sheet 2`, `#Summary`, `#Spending`, or the
	 * cell a chart's point stands for): shows that sheet, selects those cells or picks that chart, as an
	 * embed of it would show (`embed-target.ts`).
	 */
	setEphemeralState(state: unknown) {
		super.setEphemeralState(state)
		const subpath = (state as { subpath?: unknown } | null)?.subpath
		if (typeof subpath !== 'string' || !subpath.replace(/^#/, '').trim()) return
		// (Before the note is read, it waits for it: reading it shows this device's last view otherwise.)
		if (!this.file || this.#session.file !== this.file.path) this.#pendingSubpath = { path: this.file?.path ?? null, subpath }
		else this.#goTo(subpath)
	}

	/** Shows what a subpath names (see `setEphemeralState`). */
	#goTo(subpath: string) {
		const session = this.#session
		const target = resolveEmbedTarget(session.spreadsheet, subpath)
		if (target.kind === 'chart') {
			session.showSheet(target.chart.sheet)
			const at = anchorCell(target.chart)
			session.select(at)
			session.pendingScroll = null
			session.pendingReveal = at
			session.pendingChart = target.chart.chart
			return
		}
		if (target.kind !== 'cells') return
		session.showSheet(target.sheetId)
		const range = target.range ?? { start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }
		session.selection = { ranges: [range], active: { ...range.start }, focus: { ...range.end } }
		session.pendingScroll = null
		session.pendingReveal = range.start
	}

	/** The session, for commands run from the palette. */
	get session(): SheetSession {
		return this.#session
	}

	/** A change made here: `next` is the spreadsheet it made. */
	#changed(next: Spreadsheet) {
		// (Kept only while bound live and writable: a change that isn't sent races nothing.)
		// (One that can't be told apart goes as the text it makes.)
		const op = this.#live && !this.#live.readOnly ? reported('Spreadsheet: what a change here did could not be told.', () => this.#own.changed(next)) : null
		if (op) this.#opsSinceWrite.push(op)
		for (const waiting of this.#pendingChanges()) if (!hasSheet(next, waiting.op.sheet)) waiting.tab = null
		this.#dirty = true
		this.#pending = true
		this.requestSave()
		this.#live?.changed()
	}

	// ── Bound live (LiveHost) ──

	liveFile(): string | null {
		return this.file && this.#session.file === this.file.path ? this.file.path : null
	}

	liveRenamed(path: string): void {
		// (What `onRename` does for the file shown here: a pane closing, still letting its note go, gets no `onRename`.)
		if (this.file?.path !== path) return
		this.#session.file = path
		this.#session.path = path
	}

	liveText(): string {
		// (Holding its sends for a change it answered: the document keeps what it has until that change arrives, but for one
		// line of its properties, `withOwnPrivate`. What was typed and the other properties wait, to be merged.)
		if (this.#barrier?.holding) return withOwnPrivate(this.data, this.#agreed)
		this.#writeData()
		return this.data
	}

	liveIncoming(text: string, changes?: readonly LiveArrival[]): boolean {
		// (First, both: a sheet that can't be written or can't take the text in is as it was, and is handed the text and its
		// changes again, `LiveText`. What follows happens once for each.)
		this.#writeData()
		const fresh = changes?.filter((one) => !this.#followed.has(one))
		const arrived = fresh?.length ? fresh : undefined
		const more = this.#orAsText(text, arrived, () => this.#liveIncoming(text, arrived))
		for (const one of arrived ?? []) this.#followed.add(one)
		this.#agreed = text
		for (const one of arrived ?? []) if (isLostLine(one.op)) this.#lostIn.push(...one.op.lines)
		const step = this.#barrier?.arrived((arrived ?? []).map((one) => one.op)) ?? null
		for (const one of arrived ?? []) if (isSheetOp(one.op)) for (const waiting of this.#pendingChanges()) waiting.landed.push(one.op)
		if (step?.released) this.#clearHoldTimer()
		// (Holding at once for a change another pane of the note here answered: it sends no answer of its own.)
		else if (step?.held) this.#startHoldTimer()
		this.#tellLost()
		// (Not while holding for another's change, or answering one: that one goes first, and this one is made after it,
		// through it. Answered in the same arrival as the last answer to ours: one pane of a device answered ours while
		// another asked for its own, which goes first.)
		if (step?.released) this.#proceed()
		else if (step?.ready && !this.#barrier?.answered) this.#makeAgreed()
		this.#settled()
		// (An answer, or a change made once agreed, goes out at once.)
		return more || !!step?.released || !!step?.ready || !!this.#barrier?.outgoing
	}

	/**
	 * Takes `text` in with `follow`, or, where that throws part-way, the text alone: what became of the changes of rows that
	 * came with it isn't known then, so own edits stay where the texts merge them, as for a change whose race can't be told,
	 * and the person is asked to look. (Handed the same changes again, the sheet would do some of them twice.)
	 * @returns whether this device then has changes the live document lacks
	 */
	#orAsText(text: string, arrived: readonly LiveArrival[] | undefined, follow: () => boolean): boolean {
		const more = reported('Spreadsheet: a change that arrived could not be followed, so its text is merged alone.', follow)
		if (more !== undefined) return more
		if (this.#held) clearTimeout(this.#held.timer)
		this.#held = null
		this.#own.reset(this.#session.spreadsheet)
		const left = this.#incoming(text)
		for (const { sheet, name } of this.#session.spreadsheet.sheets) {
			const op = (arrived ?? []).map((one) => one.op).find((one): one is SheetOp => isSheetOp(one) && one.sheet === sheet)
			if (op) new Notice(`Oxidian: Someone changed the ${linesOf(op)} of ${name} at the same moment as you: check that its cells are where they should be.`)
		}
		return left
	}

	/** `liveIncoming`, but for the agreement (`barrier.ts`): what arrived, taken in or held (see the section note). */
	#liveIncoming(text: string, arrived?: readonly LiveArrival[]): boolean {
		this.#lostThrough(arrived, text)
		const won = !!arrived && this.#own.wins(arrived, text)
		if (won && !this.#held) this.#held = { text, arrived: [], timer: setTimeout(() => this.#stopHolding(), maxAnswerWait), base: this.data }
		const held = this.#held
		if (!held) return this.#incoming(text, arrived)
		held.text = text
		held.arrived.push(...(arrived ?? []))
		return this.#own.answered(arrived ?? []) ? this.#release(held) : false
	}

	/**
	 * Tells the person of each own value another device said lost (`#lostIn`) that is gone from what this device
	 * shows, once it took in what arrived: an edit of ours an arriving change moved is written again where its
	 * record went, and didn't lose.
	 */
	#tellLost() {
		if (this.#held || !this.#lostIn.length) return
		for (const line of this.#lostIn.splice(0)) {
			const told = reported('Spreadsheet: whether an own value was lost could not be told.', () => this.#own.lostOwn(line, this.data))
			if (told) sheetNotice(told.message, { copy: told.copy })
		}
	}

	/**
	 * Lines named lost and not sent yet (held back while holding: `liveOps`), each where the structural changes that
	 * arrived with `text` take its cell: their authors know their own text by the cell it is in now (`lostOwn`).
	 */
	#lostThrough(arrived: readonly LiveArrival[] | undefined, text: string) {
		const ops = (arrived ?? []).map((one) => one.op).filter(isSheetOp)
		if (this.#lost.length && ops.length) this.#lostThroughOps(ops, readSheetNote(text).spreadsheet)
	}

	/** `#lostThrough`, for changes done on `sheets` (another device's that arrived, or this device's own once agreed). */
	#lostThroughOps(ops: readonly LineOp[], sheets: Spreadsheet) {
		for (const op of ops) {
			this.#lost = this.#lost.flatMap((line) => {
				const cell = parseSheet(line).cells[0]
				const moved = cell && sheets.sheets.some((s) => s.sheet === op.sheet) ? movedCell(sheets, cell, op) : cell
				const written = moved ? cellLine(moved) : null
				return written ? [written] : []
			})
		}
	}

	liveHeld(): boolean {
		return this.#held !== null
	}

	liveWithholds(): boolean {
		return !!this.#barrier?.holding
	}

	liveUnread(): boolean {
		return this.#toRead > 0 || this.#unread
	}

	/**
	 * Takes in everything held (see the section note) at once, and writes the sheet out.
	 * @returns whether this device then has changes the live document lacks
	 */
	#release(held: Held): boolean {
		clearTimeout(held.timer)
		this.#held = null
		this.#incoming(held.text, held.arrived)
		// Written out once: the race may have left lines the sheet doesn't hold (one the loser's undo put back
		// beside one of ours, which the parser passed over), and the next send takes them out.
		this.#dirty = true
		reported(notWritten, () => this.#writeData())
		if (this.#dirty || this.data !== held.text) this.#pending = true
		return this.#pending
	}

	/** No answer came (the loser went away): what arrived is shown as it is, as without the changes beside it. */
	#stopHolding() {
		const held = this.#held
		if (!held) return
		console.warn(`[Oxidian] ${this.file?.path}: no answer came from another device to a change of rows or columns at the same moment; showing the note as merged`)
		this.#own.stopWaiting()
		// (A sheet that can't be written shows what arrived all the same: its own changes wait, and the next send says why.)
		reported(notWritten, () => this.#writeData())
		if (this.#orAsText(held.text, held.arrived, () => this.#release(held))) this.#live?.changed()
		this.#tellLost()
		this.#settled()
	}

	/** Another device's text taken in (see `liveIncoming`): whether this device still has changes it lacks. */
	#incoming(text: string, arrived?: readonly LiveArrival[]): boolean {
		if (text === this.data) {
			this.#onDisk = text
			this.#pending = this.#dirty
			// (Another device's structural changes may still move this device's own edits.)
			if (!arrived) return this.#pending
		}
		if (text !== this.#onDisk || arrived) {
			this.#takeIn(text, arrived)
			// The disk follows (other notes read its values), though nothing here changed.
			this.requestSave()
		}
		return this.#pending
	}

	liveSent(text: string): void {
		// (Holding its text back, only entries went: its changes are still to be sent.)
		const carried = !this.#barrier?.holding
		this.#agreed = text
		this.#onDisk = text
		this.#pending = this.#dirty || this.data !== text
		this.#own.sent(carried)
		const barrier = this.#barrier
		if (!barrier) return
		// (Each change answered gets its full wait: one answered while holding for another restarts it.)
		if (barrier.sent()) this.#startHoldTimer()
	}

	/** Holding begins for a change answered (anew, or again: the wait restarts), which may never come (`holdWait`). */
	#startHoldTimer() {
		this.#clearHoldTimer()
		this.#holdTimer = setTimeout(() => this.#endHolding(), holdWait)
	}

	liveOps(): (SheetOp | RaceAnswer | BarrierEntry | LostLine)[] {
		// (A change made once agreed goes out with the `done` that ends the others' holding, in one transaction. A line
		// named lost goes with the text that takes it out, never ahead of it: held back while the text is.)
		const lost: LostLine[] = this.#lost.length && !this.#barrier?.holding ? [{ kind: 'lost', lines: this.#lost.splice(0) }] : []
		return [...this.#own.take(), ...(this.#barrier?.take() ?? []), ...lost]
	}

	liveFailing(failing: boolean): void {
		this.#own.recovering = failing
		// (Someone who may only read has nothing to save.)
		this.#notSaved.tell('live', failing && !this.#live?.readOnly)
	}

	/** An entry of the agreement (`barrier.ts`) is only for those here now: it takes no change's place (`LiveText`). */
	liveMomentary(op: unknown): boolean {
		return isBarrierEntry(op)
	}

	/** Whether a structural change waits for the others here, or this device holds its sends for one (`barrier.ts`). */
	get liveAgreeing(): boolean {
		return !!this.#barrier && (this.#pendingChanges().length > 0 || !!this.#barrier.mine || this.#barrier.answered)
	}

	/** This device's structural changes not made yet: the one being agreed, then those queued behind it. */
	#pendingChanges(): Waiting[] {
		return this.#waiting ? [this.#waiting, ...this.#asked] : [...this.#asked]
	}

	/**
	 * The note is about to be let go: its own changes not made are given up, said. Holding for another's change still
	 * (only when sync stops, or the note was closed under it: Obsidian's letting go waits, `#agreedBeforeLeaving`),
	 * what was typed meanwhile goes with the last send, racing that change, rather than be written over by the
	 * document as it closes.
	 */
	liveLeaving(): void {
		// (Holding what arrived for a race's answer: shown as merged, and it goes with the last send too. Exact only while
		// the loser hasn't this device's change yet: having it, the loser does its own again after it, and what this one
		// typed meanwhile, at its places before that, may land beside another record. Sync stopping can't wait: said.)
		if (this.#held) {
			this.#writeData()
			const cells = this.#typedSince(this.#held.base, this.data)
			if (cells.length) new Notice(`Oxidian: sync stopped while ${this.file?.basename ?? 'a spreadsheet'} waited for another device's answer to a change of rows or columns made at the same moment. What you typed in ${cells.join(', ')} was sent where those cells were before that answer, which may move their records: check them.`, 0)
		}
		this.#stopHolding()
		const barrier = this.#barrier
		if (!barrier) return
		const given = this.#pendingChanges().length
		if (this.#waiting?.timer) clearTimeout(this.#waiting.timer)
		this.#waiting = null
		this.#asked = []
		if (barrier.mine) barrier.end(false)
		if (given) new Notice(`Oxidian: ${given > 1 ? `${given} changes` : 'your change'} of rows or columns ${given > 1 ? "weren't" : "wasn't"} made: the others with ${this.file?.basename ?? 'the spreadsheet'} open hadn't answered when this pane let it go.`)
		if (!barrier.answered) return
		barrier.stopHolding()
		this.#clearHoldTimer()
	}

	/**
	 * Whether a change may be made now (the session's gate): a structural one, while others that may write have the
	 * note open, is agreed with them first (`barrier.ts`), or refused with a notice where it can't be.
	 */
	#agree(before: Spreadsheet, next: Spreadsheet, retry: () => boolean, travel = false): boolean {
		const live = this.#live
		const barrier = this.#barrier
		const op = lineOpBetween(before, next)
		if (!live || live.readOnly || !barrier || !op) return true
		const peers = peersOf(live.awareness)
		if (this.#refused(peers)) return false
		const tab = before.sheets.find(({ sheet }) => sheet === op.sheet)?.name ?? null
		if (!peers.capable.length && !barrier.answered && !this.#waiting) return true
		if (barrier.mine || this.#waiting) {
			// (An undo or redo goes only as the next step, which this one waiting may change: `SheetSession.#travel`.)
			if (travel) new Notice('Oxidian: a change of rows or columns is still waiting for the others to answer, so this undo or redo wasn\'t made. Try again in a moment.')
			else this.#asked.push({ op, tab, retry, travel, landed: [], timer: null })
			return false
		}
		this.#waiting = { op, tab, retry, travel, landed: [], timer: null }
		// (Having answered another's change, this one is asked for once that one arrived, and made through it.)
		if (!barrier.answered) this.#ask()
		return false
	}

	/** Whether a present device that may write doesn't take part (`peersOf`): a structural change is refused, said. */
	#refused(peers: Peers): boolean {
		if (!peers.unable.length) return false
		new Notice(`Oxidian: ${this.file?.basename ?? 'this spreadsheet'} is open somewhere its rows and columns can't be agreed (as text, or in an earlier version of Oxidian), so they can't be changed while it is.`)
		return true
	}

	/** Asks the others present for this device's waiting change (or makes it, nobody being there to ask). */
	#ask() {
		const waiting = this.#waiting
		const live = this.#live
		const barrier = this.#barrier
		// (Not while letting go: it is given up as the pane lets go, `liveLeaving`. Asked, it would wait on the others while
		// this pane holds for what another pane of the note here answered them meanwhile: `#agreedBeforeLeaving`.)
		if (!waiting || waiting.timer || !live || !barrier || barrier.mine || barrier.leaving) return
		const peers = peersOf(live.awareness)
		if (this.#refused(peers)) {
			this.#waiting = null
			this.#next(null)
		} else if (!peers.capable.length) this.#next(this.#tryToMake(waiting))
		else {
			barrier.ask(waiting.op.sheet, peers.capable, Math.random().toString(36).slice(2, 12))
			waiting.timer = setTimeout(() => this.#timedOut(), intentWait)
			// (Every one present had gone quiet: none to wait for.)
			if (this.#barrier?.mine?.ready) this.#makeAgreed()
		}
		live.changed()
	}

	/** This device's change was made (`made`: what it did to the lines) or not: the next one queued goes on, through it. */
	#next(made: LineOp | null) {
		const next = this.#asked.shift()
		if (!next) return
		if (made) for (const waiting of [next, ...this.#asked]) waiting.landed.push(made)
		this.#waiting = next
		// (Having answered another's meanwhile, it is asked for once that one arrived.)
		if (!this.#barrier?.answered) this.#ask()
	}

	/** This device stopped holding for others' changes: its own change, ready or waiting to be asked for, goes on. */
	#proceed() {
		if (this.#barrier?.mine?.ready) this.#makeAgreed()
		else this.#ask()
	}

	/** Every answer to this device's structural change came: it is made now (`#make`), and the others stop holding. */
	#makeAgreed() {
		const waiting = this.#waiting
		if (!waiting || !this.#barrier?.mine) return
		const made = this.#tryToMake(waiting)
		this.#barrier.end(!!made)
		this.#live?.changed()
		this.#next(made)
	}

	/** `#make`; one that throws isn't made, and the person is told: the others, who hold their sends for it, go on. */
	#tryToMake(waiting: Waiting): LineOp | null {
		const before = this.#session.spreadsheet
		const made = reported('Spreadsheet: a change of rows or columns could not be made.', () => this.#make(waiting))
		if (made !== undefined) return made
		const why = waiting.landed.length ? 'someone changed rows or columns of this spreadsheet at the same moment, so ' : ''
		if (this.#session.spreadsheet === before) new Notice(`Oxidian: ${why}your change of rows or columns wasn't made. Try again.`)
		return null
	}

	/**
	 * Makes this device's waiting structural change: as asked, when no other change of rows or columns came
	 * meanwhile; else as it is after those (`transformRuns`, the record the person meant, not the place), or, where
	 * there is no exact way, or its tab is gone, not at all, said.
	 * @returns what it did to the lines, or null when it wasn't made
	 */
	#make(waiting: Waiting): LineOp | null {
		if (waiting.timer) clearTimeout(waiting.timer)
		this.#waiting = null
		const before = this.#session.spreadsheet
		const through = waiting.landed.length ? transformRuns([waiting.op], waiting.landed, false) : null
		const again = through?.[0].length === 1 ? through[0][0] : null
		// (One the others' left where it was is made as asked, on the sheet as it is now: so it keeps all it does
		// beyond the lines, such as the selection after it, or a sort's order read from the values there now.)
		const asAsked = !waiting.landed.length || (!!again && sameLineOp(again, waiting.op))
		// (Its tab may have been deleted elsewhere while they answered: the command it was asked with would look for it. An undo or
		// redo sees that for itself.)
		const gone = !waiting.travel && !hasSheet(before, waiting.op.sheet)
		const made = gone ? false : asAsked ? waiting.retry() : !waiting.travel && !!again && this.#session.apply((s) => madeBy(replayOp(s, again), s, again), {}, false)
		// (An undo or redo gone as asked that couldn't be says why itself: `SheetSession.#travel`. Her own deleting of the tab
		// needs no word.)
		if (gone) {
			if (waiting.tab !== null) new Notice(`Oxidian: The tab “${waiting.tab}” was deleted elsewhere, so your change of its rows or columns wasn't made.`)
		} else if (!made && !(waiting.travel && asAsked)) new Notice('Oxidian: someone changed rows or columns of this spreadsheet at the same moment, so your change of rows or columns wasn\'t made. Try again.')
		const op = made ? lineOpBetween(before, this.#session.spreadsheet) : null
		// (Lines named lost before it, held back while holding, were named as the text had them then.)
		if (op && this.#lost.length) this.#lostThroughOps([op], before)
		return op
	}

	/**
	 * No answer came in time (`intentWait`) from some present: they are taken as away (`Barrier.silence`), as an
	 * offline device is, and the change is made without them (what they typed meets it later: `own-changes.ts`).
	 */
	#timedOut() {
		const barrier = this.#barrier
		const waiting = this.#waiting
		if (!waiting || !barrier?.mine) return
		// (Heard from lately: there, only slow. Made without it, what it sent before it knew of the change would race it,
		// through the fallback's known misses: refused instead, and said.)
		const awareness = this.#live?.awareness
		if (barrier.unanswered.some((client) => Date.now() - (awareness?.meta.get(client)?.lastUpdated ?? 0) < awayAfter)) {
			this.#waiting = null
			barrier.end(false)
			new Notice(`Oxidian: your ${waiting.travel ? 'undo or redo' : 'change of rows or columns'} wasn't made: someone with ${this.file?.basename ?? 'the spreadsheet'} open didn't answer in time. Try again in about 20 seconds.`)
			this.#live?.changed()
			this.#next(null)
			return
		}
		const quiet = barrier.silence()
		console.warn(`[Oxidian] ${this.file?.path}: ${quiet.length} device(s) with it open didn't answer in time; a change of rows or columns is made without them`)
		// (Holding for another's change, it is made once that one arrived: `#proceed`.)
		if (!barrier.answered) this.#makeAgreed()
	}

	/** The change this device held its sends for never came (its author went away): it sends again, and goes on. */
	#endHolding() {
		this.#holdTimer = null
		if (!this.#barrier?.answered) return
		console.warn(`[Oxidian] ${this.file?.path}: a change of rows or columns another device asked for never came; sending again`)
		this.#barrier.stopHolding()
		// (Settled first: a closing pane takes on what another pane of the note here answered meanwhile before it sends,
		// `#agreedBeforeLeaving`, as the wait's end comes before the send scheduled here.)
		this.#settled()
		this.#proceed()
		this.#live?.changed()
	}

	#clearHoldTimer() {
		if (this.#holdTimer) clearTimeout(this.#holdTimer)
		this.#holdTimer = null
	}

	/** Takes part in the agreement while bound live (or stops): advertised in the note's awareness, which is watched. */
	#joinAgreement(link: LiveLink | null) {
		this.#unwatchPeers?.()
		this.#unwatchPeers = null
		if (this.#waiting?.timer) clearTimeout(this.#waiting.timer)
		this.#waiting = null
		this.#asked = []
		this.#clearHoldTimer()
		this.#barrier = null
		if (!link) return
		const barrier = (this.#barrier = new Barrier(link.awareness.clientID, deviceAnswers(link.awareness)))
		// Bound while another pane of the note here holds: this one holds for the same changes (see `barrier.ts`).
		if (barrier.adopt()) this.#startHoldTimer()
		this.#advertise(link)
		// One that left isn't waited for (its edits meet the change later, as before): see `barrier.ts`.
		const onChange = () => {
			if (this.#barrier?.mine && this.#barrier.present(peersOf(link.awareness).capable) && !this.#barrier.answered) this.#makeAgreed()
		}
		link.awareness.on('change', onChange)
		this.#unwatchPeers = () => {
			link.awareness.off('change', onChange)
			link.awareness.setLocalStateField(sheetLiveField, null)
		}
	}

	/** Tells the others with the note open that this view takes part, and whether it may write (`peersOf`). */
	#advertise(link: LiveLink) {
		const state: SheetLiveState = { barrier: 1, writes: !link.readOnly }
		link.awareness.setLocalStateField(sheetLiveField, state)
	}

	liveAttach(link: LiveLink | null): void {
		// The same note's link again (its level came, or changed): what is under way goes on, and the others never see
		// this view drop out (`sheetLive` written over, not cleared first).
		if (link && this.#live && link.awareness === this.#live.awareness) {
			this.#live = link
			this.#session.live = link
			this.#advertise(link)
			return
		}
		this.#leaves()
		const sent = this.#allSent
		this.#opsSinceWrite = []
		this.#lost = []
		this.#lostIn = []
		this.#own.recovering = false
		if (this.#held) clearTimeout(this.#held.timer)
		// (Bound afresh, or let go: what was held is in the live document, which a binding hands over whole.)
		this.#held = null
		this.#live = link
		this.#boundTo = link && this.file
		if (link) this.#joins(link)
		this.#session.live = link
		this.#joinAgreement(link)
		this.#settled()
		// (Bound afresh, or let go: nothing made before races what comes now.)
		this.#own.reset(this.#session.spreadsheet)
		if (link) return
		this.#notSaved.tell('live', false)
		// (Closing, all of it sent: the note has it, and sync writes that to the file.)
		if (this.#leaving && sent) return void (this.#pending = false)
		// Back to the disk as the base: whatever differs from it is saved.
		this.#onDisk = this.#diskText
		this.#pending = this.#dirty || this.data !== this.#diskText
		if (this.#pending) this.requestSave()
	}

	/** Writes the spreadsheet (and its values section, made afresh) into the note's text, when it changed. */
	#writeData() {
		if (!this.#dirty) return
		const spreadsheet = this.#session.spreadsheet
		const written = writeSheetWithValues(this.data, spreadsheet, this.#session.workbook)
		if (!this.#live) {
			this.data = written
			// (Only once written: a write that throws leaves the change unsaved, for the next save to write.)
			this.#dirty = false
			return
		}
		// (In the order the text has its lines, keeping own ones the parser passed over: see the section note.)
		const live = writtenLive(this.data, written, (line) => this.#own.ownLineNow(line))
		this.data = live.text
		this.#own.wrote()
		this.#dirty = false
		// (Their authors are told: the entries go with the next send, this one's text being taken already.)
		const ops = this.#opsSinceWrite.splice(0)
		if (live.dropped.length) {
			const held = this.#lost.splice(0)
			this.#lost.push(...live.dropped)
			this.#lostThroughOps(ops, spreadsheet)
			this.#lost.unshift(...held)
			this.#live?.changed()
		}
		if (!live.reread) return
		// An own value took a record's place: shown, and the values section written again from it.
		const read = readSheetNote(this.data).spreadsheet
		this.#dirty = true
		this.#session.load(read, false, { own: true })
		this.#own.seen(this.#session.spreadsheet)
		this.#writeData()
	}


	/**
	 * The note changed on disk while open (sync, another pane, a hand edit as Markdown). Replaces Obsidian's
	 * own handling, which merges unsaved text letter by letter. Without unsaved changes here, the new text is
	 * shown; with them, the two spreadsheets are merged cell by cell and the values section written afresh.
	 */
	onModify(file: TFile) {
		if (!this.file || file.path !== this.file.path) return
		// Also our own save's write, and a change landing while we save: looked at once the save is done
		// (our own then matches `#onDisk`), where skipping them during a save lost the other device's change.
		this.#toRead++
		this.#serial(() => this.#fileChanged(file))
			.catch((error: unknown) => {
				this.#notSaved.tell('file', true)
				console.error(`[Oxidian] Spreadsheet: could not take in ${file.path} after it changed. ${kindAndPlace(error)}`)
			})
			.finally(() => this.#toRead--)
	}

	/**
	 * Takes in what changed in the file. Where that fails, the next save tries again before it writes, and writes nothing
	 * if it fails too.
	 * → GOTCHA: before, one error here was all it took for the next save to write over what somebody else had saved.
	 */
	async #fileChanged(file: TFile) {
		this.#unread = true
		await (this.#bound ? this.#diskChange(file) : this.#outsideChange(file))
		this.#unread = false
		this.#notSaved.tell('file', false)
	}

	async #outsideChange(file: TFile) {
		if (this.file?.path !== file.path) return
		const text = await this.#read(file)
		const theirs = await this.#ofLast(file, text, this.#diskText)
		// The pane may have moved to another note while reading.
		if (this.file?.path !== file.path) return
		// (Or have been bound live: its text is the base then.)
		if (this.#bound) return this.#diskChange(file)
		this.#writeData()
		if (text !== this.data && text !== this.#onDisk) {
			this.#takeIn(theirs)
		}
		if (theirs !== text) this.#dirty = true
		this.#nowOnDisk(text)
		this.#onDisk = text
		this.#pending = this.#dirty || this.data !== text
		if (this.#pending) this.requestSave()
		if (theirs !== text) this.#saveAtOnce()
	}

	/**
	 * The file lacks what came since a program had read it: saved next, with its values made afresh.
	 * → KEY: not two seconds later, as anything else is. A program that reads it in between has it without that again, and what it then writes counts.
	 */
	#saveAtOnce() {
		// RECOVER: `#saveNow` tells of what goes wrong, and the save that is asked for tries again.
		void this.save().catch(() => this.requestSave())
	}

	/** What a file holds that changed on disk. */
	#read(file: TFile): Promise<string> {
		return readFilled(() => this.app.vault.read(file), this.#diskText)
	}

	/** What another program saved, as if it had read what the file held last (`NoteFiles.ofLast`). */
	async #ofLast(file: TFile, now: string, last: string): Promise<string> {
		const files = noteFilesOf(this.plugin)
		if (!files || now === last) return now
		return files.ofLast(file.path, now, last, (from, last, lastWins) =>
			mergeAround(from, last, now, () => {
				const [base, ...sides] = [from, ...(lastWins ? [last, now] : [now, last])].map((text) => readSheetNote(text).spreadsheet)
				const { spreadsheet } = mergeSheets(base, sides[0], sides[1])
				return (text) => writeSheetNote(text, spreadsheet, noValues)
			})
		)
	}

	/**
	 * Bound live, the file changed on disk. Mostly Obsidian's own save coming back (possibly older than what
	 * arrived live since): ignored. A real edit from elsewhere (the properties sidebar, another app) is merged
	 * against the disk's previous text and sent on, as a local change.
	 */
	async #diskChange(file: TFile): Promise<void> {
		const [note, turns] = [this.#bound?.awareness, this.#bound ? turnsOf(this.#bound.awareness) : 0]
		/** Whether another pane of the note saved, or took something in, since this began: what was read may be older than that. */
		const outdated = () => !!note && this.#bound?.awareness === note && turnsOf(note) !== turns
		const asked = this.#live
		const text = await this.#read(file)
		// (Another file may have been put there, of which nothing goes to the others from here. Also where another pane asked meanwhile, and all were let go of.)
		if (text !== this.#diskText && (await asked?.mayTakeIn?.(text, this.#diskText)) === false) {
			// (What was made here is in the note, which was let go of, and doesn't go into that file as well. Only what the note lacks does.)
			this.#writeData()
			this.#onDisk = this.#agreed
			this.#pending = this.data !== this.#agreed
			return this.#outsideChange(file)
		}
		const bound = this.#bound
		if (this.file?.path !== file.path) return
		// (Let go of meanwhile, as a pane closed right after it opened: the file is the base again. Passed over, the last save took it out.)
		if (!bound) return this.#outsideChange(file)
		if (outdated()) return this.#diskChange(file)
		this.#writeData()
		// (Read before: Obsidian telling of one change again, or this view's own save. Taken in once.)
		if (text === this.#diskText && !newerHere(bound.awareness, this)) return
		// Merged against what the file changed from, as this device saw it (`changedFrom`): a save of another pane of the
		// note here, coming back, is no outside edit. What that pane holds back while holding for another device's change,
		// taken in here as one, would be sent from here at the cells' places before that change, beside other records;
		// that pane sends it itself, moved with the change.
		const base = changedFrom(bound.awareness, text, this.#diskText)
		if (base === text || text === this.data || text === this.#onDisk) {
			tookHere(bound.awareness, this, text)
			return this.#nowOnDisk(text)
		}
		const theirs = await this.#ofLast(file, text, base)
		if (this.file?.path !== file.path) return
		if (outdated()) return this.#diskChange(file)
		// (Let go of meanwhile: the file is the base again.)
		const live = this.#bound
		if (!live) return this.#outsideChange(file)
		this.#writeData()
		if (live.readOnly) {
			this.#nowOnDisk(text)
			tookHere(live.awareness, this, text)
			// A reader's change (the properties sidebar) can't be sent (the server refuses a reader's edits): said
			// now, rather than lost without a word later.
			new Notice(`Oxidian: you can only read ${file.basename}, so this change to it isn't kept.`)
			return
		}
		this.#putIn(live, base, theirs, theirs !== text)
		if (theirs !== text) this.#saveAtOnce()
		this.#nowOnDisk(text)
		tookHere(live.awareness, this, text)
	}

	/** Puts into the live note what the file held in between, which another pane had taken in and this one has written over. */
	#takeMissed() {
		const [missed, live] = [this.#missed, this.#bound]
		this.#missed = null
		if (!missed || !live || live.readOnly) return
		this.#putIn(live, missed.from, missed.now, true)
		this.requestSave()
	}

	/**
	 * Merges what somebody made of `base`, `theirs`, into the live note as a change from here.
	 * @param afresh - the values that go with it aren't in the file as they should be
	 */
	#putIn(live: LiveLink, base: string, theirs: string, afresh: boolean) {
		this.#writeData()
		// Lines changed on both sides: the sheet merged cell by cell, the rest of the note line by line.
		let sheet: Spreadsheet | null = null
		const data = mergeAround(base, this.data, theirs, () => {
			const merged = (sheet = mergeSheets(readSheetNote(base).spreadsheet, this.#session.spreadsheet, readSheetNote(theirs).spreadsheet).spreadsheet)
			return (text) => writeSheetNote(text, merged, noValues)
		})
		const next = sheet ?? readSheetNote(data).spreadsheet
		if (serializeSheet(next) !== serializeSheet(this.#session.spreadsheet)) this.#session.load(next, false)
		this.data = data
		if (sheet || afresh) this.#dirty = true
		this.#own.seen(this.#session.spreadsheet)
		this.#pending = true
		live.changed()
		reported(notWritten, () => this.#writeData())
		reported('Spreadsheet: its comments could not be followed.', () => this.#comments?.textChanged())
	}

	/** Whether everything this view has is in the live note. */
	get #allSent(): boolean {
		return !!this.#live && !this.#dirty && this.data === this.#onDisk
	}

	/** Whether everything this view has is in the file as it last saved or read it: a save would write nothing. */
	get #allInFile(): boolean {
		return !this.#dirty && this.data === (this as unknown as { lastSavedData?: string }).lastSavedData
	}

	/** The file holds `text`, which this view has taken in: the next change of it is told from that. */
	#nowOnDisk(text: string) {
		;(this as unknown as { lastSavedData?: string }).lastSavedData = text
		this.#fileHolds(text)
	}

	/** The file holds `text`, as far as this view knows. */
	#fileHolds(text: string) {
		this.#diskText = text
		this.#lately = [...this.#lately, text].slice(-keptTexts)
	}

	/**
	 * Takes in another version of the note (`text`, read from disk or arrived live), merging it cell by cell
	 * with changes here not saved (or sent) yet; `text` becomes the base. Call with `data` written.
	 * @param arrived - other devices' structural changes that came with it (live): this device's own edits they raced
	 *   follow their records, written here and sent on as this device's change (`own-changes.ts`)
	 * → KEY: all of it or none: what may throw comes before the text and its base are set, or is reported after. With the
	 *   text set and the sheet not, the next change here wrote the old sheet over what others had typed.
	 */
	#takeIn(text: string, arrived?: readonly LiveArrival[]) {
		this.#noticeHandEditedValues(text)
		const session = this.#session
		const ours = session.spreadsheet
		const fix = arrived ? this.#own.arrived(arrived, text) : null
		const theirs = fix?.theirs ?? readSheetNote(text).spreadsheet
		let next = theirs
		let data = text
		let dirty = false
		const lost: string[] = []
		if (this.#pending) {
			const merged = mergeSheets(readSheetNote(this.#onDisk).spreadsheet, ours, theirs)
			if (merged.conflicts.length) console.warn(`[Oxidian] ${this.file?.path}: kept this device's version of ${merged.conflicts.length} cell(s) or sheet(s) also changed elsewhere`)
			// (Bound live, the other value's author is told: it goes out with the send that writes ours over it.)
			if (this.#live) lost.push(...lostCells(merged.conflicts, theirs))
			next = merged.spreadsheet
			// (What changed here around the sheet, not sent yet, is kept: a property or prose edited on disk while this view
			// holds its sends, or a comment written. The sheet itself is merged above, and written into it next.)
			const around = mergeAroundSheet(this.#onDisk, this.data, text)
			if (around.lost.length) new Notice(`Oxidian: in ${this.file?.basename ?? 'this spreadsheet'}, ${around.lost.map((what) => (what.startsWith('property ') || what === 'what you wrote around the sheet' ? what : `“${what}”`)).join(', ')} ${around.lost.length > 1 ? 'were' : 'was'} changed here and elsewhere at the same moment: the other change was kept, and yours wasn't.`)
			if (around.overruled.length) new Notice(`Oxidian: in ${this.file?.basename ?? 'this spreadsheet'}, you removed ${around.overruled.map((line) => `“${line}”`).join(', ')}, but ${around.overruled.length > 1 ? 'they were' : 'it was'} changed elsewhere at the same moment, so the change was kept.`)
			data = around.text
			dirty = true
		}
		if (fix) {
			const placed = this.#own.place(fix, next)
			next = placed.spreadsheet
			// (One saying typed text wasn't saved offers that text to copy, and stays until dismissed: `sheetNotice`.)
			for (const { message, copy } of placed.notices) sheetNotice(message, { copy })
			// What this device shows now differs from the note's text: it goes out as this device's change.
			dirty = true
		}
		const ops = (arrived ?? []).map((one) => one.op).filter(isSheetOp)
		// Only frontmatter or text around the sheet changed (such as the saved `variables`, or a comment
		// thread's lines): the sheet and its undo history stay as they are. (Not so for a change of rows or columns: of
		// empty ones, it changes no text, yet may move what an undo would write.)
		if (ops.length || serializeSheet(next) !== serializeSheet(ours)) session.load(next, false, { ops })
		this.data = data
		this.#onDisk = text
		this.#lost.push(...lost)
		if (dirty) {
			this.#dirty = true
			this.#pending = true
			this.requestSave()
		}
		this.#own.seen(session.spreadsheet)
		// (Not written, it is still to be: the next send or save tries again, and says so.)
		reported(notWritten, () => this.#writeData())
		reported('Spreadsheet: its comments could not be followed.', () => this.#comments?.textChanged())
	}

	/**
	 * A save while holding for another device's change (`barrier.ts`) writes the cells typed meanwhile where they are
	 * before that change, which may move their records. Obsidian quitting leaves just that on disk (it saves the view
	 * and unbinds nothing), and sync merges it into the note on the next start, beside whatever record then took those
	 * places. So the cells are remembered until a save made outside a hold, and the next run's opening of the note
	 * names them (`#tellHeldAtSave`).
	 */
	#heldAtSave(written: string) {
		const fileId = this.#live?.fileId
		if (!fileId || !this.#holds()) return
		const cells = this.#typedSince(this.#held?.base ?? this.#agreed, written)
		if (!cells.length) return
		this.app.saveLocalStorage(heldKey, { ...heldSaves(this.app), [fileId]: { run: thisRun, name: this.file?.basename ?? fileId, cells } })
		this.#heldRecorded = fileId
	}

	/**
	 * The cells `text` holds that `base` doesn't (`Sheet!A1`): what this device typed since `base`. Holding for
	 * another's change, that is the text last agreed, which each arrival moves on as it is taken in; holding for a
	 * race's answer, its own text as the hold began (what arrived meanwhile isn't taken in).
	 */
	#typedSince(base: string, text: string): string[] {
		const sheets = readSheetNote(text).spreadsheet
		const agreed = new Map(readSheetNote(base).spreadsheet.cells.map((cell) => [`${cell.sheet}!${cell.cell}`, cell.input]))
		const name = (sheet: string) => sheets.sheets.find((one) => one.sheet === sheet)?.name ?? sheet
		return sheets.cells.filter((cell) => agreed.get(`${cell.sheet}!${cell.cell}`) !== cell.input).map((cell) => `${name(cell.sheet)}!${cell.cell}`)
	}

	/** The hold ended here: what `#heldAtSave` recorded is forgotten (this device saves the note as agreed from now). */
	#forgetHeldAtSave() {
		if (!this.#heldRecorded) return
		const all = heldSaves(this.app)
		delete all[this.#heldRecorded]
		this.app.saveLocalStorage(heldKey, Object.keys(all).length ? all : null)
		this.#heldRecorded = null
	}

	/** The values table was edited by hand (the block wasn't): it will be written afresh, and the first time that happens, a notice says so. */
	#noticeHandEditedValues(text: string) {
		const section = (t: string) => plainBreaks(new RegExp(valuesSectionPattern.source).exec(t)?.[0] ?? '')
		const block = (t: string) => readSheetNote(t).block?.source ?? ''
		if (section(text) === section(this.#onDisk) || block(text) !== block(this.#onDisk)) return
		if (this.app.loadLocalStorage(valuesNoticeKey)) return
		// (By nobody's hand: as this sheet's cells make it, or brought along by a program that had read it a moment before.)
		const made = reported('Spreadsheet: its values could not be compared with a table that was changed.', () => sheetValuesSection(this.#session.spreadsheet, this.#session.workbook))
		if (made === undefined || made === section(text) || this.#lately.some((one) => section(one) === section(text))) return
		this.app.saveLocalStorage(valuesNoticeKey, true)
		new Notice('Oxidian: the values table in a spreadsheet note is written from the sheet. Changes to it are replaced the next time the sheet is saved; edit the sheet instead.', 10_000)
	}

	/** Values from elsewhere (other notes, variables) may have changed: formulas reading them, and cell texts with `{{…}}`, follow. */
	#refreshValues = debounce(
		() => {
			this.#session.refreshExternal()
			this.#session.markdown.clearValues()
		},
		300,
		true
	)

	#applyOptions() {
		this.#session.options = sheetOptionsFrom(this.plugin.settings.data, appLocale())
	}

	/** A cell's text rendered by Obsidian (links, tags, emphasis, `{{…}}` values), into an element kept detached. */
	#renderMarkdown(text: string): RenderedMarkdown {
		const component = new Component()
		component.load()
		const { el, done } = renderCellMarkdown(this.app, text, this.file?.path ?? '', component)
		return { el, done, dispose: () => component.unload() }
	}

	/** A tab was renamed: links to it (`[[Budget#Old]]`) and cell references (`{{Budget:'Old'!A1}}`) in other notes follow. */
	async #sheetRenamed(from: string, to: string) {
		if (this.file) await followSheetRename(this.app, this.file, from, to, renameNotice)
	}
}
