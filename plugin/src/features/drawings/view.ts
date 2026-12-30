import { onValuesArrived } from '../../shared/values-arrived'
import { debounce, Notice, Scope, TextFileView, type App, type Menu, type TFile, type WorkspaceLeaf } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import { drawingProperty, findDrawingBlocks, readDrawingNote, serializeDrawing, writeDrawingNote, type ParsedDrawing } from './format'
import { hiddenIn, LostWords, nameOf, replacedIn, type HiddenWords } from './lost-words'
import { applyEdits, endsInsideCodeFence, type Edit } from '@oxidian/comments/section'
import { recordOf } from '@oxidian/notes'
import { unclosedBlockReason, unclosedFenceReason } from '../comments/gate'
import { DrawingCommentHost } from './comment-host'
import { confirmChoice } from '../../shared/confirm-choice'
import { mergeDrawings } from './merge'
import { mountDrawing } from './mount'
import { loadView, saveView } from './camera-store'
import { renameNotice } from './rename-notice'
import { embedLink, followFrameRename, frameEmbedLink } from './host-helpers'
import { openLink } from '../../shared/open-link'
import { syncOf, watchSync } from '../../shared/sync-notice'
import { refreshLiveViews, type LiveHost, type LiveLink } from '../../shared/live-view'
import { kindAndPlace } from '@oxidian/protocol'
import { copyOffer, NotSaved } from '../../shared/not-saved'
import { reported } from '../../shared/reported'
import { saveOnQuit } from '../../shared/quit-saves'
import { boundHere, changedFrom, endSaving, letGoHere, missedHere, newerHere, savingHere, tookHere, turnsOf } from '../../shared/disk-seen'
import { lastSavedOf, mergeAround, noteFilesOf, readFilled, saveViewFile } from '../../shared/save-over'
import { sheetNotice } from '../sheets/sheet-notice'
import { merge3, plainBreaks, withBreaksOf } from '@oxidian/content'
import { renderProperties } from '../../shared/properties'
import { DrawingSession, drawingOptions, registerShortcuts, type DrawingHost } from './session.svelte'
import { renderDrawingText, valuesFor } from './text'
import { createTextEditor } from './markdown-editor'
import { plainFieldTyping, typingRulesOf } from '../variables/plain-field-typing'
import { draggedImages, draggedNotes, imageUrl, pickImage, saveImage } from './media'
import { askMermaid, askName, askWebAddress, pickEmbedTarget, renderVaultEmbed } from './embed-host'
import { pickIcon } from './icon-picker'
import { chartContextFor, findSheetChart } from './chart-host'

import { drawingViewType } from './view-type'
import { openCommentsPanel } from '../comments/components/open-panel'
import { pluginColorHost } from '../../shared/color-host'

export { drawingViewType }

export interface ViewModes {
	/** Opens the leaf's note as Markdown, and remembers that for this leaf. */
	openAsMarkdown(leaf: WorkspaceLeaf): void
}

/** What this device knows of one drawing's words, for all of its panes, and for the next time it is opened. */
interface KnownWords {
	/** The hidden ones told of, while the note has them (`nameOf`). */
	told: Set<string>
	/** What was written here in its shapes (`LostWords.opened`). */
	wrote: Map<string, string>
}

/** By vault, then by the drawing's path. */
const knownWords = new WeakMap<App, Map<string | null, KnownWords>>()

function knownWordsOf(app: App, path: string | null): KnownWords {
	const drawings = knownWords.get(app) ?? new Map<string | null, KnownWords>()
	knownWords.set(app, drawings)
	const known = drawings.get(path) ?? { told: new Set(), wrote: new Map() }
	drawings.set(path, known)
	return known
}

/** The drawing has another name now: what is known of its words goes with it. */
function renameKnownWords(app: App, from: string | null, to: string) {
	const drawings = knownWords.get(app)
	const known = drawings?.get(from)
	if (!drawings || !known) return
	drawings.delete(from)
	drawings.set(to, known)
}

/** Those of `words` that weren't told of before; they count as told of from now on. */
function notToldYet({ told }: KnownWords, words: readonly HiddenWords[]): HiddenWords[] {
	const news = words.filter((one) => !told.has(nameOf(one)))
	for (const one of news) told.add(nameOf(one))
	return news
}

/** Forgets those told of that the drawing hides no more: lost once more, they are told of once more. */
function forgetTold({ told }: KnownWords, drawing: () => ParsedDrawing) {
	if (!told.size) return
	const there = new Set(hiddenIn(drawing()).map(nameOf))
	for (const name of told) if (!there.has(name)) told.delete(name)
}

/**
 * A drawing note, shown as its drawing. The note's text stays the source: changes are written back into it.
 *
 * → KEY: saves and outside changes take turns (`#serial`), as in the spreadsheet view: a save never writes
 *   over a change being read in, and a change landing during a save (another device's reply, say) is
 *   looked at once the save is done, not skipped.
 * → KEY: bound live (`LiveHost`, by sync), every change goes into the note's live document at once and other
 *   people's arrive from it; the live text is then the base for merging (`#onDisk`), and Obsidian's own saves
 *   coming back as `modify` are ignored (`#diskChange`), as in the spreadsheet view.
 */
export class DrawingView extends TextFileView implements LiveHost {
	#session: DrawingSession
	#unmount: (() => void) | null = null
	/**
	 * The base for merging outside changes: the note's text as last read from or written to disk, or while
	 * bound live, as last agreed with the live document.
	 */
	#onDisk = ''
	/** Changes not yet saved to disk, or while bound live, not yet sent to the live document. */
	#pending = false
	/** The note's text as last agreed with the live document, once that is let go of. */
	#agreed = ''
	/** Which note was let go of last (`LiveLink.fileId`). */
	#leftId: string | undefined
	/**
	 * Let go of the live note: its text as last agreed with it, with what its file changed to since (`#fileMoved`), for as long as it may be
	 * bound again. Null where that isn't known.
	 */
	#agreedBefore: string | null = null
	/** The drawing as last changed here, until it is written into `data` (a write that threw is made again). */
	#unwritten: ParsedDrawing | null = null
	/** Tells the person of a drawing that can't be saved for a while. */
	readonly #notSaved = new NotSaved(() => this.file?.basename ?? 'This drawing', 'drawn', () => {
		this.#live?.changed()
		return this.save()
	})
	/** The file changed elsewhere and that isn't taken in yet (it failed): no save writes over it (`#fileChanged`). */
	#unread = false
	/** How many changes of the file it was told of are still to be looked at (`onModify`). */
	#toRead = 0
	/** The view is closing (`onClose`): already gone from its pane, so a failed last save can't keep the note here. */
	#leaving = false
	/** It closed and its last save failed: the next is the only other try (`#writeLate`). */
	#late = false
	/** Until then, ends its being asked for as Obsidian quits (`saveOnQuit`). */
	#notOnQuit: (() => void) | null = null
	/** Its live binding threw, and nothing of it is sent until that works again (`liveFailing`). */
	#recovering = false
	/** Words that lost to others written at the same moment, to tell of. */
	readonly #lostWords = new LostWords()
	/** The note's text as last read from or written to disk (the base for a real outside edit while bound live). */
	#diskText = ''
	/** What the file holds after a save, as far as this view knows, where that isn't just what was to be saved (`writeData`). */
	#inFile: string | null = null
	/** The awareness of the note let go of last, which has `#agreed`; or null. */
	#leftNote: object | null = null
	/** The awareness of the note that has all that is just being saved (`#savesNow`), or null. */
	#savingNote: object | null = null
	/** Whether that had been sent by the time the note was let go of, in a save that began before. */
	#isSent = false
	/** The file of the note that `#live` is of: this view may show another one already. */
	#boundTo: TFile | null = null
	/** Closed, with nothing left to save. */
	#closed = false
	/** What the file changed to as this view wrote over it, and from what, where the note lacks that (`missedHere`). */
	#missed: { from: string; now: string } | null = null
	/** Bound to the note's live document by sync, or null. */
	#live: LiveLink | null = null
	/** The last save or outside change under way; the next one waits for it (`#serial`). */
	#queue: Promise<unknown> = Promise.resolve()
	/** Who follows `data` for its comments section (`comment-host.ts`). */
	#textListeners = new Set<() => void>()

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: OxidianPlugin,
		private service: VariablesService,
		private modes: ViewModes
	) {
		super(leaf)
		this.#session = new DrawingSession(
			{
				renderText: (el, text, id, edit) => renderDrawingText(this.app, plugin, service, el, text, id, this.file?.path ?? '', this.#session.values, edit),
				createTextEditor: (el, options) => createTextEditor(this.app, el, { ...options, sourcePath: this.file?.path ?? '' }),
				plainFieldTyping: (before, typed) => plainFieldTyping(before, typed, typingRulesOf(plugin.settings.data)),
				imageUrl: (src) => imageUrl(this.app, src, this.file?.path ?? ''),
				saveImage: (data, name) => saveImage(this.app, data, name, this.file?.path ?? ''),
				pickImage: () => pickImage(this.app),
				pickIcon: () => pickIcon(this.app),
				draggedImages: () => draggedImages(this.app),
				draggedNotes: () => draggedNotes(this.app, this.file?.path ?? ''),
				renderEmbed: (el, link) => renderVaultEmbed(this.app, el, link, this.file?.path ?? ''),
				pickEmbed: () => pickEmbedTarget(this.app, this.file?.path ?? ''),
				askWebAddress: (initial) => askWebAddress(this.app, initial),
				askMermaid: (initial) => askMermaid(this.app, initial),
				askName: (title, initial, options) => askName(this.app, title, initial, options),
				saveBrushes: (brushes) => {
					plugin.settings.data.drawings.brushes = brushes
					plugin.settings.changed()
				},
				saveSettings: (change) => {
					Object.assign(plugin.settings.data.drawings, change)
					plugin.settings.changed()
				},
				colors: pluginColorHost(plugin),
				sheetChart: (note, name) => findSheetChart(this.app, note, name, this.file?.path ?? ''),
				openLink: (href, newTab) => openLink(this.app, href, this.file?.path ?? '', newTab),
				embedLink: (path) => embedLink(this.app, path, this.file?.path ?? ''),
				hoverLink: (event, target, linktext) =>
					this.app.workspace.trigger('hover-link', { event, source: drawingViewType, hoverParent: this, targetEl: target, linktext, sourcePath: this.file?.path ?? '' }),
				openProperties: () => {
					const commands = (this.app as unknown as { commands?: { executeCommandById(id: string): boolean } }).commands
					commands?.executeCommandById('properties:open-local')
				},
				// Drawn once the note is known (the editor mounts before it is), and again for each note shown.
				renderProperties: (el) => (this.file ? renderProperties(this.app, el, this.file.path, [drawingProperty]) : () => {}),
				openAsMarkdown: () => this.modes.openAsMarkdown(this.leaf),
				activeView: () => (this.app.workspace.activeLeaf === this.leaf ? this.containerEl : null),
				loadView: () => (this.file ? loadView(this.app, this.file.path) : null),
				saveView: (view) => this.file && saveView(this.app, this.file.path, view),
				frameEmbedLink: (frame) => (this.file ? frameEmbedLink(this.app, this.file, frame) : ''),
			frameRenamed: (from, to) => {
				if (this.file) void followFrameRename(this.app, this.file, from, to, renameNotice)
			},
				...this.#commentsHost()
			},
			(drawing) => this.#changed(drawing)
		)
		this.#applyOptions()
		this.scope = new Scope(this.app.scope)
		registerShortcuts(this.scope, this.#session, this.app.scope, { find: true })
	}

	getViewType() {
		return drawingViewType
	}

	getIcon() {
		return 'lucide-pencil-ruler'
	}

	getDisplayText() {
		return this.file?.basename ?? 'Drawing'
	}

	async onOpen() {
		this.contentEl.addClass('oxidian-drawing-view')
		this.#unmount = mountDrawing(this.contentEl, this.#session, 'edit')
		this.registerEvent(this.app.metadataCache.on('changed', () => this.#refreshValues()))
		// A spreadsheet read in the background (a chart's range, `{{Budget:A1}}`) doesn't change any metadata.
		this.registerEvent(onValuesArrived(this.app, () => this.#refreshValues()))
		this.register(watchSync(syncOf(this.plugin), (notice) => (this.#session.syncNotice = notice)))
		this.register(this.plugin.settings.onChange(() => {
			this.#applyOptions()
			this.#refreshValues()
		}))
		// (Obsidian's own save as it quits knows of no text that is still being typed.)
		this.register(
			saveOnQuit(
				() => {
					this.#session.finishTyping?.()
					return this.save()
				},
				() => this.#pending
			)
		)
	}

	async onUnloadFile(file: TFile) {
		// Text still being typed belongs in the save Obsidian makes now.
		this.#session.finishTyping?.()
		await super.onUnloadFile(file)
	}

	async onClose() {
		// (Obsidian has detached the view already, `View.close`: whatever its last save does, this drawing won't stay here.)
		this.#leaving = true
		// (Text still being typed, while the editor that holds it is there.)
		this.#session.finishTyping?.()
		this.#unmount?.()
		this.#unmount = null
		// Obsidian's own close makes the last save now and calls off the one waiting (`loadFile(null)` → `onUnloadFile`): left to that
		// one, two seconds later, Obsidian quitting before it lost the changes.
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

	setViewData(data: string, _clear: boolean): void {
		this.data = data
		this.#onDisk = data
		this.#agreedBefore = null
		this.#forgetLeft()
		this.#diskText = data
		if (this.#bound) this.#joins(this.#bound)
		this.#pending = false
		this.#unwritten = null
		this.#unread = false
		this.#session.file = this.file?.path ?? null
		this.#session.path = this.#session.file
		this.#session.drawing = readDrawingNote(data).drawing
		const known = this.#knownWords
		forgetTold(known, () => this.#session.drawing)
		this.#tellOfWords(notToldYet(known, this.#lostWords.opened(this.#session.drawing, known.wrote)))
		// (Once the note is known: its comments follow the path, `comment-host.ts`.)
		this.#textChanged()
		this.#computeValues()
		refreshLiveViews(this.plugin)
	}

	/** A link to `Drawing#Frame` (or the frame embed's arrow) opens the drawing on that frame. */
	setEphemeralState(state: unknown): void {
		super.setEphemeralState(state)
		const subpath = (state as { subpath?: unknown } | null)?.subpath
		if (typeof subpath === 'string' && subpath.startsWith('#') && subpath.length > 1) this.#session.pendingFrame = subpath.slice(1)
	}

	async onRename(file: TFile) {
		await super.onRename(file)
		// Same drawing (undo history kept); only what shows its properties follows the new name.
		// Obsidian calls this for every rename in the vault.
		if (file !== this.file) return
		renameKnownWords(this.app, this.#session.file, file.path)
		// `file` too: sync binds the view by it (`liveFile`), and a stale one let the drawing stop being live.
		this.#session.file = file.path
		this.#session.path = file.path
		// Its comments are the renamed note's (`comment-host.ts`).
		this.#textChanged()
	}

	clear(): void {
		this.data = ''
		this.#notSaved.end()
		this.#unwritten = null
		this.#session.file = null
		this.#session.path = null
		this.#session.drawing = { version: 1, elements: [] }
		this.#textChanged()
		refreshLiveViews(this.plugin)
	}

	async save(clear?: boolean) {
		await this.#serial(() => (this.#late ? this.#writeLate() : this.#write(clear)))
	}

	/**
	 * The last save of a view that closed without it, two seconds after. The view hears of no change of the file any more, so
	 * that is read first. Failing too, it is said, once; with nothing here that isn't in the note or sent, nothing is written.
	 */
	async #writeLate() {
		if (!this.file || !this.#pending) return this.#endsHere()
		this.#unread = true
		try {
			await this.#write()
			// (Nothing threw, and it isn't in the file all the same: a program wrote there at every try, or another file is there by now.)
			if (!this.#allInFile) this.#tellLost()
		} catch (error) {
			this.#tellLost()
			throw error
		} finally {
			this.#pending = false
			this.#endsHere()
		}
	}

	/** Writes the text as it is now (inside `#serial`). */
	async #write(clear?: boolean) {
		// (Let go of with nothing to write, the note is left as the file has it: a change there that can't be taken in would
		// only keep her on it.)
		const left = !!clear && this.#unread && this.#allInFile
		try {
			// (Written over, what somebody else saved in the file would be gone: taken in first, or nothing is written.)
			if (this.#unread && this.file && !left) await this.#fileChanged(this.file)
			this.#writeData()
		} catch (error) {
			// (Closing, there is one more try, `#writeLate`, and nothing left to do in the view until then.)
			if (this.#leaving) throw error
			this.#notSaved.tell('file', true)
			// (Obsidian cancels going to another note then: this one stays.)
			if (clear) new Notice('Oxidian: this drawing couldn’t be saved, so it stays open here with your changes.')
			throw error
		}
		this.#notSaved.tell('file', false)
		// (Its live binding failing, the note is let go without the changes since: said, after one more try.)
		if (clear && this.#notSaved.unsent) {
			this.#live?.changed()
			await Promise.resolve()
			if (this.#notSaved.unsent && this.data !== this.#onDisk) this.#tellLost()
		}
		// Obsidian writes the text as it is now; changes made while that write is under way are still unsaved.
		let written = this.data
		// Bound live, text written straight into `data` (comments) goes to the live document too.
		if (this.#bound && written !== this.#onDisk) {
			this.#pending = true
			this.#bound.changed()
		}
		this.#inFile = null
		this.#savesNow(left ? null : written)
		let isSent: boolean
		try {
			const had = lastSavedOf(this)
			await super.save(clear)
			// (An older Obsidian saves by itself, without `writeData`, over whatever is there. So nobody knows what it held.)
			if (this.#inFile === null && had !== null && had !== written) this.#saved(null, written)
			written = this.#inFile ?? written
			this.#takeMissed()
			isSent = this.#isSent
		} finally {
			this.#savesNow(null)
		}
		this.#diskText = written
		if (this.#bound) return
		// (Let go of while it was written, the note had it already, and may have gone on from it by then.)
		if (!isSent) this.#fileMoved(this.#onDisk, written)
		this.#onDisk = written
		this.#pending = this.data !== written
	}

	/**
	 * What is just being saved, said to the note's other panes here (`disk-seen.ts`), or null once that is over. Let go of the
	 * note, only what that had by then is in it: anything after that is for the others to take in from the file.
	 */
	#savesNow(text: string | null) {
		if (this.#savingNote) endSaving(this.#savingNote, this)
		this.#savingNote = null
		// (Not sent yet, it is with the next that is: `liveSent`.)
		this.#isSent = text === this.#onDisk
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
		if (this.#bound && !this.#closed) {
			;[this.#leftNote, this.#leftId, this.#agreed] = [this.#bound.awareness, this.#bound.fileId, this.#onDisk]
			this.#agreedBefore = this.#agreed
		} else if (this.#live) letGoHere(this.#live.awareness, this)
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

	/**
	 * Bound to `link` again: the base is the note's text as last agreed with it, whatever it says first.
	 * → GOTCHA: told from the file, all that was sent since its last save would be a change of this device not sent yet: a shape that somebody
	 *   deleted meanwhile came back for everybody, and one's own words were written over theirs. What one took back oneself came back too.
	 * → KEY: what was sent and isn't in the note counts as taken out by somebody. It is in this device's document before it counts as sent,
	 *   and what the server refuses of that is kept beside the vault.
	 * → NOTE: in another note, which may never have had it, the file is the base.
	 */
	#goesOnFrom({ fileId }: LiveLink) {
		if (this.#agreedBefore === null || fileId === undefined || fileId !== this.#leftId) return
		this.#onDisk = this.#agreedBefore
		this.#pending = !!this.#unwritten || this.data !== this.#onDisk
	}

	/**
	 * Let go of the live note, its file held `was` and holds `now`. Sync reads that in before the note is bound again, so what it changed
	 * counts as the note's too (it isn't where sync can't join the two, and keeps the file's as a copy). All else is as it was agreed: the
	 * file says nothing of what was only sent.
	 */
	#fileMoved(was: string, now: string) {
		const agreed = this.#agreedBefore
		if (agreed === null || was === now) return
		// (Nothing was only in the note, or nothing is any more: it goes by the file, with nothing to read, however long it stays let go of.)
		if (agreed === was || agreed === now) {
			this.#agreedBefore = now
			return
		}
		const [base, file, note] = [was, now, agreed].map((text) => readDrawingNote(text).drawing)
		this.#agreedBefore = writeDrawingNote(now, mergeDrawings(base, file, note).drawing, now)
	}

	/**
	 * What was agreed with the note let go of, where the file's new text `now` was made from that (sync writes the note there): it has a shape
	 * that was made in the note alone. Null where none tells: it may as well be another program's, which never saw what was only sent.
	 * → GOTCHA: a shape that both change to the same tells nothing: a program that was asked for the same may have.
	 */
	#agreedIn(now: string): string | null {
		const agreed = this.#agreedBefore
		if (agreed === null || agreed === this.#diskText) return null
		const [there, had, sent] = [now, this.#diskText, agreed].map((text) => new Set(readDrawingNote(text).drawing.elements.map(({ id }) => id)))
		return [...there].some((id) => sent.has(id) && !had.has(id)) ? agreed : null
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
	 * The note is let go without the latest changes: said, with the note's text that has them to copy, where it can be made.
	 * (It can only where taking in is what fails, so the text may always lack what others changed.)
	 */
	#tellLost() {
		const copy = reported('Drawing: its unsaved changes could not be written out to copy.', () => this.getViewData())
		const lost = `“${this.file?.basename ?? 'This drawing'}” couldn’t be saved as it closed, so your latest changes aren’t in the note.`
		sheetNotice(copy === undefined ? lost : `${lost} ${copyOffer(true)}`, { copy })
	}

	/** Tells of words that lost to others written at the same moment, with them to copy (`lost-words.ts`). */
	#tellOfWords(words: readonly HiddenWords[]) {
		for (const { shown, hidden } of words) {
			const kept = shown === null ? 'It is deleted now.' : shown.trim() ? `The other is shown: ${shown}` : 'It is shown without words.'
			sheetNotice(`Two people changed one shape in “${this.file?.basename ?? 'this drawing'}” at the same moment. ${kept}\nThis one isn’t: ${hidden}`, { copy: hidden })
		}
	}

	get #knownWords(): KnownWords {
		return knownWordsOf(this.app, this.#session.file)
	}

	/** The note was written here: tells of words that went with that and that no pane has told of. */
	#tellOfGone() {
		let read: ParsedDrawing | null = null
		const written = () => (read ??= readDrawingNote(this.data).drawing)
		const known = this.#knownWords
		this.#tellOfWords(this.#lostWords.wrote(written).filter((one) => !known.told.has(nameOf(one))))
		forgetTold(known, written)
	}

	/** Why comments can't be written into this note now, or null (`CommentHost.cannotWrite`). */
	cannotWriteComments(): string | null {
		if (!this.file) return 'This drawing is no longer open'
		// The server takes no change from a reader, comments included: one written here would vanish.
		if (this.#live?.readOnly) return 'You can only read this drawing, so you can’t comment on it'
		// `writeDrawingNote` drops everything after an unclosed block, the comments section with it.
		if (findDrawingBlocks(this.data)[0]?.closed === false) return unclosedBlockReason('drawing')
		// (Any other unclosed fence: a section written after it would be part of the code, read by nobody.)
		if (endsInsideCodeFence(this.data)) return unclosedFenceReason
		return null
	}

	/**
	 * @description Writes comments into the note, in turn with saves and outside changes (`#serial`): unsaved
	 *   drawing changes are saved first, on their own, then the section edits (worked out against the text as it
	 *   is then) as a save of their own. With `block` (a pin added or taken away), that drawing change and the
	 *   section edits go out in one save instead.
	 * @param section - the section edits for the text they're applied to
	 * @param block - changes the drawing (through the editor, so it's an undo step there)
	 * @throws when comments can't be written here now (`cannotWriteComments`), or the save fails
	 */
	writeComments(section: (text: string) => readonly Edit[], block?: () => void): Promise<void> {
		return this.#serial(async () => {
			const reason = this.cannotWriteComments()
			if (reason) throw new Error(reason)
			if (block) block()
			else if (this.#pending) await this.#write()
			const edits = section(this.data)
			if (!edits.length && !block) return
			this.data = applyEdits(this.data, edits)
			this.#pending = true
			this.#textChanged()
			await this.#write()
		})
	}

	/** The comments host this view gives its drawing (`DrawingHost.overlay` and `.comments`), when comments are on. */
	#commentsHost(): Pick<DrawingHost, 'overlay' | 'comments'> {
		const ui = this.plugin.comments
		if (!ui) return {}
		const comments = new DrawingCommentHost({
			ui,
			owner: this.leaf,
			// The note shown (none before Obsidian has read it, or after it is let go), following renames.
			path: () => this.#session.path ?? '',
			session: () => this.#session,
			confirm: (message, action) => confirmChoice(this.app, { title: 'Delete comment pin', message, confirm: action }),
			notify: (message) => new Notice(`Oxidian: ${message}`),
			openPanel: () => openCommentsPanel(this.app, this.plugin.manifest.id),
			writer: {
				text: () => this.data ?? '',
				cannotWrite: () => this.cannotWriteComments(),
				write: (section, block) => this.writeComments(section, block),
				onText: (changed) => {
					this.#textListeners.add(changed)
					return () => this.#textListeners.delete(changed)
				}
			}
		})
		return { overlay: comments, comments }
	}

	/** `data` changed, or the note it is (another one, or renamed): what follows its comments section reads it again. */
	#textChanged() {
		for (const changed of [...this.#textListeners]) reported('Drawing: what follows its comments failed.', changed)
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
		super.onPaneMenu(menu, source)
	}

	#changed(drawing: ParsedDrawing) {
		const [text, wasPending] = [this.data, this.#pending]
		this.#unwritten = drawing
		this.#pending = true
		this.requestSave()
		this.#live?.changed()
		this.#writeData()
		// → GOTCHA: nothing changed (or two changes that undo each other), so nothing is ever sent, and what arrives next would be merged with a change of this device: the order
		//   of its shapes would stand, and take back what somebody else brought to the front.
		if (this.#live ? this.data === this.#onDisk : !wasPending && this.data === text) this.#pending = false
		this.#textChanged()
		this.#computeValues()
	}

	/** Writes the drawing into the note's text, when it changed here. */
	#writeData() {
		if (!this.#unwritten) return
		const drawing = this.#unwritten
		this.data = writeDrawingNote(this.data, drawing)
		this.#unwritten = null
		this.#lostWords.changed(drawing)
		this.#tellOfGone()
	}

	// ── Bound live (LiveHost) ──

	liveFile(): string | null {
		return this.file && this.#session.file === this.file.path ? this.file.path : null
	}

	liveRecordOf(line: string): string | null {
		return recordOf(line)
	}

	liveText(): string {
		this.#writeData()
		return this.data
	}

	liveIncoming(text: string): boolean {
		this.#writeData()
		if (text === this.data) {
			this.#onDisk = text
			this.#pending = false
			return false
		}
		if (text !== this.#onDisk) {
			this.#takeIn(text)
			// The disk follows (other notes read its values), though nothing here changed.
			this.requestSave()
		}
		return this.#pending
	}

	liveSent(text: string): void {
		this.#onDisk = text
		this.#isSent = true
		this.#pending = this.data !== text
	}

	liveUnread(): boolean {
		return this.#toRead > 0 || this.#unread
	}

	liveFailing(failing: boolean): void {
		this.#recovering = failing
		// (Someone who may only read has nothing to save.)
		this.#notSaved.tell('live', failing && !this.#live?.readOnly)
	}

	liveAttach(link: LiveLink | null): void {
		const same = !!link && this.#live?.awareness === link.awareness
		if (!same) this.#leaves()
		if (link && !same) this.#goesOnFrom(link)
		this.#live = link
		// (The same link again: this view may show another note already, which it isn't of.)
		if (!same) this.#boundTo = link && this.file
		if (link && !same) this.#joins(link)
		if (!link) this.liveFailing(false)
		this.#session.live = link
		if (link) return
		// (Closing, all of it sent: the note has it, and sync writes that to the file.)
		if (this.#leaving && !this.#unwritten && this.data === this.#onDisk) return void (this.#pending = false)
		// Back to the disk as the base: whatever differs from it is saved.
		this.#onDisk = this.#diskText
		this.#pending = this.data !== this.#diskText
		if (this.#pending) this.requestSave()
	}

	/**
	 * The note changed on disk while open (sync, another pane). Replaces Obsidian's own handling, which
	 * merges unsaved text letter by letter. Without unsaved changes here, the new text is shown. With them,
	 * the two drawings are merged element by element, so neither side's work is lost.
	 */
	onModify(file: TFile) {
		if (!this.file || file.path !== this.file.path) return
		// Also our own save's write, and a change landing while we save: looked at once the save is done (our
		// own then matches `#onDisk`). Skipping them during a save lost the other device's change until the next.
		this.#toRead++
		this.#serial(() => this.#fileChanged(file))
			.catch((error: unknown) => {
				this.#notSaved.tell('file', true)
				console.error(`[Oxidian] Drawing: could not take in ${file.path} after it changed. ${kindAndPlace(error)}`)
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

	/** Whether everything this view has is in the file as it last saved or read it: a save would write nothing. */
	get #allInFile(): boolean {
		return !this.#unwritten && this.data === (this as unknown as { lastSavedData?: string }).lastSavedData
	}

	/** The file holds `text`, which this view has taken in: the next change of it is told from that. */
	#nowOnDisk(text: string) {
		;(this as unknown as { lastSavedData?: string }).lastSavedData = text
		this.#diskText = text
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
		const noted = this.#agreedIn(theirs)
		if (text !== this.data && text !== this.#onDisk) {
			this.#takeIn(theirs, noted ?? this.#onDisk)
		}
		if (noted !== null) this.#agreedBefore = theirs
		else this.#fileMoved(this.#diskText, theirs)
		this.#nowOnDisk(text)
		this.#onDisk = text
		this.#pending = this.data !== text
		if (this.#pending) this.requestSave()
		if (theirs !== text) this.#saveAtOnce()
	}

	/** The file lacks what came since a program had read it: saved next, not two seconds later (see `SheetView.#saveAtOnce`). */
	#saveAtOnce() {
		// RECOVER: `#write` tells of what goes wrong, and the save that is asked for tries again.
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
				const [base, ...sides] = [from, ...(lastWins ? [last, now] : [now, last])].map((text) => readDrawingNote(text).drawing)
				const { drawing } = mergeDrawings(base, sides[0], sides[1])
				return (text) => writeDrawingNote(text, drawing, last)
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
			// (What only the note has goes from here by that, and by nobody's hand: bound to it again, it must not count as deleted.)
			this.#agreedBefore = null
			return this.#outsideChange(file)
		}
		const bound = this.#bound
		if (this.file?.path !== file.path) return
		// (Let go of meanwhile, as a pane closed right after it opened: the file is the base again. Passed over, the last save took it out.)
		if (!bound) return this.#outsideChange(file)
		if (outdated()) return this.#diskChange(file)
		this.#writeData()
		if (text === this.#diskText && !newerHere(bound.awareness, this)) return
		// (What another pane of the note here saved, or took in, is no edit: `changedFrom`.)
		const base = changedFrom(bound.awareness, text, this.#diskText)
		if (base === text || text === this.data || text === this.#onDisk) {
			tookHere(bound.awareness, this, text)
			return this.#nowOnDisk(text)
		}
		const saved = await this.#ofLast(file, text, base)
		if (this.file?.path !== file.path) return
		if (outdated()) return this.#diskChange(file)
		// (Let go of meanwhile: the file is the base again.)
		const live = this.#bound
		if (!live) return this.#outsideChange(file)
		this.#writeData()
		// (Only its line endings are others: nothing for the note.)
		if (saved === text && this.#withOwnBreaks(saved) === this.#withOwnBreaks(base)) {
			tookHere(live.awareness, this, text)
			return this.#nowOnDisk(text)
		}
		if (live.readOnly) {
			this.#nowOnDisk(text)
			tookHere(live.awareness, this, text)
			// A reader's change (the properties sidebar) can't be sent (the server refuses a reader's edits): said
			// now, rather than lost without a word later.
			new Notice(`Oxidian: you can only read ${file.basename}, so this change to it isn't kept.`)
			return
		}
		this.#putIn(live, base, saved)
		if (saved !== text) this.#saveAtOnce()
		this.#nowOnDisk(text)
		tookHere(live.awareness, this, text)
	}

	/** Puts into the live note what the file held in between, which another pane had taken in and this one has written over. */
	#takeMissed() {
		const [missed, live] = [this.#missed, this.#bound]
		this.#missed = null
		if (!missed || !live || live.readOnly) return
		this.#putIn(live, missed.from, missed.now)
		this.requestSave()
	}

	/**
	 * What a program saved, with the note's own line endings. Many save a file with those of their kind, whatever they change: each line
	 * written anew for everybody by that, a shape that somebody else changed at that moment was left outside the drawing.
	 */
	#withOwnBreaks(saved: string): string {
		return withBreaksOf(this.data, plainBreaks(saved))
	}

	/** Merges what somebody made of `was`, `saved`, into the live note as a change from here. */
	#putIn(live: LiveLink, was: string, saved: string) {
		this.#writeData()
		const [base, theirs] = [this.#withOwnBreaks(was), this.#withOwnBreaks(saved)]
		const ours = readDrawingNote(this.data).drawing
		// Lines changed on both sides: the drawing merged shape by shape, the rest of the note line by line.
		const data = mergeAround(base, this.data, theirs, () => {
			const { drawing } = mergeDrawings(readDrawingNote(base).drawing, ours, readDrawingNote(theirs).drawing)
			return (text) => writeDrawingNote(text, drawing, this.data)
		})
		const next = readDrawingNote(data).drawing
		if (serializeDrawing(next) !== serializeDrawing(ours)) this.#session.drawing = next
		this.data = data
		// (The note may have all of it already: see the GOTCHA at `#changed`.)
		this.#pending = data !== this.#onDisk
		live.changed()
		this.#textChanged()
		this.#computeValues()
	}

	/**
	 * Takes in another version of the note (`text`, read from disk or arrived live), merging it shape by shape
	 * with changes here not saved (or sent) yet; `text` becomes the base. Call with `data` written.
	 * → KEY: all of it or none: what may throw comes before the drawing, the text and its base are set, or is reported after.
	 *   With the text set and the drawing not, the next change here wrote the old drawing over what others had made.
	 * @param from - what `text` was made from, where that isn't the base
	 */
	#takeIn(text: string, from = this.#onDisk) {
		const ours = readDrawingNote(this.data).drawing
		const theirs = readDrawingNote(text).drawing
		/** Words of theirs that this device's own are written over. */
		let replaced: HiddenWords[] = []
		const same = (a: ParsedDrawing, b: ParsedDrawing) => serializeDrawing(a) === serializeDrawing(b)
		let next = theirs
		let data = text
		if (this.data !== from) {
			const base = readDrawingNote(from).drawing
			const merged = mergeDrawings(base, ours, theirs)
			if (merged.conflicts.length) console.warn(`[Oxidian] ${this.file?.path}: kept this device's version of ${merged.conflicts.length} changed shape(s) also changed elsewhere`)
			next = merged.drawing
			replaced = replacedIn(base, theirs, next)
			// (Otherwise what is written around the drawing is sent before anything else arrives.)
			data = writeDrawingNote(this.#recovering ? this.#around(text) : text, next, text)
		}
		// Only frontmatter or text around the drawing changed (such as the saved `variables`): the drawing,
		// and its undo history, stay as they are.
		if (!same(next, ours)) this.#session.drawing = next
		this.data = data
		this.#onDisk = text
		// (The note has all of it already, as when it was bound anew before the file was saved: nothing is left to send.)
		this.#pending = data !== text
		// (Written over it: a shape changed here takes the words along that others left in it.)
		const told = this.#lostWords.arrived(theirs, next)
		forgetTold(this.#knownWords, () => theirs)
		this.#tellOfWords(notToldYet(this.#knownWords, told))
		this.#tellOfWords(replaced)
		if (data !== text) this.#tellOfGone()
		if (this.#pending) this.requestSave()
		this.#textChanged()
		this.#computeValues()
	}

	/**
	 * `text` with what changed here around the drawing and isn't sent yet (a comment, a property). The three texts are
	 * compared with the same drawing in each: the drawing itself is merged shape by shape. Where one line changed on both
	 * sides, `text` stands.
	 */
	#around(text: string): string {
		const drawing = readDrawingNote(this.#onDisk).drawing
		const [base, ours, theirs] = [this.#onDisk, this.data, text].map((note) => writeDrawingNote(note, drawing, ''))
		const merged = merge3(base, ours, theirs)
		return 'text' in merged ? merged.text : text
	}

	#refreshValues = debounce(() => this.#computeValues(), 300, true)

	/** Works out the values and charts the drawing shows; those shown stay where that fails. */
	#computeValues() {
		reported('Drawing: the values shown in it could not be worked out.', () => {
			const path = this.file?.path
			const values = path ? valuesFor(this.plugin, this.service, this.data, path) : null
			this.#session.values = values
			this.#session.chartContext = path ? chartContextFor(this.app, this.service, path, this.data, values) : null
			this.#session.valuesVersion++
		})
	}

	#applyOptions() {
		this.#session.options = drawingOptions(this.plugin.settings.data)
	}
}
