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
	→ KEY: comment threads live in the note's comments section and are written by `writeComments`, in turn
	  with saves (`#serial`): unsaved cell changes go out in their own save first, so a reply is never held
	  back by them; only a thread's anchor (created or deleted) is saved together with its lines.
	→ KEY: bound live, structural changes made here go out beside the text (`liveOps`), and those another
	  device made at the same moment as this device's own edits move the edits to their records when they
	  arrive (`#takeIn` → `own-changes.ts`), before the merged text is shown.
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
import type OxidianPlugin from '../../main'
import { renderProperties } from '../../shared/properties'
import { frameEmbedLink } from '../drawings/host-helpers'
import { syncOf, watchSync } from '../../shared/sync-notice'
import { refreshLiveViews, type LiveArrival, type LiveHost, type LiveLink } from '../../shared/live-view'
import { merge3 } from '@oxidian/content'
import { renameNotice } from '../drawings/rename-notice'
import { renderCellMarkdown } from './cell-markdown'
import { resolveEmbedTarget } from './embed-target'
import { findSheetBlocks, readSheetNote, serializeSheet, sheetProperty, valuesSectionPattern, writtenLive } from './format'
import { applyEdits, endsInsideCodeFence } from '@oxidian/comments/section'
import { SheetComments, type SheetCommentWrite } from './comment-host'
import { mergeSheets } from './merge'
import type { Spreadsheet } from './model'
import { mountSheet } from './mount'
import { OwnChanges } from './own-changes'
import type { RaceAnswer, SheetOp } from './sheet-ops'
import { writeSheetWithValues } from './note-values'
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
import type { SheetCells } from './cells-service'
import { loadSheetView, saveSheetView } from './view-store'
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
	/** Bound to the note's live document by sync, or null. */
	#live: LiveLink | null = null
	/** The spreadsheet changed since `data` was last written from it. */
	#dirty = false
	/** A link's subpath that arrived before its note was read (`setEphemeralState`), with that note's path (null: not known yet). */
	#pendingSubpath: { path: string | null; subpath: string } | null = null
	/** The last save or outside change under way; the next one waits for it (`#serial`). */
	#queue: Promise<unknown> = Promise.resolve()
	/** The comments on the cells, once the view is open and comments are set up (`comment-host.ts`). */
	#comments: SheetComments | null = null
	#detachComments: (() => void) | null = null
	/** This device's recent edits and structural changes while bound live, for other devices' changes to move (`own-changes.ts`). */
	readonly #own = new OwnChanges()
	/** What arrived live since this device's structural change won a race, held until the loser's answer comes. */
	#held: Held | null = null

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: OxidianPlugin,
		private cells: SheetCells,
		private modes: SheetViewModes
	) {
		super(leaf)
		const path = () => this.file?.path ?? ''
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
				notify: (message) => new Notice(message.startsWith('Oxidian') ? message : `Oxidian: ${message}`),
				app: this.app
			},
			(next) => this.#changed(next)
		)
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
	}

	async onUnloadFile(file: TFile) {
		// What is being typed belongs in the save Obsidian makes now.
		this.#session.commitEdit(null)
		await super.onUnloadFile(file)
	}

	async onClose() {
		this.#unmount?.()
		this.#unmount = null
		this.#detachComments?.()
		this.#detachComments = null
		this.#session.markdown.clear()
		// Obsidian's own close makes the last save (`loadFile(null)` → `onUnloadFile`, which commits what is
		// being typed, → `save(true)`): without it, finished edits waited for the 2 s timer and quitting lost them.
		await super.onClose()
	}

	getViewData(): string {
		this.#writeData()
		return this.data
	}

	setViewData(data: string, clear: boolean): void {
		this.data = data
		this.#onDisk = data
		this.#diskText = data
		this.#pending = false
		this.#dirty = false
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
		this.#session.file = null
		this.#session.path = null
		this.#comments?.textChanged()
		refreshLiveViews(this.plugin)
	}

	async save(clear?: boolean) {
		await this.#serial(() => this.#saveNow(clear))
	}

	/** Saves now; only from inside `#serial`. */
	async #saveNow(clear?: boolean) {
		this.#writeData()
		// Obsidian writes the text as it is now; changes made while that write is under way are still unsaved.
		const written = this.data
		// Bound live, text written straight into `data` (comments) goes to the live document too.
		if (this.#live && written !== this.#onDisk) {
			this.#pending = true
			this.#live.changed()
		}
		await super.save(clear)
		this.#diskText = written
		if (!this.#live) {
			this.#onDisk = written
			this.#pending = this.#dirty || this.data !== written
		}
		this.#comments?.textChanged()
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
		if (this.#live && !this.#live.readOnly) this.#own.changed(next)
		this.#dirty = true
		this.#pending = true
		this.requestSave()
		this.#live?.changed()
	}

	// ── Bound live (LiveHost) ──

	liveFile(): string | null {
		return this.file && this.#session.file === this.file.path ? this.file.path : null
	}

	liveText(): string {
		this.#writeData()
		return this.data
	}

	liveIncoming(text: string, arrived?: readonly LiveArrival[]): boolean {
		this.#writeData()
		const won = !!arrived && this.#own.wins(arrived, text)
		if (won && !this.#held) this.#held = { text, arrived: [], timer: setTimeout(() => this.#stopHolding(), maxAnswerWait) }
		const held = this.#held
		if (!held) return this.#incoming(text, arrived)
		held.text = text
		held.arrived.push(...(arrived ?? []))
		return this.#own.answered(arrived ?? []) ? this.#release(held) : false
	}

	liveHeld(): boolean {
		return this.#held !== null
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
		this.#writeData()
		if (this.data !== held.text) this.#pending = true
		return this.#pending
	}

	/** No answer came (the loser went away): what arrived is shown as it is, as without the changes beside it. */
	#stopHolding() {
		const held = this.#held
		if (!held) return
		console.warn(`[Oxidian] ${this.file?.path}: no answer came from another device to a change of rows or columns at the same moment; showing the note as merged`)
		this.#own.stopWaiting()
		this.#writeData()
		if (this.#release(held)) this.#live?.changed()
	}

	/** Another device's text taken in (see `liveIncoming`): whether this device still has changes it lacks. */
	#incoming(text: string, arrived?: readonly LiveArrival[]): boolean {
		if (text === this.data) {
			this.#onDisk = text
			this.#pending = false
			// (Another device's structural changes may still move this device's own edits.)
			if (!arrived) return false
		}
		if (text !== this.#onDisk || arrived) {
			this.#takeIn(text, arrived)
			// The disk follows (other notes read its values), though nothing here changed.
			this.requestSave()
		}
		return this.#pending
	}

	liveSent(text: string): void {
		this.#onDisk = text
		this.#pending = this.#dirty
		this.#own.sent()
	}

	liveOps(): (SheetOp | RaceAnswer)[] {
		return this.#own.take()
	}

	liveAttach(link: LiveLink | null): void {
		if (this.#held) clearTimeout(this.#held.timer)
		// (Bound afresh, or let go: what was held is in the live document, which a binding hands over whole.)
		this.#held = null
		this.#live = link
		this.#session.live = link
		// (Bound afresh, or let go: nothing made before races what comes now.)
		this.#own.reset(this.#session.spreadsheet)
		if (link) return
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
		if (!live.reread) return
		// An own value took a record's place: shown, and the values section written again from it.
		const read = readSheetNote(this.data).spreadsheet
		this.#session.load(read, false)
		this.#own.seen(this.#session.spreadsheet)
		this.#dirty = true
		this.#writeData()
	}


	/**
	 * The note changed on disk while open (sync, another pane, a hand edit as Markdown). Replaces Obsidian's
	 * own handling, which merges unsaved text letter by letter. Without unsaved changes here, the new text is
	 * shown; with them, the two spreadsheets are merged cell by cell and the values section written afresh.
	 */
	onModify(file: TFile) {
		if (!this.file || file.path !== this.file.path) return
		if (this.#live) {
			this.#serial(() => this.#diskChange(file)).catch((error: unknown) => console.error(`[Oxidian] Spreadsheet: could not read ${file.path} after it changed`, error))
			return
		}
		// Also our own save's write, and a change landing while we save: looked at once the save is done
		// (our own then matches `#onDisk`), where skipping them during a save lost the other device's change.
		this.#serial(() => this.#outsideChange(file)).catch((error: unknown) => console.error(`[Oxidian] Spreadsheet: could not read ${file.path} after it changed`, error))
	}

	async #outsideChange(file: TFile) {
		if (this.file?.path !== file.path) return
		const text = await this.app.vault.read(file)
		// The pane may have moved to another note while reading.
		if (this.file?.path !== file.path) return
		this.#writeData()
		if (text === this.data || text === this.#onDisk) return
		;(this as unknown as { lastSavedData?: string }).lastSavedData = text
		this.#diskText = text
		this.#takeIn(text)
	}

	/**
	 * Bound live, the file changed on disk. Mostly Obsidian's own save coming back (possibly older than what
	 * arrived live since): ignored. A real edit from elsewhere (the properties sidebar, another app) is merged
	 * against the disk's previous text and sent on, as a local change.
	 */
	async #diskChange(file: TFile) {
		const text = await this.app.vault.read(file)
		const live = this.#live
		if (!live || this.file?.path !== file.path) return
		this.#writeData()
		if (text === this.#diskText || text === this.data || text === this.#onDisk) return
		const base = this.#diskText
		this.#diskText = text
		;(this as unknown as { lastSavedData?: string }).lastSavedData = text
		if (live.readOnly) {
			// A reader's change (the properties sidebar) can't be sent (the server refuses a reader's edits): said
			// now, rather than lost without a word later.
			new Notice(`Oxidian: you can only read ${file.basename}, so this change to it isn't kept.`)
			return
		}
		const merged = merge3(base, this.data, text)
		if ('text' in merged) {
			const next = readSheetNote(merged.text).spreadsheet
			this.data = merged.text
			if (serializeSheet(next) !== serializeSheet(this.#session.spreadsheet)) this.#session.load(next, false)
		} else {
			// Lines changed on both sides: the sheet merged cell by cell, the rest of the note as the disk has it.
			const sheet = mergeSheets(readSheetNote(base).spreadsheet, this.#session.spreadsheet, readSheetNote(text).spreadsheet)
			this.data = text
			this.#session.load(sheet.spreadsheet, false)
			this.#dirty = true
			this.#writeData()
		}
		this.#own.seen(this.#session.spreadsheet)
		this.#pending = true
		this.#comments?.textChanged()
		live.changed()
	}

	/**
	 * Takes in another version of the note (`text`, read from disk or arrived live), merging it cell by cell
	 * with changes here not saved (or sent) yet; `text` becomes the base. Call with `data` written.
	 * @param arrived - other devices' structural changes that came with it (live): this device's own edits they raced
	 *   follow their records, written here and sent on as this device's change (`own-changes.ts`)
	 */
	#takeIn(text: string, arrived?: readonly LiveArrival[]) {
		this.#noticeHandEditedValues(text)
		const session = this.#session
		const ours = session.spreadsheet
		const fix = arrived ? this.#own.arrived(arrived, text) : null
		const theirs = fix?.theirs ?? readSheetNote(text).spreadsheet
		let next: Spreadsheet
		if (!this.#pending) {
			next = theirs
			this.data = text
		} else {
			const merged = mergeSheets(readSheetNote(this.#onDisk).spreadsheet, ours, theirs)
			if (merged.conflicts.length) console.warn(`[Oxidian] ${this.file?.path}: kept this device's version of ${merged.conflicts.length} cell(s) or sheet(s) also changed elsewhere`)
			next = merged.spreadsheet
			this.data = text
			this.#dirty = true
			this.requestSave()
		}
		if (fix) {
			const placed = this.#own.place(fix, next)
			next = placed.spreadsheet
			for (const message of placed.notices) new Notice(`Oxidian: ${message}`)
			// What this device shows now differs from the note's text: it goes out as this device's change.
			this.#dirty = true
			this.#pending = true
			this.requestSave()
		}
		this.#onDisk = text
		// Only frontmatter or text around the sheet changed (such as the saved `variables`, or a comment
		// thread's lines): the sheet and its undo history stay as they are.
		if (serializeSheet(next) !== serializeSheet(ours)) session.load(next, false)
		this.#own.seen(session.spreadsheet)
		if (this.#dirty) this.#writeData()
		this.#comments?.textChanged()
	}

	/** The values table was edited by hand (the block wasn't): it will be written afresh, and the first time that happens, a notice says so. */
	#noticeHandEditedValues(text: string) {
		const section = (t: string) => new RegExp(valuesSectionPattern.source).exec(t)?.[0] ?? ''
		const block = (t: string) => readSheetNote(t).block?.source ?? ''
		if (section(text) === section(this.#onDisk) || block(text) !== block(this.#onDisk)) return
		if (this.app.loadLocalStorage(valuesNoticeKey)) return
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
