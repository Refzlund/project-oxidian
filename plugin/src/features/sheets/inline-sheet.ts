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

import { Component, debounce, MarkdownRenderChild, MarkdownRenderer, MarkdownView, Menu, Notice, Scope, setIcon, type App, type MarkdownPostProcessorContext, type TFile } from 'obsidian'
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
import { mergeSheets } from './merge'
import { showsFramePart, type Spreadsheet } from './model'
import { mountSheet, mountSheetTable } from './mount'
import { writeSheetWithValues } from './note-values'
import { registerShortcuts, SheetSession, type RenderedMarkdown, type SheetHost } from './session.svelte'
import { vaultLinkTargets } from './link-suggest'
import { propertySources } from '../variables/brace-suggest'
import { appLocale, sheetOptionsFrom } from './sheet-options'
import { isModifierAlone } from '../../shared/modifier-keys'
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
import { formatCell } from './address'
import { SheetComments, type SheetCommentWrite } from './comment-host'
import { endsInsideCodeFence, type Edit } from '@oxidian/comments/section'
import { expectRedraw, forgetRedraw, takeRedraw, type Redraw } from '../comments/hosts/block-redraw'
import { ensureWholeOnDevice, noteEditorRefusal, writeNoteComments } from '../comments/hosts/note-comments'
import { openCommentsPanel } from '../comments/components/open-panel'

/** What a spreadsheet shown inside a note was read from, and how it's written back. */
interface SheetSource {
	/** The note whose text holds the spreadsheet. */
	path: string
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
	/** A block: moves it into a spreadsheet note of its own. */
	moveToNote?(spreadsheet: Spreadsheet, workbook: Workbook): Promise<void>
	/** A block: replaces it with a Markdown table of its values. */
	toTable?(spreadsheet: Spreadsheet, workbook: Workbook): Promise<void>
	/** The spreadsheet is a note of its own (embeds): "Copy embed link" links into it. */
	ownNote?: boolean
	/**
	 * A tab was renamed: links and cell references to it in other notes follow, as from the sheet view.
	 * Absent where nothing can name its tabs (a block in an ordinary note).
	 */
	sheetRenamed?(from: string, to: string): void
	/**
	 * A block in a note: writes the spreadsheet as it is now (a cell's comment just added or taken away) and
	 * the thread's section edits into the note as ONE undo step, then is drawn anew editing, the thread's card
	 * open (`comments/hosts/block-redraw.ts`). Absent for an embed, which saves its note as it goes.
	 * @returns the note's text afterwards
	 * @throws when the note can't be written; nothing is written then
	 */
	writeWithBlock?(spreadsheet: Spreadsheet, workbook: Workbook, section: (text: string) => readonly Edit[], anchor: { kind: 'add' | 'remove'; thread: string }): Promise<string>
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
	#saving = false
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
			notify: (message) => new Notice(message.startsWith('Oxidian') ? message : `Oxidian: ${message}`),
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
			this.#session.apply((spreadsheet) => cells(spreadsheet))
			const spreadsheet = this.#session.spreadsheet
			// (Saved by this write: the block is destroyed while it lands, and must not save again on its way out.)
			this.#dirty = false
			this.#saves++
			try {
				this.#noteText = await writeWithBlock(spreadsheet, this.#session.workbook, change.section, change.anchor)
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
		const settled = !this.#dirty && !this.#saving && saves === this.#saves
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
		this.#session.commitEdit(null)
		this.#saveSoon.cancel()
		await this.#save(false)
		this.#stopEditing()
		// Saving a block makes Live Preview draw it anew, which removes this one from the page.
		if (this.container.isConnected) this.#show()
	}

	destroy() {
		this.#session.commitEdit(null)
		this.#stopEditing()
		this.#saveSoon.cancel()
		if (this.#dirty) void this.#save(true)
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

	#stopEditing() {
		this.#editing = false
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

	async #save(final: boolean) {
		if (!this.#dirty) return
		this.#dirty = false
		this.#saves++
		this.#saving = true
		const spreadsheet = this.#session.spreadsheet
		try {
			const saved = await this.source.save(spreadsheet, this.#base ?? spreadsheet, this.#session.workbook, final)
			// Changes from elsewhere came in with the save: show them, unless more was typed meanwhile. Then the
			// base stays what the session started from, so the next save merges them in again rather than
			// reading the session's older cells as changes back.
			const showSaved = !!saved && saved !== spreadsheet && !this.#dirty
			if (showSaved) this.#session.load(saved, false)
			this.#base = saved && (showSaved || saved === spreadsheet) ? saved : spreadsheet
		} catch (error) {
			this.#dirty = true
			console.error('[Oxidian] Could not save the spreadsheet', error)
			new Notice('Oxidian: the spreadsheet could not be saved. It is kept here; press Done to try again.')
		} finally {
			this.#saving = false
		}
	}

	async #moveToNote() {
		if (!this.source.moveToNote) return
		this.#session.commitEdit(null)
		this.#saveSoon.cancel()
		this.#dirty = false
		this.#stopEditing()
		await this.source.moveToNote(this.#session.spreadsheet, this.#session.workbook)
	}

	/** "Turn into Markdown table" (blocks): asks first, since formulas are lost. */
	async toTable() {
		if (!this.source.toTable) return
		const ok = await confirmChoice(this.plugin.app, turnIntoTableQuestion(marksOn()))
		if (!ok) return
		this.#session.commitEdit(null)
		this.#dirty = false
		this.#stopEditing()
		await this.source.toTable(this.#session.spreadsheet, this.#session.workbook)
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
					let saved: Spreadsheet = spreadsheet
					await app.vault.process(this.file, (text) => {
						saved = mergeSheets(base, spreadsheet, readSheetNote(text).spreadsheet).spreadsheet
						const same = serializeSheet(saved) === serializeSheet(spreadsheet)
						if (same) saved = spreadsheet
						const calculated = same ? workbook : new Workbook(saved, this.cells.resolver(path))
						return (this.#written = writeSheetWithValues(text, saved, calculated))
					})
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
	#source: string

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
		this.#source = source
		const path = ctx.sourcePath
		this.#inline = new InlineSheet(
			plugin,
			el.createDiv(),
			{
				path,
				saveWhileEditing: false,
				load: async () => {
					const text = await this.#noteText()
					const source = this.#source
					const spreadsheet = () => parseSheet(source)
					if (text === null) return { key: source, spreadsheet, noteText: sheetBlock(spreadsheet()) }
					return { key: source, spreadsheet, noteText: text, blockFrom: this.#locate(text)?.from }
				},
				external: (noteText, blockFrom) => (this.#isNotesOwnSheet() ? cells.resolver(path) : cells.resolverAt(path, noteText, blockFrom ?? this.#sectionOffset(noteText) ?? 0)),
				save: (spreadsheet, _base, workbook, final) => this.#write(spreadsheet, workbook, final),
				canEdit: async () => {
					const text = await this.#noteText()
					if (text !== null && this.#locate(text)) return null
					return 'this spreadsheet is inside a callout, quote or list, so it can’t be saved back here. Move it out of there (or into a spreadsheet note) to edit it.'
				},
				moveToNote: (spreadsheet, workbook) => this.#moveToNote(spreadsheet, workbook),
				toTable: (spreadsheet, workbook) => this.#toTable(spreadsheet, workbook),
				// A spreadsheet note's own sheet, edited from its Markdown: other notes name its tabs.
				sheetRenamed: (from, to) => {
					const file = plugin.app.vault.getFileByPath(path)
					if (file && this.#isNotesOwnSheet()) void followSheetRename(plugin.app, file, from, to, renameNotice)
				},
				writeWithBlock: (spreadsheet, workbook, section, anchor) => this.#writeWithBlock(spreadsheet, workbook, section, anchor)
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
		const file = this.plugin.app.vault.getFileByPath(this.ctx.sourcePath)
		if (!file || !hasSheetFlag(this.plugin.app.metadataCache.getFileCache(file)?.frontmatter)) return false
		const info = this.ctx.getSectionInfo(this.containerEl)
		if (!info) return true
		return isNotesOwnSheet(info.text, lineOffset(info.text, info.lineStart), true)
	}

	/** The note's current text: from its open editor if there is one (it may not be saved yet). */
	async #noteText(): Promise<string | null> {
		const editor = this.#editorView()
		if (editor) return editor.editor.getValue()
		const file = this.plugin.app.vault.getFileByPath(this.ctx.sourcePath)
		return file ? this.plugin.app.vault.cachedRead(file) : null
	}

	#editorView(): MarkdownView | null {
		for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view
			if (view instanceof MarkdownView && view.file?.path === this.ctx.sourcePath && view.getMode() === 'source') return view
		}
		return null
	}

	/** Where Obsidian says this block's section starts, as an offset into `text`. */
	#sectionOffset(text: string): number | undefined {
		const info = this.ctx.getSectionInfo(this.containerEl)
		return info ? lineOffset(text, info.lineStart) : undefined
	}

	#locate(text: string) {
		return locateSheetBlock(text, this.#source, this.#sectionOffset(text))
	}

	/**
	 * Changes the note: through its open editor (keeping cursor and undo), or on disk. `onDisk`: when the
	 * block is going away with the note, whose editor may already have saved for the last time.
	 */
	async #replace(transform: (text: string, block: { from: number; to: number }) => string | null, onDisk = false): Promise<boolean> {
		const view = onDisk ? null : this.#editorView()
		if (view) {
			const text = view.editor.getValue()
			const block = this.#locate(text)
			if (!block) return false
			const next = transform(text, block)
			if (next === null) return false
			// Only what changed is replaced, so the editor keeps its cursor and undo history.
			const { from, to, insert } = changedRange(text, next)
			view.editor.replaceRange(insert, view.editor.offsetToPos(from), view.editor.offsetToPos(to))
			return true
		}
		const file = this.plugin.app.vault.getFileByPath(this.ctx.sourcePath)
		if (!file) return false
		let done = false
		await this.plugin.app.vault.process(file, (text) => {
			const block = this.#locate(text)
			const next = block ? transform(text, block) : null
			done = next !== null
			return next ?? text
		})
		return done
	}

	/** The note's text with this block holding `spreadsheet`, or null when the block isn't found (or isn't closed). */
	#rewritten(text: string, spreadsheet: Spreadsheet, workbook: Workbook, ownSheet: boolean): string | null {
		const block = this.#locate(text)
		if (!block) return null
		const blocks = findSheetBlocks(text)
		const fenced = blocks.find((b) => b.from === block.from)
		if (!fenced?.closed) return null
		// A spreadsheet note's own sheet (shown as Markdown): its values section is kept in step too.
		if (ownSheet && blocks[0] === fenced) return writeSheetWithValues(text, spreadsheet, workbook)
		return text.slice(0, block.from) + sheetBlock(spreadsheet) + text.slice(block.to)
	}

	async #write(spreadsheet: Spreadsheet, workbook: Workbook, final: boolean) {
		const ownSheet = this.#isNotesOwnSheet()
		const ok = await this.#replace((text) => this.#rewritten(text, spreadsheet, workbook, ownSheet), final)
		if (!ok) throw new Error('The spreadsheet block was not found in the note any more')
		this.#source = blockSource(spreadsheet)
	}

	/** A new or deleted thread: the block (its cell) and the thread's lines, one undo step of the note. */
	async #writeWithBlock(spreadsheet: Spreadsheet, workbook: Workbook, section: (text: string) => readonly Edit[], anchor: { kind: 'add' | 'remove'; thread: string }): Promise<string> {
		const path = this.ctx.sourcePath
		const source = blockSource(spreadsheet)
		const ownSheet = this.#isNotesOwnSheet()
		// (Left before writing: Live Preview draws the block anew while the write lands.)
		expectRedraw(path, source, { thread: anchor.kind === 'add' ? anchor.thread : null })
		let written: string
		try {
			written = await writeNoteComments(this.plugin, path, section, {
				kind: anchor.kind,
				edits: (text) => {
					const next = this.#rewritten(text, spreadsheet, workbook, ownSheet)
					return next === null ? null : [changedRange(text, next)]
				}
			})
		} catch (error) {
			forgetRedraw(path, source)
			throw error
		}
		this.#source = source
		return written
	}

	async #moveToNote(spreadsheet: Spreadsheet, workbook: Workbook) {
		const file = await this.createNote(this.ctx.sourcePath, writeSheetWithValues(newSheetNote(), spreadsheet, workbook))
		// The embed only shows as a spreadsheet once Obsidian has read the new note's properties.
		await waitForMetadata(this.plugin.app, file)
		const link = this.plugin.app.fileManager.generateMarkdownLink(file, this.ctx.sourcePath)
		const ok = await this.#replace((text, block) => text.slice(0, block.from) + `!${link}` + text.slice(block.to))
		if (!ok) new Notice(`Oxidian: created ${file.basename}, but the block couldn't be replaced in this note.`)
	}

	async #toTable(spreadsheet: Spreadsheet, workbook: Workbook) {
		// (A cell still waiting would be `#N/A` in the table for good: `turnBlockIntoTable`.)
		if (workbook.waiting) {
			new Notice(answersStillWorking)
			return
		}
		// The looks go as marks, their rules into the note's formatting section, in the same write. An
		// unclosed block is left alone, as #write leaves it: where it ends isn't known.
		const ok = await this.#replace((text, block) => {
			if (!findSheetBlocks(text).find((b) => b.from === block.from)?.closed) return null
			return applyEdits(text, styledTableEdits(text, block.from, block.to, (markersFor) => blockAsMarkdown(spreadsheet, workbook, markersFor), marksOn()))
		})
		if (!ok) new Notice('Oxidian: the spreadsheet block was not found in the note any more.')
	}
}

/** A block's text between its fences, as the code block processor passes it. */
function blockSource(spreadsheet: Spreadsheet): string {
	return sheetBlock(spreadsheet).split('\n').slice(1, -1).join('\n')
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

