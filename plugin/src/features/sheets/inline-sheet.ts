/*
	──────────────────────────────
	   Spreadsheets inside notes
	──────────────────────────────
	`![[Budget]]` embeds and `oxidian-sheet` blocks in any note, mirroring drawings' `inline.ts`:

	- `InlineSheet` shows a spreadsheet read-only (the same grid as the sheet view, so it looks exactly
	  like the sheet) and turns into the full editor in place on a double-click or the pencil; Done or
	  Escape goes back.
	- `SheetEmbed` replaces Obsidian's embed of a spreadsheet note: a sheet, a range, a named range, a
	  chart, or (anything else) the heading or block of the note's text (`embed-target.ts` decides). It
	  saves into the note 1.5 s after a change, merged with what's on disk then (`mergeSheets`).
	- `BlockSheet` is the `oxidian-sheet` code block processor. It saves on Done, through the open editor
	  (only the changed stretch, so undo is kept) or `vault.process`; a block inside a callout or quote
	  can't be found again, so editing it is refused with a message.

	→ KEY: the session's spreadsheet is replaced on reload only when it really changed and nothing here
	  is unsaved, so a values-only refresh (another note changed) never ends the undo history.
	→ NOTE: embeds and blocks reload on every metadata change anywhere; the spreadsheet's text is parsed
	  only when it differs from the text last loaded (`SheetSource.load`'s `key`), else only formulas
	  reading other notes are calculated again. Parsing and comparing a 50,000-cell embed took ~200 ms.
	→ GOTCHA: while editing, events stop at the container: Live Preview would otherwise select the embed,
	  and CodeMirror would take the keys.
	→ NOTE: comments on the cells show here too (`comment-host.ts`), their threads in the comments section of
	  the note holding the spreadsheet (the embedded note, or the note holding the block). New comments are
	  placed while editing in place. In an embed the lines go first, outside the note's undo (through its open
	  editor, or on disk: `comments/hosts/note-comments.ts`), then the cells' own save. In a block a new or
	  deleted thread's cell and lines are ONE write, one undo step of the note, and the block Live Preview
	  draws anew goes on editing with the card open (`comments/hosts/block-redraw.ts`).
*/

import { Component, debounce, MarkdownRenderChild, MarkdownRenderer, Menu, Notice, Scope, setIcon, type App, type MarkdownPostProcessorContext, type TFile } from 'obsidian'
import { sheetNotice } from './sheet-notice'
import { mount, unmount, flushSync } from 'svelte'
import type OxidianPlugin from '../../main'
import { changedRange, lineOffset } from '../drawings/format'
import { frameEmbedLink } from '../drawings/host-helpers'
import { renameNotice } from '../drawings/rename-notice'
import type { CellRange } from './address'
import { renderCellMarkdown } from './cell-markdown'
import type { SheetCells } from './cells-service'
import { resolveEmbedTarget, shownArea, type EmbedTarget } from './embed-target'
import { Workbook, type ExternalResolver } from './engine/workbook'
import { findSheetBlocks, hasSheetFlag, locateSheetBlock, newSheetNote, parseSheet, readSheetNote, serializeSheet, sheetBlock } from './format'
import { headerHeight, defaultColumnWidth, defaultRowHeight } from './layout'
import { formulaBarOf } from './formula-bar.svelte'
import { mergeSheets, same } from './merge'
import { deleteSheet, sortedSheets } from './tabs'
import { showsFramePart, type Spreadsheet } from './model'
import { mountSheet, mountSheetTable } from './mount'
import { writeSheetWithValues } from './note-values'
import { registerShortcuts, SheetSession, type RenderedMarkdown, type SheetHost } from './session.svelte'
import { vaultLinkTargets } from './link-suggest'
import { propertySources } from '../variables/brace-suggest'
import { appLocale, sheetOptionsFrom } from './sheet-options'
import { BlockGone, BlockNote, BlockTaken, notInNote, savedAsItGoes, type BlockKind, type FoundBlock } from '../../shared/block-note'
import { otherStands } from '../../shared/not-saved'
import { reported } from '../../shared/reported'
import { isModifierAlone } from '../../shared/modifier-keys'
import { saveOnQuit } from '../../shared/quit-saves'
import { openLink } from '../../shared/open-link'
import { pluginColorHost } from '../../shared/color-host'
import { anchorCell } from './sheet-charts'
import { answersStillWorking, isNotesOwnSheet } from './sheet-blocks'
import { applyEdits, sheetReading, spreadsheetToMarkdown, styledTableEdits, turnIntoTableQuestion, type MarkersFor } from './table-convert'
import { marksOn } from '../formatting/commands'
import { confirmChoice } from '../../shared/confirm-choice'
import { askSort } from './sort-modal'
import { askSeries } from './series-modal'
import { askFormatCode } from './format-code-modal'
import { followSheetRename } from './rename-links'
import SheetChartView from './SheetChartView.svelte'
import { onValuesArrived } from '../../shared/values-arrived'
import { formatCell, parseCell, parseRange } from './address'
import { hasContent } from './edit'
import { renameSheet } from './engine/refs'
import { rewriteRangeText, withRewrittenRanges } from './relocate'
import { SheetComments, type SheetCommentWrite } from './comment-host'
import { endsInsideCodeFence, type Edit } from '@oxidian/comments/section'
import { expectRedraw, forgetRedraw, takeRedraw, type Redraw } from '../comments/hosts/block-redraw'
import { ensureWholeOnDevice, noteEditorRefusal, writeNoteComments } from '../comments/hosts/note-comments'
import { openCommentsPanel } from '../comments/components/open-panel'
import { whileWorking } from '../../shared/held-work'

/** What a spreadsheet shown inside a note was read from, and how it's written back. */
interface SheetSource {
	/** The note whose text holds the spreadsheet. */
	path: string
	/** That note's name now, or the last it had. */
	name(): string
	/**
	 * Reads the note's text; `blockFrom` is where the block starts in it. `key` is the spreadsheet's own
	 * text (the same key: the same spreadsheet), and `spreadsheet()` parses it, only when the key changed.
	 */
	load(): Promise<{ key: string; spreadsheet(): Spreadsheet; noteText: string; blockFrom?: number } | null>
	/**
	 * Saves `spreadsheet`, made from `base` (the version last read or saved), calculated by `workbook`.
	 * Returns what was saved, which may include changes made elsewhere meanwhile. `final`: it is going away.
	 */
	save(spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook, final: boolean): Promise<Spreadsheet | void>
	/** Save while editing (embeds), or only when done (blocks, whose note redraws them on every change). */
	saveWhileEditing: boolean
	/** Why it can't be edited here (a block inside a callout), or null. */
	canEdit?(): Promise<string | null>
	/** Where its formulas read `$names` and `{{…}}`, for the text just loaded. */
	external(noteText: string, blockFrom: number | undefined): ExternalResolver
	/** A block: moves it, made from `base`, into a spreadsheet note of its own. False: it is still here, and the person is told. */
	moveToNote?(spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook): Promise<boolean>
	/** A block: replaces it, made from `base`, with a Markdown table of its values. False: it couldn't, and the person is told. */
	toTable?(spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook): Promise<boolean>
	/** The spreadsheet is a note of its own (embeds): "Copy embed link" links into it. */
	ownNote?: boolean
	/**
	 * A tab was renamed: links and cell references to it in other notes follow, as from the sheet view.
	 * Absent where nothing can name its tabs (a block in an ordinary note).
	 */
	sheetRenamed?(from: string, to: string): void
	/**
	 * A block in a note: writes the spreadsheet as it is now, made from `base` (a cell's comment just added or taken away), and
	 * the thread's section edits into the note as ONE undo step, then is drawn anew editing, the thread's card
	 * open (`comments/hosts/block-redraw.ts`). Absent for an embed, which saves its note as it goes.
	 * @returns the note's text afterwards
	 * @throws when the note can't be written; nothing is written then
	 */
	writeWithBlock?(spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook, section: (text: string) => readonly Edit[], anchor: { kind: 'add' | 'remove'; thread: string }): Promise<string>
}

/** Room for the rows' scrollbar and borders under an embed's rows, in px. */
const tableChrome = 16

/**
 * A spreadsheet shown inside a note: a read-only table that turns into the editor in place (double-click,
 * or the pencil button), and back with Done or Escape. Used by `![[Budget]]` embeds and `oxidian-sheet` blocks.
 */
export class InlineSheet {
	#session: SheetSession
	#unmount: (() => void) | null = null
	#editing = false
	/** While editing, and after it as long as something isn't saved: ends its saving as Obsidian quits (`saveOnQuit`). */
	#notOnQuit: (() => void) | null = null
	/** The save that is under way. */
	#running: Promise<void> | null = null
	/** Closed: nothing of it is on the page any more. */
	#gone = false
	/** Counts saves started, so a reload can tell its read overlapped one. */
	#saves = 0
	/** The `key` of the spreadsheet's text last loaded (see `reload`). */
	#loadedKey: string | null = null
	#dirty = false
	/** The spreadsheet as last read or saved: the base for merging changes made elsewhere. */
	#base: Spreadsheet | null = null
	#body: HTMLElement
	#toolbar: HTMLElement
	#scope: Scope
	#scopePushed = false
	/** Renders cells' Markdown; unloaded with the sheet. */
	#component = new Component()
	/** The text of the note holding the spreadsheet, as last read (for its comment threads). */
	#noteText = ''
	#comments: SheetComments | null = null
	#detachComments: (() => void) | null = null

	constructor(
		private plugin: OxidianPlugin,
		private container: HTMLElement,
		private source: SheetSource,
		private options: { subpath?: string; height?: number; menu?: (menu: Menu) => void } = {}
	) {
		const { app } = plugin
		this.#component.load()
		container.addClass('oxidian-sheet-inline')
		this.#body = container.createDiv({ cls: 'oxidian-sheet-inline-body' })
		this.#toolbar = container.createDiv({ cls: 'oxidian-sheet-inline-actions' })
		const edit = this.#toolbar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Edit spreadsheet here', type: 'button' } })
		setIcon(edit, 'lucide-pencil')
		edit.addEventListener('click', (e) => {
			e.preventDefault()
			e.stopPropagation()
			void this.edit()
		})
		if (options.menu) {
			const more = this.#toolbar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'More', type: 'button', 'aria-haspopup': 'menu' } })
			setIcon(more, 'lucide-ellipsis')
			more.addEventListener('click', (e) => {
				e.preventDefault()
				e.stopPropagation()
				const menu = new Menu()
				options.menu!(menu)
				menu.showAtMouseEvent(e)
			})
		}

		const host: SheetHost = {
			renderMarkdown: (text) => this.#renderMarkdown(text),
			openLink: (href, newTab) => openLink(app, href, source.path, newTab),
			hoverLink: (event, target, linktext) => app.workspace.trigger('hover-link', { event, source: 'oxidian-sheet', hoverParent: { hoverPopover: null }, targetEl: target, linktext, sourcePath: source.path }),
			linkTargets: () => vaultLinkTargets(app, source.path),
			// (A block's cells draw `{{Location}}` as its note does, from that note's properties.)
			properties: () => {
				const file = app.vault.getFileByPath(source.path)
				return file ? propertySources(app.metadataCache.getFileCache(file)?.frontmatter) : []
			},
			notify: sheetNotice,
			app,
			askSort: (range, header, names) => askSort(app, range, header, names),
			askSeries: (range, dated) => askSeries(app, range, dated),
			askFormatCode: (code, value) => askFormatCode(app, code, value),
			colors: pluginColorHost(plugin),
			done: () => void this.done(),
			// (Editing in place shows the formula bar as the sheet view does: one choice per device.)
			get formulaBar() {
				return formulaBarOf(app)
			}
		}
		if (source.moveToNote) host.moveToNote = () => void this.#moveToNote()
		if (source.sheetRenamed) host.sheetRenamed = (from, to) => source.sheetRenamed!(from, to)
		if (source.ownNote) {
			host.embedLink = (target) => {
				const file = app.vault.getFileByPath(source.path)
				return file ? frameEmbedLink(app, file, target) : ''
			}
		}
		this.#session = new SheetSession(host, () => this.#changed())
		this.#session.file = source.path
		this.#session.path = source.path
		this.#session.options = sheetOptionsFrom(plugin.settings.data, appLocale())
		// (As the sheet view does: a setting changed, such as "Typeset answers", redraws the block's cells.)
		this.#component.register(plugin.settings.onChange(() => (this.#session.options = sheetOptionsFrom(plugin.settings.data, appLocale()))))
		this.#scope = new Scope(app.scope)
		registerShortcuts(this.#scope, this.#session, app.scope)

		container.addEventListener('dblclick', (e) => {
			if (this.#editing) return
			e.preventDefault()
			e.stopPropagation()
			void this.edit()
		})
		// While editing, the note around it mustn't react to clicks and keys (Live Preview would select the embed).
		// A modifier pressed alone still goes on: Obsidian previews the link under the pointer when Ctrl/Cmd is
		// pressed after hovering it, listening on the document.
		for (const type of ['mousedown', 'pointerdown', 'click', 'keydown', 'keyup', 'touchstart', 'contextmenu', 'copy', 'cut', 'paste']) {
			container.addEventListener(type, (e) => {
				if (this.#editing && !isModifierAlone(e)) e.stopPropagation()
			})
		}
		// Escape, with nothing else taking it (a cell being typed in, a panel, a copied range), is Done.
		container.addEventListener('keydown', (e) => {
			if (!this.#editing || e.key !== 'Escape' || e.defaultPrevented || this.#session.editing) return
			// (Escape in a comment's card is the card's.)
			if ((e.target as Element | null)?.closest?.('.oxidian-comments-popover')) return
			e.preventDefault()
			void this.done()
		})
		// The sheet's shortcuts only apply while it has the focus; clicking into the note gives them back.
		container.addEventListener('focusin', () => {
			if (this.#editing) this.#pushScope()
		})
		container.addEventListener('focusout', (e) => {
			const to = (e as FocusEvent).relatedTarget as Node | null
			if (!to || !container.contains(to)) this.#popScope()
		})
	}

	/**
	 * Shows comments on the cells, attached to `owner` (the embed's or block's component). Called once by
	 * the embed or block, when comments are set up.
	 */
	showComments(owner: object) {
		const ui = this.plugin.comments
		if (!ui || this.#comments) return
		const pane = this.container.createDiv({ cls: 'oxidian-sheet-comments-pane is-inline' })
		const content = createDiv({ cls: 'oxidian-sheet-comments' })
		const comments = new SheetComments({
			ui,
			session: this.#session,
			layers: { content, pane },
			path: () => this.source.path,
			text: () => this.#noteText,
			cannotWrite: () => {
				// (A comments section written inside a code block left open would be read by nobody.)
				if (endsInsideCodeFence(this.#noteText)) return "This note ends inside a code block that is never closed, so comments can't be saved here."
				return noteEditorRefusal(this.plugin.app, this.source.path)
			},
			write: (change) => this.#writeComments(change),
			notify: (message) => new Notice(`Oxidian: ${message}`),
			openPanel: () => openCommentsPanel(this.plugin.app, this.plugin.manifest.id)
		})
		this.#comments = comments
		this.#session.host.comments = comments
		const stop = comments.showIn(owner)
		this.#detachComments = () => {
			stop()
			pane.remove()
			this.#session.host.comments = undefined
			this.#comments = null
		}
	}

	/**
	 * Writes comments: the section edits into the note holding the spreadsheet, outside its undo (through its
	 * open editor, or on disk), then an anchor's change to the cells, saved. A block's new or deleted thread
	 * goes in as one undo step of the note instead, with what was typed here since the last save (as Done would
	 * save it).
	 */
	async #writeComments(change: SheetCommentWrite) {
		// (Never into sync's placeholder of the note: the cells' save below writes it on disk too.)
		await ensureWholeOnDevice(this.plugin, this.source.path)
		const cells = change.cells
		const writeWithBlock = this.source.writeWithBlock
		if (cells && change.anchor && writeWithBlock) {
			this.#session.commitEdit(null)
			this.#saveSoon.cancel()
			// (What others made of it comes in with a save that is still under way.)
			while (this.#running) await this.#running
			this.#session.apply((spreadsheet) => cells(spreadsheet))
			const spreadsheet = this.#session.spreadsheet
			// (Saved by this write: the block is destroyed while it lands, and must not save again on its way out.)
			this.#dirty = false
			this.#saves++
			try {
				this.#noteText = await writeWithBlock(spreadsheet, this.#base ?? spreadsheet, this.#session.workbook, change.section, change.anchor)
			} catch (error) {
				this.#dirty = true
				throw error
			}
			this.#base = spreadsheet
			return
		}
		this.#noteText = await writeNoteComments(this.plugin, this.source.path, change.section)
		if (!cells) return
		this.#session.apply((spreadsheet) => cells(spreadsheet))
		this.#saveSoon.cancel()
		await this.#save(false)
	}

	/** Whether nothing made here is in hand any more, nor just being saved. */
	get idle() {
		return !this.#editing && !this.#dirty && !this.#running
	}

	get editing() {
		return this.#editing
	}

	/**
	 * Goes on after a block was drawn anew for its comment (`block-redraw.ts`): editing in place, and the
	 * thread's card open to reply.
	 */
	async resume(thread: string | null) {
		await this.edit()
		if (thread) this.#comments?.openToReply(thread)
	}

	/** The session (the embed's chart view reads its workbook). */
	get session(): SheetSession {
		return this.#session
	}

	/** Maths answers arrived: the cells waiting for them are calculated again (RAND and NOW kept). */
	answersArrived() {
		this.#session.refreshPending()
	}

	/** Reads the spreadsheet again; while there are unsaved changes here, only the values. */
	async reload() {
		const saves = this.#saves
		const loaded = await this.source.load()
		if (!loaded) {
			this.#unmount?.()
			this.#unmount = null
			this.#body.empty()
			this.#body.createDiv({ cls: 'oxidian-sheet-missing', text: 'This spreadsheet can’t be found.' })
			return
		}
		this.#session.host.external = this.source.external(loaded.noteText, loaded.blockFrom)
		const textChanged = loaded.noteText !== this.#noteText
		this.#noteText = loaded.noteText
		// A read that overlapped one of our saves may hold the spreadsheet from before it: values only then.
		const settled = !this.#dirty && !this.#running && saves === this.#saves
		const first = this.#base === null
		if (first) {
			const spreadsheet = loaded.spreadsheet()
			this.#session.load(spreadsheet, true)
			this.#base = spreadsheet
		} else if (loaded.key === this.#loadedKey) {
			// The same text as before (another note changed): only values read from elsewhere may differ.
			this.#session.refreshExternal()
		} else if (settled) {
			const spreadsheet = loaded.spreadsheet()
			if (serializeSheet(spreadsheet) !== serializeSheet(this.#session.spreadsheet)) this.#session.load(spreadsheet, false)
			else this.#session.refreshExternal()
			this.#base = spreadsheet
		} else {
			// Mid-save or with typing unsaved: values only, without parsing text that won't be shown.
			this.#session.refreshExternal()
		}
		// Only text actually shown counts as loaded; text skipped during a save is read again next time.
		if (first || settled) this.#loadedKey = loaded.key
		this.#session.markdown.clearValues()
		if (!this.#editing) this.#showTarget()
		if (!this.#unmount) this.#show()
		if (textChanged) this.#comments?.textChanged()
	}

	/** Starts editing in place, unless the spreadsheet can't be written back from here. */
	async edit() {
		if (this.#editing) return
		const reason = this.source.canEdit ? await this.source.canEdit() : null
		if (reason) {
			new Notice(`Oxidian: ${reason}`)
			return
		}
		const target = this.#target()
		this.#editing = true
		this.#notOnQuit ??= saveOnQuit(() => this.#saveNow())
		if (target.kind === 'cells') {
			this.#session.showSheet(target.sheetId)
			const range = target.range ? shownArea(target.range, this.#session.usedSize(target.sheetId)) : null
			this.#session.selection = range ? { ranges: [range], active: { ...range.start }, focus: { ...range.end } } : { ranges: [{ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }], active: { row: 0, col: 0 }, focus: { row: 0, col: 0 } }
			if (range) this.#session.pendingReveal = range.start
		}
		this.#pushScope()
		this.#show()
	}

	/** Saves (when anything changed) and goes back to the table. */
	async done() {
		if (!this.#editing) return
		await this.#saveNow()
		this.#stopEditing()
		// Saving a block makes Live Preview draw it anew, which removes this one from the page.
		if (this.container.isConnected) this.#show()
	}

	/** Saves what was made here, a cell still being typed in included. */
	async #saveNow() {
		this.#session.commitEdit(null)
		this.#saveSoon.cancel()
		await this.#save(false)
	}

	destroy() {
		this.#session.commitEdit(null)
		this.#stopEditing()
		this.#gone = true
		this.#saveSoon.cancel()
		// (What it still has goes with it, `savedAsItGoes`. Asked for until then: Obsidian may quit while a save before it runs.)
		void this.#save(true).finally(() => this.#askedNoMore())
		this.#unmount?.()
		this.#unmount = null
		this.#detachComments?.()
		this.#detachComments = null
		this.#session.markdown.clear()
		this.#component.unload()
	}

	/** What the embed's subpath points at, in the spreadsheet as it is now. */
	#target(): EmbedTarget {
		return resolveEmbedTarget(this.#session.spreadsheet, this.options.subpath ?? '')
	}

	/** Shows the target's sheet (the table shows the session's tab). */
	#showTarget() {
		const target = this.#target()
		if (target.kind === 'cells' && this.#session.sheetId !== target.sheetId) this.#session.sheetId = target.sheetId
	}

	/**
	 * The cells the table shows: the target range cut to the used area, or the target sheet's used area
	 * widened to take in its charts.
	 */
	#area(): CellRange | null {
		const session = this.#session
		const target = resolveEmbedTarget(session.spreadsheet, this.options.subpath ?? '')
		if (target.kind !== 'cells') return null
		void session.version
		const area = shownArea(target.range, session.usedSize(target.sheetId))
		if (target.range) return area
		for (const chart of session.spreadsheet.charts) {
			if (chart.sheet !== target.sheetId) continue
			const at = anchorCell(chart)
			area.end = {
				row: Math.max(area.end.row, at.row + Math.ceil((chart.anchor.dy + chart.anchor.height) / defaultRowHeight)),
				col: Math.max(area.end.col, at.col + Math.ceil((chart.anchor.dx + chart.anchor.width) / defaultColumnWidth))
			}
		}
		return area
	}

	#pushScope() {
		if (this.#scopePushed) return
		this.#scopePushed = true
		this.plugin.app.keymap.pushScope(this.#scope)
	}

	#popScope() {
		if (!this.#scopePushed) return
		this.#scopePushed = false
		this.plugin.app.keymap.popScope(this.#scope)
	}

	/** Obsidian quitting asks this one for nothing from here on. */
	#askedNoMore() {
		this.#notOnQuit?.()
		this.#notOnQuit = null
	}

	#stopEditing() {
		this.#editing = false
		// (Kept here unsaved, as another program holds the file, it is asked for still.)
		if (!this.#dirty && !this.#running) this.#askedNoMore()
		this.#popScope()
		this.#showTarget()
	}

	#show() {
		this.#unmount?.()
		this.#unmount = null
		this.#body.empty()
		this.container.toggleClass('is-editing', this.#editing)
		this.#toolbar.toggle(!this.#editing)
		if (this.#editing) {
			this.#body.style.height = `${Math.max(360, Math.min(640, this.options.height ?? 460))}px`
			this.#unmount = mountSheet(this.#body, this.#session)
			;(this.#body.querySelector('.oxidian-sheet-grid') as HTMLElement | null)?.focus({ preventScroll: true })
			return
		}
		this.#body.style.height = ''
		const target = this.#target()
		if (target.kind === 'missing') {
			this.#body.createDiv({ cls: 'oxidian-sheet-missing', text: target.message })
			return
		}
		this.#unmount = mountSheetTable(this.#body, this.#session, () => this.#area(), () => this.#maxHeight())
	}

	/**
	 * The most the table grows to, in px: the embed's own height, else the "Rows shown" setting's rows under the column
	 * letters. Read by the table as the spreadsheet changes, so hiding or showing the headings while it is open
	 * resizes it.
	 */
	#maxHeight(): number {
		if (this.options.height !== undefined) return this.options.height
		const rows = this.plugin.settings.data.spreadsheets.embedRows
		// (A sheet hiding its headings has no column letters above its rows: the setting's rows still all show.)
		const letters = showsFramePart(this.#session.sheet, 'headings') ? headerHeight : 0
		return letters + rows * defaultRowHeight + tableChrome
	}

	#changed() {
		this.#dirty = true
		if (this.source.saveWhileEditing) this.#saveSoon()
	}

	#saveSoon = debounce(() => void this.#save(false), 1500, true)

	/**
	 * Saves what isn't saved yet, after a save that is still under way: that one may fail, and quitting waits for both.
	 * @param final - this is going: the last save there is (`savedAsItGoes`)
	 */
	async #save(final: boolean) {
		const waited = !!this.#running
		while (this.#running) await this.#running
		if (!this.#dirty) return
		await (this.#running = this.#write(final, waited).finally(() => (this.#running = null)))
	}

	/**
	 * @param late - it had to wait: a pane that is closing has saved its editor by now, so what goes into that is in no file
	 */
	async #write(final: boolean, late: boolean) {
		this.#dirty = false
		this.#saves++
		// (The text loaded before isn't what is shown any more: read again, it is to be shown again, as where this is drawn for another block by then.)
		this.#loadedKey = null
		const spreadsheet = this.#session.spreadsheet
		try {
			const save = (leaving: boolean) => this.source.save(spreadsheet, this.#base ?? spreadsheet, this.#session.workbook, leaving && !late)
			const saved = await (final ? savedAsItGoes(save) : save(false))
			// Changes from elsewhere came in with the save: show them, unless more was typed meanwhile. Then the
			// base stays what the session started from, so the next save merges them in again rather than
			// reading the session's older cells as changes back.
			const showSaved = !!saved && saved !== spreadsheet && !this.#dirty
			if (showSaved) this.#session.load(saved, false)
			this.#base = saved && (showSaved || saved === spreadsheet) ? saved : spreadsheet
		} catch (error) {
			this.#dirty = true
			console.error('[Oxidian] Could not save the spreadsheet', error)
			// (Not in the note any more, or not to be told from another: no later try can work.)
			const never = error instanceof BlockGone
			if (final || never) {
				this.#dirty = false
				// (As it is now: more may have been made while it was tried.)
				tellWith(this.#session.spreadsheet, (copy) => notInNote(error, 'spreadsheet', this.source.name(), copy))
				// (An embed goes on being edited: from what is in the note, or each save from here on would be refused and told again.)
				if (this.source.ownNote && !this.#gone && error instanceof BlockTaken) this.#session.load((this.#base = error.stands as Spreadsheet), false)
			} else if (!this.#gone) new Notice('Oxidian: the spreadsheet could not be saved. It is kept here; press Done to try again.')
		}
	}

	async #moveToNote() {
		if (!this.source.moveToNote) return
		this.#session.commitEdit(null)
		this.#saveSoon.cancel()
		await this.#turnsInto('moved to a note of its own', (spreadsheet, base, workbook) => this.source.moveToNote!(spreadsheet, base, workbook))
	}

	/** "Turn into Markdown table" (blocks): asks first, since formulas are lost. */
	async toTable() {
		if (!this.source.toTable) return
		const ok = await confirmChoice(this.plugin.app, turnIntoTableQuestion(marksOn()))
		if (!ok) return
		this.#session.commitEdit(null)
		await this.#turnsInto('turned into a table', (spreadsheet, base, workbook) => this.source.toTable!(spreadsheet, base, workbook))
	}

	/**
	 * Has `turn` put something else in the block's place, made of what is here now. Where it can't, what wasn't saved before is.
	 * @param turn - returns whether it did
	 */
	async #turnsInto(what: string, turn: (spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook) => Promise<boolean>) {
		// (What others made of it comes in with a save that is still under way.)
		while (this.#running) await this.#running
		const unsaved = this.#dirty
		this.#dirty = false
		this.#stopEditing()
		let done = false
		try {
			done = await whileWorking('a spreadsheet being moved out of a note', () => turn(this.#session.spreadsheet, this.#base ?? this.#session.spreadsheet, this.#session.workbook))
		} catch (error) {
			console.error(`[Oxidian] The spreadsheet could not be ${what}`, error)
			new Notice(`Oxidian: the spreadsheet couldn’t be ${what}, so it stays here.`)
		}
		if (done) return
		this.#dirty ||= unsaved
		await this.#save(false)
	}

	/** Moves a block to a spreadsheet note of its own (from the block's menu). */
	moveToNote() {
		void this.#moveToNote()
	}

	/** A cell's text rendered by Obsidian (links, tags, emphasis, `{{…}}` values), into an element kept detached. */
	#renderMarkdown(text: string): RenderedMarkdown {
		const component = new Component()
		component.load()
		this.#component.addChild(component)
		const { el, done } = renderCellMarkdown(this.plugin.app, text, this.source.path, component)
		return { el, done, dispose: () => this.#component.removeChild(component) }
	}
}

/*
	──────────────────────────────
	        Embeds of notes
	──────────────────────────────
*/

/** `![[Budget]]`, `![[Budget#A1:C8]]`, `![[Budget#Summary]]`, `![[Budget#Spending]]`: Obsidian's embed of a note, replaced for spreadsheet notes. */
export class SheetEmbed extends Component {
	containerEl: HTMLElement
	#inline: InlineSheet | null = null
	#chart: { session: SheetSession; unmount: () => void } | null = null
	/** The note's text the chart was last drawn from (it's parsed again only when this changes). */
	#chartText: string | null = null
	/** A heading or block of the note's text is shown (drawn once). */
	#text = false
	#written: string | null = null

	constructor(
		private plugin: OxidianPlugin,
		private cells: SheetCells,
		ctx: { containerEl: HTMLElement },
		private file: TFile,
		private subpath: string
	) {
		super()
		this.containerEl = ctx.containerEl
		this.containerEl.addClass('oxidian-sheet-embed')
	}

	async loadFile() {
		const { app } = this.plugin
		if (this.#text) return
		if (!this.#inline && !this.#chart) {
			const text = await app.vault.cachedRead(this.file)
			const target = resolveEmbedTarget(readSheetNote(text).spreadsheet, this.subpath)
			// `![[Budget|400]]`: Obsidian passes the size as the embed's `width`, or only as its `alt` text.
			const size = /^\s*(\d+)(?:\s*x\s*\d+)?\s*$/.exec(this.containerEl.getAttribute('alt') ?? '')
			const height = Number(this.containerEl.getAttribute('width')) || (size ? Number(size[1]) : undefined)
			if (target.kind === 'text') {
				this.#text = true
				await renderNoteSection(this.plugin, this.containerEl.createDiv({ cls: 'oxidian-sheet-embed-text' }), this.file, target.subpath, this)
				return
			}
			if (target.kind === 'chart') this.#showChart(height)
			else this.#showSheet(height)
			this.registerEvent(
				app.vault.on('modify', (f) => {
					if (f.path === this.file.path) void this.#outside()
				})
			)
			this.registerEvent(app.metadataCache.on('changed', () => this.#refresh()))
			this.registerEvent(
				onValuesArrived(app, (answers) => {
					if (!answers) return this.#refresh()
					this.#inline?.answersArrived()
					this.#chart?.session.refreshPending()
				})
			)
		}
		await this.#reload()
	}

	/** The spreadsheet (a sheet, a range or a named range), editable in place. */
	#showSheet(height: number | undefined) {
		const { app } = this.plugin
		const path = this.file.path
		this.#inline = new InlineSheet(
			this.plugin,
			this.containerEl.createDiv(),
			{
				path,
				name: () => this.file.basename,
				saveWhileEditing: true,
				ownNote: true,
				load: async () => {
					if (!app.vault.getFileByPath(path)) return null
					const text = await app.vault.cachedRead(this.file)
					return { key: text, spreadsheet: () => readSheetNote(text).spreadsheet, noteText: text }
				},
				external: () => this.cells.resolver(path),
				sheetRenamed: (from, to) => void followSheetRename(app, this.file, from, to, renameNotice),
				// Merged with what's on disk now, so a change made elsewhere meanwhile (sync, another pane) stays.
				save: async (spreadsheet, base, workbook) => {
					let [saved, clash] = [spreadsheet, false]
					await app.vault.process(this.file, (text) => {
						const theirs = readSheetNote(text).spreadsheet
						const joined = joinedInNote(base, spreadsheet, theirs)
						if (!joined) throw new BlockTaken('Rows, columns or cells of the spreadsheet were moved', theirs)
						;({ value: saved, clash } = joined)
						const same = serializeSheet(saved) === serializeSheet(spreadsheet)
						if (same) saved = spreadsheet
						const calculated = same ? workbook : new Workbook(saved, this.cells.resolver(path))
						return (this.#written = writeSheetWithValues(text, saved, calculated))
					})
					if (clash) tellWith(spreadsheet, (copy) => otherStands('spreadsheet', this.file.basename, true, copy))
					return saved
				}
			},
			{ subpath: this.subpath, height }
		)
		this.#inline.showComments(this)
	}

	/** A chart of the spreadsheet: drawn from its live values; a point opens the sheet at its cell. */
	#showChart(height: number | undefined) {
		const { app } = this.plugin
		const session = new SheetSession({ notify: (message) => new Notice(message), openLink: () => {}, external: this.cells.resolver(this.file.path) })
		const target = this.containerEl.createDiv({ cls: 'oxidian-sheet-chart-embed' })
		const open = (subpath: string, newTab: boolean) => void app.workspace.getLeaf(newTab).openFile(this.file, { eState: { subpath } })
		const component = mount(SheetChartView, {
			target,
			props: {
				session,
				subpath: this.subpath,
				height,
				onCell: (sheetId: string, row: number, col: number, newTab: boolean) => {
					const first = session.spreadsheet.sheets.slice().sort((a, b) => a.order - b.order)[0]
					const sheet = session.spreadsheet.sheets.find((s) => s.sheet === sheetId)
					const cell = formatCell({ row, col })
					open(`#${sheet && sheet.sheet !== first.sheet ? `'${sheet.name.replace(/'/g, "''")}'!${cell}` : cell}`, newTab)
				},
				onOpen: (newTab: boolean) => open(this.subpath, newTab)
			}
		})
		flushSync()
		this.#chart = { session, unmount: () => void unmount(component) }
	}

	async #reload() {
		if (this.#inline) await this.#inline.reload()
		if (this.#chart) {
			if (!this.plugin.app.vault.getFileByPath(this.file.path)) return
			const text = await this.plugin.app.vault.cachedRead(this.file)
			const session = this.#chart.session
			// The same text as before (another note changed): only values read from elsewhere may differ.
			if (text === this.#chartText) {
				session.refreshExternal()
				return
			}
			this.#chartText = text
			const spreadsheet = readSheetNote(text).spreadsheet
			if (serializeSheet(spreadsheet) !== serializeSheet(session.spreadsheet)) session.load(spreadsheet, true)
			else session.refreshExternal()
		}
	}

	#refresh = debounce(() => void this.#reload(), 300, true)

	/** The note changed on disk: read again, unless it's what this embed just wrote. */
	async #outside() {
		const text = await this.plugin.app.vault.cachedRead(this.file)
		if (text === this.#written) return
		this.#refresh()
	}

	onunload() {
		this.#refresh.cancel()
		this.#inline?.destroy()
		this.#inline = null
		this.#chart?.unmount()
		this.#chart = null
	}
}

/**
 * A heading's or block's part of a note's text, rendered as Obsidian embeds it: `#Heading` from the
 * heading to the next one as high or higher, `#^id` the block holding the id.
 */
async function renderNoteSection(plugin: OxidianPlugin, el: HTMLElement, file: TFile, subpath: string, owner: Component) {
	const { app } = plugin
	const text = await app.vault.cachedRead(file)
	const cache = app.metadataCache.getFileCache(file)
	const wanted = subpath.replace(/^#/, '').trim()
	let slice: string | null = null
	if (wanted.startsWith('^')) {
		const block = cache?.blocks?.[wanted.slice(1).toLowerCase()]
		if (block) slice = text.slice(block.position.start.offset, block.position.end.offset)
	} else {
		const headings = cache?.headings ?? []
		const index = headings.findIndex((h) => h.heading.trim().toLowerCase() === wanted.toLowerCase())
		if (index !== -1) {
			const heading = headings[index]
			const next = headings.slice(index + 1).find((h) => h.level <= heading.level)
			slice = text.slice(heading.position.start.offset, next ? next.position.start.offset : text.length)
		}
	}
	if (slice === null) {
		el.createDiv({ cls: 'oxidian-sheet-missing', text: `“${wanted}” isn’t a sheet, named range, chart, range or heading of ${file.basename}.` })
		return
	}
	await MarkdownRenderer.render(app, slice, el, file.path, owner)
}

/*
	──────────────────────────────
	       Blocks in any note
	──────────────────────────────
*/

/** An `oxidian-sheet` block in any note: drawn as the grid, edited in place, saved back into the note. */
export class BlockSheet extends MarkdownRenderChild {
	#inline: InlineSheet
	#note: BlockNote<Spreadsheet>

	constructor(
		private plugin: OxidianPlugin,
		private cells: SheetCells,
		el: HTMLElement,
		source: string,
		private ctx: MarkdownPostProcessorContext,
		/** Makes a spreadsheet note holding `text`, where new spreadsheets go ("Move to its own spreadsheet note"). */
		private createNote: (nearPath: string, text: string) => Promise<TFile>
	) {
		super(el)
		const path = ctx.sourcePath
		this.#note = new BlockNote(plugin.app, sheetBlocks, source, ctx, el)
		this.#inline = new InlineSheet(
			plugin,
			el.createDiv(),
			{
				path,
				name: () => this.#note.name,
				saveWhileEditing: false,
				load: async () => {
					if (this.#inline.idle) await this.#note.settle()
					const text = await this.#note.text()
					const { source } = this.#note
					const spreadsheet = () => parseSheet(source)
					if (text === null) return { key: source, spreadsheet, noteText: sheetBlock(spreadsheet()) }
					return { key: source, spreadsheet, noteText: text, blockFrom: this.#note.locate(text)?.from }
				},
				external: (noteText, blockFrom) => this.#external(noteText, blockFrom),
				save: async (spreadsheet, base, workbook, leaving) => {
					const { value, clash } = await this.#note.save(spreadsheet, base, (text, block, value) => this.#put(text, block, value, value === spreadsheet ? workbook : null), leaving)
					if (clash) this.#tellClash(spreadsheet)
					return value
				},
				canEdit: async () => {
					if (this.#inline.idle && (await this.#note.settle())) await this.#inline.reload()
					const text = await this.#note.text()
					if (text !== null && this.#note.locate(text)) return null
					if (text !== null && this.#note.changedIn(text)) return 'this spreadsheet was just changed elsewhere. Try again in a moment, or close the note and open it again.'
					return 'this spreadsheet is inside a callout, quote or list, so it can’t be saved back here. Move it out of there (or into a spreadsheet note) to edit it.'
				},
				moveToNote: (spreadsheet, base, workbook) => this.#moveToNote(spreadsheet, base, workbook),
				toTable: (spreadsheet, base, workbook) => this.#toTable(spreadsheet, base, workbook),
				// A spreadsheet note's own sheet, edited from its Markdown: other notes name its tabs.
				sheetRenamed: (from, to) => {
					const { file } = this.#note
					if (file && this.#isNotesOwnSheet()) void followSheetRename(plugin.app, file, from, to, renameNotice)
				},
				writeWithBlock: (spreadsheet, base, workbook, section, anchor) => this.#writeWithBlock(spreadsheet, base, workbook, section, anchor)
			},
			{
				menu: (menu) => {
					menu.addItem((item) => item.setTitle('Edit here').setIcon('lucide-pencil').onClick(() => void this.#inline.edit()))
					if (this.#isNotesOwnSheet()) return
					menu.addItem((item) => item.setTitle('Turn into Markdown table').setIcon('lucide-table').onClick(() => void this.#inline.toTable()))
					menu.addItem((item) => item.setTitle('Move to its own spreadsheet note').setIcon('lucide-file-output').onClick(() => this.#inline.moveToNote()))
				}
			}
		)
		this.#redraw = takeRedraw(path, source)
	}

	/** Set when this block is the one drawn anew after its comment was written: it goes on from there. */
	#redraw: Redraw | null = null

	onload() {
		this.#inline.showComments(this)
		const redraw = this.#redraw
		this.#redraw = null
		void this.#inline.reload().then(() => redraw && this.#inline.resume(redraw.thread))
		this.registerEvent(this.plugin.app.metadataCache.on('changed', () => this.#refresh()))
		// Another spreadsheet read in the background (`{{Budget:A1}}` in a cell): formulas reading it update;
		// maths answers that arrived: the cells waiting for them.
		this.registerEvent(onValuesArrived(this.plugin.app, (answers) => (answers ? this.#inline.answersArrived() : this.#refresh())))
	}

	onunload() {
		this.#refresh.cancel()
		this.#inline.destroy()
	}

	#refresh = debounce(() => void this.#inline.reload(), 300, true)

	/** Whether this block is a spreadsheet note's own sheet (its first block), shown as Markdown. */
	#isNotesOwnSheet(): boolean {
		const { file } = this.#note
		if (!file || !hasSheetFlag(this.plugin.app.metadataCache.getFileCache(file)?.frontmatter)) return false
		const info = this.ctx.getSectionInfo(this.containerEl)
		if (!info) return true
		return isNotesOwnSheet(info.text, lineOffset(info.text, info.lineStart), true)
	}

	/** Where its formulas read `$names` and `{{…}}`, for the block at `blockFrom` in `noteText`. */
	#external(noteText: string, blockFrom: number | undefined): ExternalResolver {
		const path = this.ctx.sourcePath
		return this.#isNotesOwnSheet() ? this.cells.resolver(path) : this.cells.resolverAt(path, noteText, blockFrom ?? this.#note.sectionOffset(noteText) ?? 0)
	}

	/**
	 * The note's text with `block` holding `spreadsheet`.
	 * @param workbook - its values, where they are worked out already
	 */
	#put(text: string, block: FoundBlock, spreadsheet: Spreadsheet, workbook: Workbook | null): string {
		// A spreadsheet note's own sheet (shown as Markdown): its values section is kept in step too.
		if (this.#isNotesOwnSheet() && findSheetBlocks(text)[0].from === block.from) return writeSheetWithValues(text, spreadsheet, workbook ?? new Workbook(spreadsheet, this.cells.resolver(this.ctx.sourcePath)))
		return text.slice(0, block.from) + sheetBlock(spreadsheet) + text.slice(block.to)
	}

	/** Tells that where others changed the same thing as here, theirs is in the note. */
	#tellClash(spreadsheet: Spreadsheet) {
		tellWith(spreadsheet, (copy) => otherStands('spreadsheet', this.#note.name, true, copy))
	}

	/** `BlockNote.joined`, with the values: `workbook`'s, unless others changed something. */
	async #joined(spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook) {
		const joined = await this.#note.joined(spreadsheet, base)
		return { ...joined, values: joined.value === spreadsheet ? workbook : new Workbook(joined.value, this.#external(joined.text, joined.from)) }
	}

	/** A new or deleted thread: the block (its cell) and the thread's lines, one undo step of the note. */
	async #writeWithBlock(spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook, section: (text: string) => readonly Edit[], anchor: { kind: 'add' | 'remove'; thread: string }): Promise<string> {
		const path = this.ctx.sourcePath
		const { value, values, clash, place } = await this.#joined(spreadsheet, base, workbook)
		const source = blockSource(value)
		// (Left before writing: Live Preview draws the block anew while the write lands.)
		expectRedraw(path, source, { thread: anchor.kind === 'add' ? anchor.thread : null })
		let written: string
		try {
			written = await writeNoteComments(this.plugin, path, section, {
				kind: anchor.kind,
				edits: (text) => {
					const block = place(text)
					return block && [changedRange(text, this.#put(text, block, value, values))]
				}
			})
		} catch (error) {
			forgetRedraw(path, source)
			throw error
		}
		this.#note.wrote(source)
		if (clash) this.#tellClash(spreadsheet)
		return written
	}

	/** Moves the spreadsheet into a note of its own, with what others made of it meanwhile. Returns whether it is gone from this one. */
	async #moveToNote(spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook): Promise<boolean> {
		const { value, values, clash, place } = await this.#joined(spreadsheet, base, workbook)
		const file = await this.createNote(this.ctx.sourcePath, writeSheetWithValues(newSheetNote(), value, values))
		// The embed only shows as a spreadsheet once Obsidian has read the new note's properties.
		await waitForMetadata(this.plugin.app, file)
		const link = this.plugin.app.fileManager.generateMarkdownLink(file, this.ctx.sourcePath)
		const ok = await this.#note.change((text) => {
			const block = place(text)
			return block && text.slice(0, block.from) + `!${link}` + text.slice(block.to)
		})
		if (!ok) new Notice(`Oxidian: created ${file.basename}, but the block couldn't be replaced in this note.`)
		else if (clash) this.#tellClash(spreadsheet)
		return ok
	}

	async #toTable(spreadsheet: Spreadsheet, base: Spreadsheet, workbook: Workbook): Promise<boolean> {
		const { value, values, clash, place } = await this.#joined(spreadsheet, base, workbook)
		// (A cell still waiting would be `#N/A` in the table for good: `turnBlockIntoTable`.)
		if (values.waiting) {
			new Notice(answersStillWorking)
			return false
		}
		// The looks go as marks, their rules into the note's formatting section, in the same write. An
		// unclosed block is left alone, as #write leaves it: where it ends isn't known.
		const ok = await this.#note.change((text) => {
			const block = place(text)
			return block && applyEdits(text, styledTableEdits(text, block.from, block.to, (markersFor) => blockAsMarkdown(value, values, markersFor), marksOn()))
		})
		if (!ok) new Notice('Oxidian: the spreadsheet block was not found in the note any more.')
		else if (clash) this.#tellClash(spreadsheet)
		return ok
	}
}

/**
 * Tells what became of `spreadsheet`, with its block to copy.
 * @param say - the sentence, told whether there is anything to copy
 */
function tellWith(spreadsheet: Spreadsheet, say: (copy: boolean) => string) {
	const copy = reported('Spreadsheet: what couldn’t be saved could not be written out to copy.', () => sheetBlock(spreadsheet))
	sheetNotice(say(copy !== undefined), { copy })
}

/** A block's text between its fences, as the code block processor passes it. */
function blockSource(spreadsheet: Spreadsheet): string {
	return sheetBlock(spreadsheet).split('\n').slice(1, -1).join('\n')
}

/** A reference to a cell in a formula, or a tab's name, which may look like one. */
const cellOrTab = /'(?:[^']|'')*'!|\$?[A-Z]{1,3}\$?\d+/gi

/** The same, but for the cells it reads in a tab it names, as those stay what they are when its own rows move. */
const ownCellOrTab = new RegExp(`(?:'(?:[^']|'')*')?!\\$?[A-Z]{1,3}\\$?\\d+(?::\\$?[A-Z]{1,3}\\$?\\d+)?|${cellOrTab.source}`, 'gi')

/**
 * A formula with `#` for each cell it reads, which move with it, and those cells.
 * @param own - leave those in a tab it names as they are
 */
function readCells(formula: string, own = false): { shape: string; reads: string[] } {
	const reads: string[] = []
	const shape = formula.replace(own ? ownCellOrTab : cellOrTab, (text) => (text.includes('!') ? text : (reads.push(text.replace(/\$/g, '')), '#')))
	return { shape, reads }
}

/**
 * Whether rows or columns were put in, taken out or sorted between `before` and `after`, or cells moved, as far as the two
 * tell: more of the lines `before` had are still there than stand where they stood, or something that is there once, elsewhere;
 * or a line is empty now, and a formula reads that much less.
 * → NOTE: two edits that look like that count too, such as two cells swapped by typing: rather not joined than joined wrong.
 * → NOTE: of several lines that read the same, some taken out read as if the last of them were cleared. That is joined: each
 *   value still stands beside its own. Only a formula that got shorter with them would leave out what is typed in those now.
 */
function cellsMoved(before: Spreadsheet, after: Spreadsheet): boolean {
	/** What each row, each column, and each text that stands once is and where, a formula's references left out: they move with it. */
	const read = ({ cells }: Spreadsheet, own: boolean) => {
		const [rows, cols, once] = [new Map<string, string>(), new Map<string, string>(), new Map<string, string | null>()]
		for (const { sheet, cell, input } of [...cells].sort((a, b) => (a.sheet + a.cell < b.sheet + b.cell ? -1 : 1))) {
			const at = input ? parseCell(cell) : null
			if (!at) continue
			const text = input!.startsWith('=') ? readCells(input!, own).shape : input!
			rows.set(`${sheet} ${at.row}`, `${rows.get(`${sheet} ${at.row}`) ?? sheet}\n${at.col} ${text}`)
			cols.set(`${sheet} ${at.col}`, `${cols.get(`${sheet} ${at.col}`) ?? sheet}\n${at.row} ${text}`)
			once.set(text, once.has(text) ? null : `${sheet} ${cell}`)
		}
		return { rows, cols, once }
	}
	// (A tab that is gone took its lines along, and moved none.)
	const tabs = new Set(after.sheets.map(({ sheet }) => sheet))
	const there = { ...before, cells: before.cells.filter(({ sheet }) => tabs.has(sheet)) }

	const lines = (old: Map<string, string>, now: Map<string, string>) => {
		const left = new Map<string, number>()
		for (const line of now.values()) left.set(line, (left.get(line) ?? 0) + 1)
		let [inPlace, anywhere] = [0, 0]
		for (const [at, line] of old) {
			if (now.get(at) === line) inPlace++
			const more = left.get(line) ?? 0
			if (more > 0) anywhere++
			left.set(line, more - 1)
		}
		return anywhere > inPlace
	}
	const shorter = () => {
		const formulas = new Map(after.cells.map(({ sheet, cell, input }) => [`${sheet} ${cell}`, input]))
		return before.cells.some(({ sheet, cell, input }) => {
			const now = formulas.get(`${sheet} ${cell}`)
			if (!input?.startsWith('=') || !now || now === input) return false
			const [old, next] = [readCells(input), readCells(now)]
			const [from, to] = [old, next].map(({ reads }) => reads.map((one) => parseCell(one)))
			return old.shape === next.shape && from.every((one, n) => !!one && !!to[n] && to[n].row <= one.row && to[n].col <= one.col)
		})
	}
	const moved = (own: boolean) => {
		const [was, is] = [read(there, own), read(after, own)]
		// (One gone, and not fewer of them: somebody may have written a line below as well.)
		const gone = (old: Map<string, string>, now: Map<string, string>) => [...old.keys()].some((at) => !now.has(at))
		return lines(was.rows, is.rows) || lines(was.cols, is.cols) || [...was.once].some(([text, at]) => at !== null && !!is.once.get(text) && is.once.get(text) !== at) || ((gone(was.rows, is.rows) || gone(was.cols, is.cols)) && shorter())
	}
	// (Rows that read `=People!A2`, `=People!A3` and so on are all the same with those left out; and another tab's rows may have moved as well.)
	return moved(false) || ([before, after].some(({ cells }) => cells.some(({ input }) => input?.startsWith('=') && input.includes('!'))) && moved(true))
}

/** What is no reference in a formula, whatever it looks like: a text, and a note's value. */
const noCells = /"(?:[^"]|"")*"|\{\{[^}]*\}\}/g

/** Cells in a row, whole rows or whole columns, as a formula or a name reads them, with the tab they are in. */
const someCells = /(?:('(?:[^']|'')*'|[^\s'"!(),;:=+*/^&<>-]+)!)?(\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)/gi

/**
 * Whether a formula or a name reads fewer cells in `after` than in `before`, and one it doesn't read any more was typed in by
 * somebody else, in `typed`: of rows that read the same, he took one out, and what she typed in the last isn't in the sum.
 * → NOTE: one that he makes shorter at its end by hand looks the same, and counts too. One that he points elsewhere, or that
 *   begins later, doesn't: rows taken out never move its beginning down.
 */
function leftOut(before: Spreadsheet, after: Spreadsheet, typed: Spreadsheet): boolean {
	const inputs = ({ cells }: Spreadsheet) => new Map(cells.map(({ sheet, cell, input }) => [`${sheet} ${cell}`, input]))
	const [was, now] = [inputs(before), inputs(after)]
	const made = typed.cells.flatMap(({ sheet, cell, input }) => (input && input !== was.get(`${sheet} ${cell}`) ? [{ sheet, at: parseCell(cell) }] : []))
	if (!made.length) return false

	/** Whether `text`, on the tab `on`, reads one of those in its nth cells, and `next` doesn't. */
	const misses = (on: string, text: string, next: string) => {
		const said = [text, next].map((one) => one.replace(noCells, '""'))
		const [old, fresh] = said.map((one) => [...one.matchAll(someCells)].map(([, tab, range]) => ({ tab, range: parseRange(range) })))
		const shapes = said.map((one) => one.replace(someCells, (_, tab) => `${tab ?? ''}#`).replace(cellOrTab, (one) => (one.endsWith('!') ? one : '#')))
		if (shapes[0] !== shapes[1]) return false
		const reads = (range: CellRange, at: { row: number; col: number } | null) => !!at && at.row >= range.start.row && at.row <= range.end.row && at.col >= range.start.col && at.col <= range.end.col
		const size = ({ start, end }: CellRange) => (end.row - start.row + 1) * (end.col - start.col + 1)
		const shorter = (from: CellRange, to: CellRange) => size(to) < size(from) && to.start.row <= from.start.row && to.start.col <= from.start.col
		return old.some(({ tab, range }, n) => {
			const to = fresh[n].range
			if (!range || !to || !shorter(range, to)) return false
			const name = tab?.replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase()
			const sheet = name === undefined ? on : before.sheets.find((one) => one.name.toLowerCase() === name)?.sheet
			return made.some((one) => one.sheet === sheet && reads(range, one.at) && !reads(to, one.at))
		})
	}
	const names = new Map(after.names.map(({ name, range }) => [name, range]))
	return (
		before.cells.some(({ sheet, cell, input }) => {
			const next = now.get(`${sheet} ${cell}`)
			return !!input?.startsWith('=') && !!next && next !== input && misses(sheet, input, next)
		}) || before.names.some(({ name, range }) => range !== (names.get(name) ?? range) && misses('', range, names.get(name)!))
	)
}

/** What a tab is called while two versions are joined, whatever its name is in each: a formula names the tab it means then. */
const byId = (sheet: string) => `⟦${sheet}⟧`

/** `spreadsheet` with some tabs named anew, those not there any more too, and what reads them: by id, the name each has and gets. */
function withTabNames(spreadsheet: Spreadsheet, names: ReadonlyMap<string, readonly [from: string, to: string]>): Spreadsheet {
	if (!names.size) return spreadsheet
	const all = [...names.values()].map(([from, to]) => ({ from, to, written: from.replace(/'/g, "''").toLowerCase() }))
	const rename = (formula: string) => all.reduce((now, { from, to, written }) => (now.toLowerCase().includes(written) ? renameSheet(now, from, to) : now), formula)
	return {
		...spreadsheet,
		sheets: spreadsheet.sheets.map((one) => (names.has(one.sheet) ? { ...one, name: names.get(one.sheet)![1] } : one)),
		cells: spreadsheet.cells.map((cell) => (cell.input?.includes('=') ? { ...cell, input: rename(cell.input) } : cell)),
		names: spreadsheet.names.map((named) => ({ ...named, range: rewriteRangeText(named.range, rename) ?? named.range })),
		charts: spreadsheet.charts.map((chart) => withRewrittenRanges(chart, rename))
	}
}

const hasTab = ({ sheets }: Spreadsheet, id: string) => sheets.some(({ sheet }) => sheet === id)
const nameOf = ({ sheets }: Spreadsheet, id: string) => sheets.find(({ sheet }) => sheet === id)?.name

/** `spreadsheet` without these tabs, be they all it has. */
function withoutTabs(spreadsheet: Spreadsheet, tabs: readonly string[]): Spreadsheet {
	const spare = { sheet: '', name: byId(''), order: Infinity }
	const left = tabs.filter((tab) => hasTab(spreadsheet, tab)).reduce(deleteSheet, { ...spreadsheet, sheets: [...spreadsheet.sheets, spare] })
	return { ...left, sheets: left.sheets.filter((one) => one !== spare) }
}

/** `ours` with the tabs `back`, of those deleted here (`gone`), as `base` has them, and what read them reading them again. */
function withTabsBack(ours: Spreadsheet, base: Spreadsheet, gone: readonly string[], back: readonly string[]): Spreadsheet {
	if (!back.length) return ours
	const [without, before] = [withoutTabs(base, gone), withoutTabs(base, gone.filter((tab) => !back.includes(tab)))]
	const on = <T extends { sheet: string }>(all: readonly T[]) => all.filter(({ sheet }) => back.includes(sheet))
	/** `all`, where `text` is what the deleting made of it, with the text it had. */
	const undone = <T extends object>(all: readonly T[], of: (one: Spreadsheet) => readonly T[], key: (one: T) => string, text: keyof T) => {
		const [now, was] = [without, before].map((one) => new Map(of(one).map((record) => [key(record), record[text]])))
		return all.map((record) => (was.get(key(record)) !== undefined && now.get(key(record)) === record[text] ? { ...record, [text]: was.get(key(record)) } : record))
	}
	return {
		...ours,
		sheets: [...ours.sheets, ...on(before.sheets)],
		cells: [...undone(ours.cells, ({ cells }) => cells, ({ sheet, cell }) => `${sheet} ${cell}`, 'input'), ...on(before.cells)],
		names: undone(ours.names, ({ names }) => names, ({ name }) => name.toLowerCase(), 'range'),
		charts: [...ours.charts, ...on(before.charts)]
	}
}

/**
 * `one` with a bare record for each cell it cleared of which `other` changed only the look: a cell that is gone as a whole on one
 * side and changed on the other would come back with its text, and all of its look.
 */
function withClearedCells(one: Spreadsheet, base: Spreadsheet, other: Spreadsheet): Spreadsheet {
	const key = ({ sheet, cell }: { sheet: string; cell: string }) => `${sheet} ${cell}`
	const [here, there] = [one, other].map(({ cells }) => new Map(cells.map((cell) => [key(cell), cell])))
	const cleared = base.cells.filter((cell) => {
		const left = there.get(key(cell))
		return !here.has(key(cell)) && left && left.input === cell.input && !same(left, cell)
	})
	return cleared.length ? { ...one, cells: [...one.cells, ...cleared.map(({ sheet, cell }) => ({ sheet, cell }))] } : one
}

/**
 * `ours` without the charts and named ranges that they took out, changed here or not; and with a filter that was taken off here
 * while they changed it: theirs stands.
 */
function withTheirsStanding(ours: Spreadsheet, base: Spreadsheet, theirs: Spreadsheet): Spreadsheet {
	const takenOut = <T>(of: (one: Spreadsheet) => readonly T[], key: (one: T) => string) => {
		const there = new Set(of(theirs).map(key))
		return new Set(of(base).map(key).filter((one) => !there.has(one)))
	}
	const [charts, names] = [takenOut(({ charts }) => charts, ({ chart }) => chart), takenOut(({ names }) => names, ({ name }) => name.toLowerCase())]
	return {
		...ours,
		charts: ours.charts.filter(({ chart }) => !charts.has(chart)),
		names: ours.names.filter(({ name }) => !names.has(name.toLowerCase())),
		sheets: ours.sheets.map((sheet) => {
			const [before, there] = [base, theirs].map(({ sheets }) => sheets.find((one) => one.sheet === sheet.sheet)?.filter)
			return before && there && !sheet.filter && !same(before, there) ? { ...sheet, filter: before } : sheet
		})
	}
}

/** Lists of a tab or its filter in which each entry stands for itself. */
const entries = new Set(['merges', 'hiddenRows', 'hiddenCols', 'hidden'])

/** Each single thing that `spreadsheet` holds, by where it is; but for its tabs' names and order. */
function thingsIn({ header, sheets, cells, names, charts }: Spreadsheet): Map<string, unknown> {
	const things = new Map<string, unknown>()
	const add = (at: string, value: unknown, key = '') => {
		if (Array.isArray(value) && key === 'comments') for (const one of value) add(`${at} ${one.thread}`, one)
		else if (Array.isArray(value) && entries.has(key)) for (const one of value) things.set(`${at} ${one}`, true)
		else if (typeof value === 'object' && value !== null && !Array.isArray(value)) for (const [one, inner] of Object.entries(value)) add(`${at} ${one}`, inner, one)
		else if (value !== undefined && value !== '') things.set(at, value)
	}
	add('header', header)
	for (const { name: _, order: __, ...sheet } of sheets) add(`tab ${sheet.sheet}`, sheet)
	for (const { sheet, cell, ...typed } of cells) add(`cell ${sheet} ${cell}`, typed)
	for (const { name, ...named } of names) add(`name ${name.toLowerCase()}`, named)
	for (const chart of charts) add(`chart ${chart.chart}`, chart)
	return things
}

/** Whether something that was changed here, from `base` to `ours`, isn't so in `value`. */
function lacks(value: Spreadsheet, base: Spreadsheet, ours: Spreadsheet): boolean {
	const [was, mine, is] = [base, ours, value].map(thingsIn)
	const differ = (one: unknown, other: unknown) => one !== other && !same(one, other)
	for (const at of new Set([...was.keys(), ...mine.keys()])) if (differ(was.get(at), mine.get(at)) && differ(mine.get(at), is.get(at))) return true
	const [before, here, now] = [base, ours, value].map((one) => new Map(sortedSheets(one).map(({ sheet }, n) => [sheet, n])))
	const tabs = [...before.keys()].filter((tab) => here.has(tab) && now.has(tab))
	const first = (places: Map<string, number>, one: string, other: string) => places.get(one)! < places.get(other)!
	return tabs.some((one) => tabs.some((other) => first(here, one, other) !== first(before, one, other) && first(here, one, other) !== first(now, one, other)))
}

/**
 * What the tabs of what was joined are called, by id: as each side named them. Where both gave one tab a name, or gave two tabs the
 * same, theirs has it: one renamed here has the name it had again (`clash`), one that is new here a name near hers.
 * @param taken - the names that other tabs have, in small letters; those given here are added
 */
function settledNames(tabs: readonly string[], taken: Set<string>, base: Spreadsheet, ours: Spreadsheet, theirs: Spreadsheet): { names: Map<string, string>; clash: boolean } {
	const names = new Map<string, string>()
	const give = (tab: string, name: string) => {
		names.set(tab, nearName(name, taken))
		taken.add(names.get(tab)!.toLowerCase())
	}
	const named = tabs.map((tab) => ({ tab, was: nameOf(base, tab), here: nameOf(ours, tab), there: nameOf(theirs, tab) }))
	const renamedHere = named.filter(({ was, here }) => was !== undefined && here !== undefined && here !== was)
	let clash = renamedHere.some(({ was, here, there }) => there !== was && there !== here)
	let own = renamedHere.filter(({ was, there }) => there === was)
	for (const { tab, there } of named) if (there !== undefined && !own.some((one) => one.tab === tab)) give(tab, there)
	// (One that has its old name again may take that from another one renamed here.)
	for (let next; (next = own.find(({ here }) => taken.has(here!.toLowerCase()))); own = own.filter((one) => one !== next)) {
		give(next.tab, next.was!)
		clash = true
	}
	for (const { tab, here } of [...own, ...named.filter(({ tab }) => !names.has(tab) && !own.some((one) => one.tab === tab))]) give(tab, here!)
	return { names, clash }
}

/** `name`, or where it is taken one near it: `Budget (2)`. */
function nearName(name: string, taken: ReadonlySet<string>): string {
	let near = name
	for (let n = 2; taken.has(near.toLowerCase()); n++) near = `${name} (${n})`
	return near
}

/**
 * What was typed here (`here`) and elsewhere (`there`), both from `begun`, in one spreadsheet, cell by cell. Where both changed the
 * same thing, theirs stands, and `clash` says that something of hers isn't there: a tab that they deleted stays so whatever was
 * changed on it here, and one deleted here that they changed is there as they have it. Tabs are told by their ids all along, and
 * have their names again at the end: a formula reads the tab that was meant as it was typed.
 * @returns null where the two can't be joined by the cells' addresses: with rows or columns moved on either side, a value would
 *   stand beside another record
 */
export function joinedInNote(begun: Spreadsheet, here: Spreadsheet, there: Spreadsheet): { value: Spreadsheet; clash: boolean } | null {
	const all = [begun, here, there]
	// (Only those whose name isn't the same in all three: nobody else can have that.)
	const tabs = [...new Set(all.flatMap(({ sheets }) => sheets.map(({ sheet }) => sheet)))].filter((tab) => new Set(all.map((one) => nameOf(one, tab))).size > 1)
	const [base, ours, theirs] = all.map((one) => {
		// (A chart still names a tab that is deleted.)
		const names = tabs.flatMap((tab) => {
			const name = nameOf(one, tab) ?? nameOf(begun, tab)
			return name !== undefined && (hasTab(one, tab) || !one.sheets.some((other) => other.name.toLowerCase() === name.toLowerCase())) ? [[tab, [name, byId(tab)]] as const] : []
		})
		return withTabNames(one, new Map(names))
	})
	if (serializeSheet(begun) !== serializeSheet(there) && (cellsMoved(base, theirs) || cellsMoved(base, ours) || leftOut(base, theirs, ours) || leftOut(base, ours, theirs))) return null

	const [goneHere, goneThere] = [ours, theirs].map((one) => base.sheets.map(({ sheet }) => sheet).filter((tab) => !hasTab(one, tab)))
	/** Whether what was made of `one`, since the tabs that the other side left were as in `base`, is on this tab or reads it. */
	const needs = (one: Spreadsheet, was: Spreadsheet, tab: string) => lacks(withTabNames(withoutTabs(one, [tab]), new Map([[tab, [byId(tab), '']]])), was, one)
	const asBefore = withoutTabs(base, goneThere)
	const noneLeft = [...ours.sheets, ...theirs.sheets].every(({ sheet }) => goneHere.includes(sheet) || goneThere.includes(sheet))
	const back = goneHere.filter((tab) => hasTab(theirs, tab) && (noneLeft || nameOf(there, tab) !== nameOf(begun, tab) || needs(theirs, asBefore, tab)))
	const gone = [...new Set([...goneThere, ...goneHere.filter((tab) => !back.includes(tab))])]

	const [before, others] = [base, theirs].map((one) => withoutTabs(one, gone))
	const mine = withTheirsStanding(withoutTabs(withTabsBack(ours, base, goneHere, back), gone), before, others)
	const joined = mergeSheets(before, withClearedCells(others, before, mine), withClearedCells(mine, before, others)).spreadsheet
	const value = { ...joined, cells: joined.cells.filter(hasContent) }

	const taken = new Set(value.sheets.map(({ name }) => name.toLowerCase()))
	const settled = settledNames(tabs.filter((tab) => hasTab(value, tab)), taken, begun, here, there)
	// (What still names a tab that is gone, a chart, isn't to read another one that has its name now.)
	const goneNames = tabs.filter((tab) => !hasTab(value, tab)).map((tab) => [tab, [byId(tab), nearName(nameOf(begun, tab) ?? tab, taken)]] as const)
	const named = withTabNames(value, new Map(goneNames))
	const renamedInVain = goneThere.some((tab) => hasTab(here, tab) && nameOf(here, tab) !== nameOf(begun, tab))
	return {
		value: withTabNames(named, new Map([...settled.names].map(([tab, name]) => [tab, [byId(tab), name]]))),
		clash: settled.clash || back.length > 0 || renamedInVain || lacks(named, withoutTabs(base, goneHere), ours)
	}
}

/**
 * `oxidian-sheet` blocks. One changed by others still has most of its cells as they were, or something of them where rows and
 * columns moved them, unless there was next to nothing in it or they took all out.
 */
const sheetBlocks: BlockKind<Spreadsheet> = {
	find: findSheetBlocks,
	locate: locateSheetBlock,
	read: parseSheet,
	write: blockSource,
	merge: joinedInNote,
	kin(base, theirs) {
		const cells = new Set(theirs.cells.map(({ sheet, cell, input }) => `${sheet} ${cell} ${input}`))
		const kept = base.cells.filter(({ sheet, cell, input }) => cells.has(`${sheet} ${cell} ${input}`))
		if (!base.cells.length || !theirs.cells.length) return 'maybe'
		if (kept.length * 2 >= base.cells.length) return 'surely'
		const inputs = new Set(theirs.cells.map(({ input }) => input))
		return base.cells.some(({ input }) => input !== undefined && inputs.has(input)) ? 'maybe' : 'no'
	}
}

/**
 * A spreadsheet's values as a Markdown table (several, one per sheet with something in it). A cell's
 * Markdown emphasis comes along (`**=SUM(B2:B4)**` → `**12**`).
 * @param markersFor - Hands out marks for the cells' looks (`table-convert.ts` `spreadsheetToMarkdown`, which
 *   also says how columns are aligned); absent, the table is plain, each column aligned as its header cell is.
 */
export function blockAsMarkdown(spreadsheet: Spreadsheet, workbook: Workbook, markersFor?: MarkersFor): string {
	return spreadsheetToMarkdown(spreadsheet, sheetReading(spreadsheet, workbook), markersFor)
}

/** Waits (at most a few seconds) until Obsidian has read a new note's properties. */
function waitForMetadata(app: App, file: TFile, timeoutMs = 3000): Promise<void> {
	const { metadataCache } = app
	if (metadataCache.getFileCache(file)?.frontmatter) return Promise.resolve()
	return new Promise((resolve) => {
		const ref = metadataCache.on('changed', (changed) => {
			if (changed.path !== file.path) return
			metadataCache.offref(ref)
			window.clearTimeout(timer)
			resolve()
		})
		const timer = window.setTimeout(() => {
			metadataCache.offref(ref)
			resolve()
		}, timeoutMs)
	})
}

