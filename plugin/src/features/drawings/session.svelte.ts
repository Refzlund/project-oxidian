import type { Modifier, Scope } from 'obsidian'
import type { SavedView } from './camera-store'
import type { SyncNotice } from '../../shared/sync-notice'
import type { ParsedDrawing } from './format'
import type { DrawingValues } from './values'
import type { TextEditor, TextEditorOptions } from './markdown-editor'
import type { NoteDataContext } from '../charts/note-data'
import type { PlacedSheetChart } from './chart-element'
import type { DrawingsSettings } from '../../settings/settings'
import type { AskNameOptions } from './embed-host'
import { mapDefaults, type MapDefaults } from './mindmap'
import { withAlpha } from '../../shared/colors'
import type { SavedBrush } from './brushes'

/** What the drawing component asks of the place it's shown in (a drawing view, an embed, a block). */
export interface DrawingHost {
	/**
	 * Renders a text's Markdown (with values) into `el`. Returns a function that cleans it up.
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
	/** Asks for a short name (a new brush's, an embed's caption); null when dismissed. */
	askName?(title: string, initial: string, options?: AskNameOptions): Promise<string | null>
	/** The vault images being dragged in from Obsidian; empty when none are. */
	draggedImages?(): string[]
	/** The notes being dragged in from Obsidian's file list, as links (as inside `[[…]]`); empty when none are. */
	draggedNotes?(): string[]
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
	/** The person's own brushes, offered in the pen's style menu (`brushes.ts`). */
	brushes: SavedBrush[]
}

/** The drawing options from the plugin's settings. */
export function drawingOptions(data: {
	drawings: Pick<DrawingsSettings, 'grid' | 'gridSize' | 'palmRejection' | 'shapeSnap'> & Partial<DrawingsSettings>
	wysiwyg: { formatBarHover: boolean; formatBarActive: boolean }
	textStyles: { enabled: boolean }
}): DrawingOptions {
	const { grid, gridSize, palmRejection, shapeSnap } = data.drawings
	return { grid, gridSize, palmRejection, shapeSnap, menusOnHover: data.wysiwyg.formatBarHover, showActiveStyle: data.wysiwyg.formatBarActive, textStyles: data.textStyles.enabled, mapDefaults: mapDefaultsOf(data.drawings), brushes: data.drawings.brushes ?? [] }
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
	options: DrawingOptions = $state({ grid: true, gridSize: 20, palmRejection: true, shapeSnap: true, menusOnHover: true, showActiveStyle: true, textStyles: true, mapDefaults, brushes: [] })

	/**
	 * Set by the editor: handles a shortcut Obsidian would otherwise take (Ctrl+D deletes a paragraph,
	 * Ctrl+G opens the graph). Hosts call it from an Obsidian `Scope` while the editor is in use.
	 */
	handleShortcut: ((key: string, shift: boolean) => boolean) | null = null
	/** Set by the editor: ends any text being typed, so it's part of the drawing before the host saves. */
	finishTyping: (() => void) | null = null

	constructor(
		public host: DrawingHost,
		/** Called with each change made in the editor. */
		public onChange: (drawing: ParsedDrawing) => void = () => {}
	) {}
}
