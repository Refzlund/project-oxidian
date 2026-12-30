import { onValuesArrived } from '../../shared/values-arrived'
import { Component, debounce, Keymap, MarkdownRenderChild, Notice, Scope, setIcon, type MarkdownPostProcessorContext, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import { BlockGone, BlockNote, notInNote, savedAsItGoes, type BlockKind, type FoundBlock } from '../../shared/block-note'
import { otherStands } from '../../shared/not-saved'
import { reported } from '../../shared/reported'
import { saveOnQuit } from '../../shared/quit-saves'
import { changedRange, drawingBlock, drawingProperty, findDrawingBlocks, hasDrawingFlag, locateBlock, newDrawingNote, parseDrawing, readDrawingNote, serializeDrawing, writeDrawingNote, type ParsedDrawing } from './format'
import { mergeDrawings } from './merge'
import { mountDrawing } from './mount'
import { loadView, saveView } from './camera-store'
import { renameNotice } from './rename-notice'
import { embedLink, followFrameRename, frameEmbedLink } from './host-helpers'
import { openLink } from '../../shared/open-link'
import { renderProperties } from '../../shared/properties'
import { DrawingSession, drawingOptions, registerShortcuts, type DrawingHost } from './session.svelte'
import { renderDrawingText, valuesFor } from './text'
import { createTextEditor } from './markdown-editor'
import { plainFieldTyping, typingRulesOf } from '../variables/plain-field-typing'
import { draggedImages, draggedNotes, imageUrl, pickImage, saveImage } from './media'
import { askMermaid, askName, askWebAddress, pickEmbedTarget, renderVaultEmbed } from './embed-host'
import { pickIcon } from './icon-picker'
import { drawingViewType } from './view-type'
import { isModifierAlone } from '../../shared/modifier-keys'
import { chartContextFor, findSheetChart } from './chart-host'
import { endsInsideCodeFence, type Edit } from '@oxidian/comments/section'
import { unclosedBlockReason, unclosedFenceReason } from '../comments/gate'
import { confirmChoice } from '../../shared/confirm-choice'
import { DrawingCommentHost } from './comment-host'
import { openCommentsPanel } from '../comments/components/open-panel'
import { sheetNotice } from '../sheets/sheet-notice'
import { pluginColorHost } from '../../shared/color-host'
import { expectRedraw, forgetRedraw, takeRedraw, type Redraw } from '../comments/hosts/block-redraw'
import { ensureWholeOnDevice, noteEditorRefusal, writeNoteComments } from '../comments/hosts/note-comments'
import { whileWorking } from '../../shared/held-work'

interface Source {
	/** The note whose text holds the drawing (and decides its values). */
	path: string
	/** That note's name now, or the last it had. */
	name(): string
	/** Reads the drawing and the note's text; `blockFrom` is where its block starts in that text. */
	load(): Promise<{ drawing: ParsedDrawing; noteText: string; blockFrom?: number } | null>
	/**
	 * Saves `drawing`, made from `base` (the version last read or saved). Returns what was saved, which
	 * may include changes made elsewhere meanwhile. `final`: the drawing is going away (note closing).
	 */
	save(drawing: ParsedDrawing, base: ParsedDrawing, final: boolean): Promise<ParsedDrawing | void>
	/** Save while editing (embeds), or only when done (blocks, whose note redraws them on every change). */
	saveWhileEditing: boolean
	/** Whether the drawing can be edited here (blocks inside callouts and lists can't be written back). */
	canEdit?(): Promise<string | null>
	/** A block: moves it, made from `base`, into a drawing note of its own. False: it is still here, and the person is told. */
	moveToNote?(drawing: ParsedDrawing, base: ParsedDrawing): Promise<boolean>
	/** The drawing is a note of its own (embeds), whose properties can be edited on it. */
	ownNote?: boolean
	/**
	 * Where the drawing's comment threads are written (the note holding the comments section: the drawing
	 * note of an embed, the note around a block). Without it, the editor here shows no comments.
	 */
	comments?: InlineComments
	/** What the comments pane is remembered by (the embed's or block's `Component`). */
	owner?: object
}

/** How an in-place drawing writes its comments into the note holding them. */
interface InlineComments {
	/** That note's text, as last read or written. */
	text(): string
	/** Why comments can't be written there now, or null. */
	cannotWrite(): string | null
	/**
	 * Applies section edits to the note, worked out against its text then.
	 * @throws when the note can't be written
	 */
	write(section: (text: string) => readonly Edit[]): Promise<void>
	/**
	 * A block in a note: writes the drawing as it is now, made from `base` (a pin just added or taken away), and the thread's
	 * section edits into the note as ONE undo step, then is drawn anew editing, the thread's card open
	 * (`block-redraw.ts`). Absent for an embed, which saves its drawing note as it goes.
	 * @throws when the note can't be written; nothing is written then
	 */
	writeWithBlock?(drawing: ParsedDrawing, base: ParsedDrawing, section: (text: string) => readonly Edit[], anchor: { kind: 'add' | 'remove'; thread: string }): Promise<void>
}

/**
 * A drawing shown inside a note: a picture that turns into the editor in place (double-click, or the
 * pencil button), and back with Done or Escape. Used by `![[Drawing]]` embeds and `oxidian-drawing` blocks.
 */
export class InlineDrawing {
	#session: DrawingSession
	#unmount: (() => void) | null = null
	/** Stops following the settings (`destroy`). */
	#settingsOff: () => void
	#editing = false
	/** While editing, and after it as long as something isn't saved: ends its saving as Obsidian quits (`saveOnQuit`). */
	#notOnQuit: (() => void) | null = null
	/** The save that is under way. */
	#running: Promise<void> | null = null
	/** It is being moved to a note of its own: until that is done, what is here may be nowhere else. */
	#moving = false
	/** Closed: nothing of it is on the page any more. */
	#gone = false
	/** Counts saves started, so a reload can tell its read overlapped one. */
	#saves = 0
	#dirty = false
	/** The drawing as last read or saved: the base for merging changes made elsewhere. */
	#base: ParsedDrawing | null = null
	#body: HTMLElement
	#toolbar: HTMLElement
	#scope: Scope
	#scopePushed = false
	/** Who follows the note's text for its comments section (`comment-host.ts`). */
	#textListeners = new Set<() => void>()
	/** This drawing's comments host, when it shows comments. */
	#comments: DrawingCommentHost | null = null

	constructor(
		private plugin: OxidianPlugin,
		private service: VariablesService,
		private container: HTMLElement,
		private source: Source,
		private options: { frame?: string; width?: number } = {}
	) {
		container.addClass('oxidian-drawing-inline')
		if (options.width) container.style.width = `${options.width}px`
		this.#body = container.createDiv({ cls: 'oxidian-drawing-inline-body' })
		this.#toolbar = container.createDiv({ cls: 'oxidian-drawing-inline-actions' })
		const edit = this.#toolbar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Edit drawing here', type: 'button' } })
		setIcon(edit, 'lucide-pencil')
		edit.addEventListener('click', (e) => {
			e.preventDefault()
			e.stopPropagation()
			void this.edit()
		})
		// A frame's embed: the arrow opens the drawing note on that frame (as editing here shows it).
		if (options.frame && source.ownNote) {
			const frame = options.frame
			const open = this.#toolbar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Open this frame in its drawing', type: 'button' } })
			setIcon(open, 'lucide-arrow-right')
			open.addEventListener('click', (e) => {
				e.preventDefault()
				e.stopPropagation()
				const file = plugin.app.vault.getFileByPath(source.path)
				if (file) void plugin.app.workspace.getLeaf(Keymap.isModEvent(e)).openFile(file, { eState: { subpath: `#${frame}` } })
			})
		}

		// Where Obsidian keeps the open preview, so hovering again doesn't stack a second one.
		const hoverParent: { hoverPopover: unknown } = { hoverPopover: null }
		const host: DrawingHost = {
			renderText: (el, text, id, edit) => renderDrawingText(plugin.app, plugin, service, el, text, id, source.path, this.#session.values, edit),
			createTextEditor: (el, options) => createTextEditor(plugin.app, el, { ...options, sourcePath: source.path }),
			plainFieldTyping: (before, typed) => plainFieldTyping(before, typed, typingRulesOf(plugin.settings.data)),
			imageUrl: (src) => imageUrl(plugin.app, src, source.path),
			saveImage: (data, name) => saveImage(plugin.app, data, name, source.path),
			pickImage: () => pickImage(plugin.app),
			pickIcon: () => pickIcon(plugin.app),
			draggedImages: () => draggedImages(plugin.app),
			draggedNotes: () => draggedNotes(plugin.app, source.path),
			renderEmbed: (el, link) => renderVaultEmbed(plugin.app, el, link, source.path),
			pickEmbed: () => pickEmbedTarget(plugin.app, source.path),
			askWebAddress: (initial) => askWebAddress(plugin.app, initial),
			askMermaid: (initial) => askMermaid(plugin.app, initial),
			askName: (title, initial, options) => askName(plugin.app, title, initial, options),
			saveBrushes: (brushes) => {
				plugin.settings.data.drawings.brushes = brushes
				plugin.settings.changed()
			},
			saveSettings: (change) => {
				Object.assign(plugin.settings.data.drawings, change)
				plugin.settings.changed()
			},
			colors: pluginColorHost(plugin),
			sheetChart: (note, name) => findSheetChart(plugin.app, note, name, source.path),
			openLink: (href, newTab) => openLink(plugin.app, href, source.path, newTab),
			embedLink: (path) => embedLink(plugin.app, path, source.path),
			// (The drawings' own hover setting, as in the drawing view: Ctrl/Cmd by default, so moving shapes over a link pops nothing.)
			hoverLink: (event, target, linktext) =>
				plugin.app.workspace.trigger('hover-link', { event, source: drawingViewType, hoverParent, targetEl: target, linktext, sourcePath: source.path }),
			done: () => void this.done()
		}
		if (source.moveToNote) host.moveToNote = () => void this.#moveToNote()
		// Comments show while editing in place (a picture embed shows no pins: the overlay is the editor's).
		if (plugin.comments && source.comments) {
			const comments = this.#commentsHost(source.comments, source.owner ?? this)
			this.#comments = comments
			host.overlay = comments
			host.comments = comments
		}
		if (source.ownNote) {
			const app = plugin.app
			host.renderProperties = (el) => renderProperties(app, el, source.path, [drawingProperty])
			// The in-place editor has its own size, so its view is kept apart from the drawing view's.
			host.loadView = () => loadView(app, `${source.path}|inline`)
			host.saveView = (view) => saveView(app, `${source.path}|inline`, view)
			host.frameEmbedLink = (frame) => {
				const file = app.vault.getFileByPath(source.path)
				return file ? frameEmbedLink(app, file, frame) : ''
			}
			host.frameRenamed = (from, to) => {
				const file = app.vault.getFileByPath(source.path)
				if (file) void followFrameRename(app, file, from, to, renameNotice)
			}
		}
		this.#session = new DrawingSession(host, (drawing) => this.#changed(drawing))
		this.#session.file = source.path
		this.#session.path = source.path
		this.#scope = new Scope(plugin.app.scope)
		registerShortcuts(this.#scope, this.#session, plugin.app.scope, { find: true })
		this.#session.options = drawingOptions(plugin.settings.data)
		// (As the drawing view does: a setting changed while the note is open, new mind maps' defaults say, applies at once.)
		this.#settingsOff = plugin.settings.onChange(() => (this.#session.options = drawingOptions(plugin.settings.data)))

		container.addEventListener('dblclick', (e) => {
			if (this.#editing) return
			e.preventDefault()
			e.stopPropagation()
			void this.edit()
		})
		// While editing, the note around it mustn't react to clicks and keys (Live Preview would select the embed).
		// A modifier alone goes on: Obsidian listens for Ctrl/Cmd over a hovered link to show its preview.
		for (const type of ['mousedown', 'pointerdown', 'click', 'keydown', 'keyup', 'touchstart', 'contextmenu']) {
			container.addEventListener(type, (e) => {
				if (this.#editing && !isModifierAlone(e)) e.stopPropagation()
			})
		}
		// The drawing's shortcuts only apply while it has the focus; clicking into the note gives them back.
		container.addEventListener('focusin', () => {
			if (this.#editing) this.#pushScope()
		})
		container.addEventListener('focusout', (e) => {
			const to = (e as FocusEvent).relatedTarget as Node | null
			if (!to || !container.contains(to)) this.#popScope()
		})
	}

	get editing() {
		return this.#editing
	}

	/** Whether nothing made here is in hand any more, nor just being saved. */
	get idle() {
		return !this.#editing && !this.#dirty && !this.#running && !this.#moving
	}

	/** Reads the drawing again; while there are unsaved changes here, only the values. */
	async reload() {
		const saves = this.#saves
		const loaded = await this.source.load()
		if (!loaded) {
			this.#body.empty()
			this.#body.createDiv({ cls: 'oxidian-drawing-missing', text: 'This drawing can\u2019t be found.' })
			return
		}
		// Reloads also come for values (any note's metadata changing): only a drawing that really changed
		// replaces the one shown, which would end its undo history and any stroke being drawn.
		// A read that overlapped one of our saves may hold the drawing from before it: values only then.
		const settled = !this.#dirty && !this.#running && !this.#moving && saves === this.#saves
		if (settled && serializeDrawing(loaded.drawing) !== serializeDrawing(this.#session.drawing)) {
			this.#session.drawing = loaded.drawing
		}
		if (settled) this.#base = loaded.drawing
		this.#textChanged()
		const values = valuesFor(this.plugin, this.service, loaded.noteText, this.source.path, loaded.blockFrom)
		this.#session.values = values
		this.#session.chartContext = chartContextFor(this.plugin.app, this.service, this.source.path, loaded.noteText, values, loaded.blockFrom)
		this.#session.valuesVersion++
		if (!this.#unmount) this.#show()
	}

	async edit() {
		if (this.#editing) return
		const reason = this.source.canEdit ? await this.source.canEdit() : null
		if (reason) {
			new Notice(`Oxidian: ${reason}`)
			return
		}
		this.#editing = true
		this.#notOnQuit ??= saveOnQuit(() => this.#saveNow())
		// A frame's embed opens the editor on that frame.
		if (this.options.frame) this.#session.pendingFrame = this.options.frame
		this.#pushScope()
		this.#show()
	}

	async done() {
		if (!this.#editing) return
		await this.#saveNow()
		this.#stopEditing()
		// Saving a block makes Live Preview draw it anew, which removes this one from the page.
		if (this.container.isConnected) this.#show()
	}

	/** Saves what was made here, a text still being typed included. */
	async #saveNow() {
		this.#session.finishTyping?.()
		this.#saveSoon.cancel()
		await this.#save(false)
	}

	destroy() {
		this.#settingsOff()
		this.#session.finishTyping?.()
		this.#stopEditing()
		this.#gone = true
		this.#saveSoon.cancel()
		// (What it still has goes with it, `savedAsItGoes`. Asked for until then: Obsidian may quit while a save before it runs.)
		void this.#save(true).finally(() => this.#askedNoMore())
		this.#unmount?.()
		this.#unmount = null
	}

	/** This drawing's comments host, writing through `comments` (`comment-host.ts`). */
	#commentsHost(comments: InlineComments, owner: object): DrawingCommentHost {
		const app = this.plugin.app
		return new DrawingCommentHost({
			ui: this.plugin.comments,
			owner,
			path: () => this.source.path,
			session: () => this.#session,
			confirm: (message, action) => confirmChoice(app, { title: 'Delete comment pin', message, confirm: action }),
			notify: (message) => new Notice(`Oxidian: ${message}`),
			openPanel: () => openCommentsPanel(app, this.plugin.manifest.id),
			writer: {
				text: () => comments.text(),
				cannotWrite: () => comments.cannotWrite(),
				write: async (section, block, anchor) => {
					const reason = comments.cannotWrite()
					if (reason) throw new Error(reason)
					// (Never into sync's placeholder of the note: the pin's save below writes it on disk too.)
					await ensureWholeOnDevice(this.plugin, this.source.path)
					if (block && anchor && comments.writeWithBlock) {
						await this.#writeWithBlock(comments.writeWithBlock, section, block, anchor)
						return
					}
					// The pin (an undo step in the editor). An embed saves its drawing now, before the lines.
					block?.()
					if (this.source.saveWhileEditing && this.#dirty) {
						this.#saveSoon.cancel()
						await this.#save(false)
						if (this.#dirty) throw new Error('the drawing could not be saved')
					}
					await comments.write(section)
					this.#textChanged()
				},
				onText: (changed) => {
					this.#textListeners.add(changed)
					return () => this.#textListeners.delete(changed)
				}
			}
		})
	}

	/**
	 * A block's new or deleted thread: the pin (an undo step in the editor here), then the drawing as it is now
	 * and the thread's lines into the note as one undo step there. What was drawn here since the last save goes
	 * with it, as Done would save it.
	 */
	async #writeWithBlock(write: NonNullable<InlineComments['writeWithBlock']>, section: (text: string) => readonly Edit[], block: () => void, anchor: { kind: 'add' | 'remove'; thread: string }) {
		this.#saveSoon.cancel()
		// (What others made of it comes in with a save that is still under way.)
		while (this.#running) await this.#running
		block()
		const drawing = this.#session.drawing
		// (Saved by this write: the block is destroyed while it lands, and must not save again on its way out.)
		this.#dirty = false
		this.#saves++
		try {
			await write(drawing, this.#base ?? drawing, section, anchor)
		} catch (error) {
			this.#dirty = true
			throw error
		}
		this.#base = drawing
		this.#textChanged()
	}

	/**
	 * Goes on after a block was drawn anew for its comment (`block-redraw.ts`): editing in place, and the
	 * thread's card open to reply.
	 */
	async resume(thread: string | null) {
		await this.edit()
		if (thread) this.#comments?.openToReply(thread)
	}

	/** The note's text changed: what follows its comments section reads it again. */
	#textChanged() {
		for (const changed of [...this.#textListeners]) changed()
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
	}

	#show() {
		this.#unmount?.()
		this.#unmount = null
		this.#body.empty()
		this.container.toggleClass('is-editing', this.#editing)
		this.#toolbar.toggle(!this.#editing)
		const height = Math.max(320, Math.min(700, this.container.clientHeight || 400))
		this.#unmount = mountDrawing(this.#body, this.#session, this.#editing ? 'edit' : 'picture', this.#editing ? { height } : { frame: this.options.frame })
		if (this.#editing) (this.#body.querySelector('.oxidian-drawing-editor') as HTMLElement | null)?.focus()
	}

	#changed(drawing: ParsedDrawing) {
		this.#session.drawing = drawing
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
		const drawing = this.#session.drawing
		try {
			const save = (leaving: boolean) => this.source.save(drawing, this.#base ?? drawing, leaving && !late)
			const saved = await (final ? savedAsItGoes(save) : save(false))
			// Changes from elsewhere came in with the save: show them, unless more was drawn meanwhile. Then the base stays what
			// the session has, so the next save joins them again rather than reading them as taken out here.
			const showSaved = !!saved && saved !== drawing && !this.#dirty
			if (showSaved) this.#session.drawing = saved
			this.#base = showSaved ? saved : drawing
		} catch (error) {
			this.#dirty = true
			console.error('[Oxidian] Could not save the drawing', error)
			// (Not in the note any more, or not to be told from another: no later try can work.)
			const never = error instanceof BlockGone
			if (final || never) {
				this.#dirty = false
				// (As it is now: more may have been made while it was tried.)
				tellWith(this.#session.drawing, (copy) => notInNote(error, 'drawing', this.source.name(), copy))
			} else if (!this.#gone) new Notice('Oxidian: the drawing could not be saved. It is kept here; press Done to try again.')
		}
	}

	async #moveToNote() {
		if (!this.source.moveToNote) return
		this.#session.finishTyping?.()
		this.#saveSoon.cancel()
		// (What others made of it comes in with a save that is still under way.)
		while (this.#running) await this.#running
		const unsaved = this.#dirty
		this.#dirty = false
		this.#stopEditing()
		this.#moving = true
		let done = false
		try {
			const { moveToNote } = this.source
			done = await whileWorking('a drawing being moved out of a note', () => moveToNote.call(this.source, this.#session.drawing, this.#base ?? this.#session.drawing))
		} catch (error) {
			console.error('[Oxidian] Could not move the drawing to its own note', error)
			new Notice('Oxidian: the drawing couldn’t be moved to a note of its own, so it stays here.')
		} finally {
			this.#moving = false
		}
		if (done) return
		// (Still in the note as it was: what wasn't saved before isn't there.)
		this.#dirty ||= unsaved
		await this.#save(false)
	}
}

/** `![[Drawing]]` and `![[Drawing#Frame]]`: Obsidian's embed of a note, replaced for drawing notes. */
export class DrawingEmbed extends Component {
	containerEl: HTMLElement
	#inline: InlineDrawing | null = null
	#written: string | null = null
	/** The drawing note's text as last read or written, for its comments. */
	#text = ''

	constructor(
		private plugin: OxidianPlugin,
		private service: VariablesService,
		ctx: { containerEl: HTMLElement },
		private file: TFile,
		private subpath: string
	) {
		super()
		this.containerEl = ctx.containerEl
		this.containerEl.addClass('oxidian-drawing-embed')
	}

	async loadFile() {
		if (!this.#inline) {
			// `![[Drawing|400]]`: Obsidian passes the size as the embed's `width`, or only as its `alt` text.
			const size = /^\s*(\d+)(?:\s*x\s*\d+)?\s*$/.exec(this.containerEl.getAttribute('alt') ?? '')
			const width = Number(this.containerEl.getAttribute('width')) || (size ? Number(size[1]) : undefined)
			const frame = this.subpath.replace(/^#/, '').trim() || undefined
			const { app } = this.plugin
			this.#inline = new InlineDrawing(
				this.plugin,
				this.service,
				this.containerEl.createDiv(),
				{
					path: this.file.path,
					name: () => this.file.basename,
					saveWhileEditing: true,
					ownNote: true,
					load: async () => {
						if (!app.vault.getFileByPath(this.file.path)) return null
						const text = await app.vault.cachedRead(this.file)
						this.#text = text
						return { drawing: readDrawingNote(text).drawing, noteText: text }
					},
					owner: this,
					comments: {
						text: () => this.#text,
						cannotWrite: () => {
							// (`writeDrawingNote` drops everything after an unclosed block, the comments section with it.)
							if (findDrawingBlocks(this.#text)[0]?.closed === false) return unclosedBlockReason('drawing')
							if (endsInsideCodeFence(this.#text)) return unclosedFenceReason
							return noteEditorRefusal(app, this.file.path)
						},
						// Through the drawing note's editor when it is also open as Markdown, outside its undo (`comments/hosts/note-comments.ts`).
						write: async (section) => {
							this.#text = this.#written = await writeNoteComments(this.plugin, this.file.path, section)
						}
					},
					// Merged with what's on disk now, so a change made elsewhere meanwhile (sync, another pane) stays.
					save: async (drawing, base) => {
						let [saved, clash] = [drawing, false]
						await app.vault.process(this.file, (text) => {
							;({ value: saved, clash } = joinedDrawings(base, drawing, readDrawingNote(text).drawing))
							return (this.#text = this.#written = writeDrawingNote(text, saved))
						})
						if (clash) tellWith(drawing, (copy) => otherStands('drawing', this.file.basename, true, copy))
						return serializeDrawing(saved) === serializeDrawing(drawing) ? drawing : saved
					}
				},
				{ frame, width }
			)
			this.registerEvent(
				app.vault.on('modify', (f) => {
					if (f.path === this.file.path) void this.#outside()
				})
			)
			this.registerEvent(app.metadataCache.on('changed', () => this.#refresh()))
			this.registerEvent(onValuesArrived(app, () => this.#refresh()))
		}
		await this.#inline.reload()
	}

	#refresh = debounce(() => void this.#inline?.reload(), 300, true)

	async #outside() {
		const text = await this.plugin.app.vault.cachedRead(this.file)
		if (text === this.#written) return
		this.#refresh()
	}

	onunload() {
		this.#inline?.destroy()
		this.#inline = null
	}
}

/** An `oxidian-drawing` block in any note: drawn as a picture, edited in place, saved back into the note. */
export class BlockDrawing extends MarkdownRenderChild {
	#inline: InlineDrawing
	#note: BlockNote<ParsedDrawing>
	/** The note's text as last read or written, for its comments (a block's threads are the note's). */
	#text = ''

	constructor(
		private plugin: OxidianPlugin,
		private service: VariablesService,
		el: HTMLElement,
		source: string,
		private ctx: MarkdownPostProcessorContext
	) {
		super(el)
		this.#note = new BlockNote(plugin.app, drawingBlocks, source, ctx, el)
		this.#inline = new InlineDrawing(plugin, service, el.createDiv(), {
			path: ctx.sourcePath,
			name: () => this.#note.name,
			saveWhileEditing: false,
			load: async () => {
				if (this.#inline.idle) await this.#note.settle()
				const text = await this.#note.text()
				const drawing = parseDrawing(this.#note.source)
				this.#text = text ?? ''
				if (text === null) return { drawing, noteText: drawingBlock(drawing) }
				return { drawing, noteText: text, blockFrom: this.#note.locate(text)?.from }
			},
			save: async (drawing, base, leaving) => {
				// (The text kept too: Obsidian tells of the change only later, and until then no comment could be written into it.)
				const { value, clash } = await this.#note.save(drawing, base, (text, block, value) => (this.#text = this.#put(text, block, value)), leaving)
				if (clash) this.#tellClash(drawing)
				return value
			},
			canEdit: async () => {
				if (this.#inline.idle && (await this.#note.settle())) await this.#inline.reload()
				const text = await this.#note.text()
				if (text !== null && this.#note.locate(text)) return null
				if (text !== null && this.#note.changedIn(text)) return 'this drawing was just changed elsewhere. Try again in a moment, or close the note and open it again.'
				return 'this drawing is inside a callout, quote or list, so it can\u2019t be saved back here. Move it out of there (or into a drawing note) to edit it.'
			},
			moveToNote: (drawing, base) => this.#moveToNote(drawing, base),
			owner: this,
			comments: {
				text: () => this.#text,
				cannotWrite: () => {
					if (endsInsideCodeFence(this.#text)) return unclosedFenceReason
					if (!this.#note.locate(this.#text)) return 'this drawing block can\u2019t be found in the note, so comments can\u2019t be saved'
					return noteEditorRefusal(plugin.app, ctx.sourcePath)
				},
				// Through the note's open editor outside its undo, or on disk (`comments/hosts/note-comments.ts`).
				write: async (section) => {
					this.#text = await writeNoteComments(plugin, ctx.sourcePath, section)
				},
				// A new or deleted thread: the block (its pin) and the thread's lines, one undo step of the note.
				writeWithBlock: async (drawing, base, section, anchor) => {
					const { value, clash, place, written } = await this.#note.joined(drawing, base)
					const source = written((text, block) => this.#put(text, block, value)) ?? innerSource(value)
					// (Left before writing: Live Preview draws the block anew while the write lands.)
					expectRedraw(ctx.sourcePath, source, { thread: anchor.kind === 'add' ? anchor.thread : null })
					try {
						this.#text = await writeNoteComments(plugin, ctx.sourcePath, section, {
							kind: anchor.kind,
							edits: (text) => {
								const block = place(text)
								return block && [changedRange(text, this.#put(text, block, value))]
							}
						})
					} catch (error) {
						forgetRedraw(ctx.sourcePath, source)
						throw error
					}
					this.#note.wrote(source)
					if (clash) this.#tellClash(drawing)
				}
			}
		})
		this.#redraw = takeRedraw(ctx.sourcePath, source)
	}

	/** Set when this block is the one drawn anew after its comment was written: it goes on from there. */
	#redraw: Redraw | null = null

	onload() {
		const redraw = this.#redraw
		this.#redraw = null
		void this.#inline.reload().then(() => redraw && this.#inline.resume(redraw.thread))
		this.registerEvent(this.plugin.app.metadataCache.on('changed', () => this.#refresh()))
		this.registerEvent(onValuesArrived(this.plugin.app, () => this.#refresh()))
	}

	onunload() {
		this.#inline.destroy()
	}

	#refresh = debounce(() => void this.#inline.reload(), 300, true)

	/** Whether the note is a drawing note (its first block is its own drawing, shown here as Markdown). */
	#isDrawingNote(): boolean {
		const { file } = this.#note
		return hasDrawingFlag(file ? this.plugin.app.metadataCache.getFileCache(file)?.frontmatter : null)
	}

	/** The note's text with `block` holding `drawing`. */
	#put(text: string, block: FoundBlock, drawing: ParsedDrawing): string {
		// A drawing note's own drawing (shown as Markdown): its text section is kept in step too.
		if (this.#isDrawingNote() && findDrawingBlocks(text)[0].from === block.from) return writeDrawingNote(text, drawing)
		return text.slice(0, block.from) + drawingBlock(drawing) + text.slice(block.to)
	}

	/** Tells that where others changed the same thing as here, theirs is in the note. */
	#tellClash(drawing: ParsedDrawing) {
		tellWith(drawing, (copy) => otherStands('drawing', this.#note.name, true, copy))
	}

	/** Moves the drawing into a note of its own, with what others made of it meanwhile. Returns whether it is gone from this one. */
	async #moveToNote(drawing: ParsedDrawing, base: ParsedDrawing): Promise<boolean> {
		const { value, clash, place } = await this.#note.joined(drawing, base)
		const file = await createDrawingNote(this.plugin, value, this.ctx.sourcePath)
		// The embed only shows as a drawing once Obsidian has read the new note's properties.
		await waitForMetadata(this.plugin, file)
		const link = this.plugin.app.fileManager.generateMarkdownLink(file, this.ctx.sourcePath)
		const ok = await this.#note.change((text) => {
			const block = place(text)
			return block && text.slice(0, block.from) + `!${link}` + text.slice(block.to)
		})
		if (!ok) new Notice(`Oxidian: created ${file.basename}, but the block couldn't be replaced in this note.`)
		else if (clash) this.#tellClash(drawing)
		return ok
	}
}

/**
 * Tells what became of `drawing`, with its block to copy.
 * @param say - the sentence, told whether there is anything to copy
 */
function tellWith(drawing: ParsedDrawing, say: (copy: boolean) => string) {
	const copy = reported('Drawing: what couldn’t be saved could not be written out to copy.', () => drawingBlock(drawing))
	sheetNotice(say(copy !== undefined), { copy })
}

/** A drawing's block text between its fences, as the code block processor passes it. */
function innerSource(drawing: ParsedDrawing, over?: string): string {
	return drawingBlock(drawing, over).split('\n').slice(1, -1).join('\n')
}

/**
 * What was drawn here (`ours`) and elsewhere (`theirs`), both from `base`, in one drawing. Where both changed the same thing,
 * theirs stands (`clash`).
 */
function joinedDrawings(base: ParsedDrawing, ours: ParsedDrawing, theirs: ParsedDrawing): { value: ParsedDrawing; clash: boolean } {
	const { drawing, conflicts } = mergeDrawings(base, ours, theirs)
	if (!conflicts.length && !stackedAnew(base, theirs)) return { value: drawing, clash: false }
	// (The order of the shapes, which one lies over which, is that of the drawing named first.)
	const value = mergeDrawings(base, theirs, ours).drawing
	// (A shape changed on one side stays though the other deleted it: only what isn't there of hers is a clash to tell of.)
	return { value, clash: mergeDrawings(base, ours, value).conflicts.length > 0 || stackedBack(base, ours, value) }
}

/** Whether two shapes that `ours` stacked the other way round than `base` are in `value` as they were in `base`. */
function stackedBack(base: ParsedDrawing, ours: ParsedDrawing, value: ParsedDrawing): boolean {
	const [was, is] = [base, value].map(({ elements }) => new Map(elements.map(({ id }, n) => [id, n])))
	/** The highest place in `value` of any shape so far that was at `n` or above it in `base`, for all `n` in one tree (Fenwick). */
	const highest = new Array<number>(was.size + 1).fill(-1)
	for (const { id } of ours.elements) {
		const [before, now] = [was.get(id), is.get(id)]
		if (before === undefined || now === undefined) continue
		// (One below it here that was above it before, and is again.)
		for (let n = was.size - before; n > 0; n -= n & -n) if (highest[n] > now) return true
		for (let n = was.size - before; n <= was.size; n += n & -n) highest[n] = Math.max(highest[n], now)
	}
	return false
}

/** Whether the shapes that both drawings have lie over each other in another order in `after`. */
function stackedAnew(before: ParsedDrawing, after: ParsedDrawing): boolean {
	const order = (one: ParsedDrawing, other: ParsedDrawing) => {
		const ids = new Set(other.elements.map(({ id }) => id))
		return one.elements.map(({ id }) => id).filter((id) => ids.has(id))
	}
	const now = order(after, before)
	return order(before, after).some((id, n) => id !== now[n])
}

/** `oxidian-drawing` blocks. One changed by others still has a shape it had, unless it had none or they took all out. */
const drawingBlocks: BlockKind<ParsedDrawing> = {
	find: findDrawingBlocks,
	locate: locateBlock,
	read: parseDrawing,
	write: innerSource,
	merge: joinedDrawings,
	kin(base, theirs) {
		const ids = new Set(theirs.elements.map(({ id }) => id))
		if (base.elements.some(({ id }) => ids.has(id))) return 'surely'
		return !base.elements.length || !ids.size ? 'maybe' : 'no'
	}
}

function waitForMetadata(plugin: OxidianPlugin, file: TFile, timeoutMs = 3000): Promise<void> {
	const { metadataCache } = plugin.app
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

/** Creates a drawing note (with an optional drawing in it) where new drawings go, and returns it. */
export async function createDrawingNote(plugin: OxidianPlugin, drawing: ParsedDrawing | null, nearPath: string, folderPath?: string): Promise<TFile> {
	const { app } = plugin
	const configured = plugin.settings.data.drawings.folder.trim().replace(/^\/+|\/+$/g, '')
	let folder = folderPath ?? configured
	if (!folderPath && !configured) folder = app.fileManager.getNewFileParent(nearPath).path
	if (folder && folder !== '/' && !app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder)
	const stamp = window.moment().format('YYYY-MM-DD HH.mm.ss')
	const base = `${folder && folder !== '/' ? `${folder}/` : ''}Drawing ${stamp}`
	let path = `${base}.md`
	for (let n = 2; app.vault.getAbstractFileByPath(path); n++) path = `${base} ${n}.md`
	const text = drawing ? writeDrawingNote(newDrawingNote(), drawing) : newDrawingNote()
	return app.vault.create(path, text)
}
