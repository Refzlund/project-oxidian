import { onValuesArrived } from '../../shared/values-arrived'
import { Component, debounce, Keymap, MarkdownRenderChild, MarkdownView, Notice, Scope, setIcon, type MarkdownPostProcessorContext, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import { changedRange, drawingBlock, drawingProperty, findDrawingBlocks, hasDrawingFlag, lineOffset, locateBlock, newDrawingNote, parseDrawing, readDrawingNote, serializeDrawing, writeDrawingNote, type ParsedDrawing } from './format'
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
import { pluginColorHost } from '../../shared/color-host'
import { expectRedraw, forgetRedraw, takeRedraw, type Redraw } from '../comments/hosts/block-redraw'
import { ensureWholeOnDevice, noteEditorRefusal, writeNoteComments } from '../comments/hosts/note-comments'

interface Source {
	/** The note whose text holds the drawing (and decides its values). */
	path: string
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
	moveToNote?(drawing: ParsedDrawing): Promise<void>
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
	 * A block in a note: writes the drawing as it is now (a pin just added or taken away) and the thread's
	 * section edits into the note as ONE undo step, then is drawn anew editing, the thread's card open
	 * (`block-redraw.ts`). Absent for an embed, which saves its drawing note as it goes.
	 * @throws when the note can't be written; nothing is written then
	 */
	writeWithBlock?(drawing: ParsedDrawing, section: (text: string) => readonly Edit[], anchor: { kind: 'add' | 'remove'; thread: string }): Promise<void>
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
	#saving = false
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
		const settled = !this.#dirty && !this.#saving && saves === this.#saves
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
		// A frame's embed opens the editor on that frame.
		if (this.options.frame) this.#session.pendingFrame = this.options.frame
		this.#pushScope()
		this.#show()
	}

	async done() {
		if (!this.#editing) return
		this.#session.finishTyping?.()
		this.#saveSoon.cancel()
		await this.#save(false)
		this.#stopEditing()
		// Saving a block makes Live Preview draw it anew, which removes this one from the page.
		if (this.container.isConnected) this.#show()
	}

	destroy() {
		this.#settingsOff()
		this.#session.finishTyping?.()
		this.#stopEditing()
		this.#saveSoon.cancel()
		if (this.#dirty) void this.#save(true)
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
		block()
		const drawing = this.#session.drawing
		// (Saved by this write: the block is destroyed while it lands, and must not save again on its way out.)
		this.#dirty = false
		this.#saves++
		try {
			await write(drawing, section, anchor)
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

	#stopEditing() {
		this.#editing = false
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

	async #save(final: boolean) {
		if (!this.#dirty) return
		this.#dirty = false
		this.#saves++
		this.#saving = true
		const drawing = this.#session.drawing
		try {
			const saved = await this.source.save(drawing, this.#base ?? drawing, final)
			this.#base = saved ?? drawing
			// Changes from elsewhere came in with the save: show them, unless more was drawn meanwhile.
			if (saved && saved !== drawing && !this.#dirty) this.#session.drawing = saved
		} catch (error) {
			this.#dirty = true
			console.error('[Oxidian] Could not save the drawing', error)
			new Notice('Oxidian: the drawing could not be saved. It is kept here; press Done to try again.')
		} finally {
			this.#saving = false
		}
	}

	async #moveToNote() {
		if (!this.source.moveToNote) return
		this.#session.finishTyping?.()
		this.#saveSoon.cancel()
		this.#dirty = false
		this.#stopEditing()
		await this.source.moveToNote(this.#session.drawing)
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
						let saved: ParsedDrawing = drawing
						await app.vault.process(this.file, (text) => {
							saved = mergeDrawings(base, drawing, readDrawingNote(text).drawing).drawing
							return (this.#text = this.#written = writeDrawingNote(text, saved))
						})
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
	#source: string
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
		this.#source = source
		this.#inline = new InlineDrawing(plugin, service, el.createDiv(), {
			path: ctx.sourcePath,
			saveWhileEditing: false,
			load: async () => {
				const text = await this.#noteText()
				const drawing = parseDrawing(this.#source)
				this.#text = text ?? ''
				if (text === null) return { drawing, noteText: drawingBlock(drawing) }
				const block = this.#locate(text)
				return { drawing, noteText: text, blockFrom: block?.from }
			},
			save: (drawing, _base, final) => this.#write(drawing, final),
			canEdit: async () => {
				const text = await this.#noteText()
				if (text !== null && this.#locate(text)) return null
				return 'this drawing is inside a callout, quote or list, so it can\u2019t be saved back here. Move it out of there (or into a drawing note) to edit it.'
			},
			moveToNote: (drawing) => this.#moveToNote(drawing),
			owner: this,
			comments: {
				text: () => this.#text,
				cannotWrite: () => {
					if (endsInsideCodeFence(this.#text)) return unclosedFenceReason
					if (!this.#locate(this.#text)) return 'this drawing block can\u2019t be found in the note, so comments can\u2019t be saved'
					return noteEditorRefusal(plugin.app, ctx.sourcePath)
				},
				// Through the note's open editor outside its undo, or on disk (`comments/hosts/note-comments.ts`).
				write: async (section) => {
					this.#text = await writeNoteComments(plugin, ctx.sourcePath, section)
				},
				// A new or deleted thread: the block (its pin) and the thread's lines, one undo step of the note.
				writeWithBlock: async (drawing, section, anchor) => {
					const source = innerSource(drawing)
					// (Left before writing: Live Preview draws the block anew while the write lands.)
					expectRedraw(ctx.sourcePath, source, { thread: anchor.kind === 'add' ? anchor.thread : null })
					const isDrawingNote = this.#isDrawingNote()
					try {
						this.#text = await writeNoteComments(plugin, ctx.sourcePath, section, {
							kind: anchor.kind,
							edits: (text) => {
								const next = this.#rewritten(text, drawing, isDrawingNote)
								return next === null ? null : [changedRange(text, next)]
							}
						})
					} catch (error) {
						forgetRedraw(ctx.sourcePath, source)
						throw error
					}
					this.#source = source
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

	#locate(text: string) {
		const info = this.ctx.getSectionInfo(this.containerEl)
		const near = info ? lineOffset(text, info.lineStart) : undefined
		return locateBlock(text, this.#source, near)
	}

	/**
	 * Changes the note: through its open editor (keeping cursor and undo), or on disk. `onDisk`: when the
	 * drawing is going away with the note, whose editor may already have saved for the last time.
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

	/** Whether the note is a drawing note (its first block is its own drawing, shown here as Markdown). */
	#isDrawingNote(): boolean {
		const file = this.plugin.app.vault.getFileByPath(this.ctx.sourcePath)
		return hasDrawingFlag(file ? this.plugin.app.metadataCache.getFileCache(file)?.frontmatter : null)
	}

	/** The note's text with this block holding `drawing`, or null when the block isn't found (or isn't closed). */
	#rewritten(text: string, drawing: ParsedDrawing, isDrawingNote: boolean): string | null {
		const block = this.#locate(text)
		if (!block) return null
		const blocks = findDrawingBlocks(text)
		const fenced = blocks.find((b) => b.from === block.from)
		if (!fenced?.closed) return null
		// A drawing note's own drawing (shown as Markdown): its text section is kept in step too.
		if (isDrawingNote && blocks[0] === fenced) return writeDrawingNote(text, drawing)
		return text.slice(0, block.from) + drawingBlock(drawing) + text.slice(block.to)
	}

	async #write(drawing: ParsedDrawing, final: boolean) {
		const isDrawingNote = this.#isDrawingNote()
		// Going away (the note closing, or redrawn): straight to disk, since a closing editor may already
		// have saved for the last time. Obsidian merges it into the editor if that's still open.
		const onDisk = final
		const ok = await this.#replace((text) => this.#rewritten(text, drawing, isDrawingNote), onDisk)
		if (!ok) throw new Error('The drawing block was not found in the note any more')
		this.#source = innerSource(drawing)
	}

	async #moveToNote(drawing: ParsedDrawing) {
		const file = await createDrawingNote(this.plugin, drawing, this.ctx.sourcePath)
		// The embed only shows as a drawing once Obsidian has read the new note's properties.
		await waitForMetadata(this.plugin, file)
		const link = this.plugin.app.fileManager.generateMarkdownLink(file, this.ctx.sourcePath)
		const ok = await this.#replace((text, block) => text.slice(0, block.from) + `!${link}` + text.slice(block.to))
		if (!ok) new Notice(`Oxidian: created ${file.basename}, but the block couldn't be replaced in this note.`)
	}
}

/** A drawing's block text between its fences, as the code block processor passes it. */
function innerSource(drawing: ParsedDrawing): string {
	return drawingBlock(drawing).split('\n').slice(1, -1).join('\n')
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
