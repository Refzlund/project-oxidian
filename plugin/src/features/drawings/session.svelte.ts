import type { Modifier, PaneType, Scope } from 'obsidian'
import type { LiveLink } from '../../shared/live-view'
import type { SavedView } from './camera-store'
import type { SyncNotice } from '../../shared/sync-notice'
import type { ParsedDrawing } from './format'
import type { CommentElement, DrawingElement, StrokeElement } from './model'
import type { PinSpot, PlacedPin } from './comment-pins'
import type { ClipboardComments, HostStep } from './edit'
import type { DrawingValues } from './values'
import type { TextEditor, TextEditorOptions } from './markdown-editor'
import type { NoteDataContext } from '../charts/note-data'
import type { PlacedSheetChart } from './chart-element'
import type { DrawingsSettings } from '../../settings/settings'
import type { AskNameOptions } from './embed-host'
import { mapDefaults, type MapDefaults } from './mindmap'
import { withAlpha } from '../../shared/colors'
import type { SavedBrush } from './brushes'
import type { ColorHost } from '../../shared/color-tabs'
import type { PaperArea } from './paper-split'
import type { HostPieces } from './piece-element'
import type { SharedSpace } from './presence'

/** What the drawing component asks of the place it's shown in (a drawing view, an embed, a block). */
export interface DrawingHost {
	/**
	 * Renders a text's Markdown (with values) into `el`. Returns a function that cleans it up, removing what it
	 * rendered: the editor renders into the same `el` again each time the text or its values change.
	 * @param edit - changes the text, as one undo step: takes what to make of the text, or null to leave it
	 *   (an answer's menu, `variables/answer-menu.ts`)
	 */
	renderText(el: HTMLElement, text: string, id: string, edit?: (change: (text: string) => string | null) => void): () => void
	/**
	 * Opens Obsidian's Markdown editor for a text in `el` (`markdown-editor.ts`); null, or missing, where it
	 * can't, and a plain field is shown instead.
	 */
	createTextEditor?(el: HTMLElement, options: Omit<TextEditorOptions, 'sourcePath'>): TextEditor | null
	/**
	 * What a `$` or `;` typed in the plain field is written as (`\$`, `,`), as the editor writes it in a note
	 * (`plainFieldTyping`); null, or missing, to write it as typed.
	 */
	plainFieldTyping?(textBefore: string, typed: string): string | null
	/** Where an image element's file (a vault path) is shown from; null when it isn't in the vault. */
	imageUrl?(src: string): string | null
	/**
	 * Saves a pasted or dropped picture as an attachment of the drawing's note; its vault path.
	 * @throws when the vault can't write it.
	 */
	saveImage?(data: ArrayBuffer, name: string): Promise<string>
	/** Asks for an image in the vault; its path, or null when dismissed. */
	pickImage?(): Promise<string | null>
	/** Asks for an icon or emoji (`icon-picker.ts`); what's saved for it, or null when dismissed. */
	pickIcon?(): Promise<string | null>
	/**
	 * A spreadsheet's chart for a pasted `![[Budget#Spending]]` (`chart-host.ts`): `note` as linked, `name`
	 * its id or title. Null when there's no such chart (the text is pasted as text then); missing where
	 * sheets can't be read.
	 */
	sheetChart?(note: string, name: string): Promise<PlacedSheetChart | null>
	/** Draws a vault embed (a note, heading, block or sheet; `link` as inside `[[…]]`) into `el`. Returns a cleanup. */
	renderEmbed?(el: HTMLElement, link: string): () => void
	/** Asks for a note, and which part of it, to show on the canvas; the link (as inside `[[…]]`), or null when dismissed. */
	pickEmbed?(): Promise<string | null>
	/** Asks for a website or video's address (`initial` filled in, when changing one); null when dismissed. */
	askWebAddress?(initial?: string): Promise<string | null>
	/** Asks for Mermaid code to turn into shapes; null when dismissed. */
	askMermaid?(initial?: string): Promise<string | null>
	/** Saves the person's brushes (the plugin's settings), after one is added from the pen's style menu. */
	saveBrushes?(brushes: SavedBrush[]): void
	/**
	 * Saves drawing settings changed from the canvas (the grid button); the editor's `options` follow through
	 * the settings. Missing: such changes last only while the editor is open.
	 */
	saveSettings?(change: Partial<Pick<DrawingsSettings, 'grid'>>): void
	/**
	 * The colour menus' tabs and My Palette (`shared/color-tabs.ts`; the plugin's, `pluginColorHost`).
	 * Missing: the menus offer the theme's colours alone (a drawing shown where nothing keeps a palette).
	 */
	colors?: ColorHost
	/** Asks for a short name (a new brush's, an embed's caption); null when dismissed. */
	askName?(title: string, initial: string, options?: AskNameOptions): Promise<string | null>
	/** The vault images being dragged in from Obsidian; empty when none are. */
	draggedImages?(): string[]
	/** The notes being dragged in from Obsidian's file list, as links (as inside `[[…]]`); empty when none are. */
	draggedNotes?(): string[]
	/**
	 * Opens a link from a text (`[[Note]]` or a web address): here (`false`), or in a new tab, split or window
	 * (`Keymap.isModEvent` of the click, so Obsidian's own modifier rules hold as in a note).
	 */
	openLink(href: string, newTab: PaneType | boolean): void
	/** `![[Photo.png]]` for a vault file, written the way this vault writes links (for copies pasted into notes). */
	embedLink?(path: string): string
	/** Shows Obsidian's page preview for an internal link being hovered (with Ctrl/Cmd, by default). */
	hoverLink?(event: MouseEvent, target: HTMLElement, linktext: string): void
	/** Opens Obsidian's properties panel for the note. */
	openProperties?(): void
	/** Draws the note's properties, editable, into `el` (the panel folded out at the top left). Returns a cleanup. */
	renderProperties?(el: HTMLElement): () => void
	openAsMarkdown?(): void
	/** Where this person last looked in the drawing (see `camera-store.ts`). */
	loadView?(): SavedView | null
	saveView?(view: SavedView): void
	/** A link that embeds this frame in a note (`![[Drawing#Frame]]`); only for drawings that are notes. */
	frameEmbedLink?(frame: string): string
	/** A frame was renamed: links to it in other notes (`[[Drawing#Old]]`, embeds too) follow. Only for drawings that are notes. */
	frameRenamed?(from: string, to: string): void
	/** Turns an in-note drawing block into its own drawing note. */
	moveToNote?(): void
	/** Ends editing in place (embeds and blocks). */
	done?(): void
	/**
	 * The view the editor fills, all of it, while it's the active one; null otherwise. Keys pressed with nothing focused
	 * are the editor's then (`keep-keys.ts`). Missing for an editor inside a note, which has them only while nothing else
	 * was pressed since it had the focus.
	 */
	activeView?(): HTMLElement | null
	/** The size new text boxes start at, in the drawing's units. Missing: 20. */
	newTextSize?: number
	/**
	 * The file holds the elements in coordinates of the host's own (a PDF's pages), so the host rounds them. Missing: the editor
	 * holds what it saves as the drawing's file has it (`asSaved`).
	 */
	ownCoordinates?: boolean

	/*
		What a host running the editor over something else gives it (a PDF's pages, `PDFs (design).md` →
		Pages under the drawing editor). A drawing's own hosts give none of these, and the editor is then
		exactly the drawing editor.

		→ GOTCHA: the editor stops every key that reaches it, but modifiers alone and keys typed into a field
		  inside it (`fields.ts`). A host's own keys (a PDF's Z, a held Q, 1–6) are heard in the capture phase
		  on an element around the editor, or through an Obsidian `Scope`, not by a listener that waits for
		  them to bubble up. Its keys that pick its tools go in `HostTool.key` instead.
	*/

	/** A layer the host draws under the elements, moving with the camera (a PDF's pages). */
	background?: DrawingBackground
	/**
	 * Turns on scrollbars at the editor's right and bottom edges (`DrawingScrollbars.svelte`), over this world
	 * box (a PDF's pages); null while there's nothing to scroll. Dragging a thumb pans, a click beside it pages
	 * by a screen, and a bar hides while its axis fits in view. Asked as the editor draws, so `$state` it reads
	 * moves the bars when it changes. Without it there are no scrollbars.
	 */
	scrollBounds?(): { x: number; y: number; w: number; h: number } | null
	/**
	 * The wheel over the canvas (or its background or scrollbars) that would pan the view: not with Ctrl/Cmd,
	 * which zooms. A host that scrolls by it itself (a PDF's smooth scrolling, `setCamera`) returns true, and
	 * the editor leaves it; false, or without it, the editor pans by the wheel's pixels as always.
	 */
	scrollWheel?(e: WheelEvent): boolean
	/**
	 * A finger's press with Select pans the view, as a reader's pages scroll under a finger (a PDF's), instead of
	 * starting a selection box (`finger-pan.ts`): a tap still selects what's under it, or nothing, and follows a
	 * link in a text; a press on what's selected, its handles, a crop, a task's box or an idea's buttons is the
	 * editor's as always; the finger left down after a pinch pans on. Absent or false: a drawing's.
	 */
	fingerPans?: boolean
	/**
	 * A pan was let go (not taken back by the system, a second finger or a long-press menu): the hand tool's, the
	 * middle button's, or a finger's (`fingerPans`, or once palm rejection has seen a pen). `e` is the release;
	 * the host may carry the view on from the motion it followed (a fling).
	 */
	panReleased?(e: PointerEvent): void
	/** Tools the host adds to the toolbar (a PDF's text tools, clear area, redact, region, zoom to area). */
	hostTools?: HostTool[]
	/** Built-in tools the host leaves out of the toolbar and keys (e.g. 'frame', 'mindmap', 'table', 'chart', 'plot'). */
	hiddenTools?: string[]
	/**
	 * The editor's own views the host leaves out (`CanvasFeature`): their keys do nothing in the editor (a
	 * Ctrl/Cmd key goes on to Obsidian, or to the host's own), the command palette and menus don't offer them, and
	 * the find bar, map and fields are never drawn. Absent: all of them, as in a drawing.
	 * → NOTE: the grid is drawn, and snapped to, whenever `options.grid` is on: a host leaving it out keeps that
	 *   option off too (a PDF's `pdfEditorOptions`). Drawing it alone off would leave an unseen snap.
	 */
	hiddenFeatures?: readonly CanvasFeature[]
	/**
	 * Whether a double-click on empty canvas with Select starts a text there. Absent or true: it does, as in a
	 * drawing. False: it does nothing (a PDF, where a double-click missing a word meant to be selected mustn't
	 * leave a text box; the Text tool places one). A double-click on an element still edits or opens it.
	 */
	textOnDoubleClick?: boolean
	/**
	 * The paper under a world point: 'light', 'dark', or null where there is none (the app's theme applies).
	 * Each element takes its named colours and the highlighter's blend from the paper under its centre. Asked
	 * while the elements are drawn, so `$state` it reads draws them again when it changes.
	 */
	paperAt?(x: number, y: number): 'light' | 'dark' | null
	/**
	 * The paper under a world point as highlights see it (`shared/highlight-colors.ts`): as `paperAt`, but
	 * telling sepia apart from other light paper, as its highlights have a palette of their own. Without it,
	 * `paperAt`'s paper is used. Asked as `paperAt` is, so `$state` it reads draws highlighters again.
	 */
	highlightPaperAt?(x: number, y: number): 'light' | 'sepia' | 'dark' | null
	/**
	 * Every page's paper, in world units (`paper-split.ts`): an element that crosses a page's edge is drawn
	 * once per paper it lies on, each part clipped to it, so the part beside the pages follows the app's
	 * theme. Without it, an element takes the paper under its centre (`paperAt`). Asked as `paperAt` is;
	 * return the same array while nothing changes (it's indexed once per array).
	 */
	paperAreas?(): readonly PaperArea[]
	/**
	 * A new element was made by the editor; the host may return it with fields added (a PDF stamps its page).
	 * It must keep the element's id and kind. Asked as each is made: a shape or line on the press that starts
	 * it (so it may still be dropped, a click too short for a line), a stroke when the pen lifts, texts,
	 * images, icons, ideas, pastes and duplicates as they're added. Not for the pieces the eraser leaves of a
	 * stroke, which keep the stroke's fields.
	 */
	created?(el: DrawingElement): DrawingElement
	/**
	 * A stroke the pen just drew, as it lifts and before `created`: the host may return it reshaped (a PDF snaps a
	 * highlighter stroke held straight over a line of text to the line). It must keep the stroke's id and kind.
	 * Only for strokes drawn with the pen: never for pastes, duplicates or inserts, which keep the shape they
	 * were copied with.
	 */
	drawn?(stroke: StrokeElement): StrokeElement
	/**
	 * How places and drafts travel to the others in the note while it's bound live (`SharedSpace`, `presence.ts`):
	 * missing for a drawing (world coordinates, which every device shares). A host whose world differs from device
	 * to device (a PDF, laid out by each device's own settings) gives its own space: points and elements then
	 * travel in it, and a move as the elements moved rather than an offset.
	 */
	shared?: SharedSpace
	/**
	 * Things outside the elements that arrows may attach to (a PDF's highlights): id → world box. An arrow
	 * stores `start`/`end: { id }` as for shapes, and its end stays on that box's outline. Asked whenever
	 * arrows are routed, so `$state` it reads routes them again when it changes.
	 *
	 * → GOTCHA: every one, on pages drawn or not. An arrow whose end isn't among them lets go at the next
	 *   change, and is saved that way, as an arrow does from a deleted shape.
	 */
	attachTargets?(): { id: string; x: number; y: number; w: number; h: number }[]
	/**
	 * Whether the host hides an element now (a PDF's *Show ink* turned off, `host-hidden.ts`). A hidden element
	 * isn't drawn, picked, caught by a marquee, chosen by *Select all* or the host's `select`, or touched by the
	 * eraser, and it leaves the selection, so nothing acts on what can't be seen; it's kept and saved as it is.
	 * Asked as the elements are shown, so `$state` it reads shows them again when it changes.
	 *
	 * → NOTE: a PDF hides all its drawing elements together. Hiding only some would draw an arrow attached to a
	 *   hidden shape as if the shape weren't there.
	 */
	hides?(el: DrawingElement): boolean
	/**
	 * Marks of the host's own, outside the elements, that Select selects beside them (a PDF's cleared areas).
	 * Without it the editor is as it was.
	 */
	marks?: HostMarks

	/** The parts of the host's pages put somewhere else on them (`piece` elements; a PDF's). */
	pieces?: HostPieces

	/**
	 * A layer the host draws ABOVE the canvas, fixed to the editor's box (not moving with the camera): what
	 * stays a constant size on screen, such as comment pins and their cards, or a PDF's comment gutter. Only
	 * in the editor (pictures have none). Optional: without it the editor is as it was.
	 */
	overlay?: DrawingOverlay
	/**
	 * The drawing's comments (`comment-host.ts`): the Comment tool (C), Shift+C, pins kept through copies and
	 * pastes. Without it there is no Comment tool, and copies leave pins behind.
	 */
	comments?: DrawingComments
}

/**
 * A host's own marks that Select selects beside the elements (`DrawingHost.marks`). The host keeps which are
 * selected and shows them so; a press elsewhere lets them go (the host's own listeners).
 */
export interface HostMarks {
	/**
	 * A marquee (Select) ended over this world box: the host selects its marks it touches, beside the elements
	 * it caught; `add` (Shift held) keeps those selected before.
	 */
	marqueed(box: { x: number; y: number; w: number; h: number }, add: boolean): void
	/** Whether some of the host's marks are selected now. */
	selected(): boolean
	/**
	 * Delete, Backspace or the menu's *Delete*: the host deletes its selected marks (after the editor deleted its
	 * own selected elements) and returns the step that takes that back, which the editor keeps as ONE undo step
	 * with its own deletion; null when nothing was deleted (none selected, or the host refused).
	 */
	deleteSelected(): HostStep | null
}

/** A host's layer above the canvas (`DrawingHost.overlay`). */
export interface DrawingOverlay {
	/**
	 * Called once with a div over the whole editor, above the canvas, fixed to the editor's box: its top-left
	 * is the canvas's, so a world point is at `world * zoom + (camera.x, camera.y)` in it. It takes no presses
	 * itself (`pointer-events: none`); what the host puts in it takes its own.
	 */
	mount(el: HTMLElement): void
	unmount(): void
}

/** What the editor tells a host's comments, and asks of them (`DrawingHost.comments`). */
export interface DrawingComments {
	/**
	 * The pins as the editor draws them now (live through a drag), and the camera: called when either changes,
	 * from when the editor knows its size.
	 */
	view(pins: readonly PlacedPin[], camera: DrawingCamera): void
	/** The Comment tool's click: a new thread on `spot` (world), whose card opens at `screen` (overlay pixels). */
	place(spot: PinSpot, screen: { x: number; y: number }): void
	/** Shift+C: hides or shows comments in this pane. */
	toggle(): void
	/** The "Add comment" button's right-click (or long-press): opens the comments panel. */
	openPanel(): void
	/** Delete or Backspace with nothing selected: deletes the pin under the pointer, asking first when its thread has messages. True when there was one. */
	deleteHovered(): boolean
	/** The threads anchored in the file now (pins of this drawing and anything else in its text). */
	anchored(): ReadonlySet<string>
	/** These threads' lines as the comments section has them, for the clipboard. */
	linesOf(threads: readonly string[]): string[]
	/** Whether threads can be written now (not refused by the file or the build gate): copies take pins along only then. */
	writable(): boolean
	/** The file a cut is recorded as coming from. */
	readonly path: string
	/**
	 * Pins were added by a duplicate or a paste: writes their threads' lines (after the pins, saved first).
	 * `threads`: old → new id of threads copied; `kept`: threads moved as they are (a cut's first paste);
	 * `lines`: where the old threads' lines come from (the clipboard's), or this file's own when absent;
	 * `pins`: with `ownPins`, the pins themselves (world coordinates, `on` naming the copies), which the editor
	 * did NOT add: the host adds them, after their lines.
	 */
	copied(copy: { threads: ReadonlyMap<string, string>; kept: ReadonlySet<string>; lines?: readonly string[]; pins?: readonly CommentElement[] }): void
	/**
	 * The host keeps comment pins itself, outside the editor's elements (a PDF: they are its own kind). A paste
	 * or a duplicate then hands the copied pins to `copied` instead of adding them, so the host can write their
	 * threads' lines before them: whatever fails on this device, a pin never reaches the file without its thread
	 * (two devices acting on one thread at once can still meet in sync's merge).
	 */
	readonly ownPins?: boolean
	/**
	 * An undo or redo is taking away the pins of the threads `gone` and bringing back those of `back` (called
	 * just before the elements change): their lines follow where the host made or deleted them (`thread-undo.ts`).
	 */
	travelled(gone: readonly string[], back: readonly string[]): void
	/**
	 * A host keeping comment steps of its own (a PDF's pins, which the editor doesn't hold): its last one taken back
	 * or done again, asked before the editor's own history (`DrawingHistory`); true when it was. With `canUndo` and
	 * `canRedo` for the toolbar's buttons, which follow `DrawingSession.hostSteps`.
	 */
	undo?(): boolean
	redo?(): boolean
	canUndo?(): boolean
	canRedo?(): boolean
}

/** What the editor gives a host's comments to change pins with (`DrawingSession.pins`); each change is one undo step. */
export interface PinEditing {
	/** The spot a point in the overlay (pixels) is over: the element there, or the canvas (`canvas`). */
	spotAt(screen: { x: number; y: number }, canvas: boolean): PinSpot
	/** Adds a pin (a thread created, or placed again). */
	add(pin: CommentElement): void
	/** Moves a thread's pins to a new spot (dragged and dropped). */
	move(thread: string, spot: PinSpot): void
	/** Takes away a thread's pins (the thread deleted, or its pin alone). */
	remove(thread: string): void
}

/** What a copy puts on the clipboard beside its elements (`edit.ts`), re-exported for hosts. */
export type { ClipboardComments }

/** Where the editor's camera is: world to screen is `screen = world * zoom + (x, y)`, in CSS pixels of the editor. */
export interface DrawingCamera {
	x: number
	y: number
	zoom: number
}

/** A host's layer under the elements (`DrawingHost.background`). */
export interface DrawingBackground {
	/**
	 * Called once with a div placed behind the canvas, filling the editor. Presses reach it only while a
	 * `passThrough` host tool is active (fingers then don't pinch or pan); the canvas is on top of it
	 * otherwise. It's in the canvas's stacking context, so the elements' blends (the highlighter's) mix with
	 * what's drawn in it. The session's `fitBox`, `setCamera`, `setTool` and `select` are set by then.
	 */
	mount(el: HTMLElement): void
	/**
	 * The camera moved or the editor resized. World to screen: screen = world * zoom + (x, y). First called
	 * once the editor knows its size.
	 *
	 * → GOTCHA: moving the camera from here (a fit that follows resizes) calls it again: do it only when
	 *   `size` changed, or it never settles.
	 */
	view(camera: { x: number; y: number; zoom: number }, size: { width: number; height: number }): void
	unmount(): void
}

/** How a host shares its own gesture in hand while the editor is bound live (`DrawingSession.hostDraft`). */
export interface HostDraftChannel {
	/** What's in hand now, in the host's space (null: nothing); goes with the next packet (a first one at once). */
	hold(body: unknown): void
	/** It was committed, ending as `body`: the others keep it until they see the change arrive. */
	drop(body: unknown): void
	/** It was given up: the others' preview goes at once. */
	cancel(): void
}

/** A tool a host adds to the editor (`DrawingHost.hostTools`). */
export interface HostTool {
	/** Its id: never one of the editor's own tools (`tools.ts`). */
	id: string
	/** Obsidian icon id. */
	icon: string
	label: string
	/** A bare key that picks it; must not clash with the editor's own tool keys (checked by a test, `clashingKeys`). */
	key?: string
	/** The toolbar group it joins ('pointer' | 'pen' | 'text' | 'shapes'), or its own button when missing. */
	group?: string
	/**
	 * While active, presses go through the canvas to the background layer (native text selection); the wheel
	 * still pans and zooms. Picking it leaves no element selected, and select all is the background's.
	 */
	passThrough?: boolean
	/** CSS cursor over the canvas while active. */
	cursor?: string
	/**
	 * Pointer handlers, in world coordinates, while this tool is active (not called when passThrough). `down`
	 * starts a press (the middle button and two fingers still pan and zoom, a finger pans once palm rejection
	 * has seen a pen, and a pen's eraser end still erases); `move` and `up` follow that press only.
	 */
	down?(p: { x: number; y: number }, e: PointerEvent): void
	move?(p: { x: number; y: number }, e: PointerEvent): void
	up?(p: { x: number; y: number }, e: PointerEvent): void
	/** The press `down` began was taken back without an `up` (a second finger, a long-press menu, the system). */
	cancel?(): void
}

export interface DrawingOptions {
	grid: boolean
	gridSize: number
	palmRejection: boolean
	/** Holding the pen still at the end of a stroke makes it a shape. */
	shapeSnap: boolean
	/** As the formatting bar: style menus open on hover, and the closed bar shows what's not the default. */
	menusOnHover: boolean
	showActiveStyle: boolean
	/** Oxidian's text styles (underlines, text colours) are on, so their formatting options are shown. */
	textStyles: boolean
	/** What new mind maps start with (the settings' mind map defaults). */
	mapDefaults: MapDefaults
	/** The Comments setting: off, no Comment tool, no Shift+C (and the comments UI draws no pins). */
	comments: boolean
	/** The person's own brushes, offered in the pen's style menu (`brushes.ts`). */
	brushes: SavedBrush[]
	/** A selection box selects only what's wholly inside it (`DrawingsSettings.marqueeContains`). */
	marqueeContains?: boolean
	/**
	 * The toolbar shows only the tool in use until it's clicked or a mouse points at it, then every tool until
	 * one is picked or the pointer leaves (`tools-hover.ts`; a PDF's *Collapse the tools (expand on hover)*
	 * setting). Absent or false: every tool, as a drawing has them.
	 */
	collapseTools?: boolean
}

/** The drawing options from the plugin's settings. */
export function drawingOptions(data: {
	drawings: Pick<DrawingsSettings, 'grid' | 'gridSize' | 'palmRejection' | 'shapeSnap'> & Partial<DrawingsSettings>
	wysiwyg: { formatBarHover: boolean; formatBarActive: boolean }
	textStyles: { enabled: boolean }
	comments?: { enabled: boolean }
}): DrawingOptions {
	const { grid, gridSize, palmRejection, shapeSnap } = data.drawings
	const comments = data.comments?.enabled ?? true
	return {
		grid,
		gridSize,
		palmRejection,
		shapeSnap,
		menusOnHover: data.wysiwyg.formatBarHover,
		showActiveStyle: data.wysiwyg.formatBarActive,
		textStyles: data.textStyles.enabled,
		mapDefaults: mapDefaultsOf(data.drawings),
		comments,
		brushes: data.drawings.brushes ?? [],
		marqueeContains: data.drawings.marqueeContains ?? false
	}
}

/** New mind maps' look and one-colour colour from the drawing settings; the built-in ones for anything unset. */
export function mapDefaultsOf(drawings: Partial<DrawingsSettings>): MapDefaults {
	const { look, colour } = mapDefaults
	return {
		look: {
			layout: drawings.mindLayout ?? look.layout,
			branch: drawings.mindBranch ?? look.branch,
			nodes: drawings.mindIdeas ?? look.nodes,
			center: drawings.mindCentre ?? look.center,
			spacing: drawings.mindSpacing ?? look.spacing,
			colors: drawings.mindColours ?? look.colors
		},
		colour: drawings.mindLineColour ? withAlpha(drawings.mindLineColour, drawings.mindLineOpacity ?? 100) : colour
	}
}

/**
 * Gives the editor Ctrl/Cmd+Z, Y, A, D and G (and Shift variants), Ctrl/Cmd+Shift+C (copy a frame's
 * embed link), Ctrl/Cmd+/ (collapse a mind map idea), F2 (edit an idea) and Ctrl/Cmd+B and I (bold and italic
 * on several selected texts), before Obsidian's own hotkeys; and the canvas's own (Ctrl/Cmd+] and [ with or
 * without Shift, Ctrl/Cmd+', Ctrl/Cmd+Shift+L and P), handed on to Obsidian when the drawing doesn't act.
 *
 * @param obsidian - Obsidian's own scope (`app.scope`): keys the editor doesn't take go on to it.
 * @param own - keys the host leaves to the drawing that a host of another kind keeps: `find`, Ctrl/Cmd+F as the
 *   drawing's find (a drawing note, or a drawing inside a note; not the PDF view, whose Find is its own)
 */
export function registerShortcuts(scope: Scope, session: DrawingSession, obsidian?: Scope, own: { find?: boolean } = {}) {
	const take = (key: string, shift: boolean) => scope.register(shift ? ['Mod', 'Shift'] : ['Mod'], key, () => !(session.handleShortcut?.(key, shift) ?? false))
	// A key the drawing takes only sometimes: otherwise handed on to Obsidian's scope (see the GOTCHA below).
	const parent = obsidian as unknown as { handleKey?(evt: KeyboardEvent, ctx: unknown): unknown } | undefined
	const passOn = (modifiers: Modifier[], key: string) =>
		scope.register(modifiers, key, (evt, ctx) => {
			if (session.handleShortcut?.(key, modifiers.includes('Shift'))) return false
			return typeof parent?.handleKey === 'function' ? (parent.handleKey(evt, ctx) as boolean | void) : true
		})
	for (const key of ['z', 'y', 'a', 'd', 'g']) {
		take(key, false)
		take(key, true)
	}
	// (Not Ctrl/Cmd+C alone: copying goes through the copy event.)
	take('c', true)
	// Collapse or open a mind map idea's branches.
	take('/', false)
	// Bold and italic on several selected texts; otherwise Obsidian's own (on the open or hidden editor).
	for (const key of ['b', 'i']) passOn(['Mod'], key)
	// Edit the selected idea (Obsidian's F2 renames the note).
	// → GOTCHA: a handler registered for a key ends Obsidian's search for one, whatever it returns: F2 the
	//   drawing doesn't use is handed to Obsidian's scope by hand (its `handleKey`, not in the typings), as
	//   the spreadsheet's keys are (`sheets/session.svelte.ts`).
	passOn([], 'F2')
	// The canvas's own, taken only when they act (a selection to order or lock): otherwise Obsidian's. On a Mac,
	// Cmd+Shift+] and [ are Obsidian's next and previous tab.
	// → GOTCHA: Ctrl/Cmd+F only where the host says find is the drawing's (`own.find`: a drawing note, a drawing
	//   inside a note, where it's otherwise the note's search). Elsewhere it is the host's own (a PDF's Find).
	for (const key of [']', '[']) {
		passOn(['Mod'], key)
		passOn(['Mod', 'Shift'], key)
	}
	passOn(['Mod'], "'")
	if (own.find) passOn(['Mod'], 'f')
	passOn(['Mod', 'Shift'], 'l')
	passOn(['Mod', 'Shift'], 'p')
}

/**
 * One of the editor's own views a host can leave out (`DrawingHost.hiddenFeatures`): the grid (Ctrl/Cmd+'),
 * zen (Alt+Z), the map of the drawing (Alt+M), the position and size fields (Alt+/), and find in the drawing
 * (Ctrl/Cmd+F).
 */
export type CanvasFeature = 'grid' | 'zen' | 'minimap' | 'fields' | 'find'

/** State shared by the host and the Svelte component; the host updates it, the component follows. */
export class DrawingSession {
	/**
	 * The saved drawing. Replaced by the host when the note changes outside the editor, which takes it as a change
	 * made elsewhere: played onto any gesture, text and undo history in hand (`remote-rebase.ts`).
	 */
	drawing: ParsedDrawing = $state.raw({ version: 1, elements: [] })
	/** The note shown; when it changes, the editor starts afresh (no undo into the other note). */
	file: string | null = $state(null)
	/** The note's path now: like `file`, but also follows renames (which keep the undo history). */
	path: string | null = $state(null)
	/** Values for texts and shape settings; null when Variables is off. */
	values: DrawingValues | null = $state.raw(null)
	/** Goes up whenever values may have changed, so texts are drawn again. */
	valuesVersion = $state(0)
	/**
	 * Where charts read their data (`chart-host.ts`): the note's text, values at the drawing and sheets.
	 * Replaced whenever the values are, so charts follow their data. Null until the host knows the note.
	 */
	chartContext: NoteDataContext | null = $state.raw(null)
	/** A frame to show (fit into view) as soon as the drawing is there: a link to `Drawing#Frame`. */
	pendingFrame: string | null = $state(null)
	/** Sync needs attention (offline, paused, files left out) or runs a big download: shown at the top of the drawing view. */
	syncNotice: SyncNotice | null = $state.raw(null)
	/** The note's live link while sync has it bound (other people's places, and this one's), or null. */
	live: LiveLink | null = $state.raw(null)
	/**
	 * While bound live, how a host shares its own gesture in hand (a PDF's area being dragged, its text being
	 * marked; set by the editor): `hold` it (a body in the host's space, opaque to the editor; null for nothing),
	 * then `drop` it when it was committed (the others keep it until they see the change), or `cancel` it. Null
	 * while not bound. Drawn on the other side by `SharedSpace.drafts`.
	 */
	hostDraft: HostDraftChannel | null = null
	options: DrawingOptions = $state({ grid: true, gridSize: 20, palmRejection: true, shapeSnap: true, menusOnHover: true, showActiveStyle: true, textStyles: true, mapDefaults, comments: true, brushes: [] })

	/**
	 * Set by the editor: handles a shortcut Obsidian would otherwise take (Ctrl+D deletes a paragraph,
	 * Ctrl+G opens the graph). Hosts call it from an Obsidian `Scope` while the editor is in use.
	 */
	handleShortcut: ((key: string, shift: boolean) => boolean) | null = null
	/** Set by the editor: ends any text being typed, so it's part of the drawing before the host saves. */
	finishTyping: (() => void) | null = null

	/*
		The editor's view and tools, for a host that drives them (a PDF's zoom to area, page buttons and text
		tools). Each function is set by the editor while it's shown, as `handleShortcut` is, and null otherwise.
	*/

	/**
	 * Set by the editor: fits a world box into view, centred, with room for the controls and `padding` more
	 * screen pixels on each side, zooming in up to the editor's largest zoom (800%). Before the editor knows
	 * its size, the fit waits for it, and then replaces the view `loadView` would restore.
	 */
	fitBox: ((box: { x: number; y: number; w: number; h: number }, padding?: number) => void) | null = null
	/** Set by the editor: moves the view (zoom kept within the editor's 10–800%); waits for its size as `fitBox` does. */
	setCamera: ((camera: DrawingCamera) => void) | null = null
	/** Where the editor's camera is now, followed while it's shown; read-only (move it with `setCamera`). */
	camera: DrawingCamera = $state.raw({ x: 0, y: 0, zoom: 1 })
	/** Set by the editor: picks a tool, built-in (`tools.ts`) or the host's own, as its button would. */
	setTool: ((id: string) => void) | null = null
	/** The tool in use, followed while the editor is shown; read-only (pick one with `setTool`). */
	activeTool: string = $state('select')
	/** Set by the editor: selects these elements (ids that aren't elements are left out). */
	select: ((ids: string[]) => void) | null = null
	/** The elements selected now, followed while the editor is shown; read-only (select with `select`). */
	selectedIds: ReadonlySet<string> = $state.raw(new Set())
	/**
	 * Set by the editor: drops the press in progress as the system taking the pointer back would (what it began is
	 * put back, and nothing more comes of it until it's let go): the host took the press over (a long-press on a
	 * PDF's text selects a word).
	 */
	cancelPress: (() => void) | null = null
	/**
	 * Set by the editor: moves elements in place of giving it the drawing again, which it would take as a change
	 * made elsewhere, undo leaving it where it is (a PDF's pages made room for writing beside one, so the elements on the pages that moved move with
	 * them). `move` is called with every element the editor holds, now and in its undo and redo history; it
	 * returns the element moved, or the same object when it stays. Nothing is saved (`onChange` isn't called):
	 * the drawing is where it was relative to what's under it. A gesture in progress is cancelled; with
	 * `carryOn` only one that is changing elements is (`afterHold`: waiting for that one).
	 */
	relocate: ((move: (el: DrawingElement) => DrawingElement, carryOn?: boolean) => void) | null = null
	/**
	 * Set by the editor: while a gesture is changing elements (a drag, a resize, the eraser), true, and `then` is
	 * called once it has ended, what it changed saved. Asked again meanwhile, only the last `then` is called. False
	 * with none in hand: `then` is never called.
	 */
	afterHold: ((then: () => void) => boolean) | null = null
	/**
	 * Set by the editor: adds elements as ONE undoable step, without giving it the drawing again (which it would
	 * take as a change made elsewhere, not one to undo): a host placing things (a PDF's snippets, a signature). Each passes through
	 * `host.created` as if drawn, and the change is saved (`onChange`). Their ids must be new (`copies` makes
	 * them). `select` selects what was added. Text being typed is finished and a gesture in progress cancelled.
	 */
	insert: ((elements: DrawingElement[], options?: { select?: boolean }) => void) | null = null
	/**
	 * Set by the editor: changes elements as ONE undoable step, saved as any change is (`onChange`). `change` is
	 * asked for each of `ids` and returns it changed, or null to delete it. Text being typed is finished and a
	 * gesture in progress cancelled, as for `insert`. Nothing while read-only.
	 */
	edit: ((ids: readonly string[], change: (el: DrawingElement) => DrawingElement | null) => void) | null = null
	/**
	 * Set by the editor: a change the host made outside the elements (a PDF's text highlights) joins the editor's
	 * undo history as one step, after everything before it, so Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Y and the
	 * Undo and Redo buttons take it back and do it again in one order with the elements' changes (`HostStep`).
	 * Nothing while read-only.
	 */
	recordStep: ((step: HostStep) => void) | null = null
	/** Set by the editor: changes comment pins, each one undo step (`DrawingComments`). */
	pins: PinEditing | null = null
	/** The element a hovered or open comment is on: the editor outlines it. Set by the host's comments. */
	commentTarget: string | null = $state(null)
	/** Goes up whenever a host's own comment steps change (`DrawingComments.undo`), so the Undo and Redo buttons follow. */
	hostSteps = $state(0)

	constructor(
		public host: DrawingHost,
		/** Called with each change made in the editor. */
		public onChange: (drawing: ParsedDrawing) => void = () => {}
	) {}
}
