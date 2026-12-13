import type { Modifier, Scope } from 'obsidian'
import type { SavedView } from './camera-store'
import type { SyncNotice } from '../../shared/sync-notice'
import type { ParsedDrawing } from './format'
import type { DrawingElement, StrokeElement } from './model'
import type { DrawingValues } from './values'
import type { TextEditor, TextEditorOptions } from './markdown-editor'
import type { NoteDataContext } from '../charts/note-data'
import type { PlacedSheetChart } from './chart-element'
import type { DrawingsSettings } from '../../settings/settings'
import { mapDefaults, type MapDefaults } from './mindmap'
import { withAlpha } from '../../shared/colors'

/** What the drawing component asks of the place it's shown in (a drawing view, an embed, a block). */
export interface DrawingHost {
	/**
	 * Renders a text's Markdown (with values) into `el`. Returns a function that cleans it up, removing what it
	 * rendered: the editor renders into the same `el` again each time the text or its values change.
	 */
	renderText(el: HTMLElement, text: string, id: string): () => void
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
	/** The vault images being dragged in from Obsidian; empty when none are. */
	draggedImages?(): string[]
	/** Opens a link from a text (`[[Note]]` or a web address). */
	openLink(href: string, newTab: boolean): void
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
	/** Tools the host adds to the toolbar (a PDF's text tools, clear area, redact, region, zoom to area). */
	hostTools?: HostTool[]
	/** Built-in tools the host leaves out of the toolbar and keys (e.g. 'frame', 'mindmap', 'table', 'chart', 'plot'). */
	hiddenTools?: string[]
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
}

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
}

/** The drawing options from the plugin's settings. */
export function drawingOptions(data: {
	drawings: Pick<DrawingsSettings, 'grid' | 'gridSize' | 'palmRejection' | 'shapeSnap'> & Partial<DrawingsSettings>
	wysiwyg: { formatBarHover: boolean; formatBarActive: boolean }
	textStyles: { enabled: boolean }
}): DrawingOptions {
	const { grid, gridSize, palmRejection, shapeSnap } = data.drawings
	return { grid, gridSize, palmRejection, shapeSnap, menusOnHover: data.wysiwyg.formatBarHover, showActiveStyle: data.wysiwyg.formatBarActive, textStyles: data.textStyles.enabled, mapDefaults: mapDefaultsOf(data.drawings) }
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
 * on several selected texts), before Obsidian's own hotkeys.
 *
 * @param obsidian - Obsidian's own scope (`app.scope`): F2 the editor doesn't take goes on to it.
 */
export function registerShortcuts(scope: Scope, session: DrawingSession, obsidian?: Scope) {
	const take = (key: string, shift: boolean) => scope.register(shift ? ['Mod', 'Shift'] : ['Mod'], key, () => !(session.handleShortcut?.(key, shift) ?? false))
	// A key the drawing takes only sometimes: otherwise handed on to Obsidian's scope (see the GOTCHA below).
	const parent = obsidian as unknown as { handleKey?(evt: KeyboardEvent, ctx: unknown): unknown } | undefined
	const passOn = (modifiers: Modifier[], key: string) =>
		scope.register(modifiers, key, (evt, ctx) => {
			if (session.handleShortcut?.(key, false)) return false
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
}

/** State shared by the host and the Svelte component; the host updates it, the component follows. */
export class DrawingSession {
	/** The saved drawing. Replaced by the host when the note changes outside the editor. */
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
	/** Sync needs attention (offline, paused, files left out): shown at the top of the drawing view. */
	syncNotice: SyncNotice | null = $state.raw(null)
	options: DrawingOptions = $state({ grid: true, gridSize: 20, palmRejection: true, shapeSnap: true, menusOnHover: true, showActiveStyle: true, textStyles: true, mapDefaults })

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
	/**
	 * Set by the editor: moves elements in place of giving it the drawing again, which would clear its undo
	 * history (a PDF's pages made room for writing beside one, so the elements on the pages that moved move with
	 * them). `move` is called with every element the editor holds, now and in its undo and redo history; it
	 * returns the element moved, or the same object when it stays. Nothing is saved (`onChange` isn't called):
	 * the drawing is where it was relative to what's under it. A gesture in progress is cancelled.
	 */
	relocate: ((move: (el: DrawingElement) => DrawingElement) => void) | null = null
	/**
	 * Set by the editor: adds elements as ONE undoable step, without giving it the drawing again (which would
	 * clear its undo history): a host placing things (a PDF's snippets, a signature). Each passes through
	 * `host.created` as if drawn, and the change is saved (`onChange`). Their ids must be new (`copies` makes
	 * them). `select` selects what was added. Text being typed is finished and a gesture in progress cancelled.
	 */
	insert: ((elements: DrawingElement[], options?: { select?: boolean }) => void) | null = null

	constructor(
		public host: DrawingHost,
		/** Called with each change made in the editor. */
		public onChange: (drawing: ParsedDrawing) => void = () => {}
	) {}
}
