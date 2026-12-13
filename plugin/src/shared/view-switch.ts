import { WorkspaceLeaf, type TFile, type ViewState } from 'obsidian'
import type OxidianPlugin from '../main'

/*
	──────────────────────────────
	   Files that open in a view
	──────────────────────────────
	Drawing notes open as drawings, spreadsheet notes as spreadsheets and PDFs in Oxidian's PDF view:
	Obsidian is asked for one of its own views (`markdown`, `pdf`) of a file a kind claims, and gets that
	kind's view instead. Plugins have no hook for this, so `WorkspaceLeaf.prototype.setViewState` is
	wrapped (as the Kanban and Excalidraw plugins do), ONCE for every kind, so two features never wrap it
	twice. Obsidian's extension registry is left alone, so no other plugin's registration is fought.

	→ "Open as Markdown" / "Open in Obsidian's viewer" is remembered per pane and file, until the pane shows
	  another file.
	→ GOTCHA: if the prototype isn't there, files simply open in Obsidian's views, with "Open as …" in the menus.
	→ GOTCHA: Obsidian's own `setViewState` does nothing while the leaf is already switching (`working`), so a
	  switch asked for mid-switch is dropped, not queued.
*/

/** One kind of file that has its own view. */
export interface NoteKind {
	/** The view type registered for it (`oxidian-drawing`). */
	viewType: string
	/** Shown in "Open as <label>" (`drawing`). */
	label: string
	/** Lucide icon for the header button. */
	icon: string
	/** Whether a file is of this kind (notes: from their frontmatter). */
	matches(file: TFile): boolean
	/** Whether the feature is on. */
	enabled(): boolean
	/** Obsidian's own view type this kind takes over: `markdown` when missing. */
	from?: string
	/** The extension of the kind's files: `md` when missing. */
	extension?: string
	/** The header button's title on Obsidian's own view: `Open as <label>` when missing. */
	openLabel?: string
	/**
	 * Panes go back to Obsidian's own view when the kind is turned off or the plugin unloads, instead of
	 * staying until Obsidian closes them (when the person turns the plugin off, Obsidian closes every pane of
	 * a plugin's view type). Only for files Obsidian can show itself, such as PDFs; the kind's view must
	 * implement `FallbackView`.
	 */
	fallBack?: boolean
}

/** What a kind can do with panes once registered. */
export interface KindModes {
	/** Opens the leaf's file in Obsidian's own view (`from`), and remembers that for this leaf. */
	openOriginal(leaf: WorkspaceLeaf): void
	/** `openOriginal`, under the name note kinds have always used. */
	openAsMarkdown(leaf: WorkspaceLeaf): void
	/** Opens the leaf's file in this kind's view. */
	openAsKind(leaf: WorkspaceLeaf): void
	/** Whether a file is of this kind, and the kind is on. */
	isKind(file: TFile | null): boolean
}

/**
 * A kind's view that can step aside while the plugin unloads (`NoteKind.fallBack`). While `releasedTo` is
 * set, `getViewType()` must return it: Obsidian's unload then neither closes the pane nor marks it
 * "Plugin no longer active", and the switch to Obsidian's own view already under way finishes.
 */
export interface FallbackView {
	releasedTo: string | null
}

interface Switcher {
	kinds: NoteKind[]
	/** Leaves told to show Obsidian's own view, with the file they were showing then. */
	ownLeaves: Map<WorkspaceLeaf, string>
}

const switchers = new WeakMap<OxidianPlugin, Switcher>()

const fileOf = (leaf: WorkspaceLeaf) => (leaf.view as unknown as { file?: TFile | null } | undefined)?.file ?? null
const fromOf = (kind: NoteKind) => kind.from ?? 'markdown'
const extensionOf = (kind: NoteKind) => kind.extension ?? 'md'

/**
 * Registers a kind with the shared view switch, installing the switch on first use. The kind's view type
 * must already be registered: open files of this kind switch to it once the layout is ready. A `fallBack`
 * kind's view type must be registered BEFORE this call too, so its unload runs first (Obsidian unloads a
 * plugin's registrations last-first).
 */
export function registerNoteKind(plugin: OxidianPlugin, kind: NoteKind): KindModes {
	const switcher = switchers.get(plugin) ?? installSwitch(plugin)
	switcher.kinds.push(kind)
	const { ownLeaves } = switcher
	const from = fromOf(kind)
	const isKind = (file: TFile | null) => !!file && file.extension === extensionOf(kind) && kind.enabled() && kind.matches(file)

	const viewState = (leaf: WorkspaceLeaf, type: string, file: TFile): ViewState => {
		const state = leaf.getViewState()
		return { ...state, type, state: { ...(state.state ?? {}), file: file.path } }
	}

	const openOriginal = (leaf: WorkspaceLeaf) => {
		const file = fileOf(leaf)
		if (!file) return
		ownLeaves.set(leaf, file.path)
		void leaf.setViewState(viewState(leaf, from, file))
	}

	const openAsKind = (leaf: WorkspaceLeaf) => {
		const file = fileOf(leaf)
		if (!file) return
		ownLeaves.delete(leaf)
		void leaf.setViewState(viewState(leaf, kind.viewType, file))
	}

	// Files of this kind already open in Obsidian's view switch (unless the pane was told to show Obsidian's).
	// Leaves Obsidian hasn't loaded yet (background tabs) have no file: they go through the switch when shown.
	const sweep = () => {
		for (const leaf of plugin.app.workspace.getLeavesOfType(from)) {
			if (isKind(fileOf(leaf)) && !ownLeaves.has(leaf)) openAsKind(leaf)
		}
	}
	plugin.app.workspace.onLayoutReady(sweep)

	// Note kinds leave their open views to Obsidian on unload: it restores them when the plugin loads again
	// (and closes them when the person turns it off). Switching them here would race that.
	if (kind.fallBack) registerFallBack(plugin, kind, sweep, (leaf, remember) => {
		const file = fileOf(leaf)
		if (!file) return
		if (remember) ownLeaves.set(leaf, file.path)
		void leaf.setViewState(viewState(leaf, from, file))
	})

	registerHeaderAction(plugin, kind, isKind, openAsKind)
	return { openOriginal, openAsMarkdown: openOriginal, openAsKind, isKind }
}

/** Wraps `setViewState` once: Obsidian's view of any registered kind's file becomes that kind's view. */
function installSwitch(plugin: OxidianPlugin): Switcher {
	const switcher: Switcher = { kinds: [], ownLeaves: new Map() }
	switchers.set(plugin, switcher)
	const { kinds, ownLeaves } = switcher

	const proto = WorkspaceLeaf.prototype as unknown as { setViewState?: (state: ViewState, eState?: unknown) => Promise<void> }
	const original = proto.setViewState
	if (typeof original !== 'function') return switcher

	const takenOver = (type: string) => kinds.some((k) => fromOf(k) === type)
	let active = true
	const wrapper = function (this: WorkspaceLeaf, state: ViewState, eState?: unknown) {
		const path = (state.state as { file?: unknown } | undefined)?.file
		const ownType = takenOver(state.type)
		if (active && ownType) {
			const file = typeof path === 'string' ? plugin.app.vault.getFileByPath(path) : null
			const kind = file ? kinds.find((k) => fromOf(k) === state.type && file.extension === extensionOf(k) && k.enabled() && k.matches(file)) : undefined
			if (file && kind && ownLeaves.get(this) !== file.path) return original.call(this, { ...state, type: kind.viewType }, eState)
		}
		// The pane keeps showing Obsidian's own view only while it shows the same file in it.
		if (!ownType || path !== ownLeaves.get(this)) ownLeaves.delete(this)
		return original.call(this, state, eState)
	}
	proto.setViewState = wrapper
	plugin.register(() => {
		active = false
		if (proto.setViewState === wrapper) proto.setViewState = original
		switchers.delete(plugin)
	})
	return switcher
}

/**
 * A `fallBack` kind's panes go to Obsidian's own view when the kind is turned off (and come back when it's
 * turned on), and when the plugin unloads.
 *
 * @param release - starts switching a leaf to Obsidian's view; `remember` keeps the switch from turning it back.
 */
function registerFallBack(plugin: OxidianPlugin, kind: NoteKind, sweep: () => void, release: (leaf: WorkspaceLeaf, remember: boolean) => void) {
	const ours = () => plugin.app.workspace.getLeavesOfType(kind.viewType)
	// Panes Obsidian restored into the kind's view while the kind is off (it was on when they were saved).
	plugin.app.workspace.onLayoutReady(() => {
		if (!kind.enabled()) for (const leaf of ours()) release(leaf, false)
	})
	let wasOn = kind.enabled()
	plugin.register(
		plugin.settings.onChange(() => {
			const on = kind.enabled()
			if (on === wasOn) return
			wasOn = on
			if (on) sweep()
			else for (const leaf of ours()) release(leaf, false)
		})
	)
	plugin.register(() => {
		for (const leaf of ours()) {
			// Remembered, because the switch is still installed: this runs before it's removed.
			release(leaf, true)
			// Set AFTER the switch began: Obsidian read our type to decide to replace the view, and from now on the
			// leaf no longer counts as ours, so Obsidian's own unload neither closes it nor marks it inactive.
			const view = leaf.view as unknown as Partial<FallbackView> | undefined
			if (view && 'releasedTo' in view) view.releasedTo = fromOf(kind)
		}
	})
}

/** A file of the kind shown in Obsidian's own view gets an "Open as <kind>" button in its header. */
function registerHeaderAction(plugin: OxidianPlugin, kind: NoteKind, isKind: (file: TFile | null) => boolean, openAsKind: (leaf: WorkspaceLeaf) => void) {
	type ActionView = { file?: TFile | null; leaf: WorkspaceLeaf; addAction(icon: string, title: string, callback: () => void): HTMLElement }
	const actions = new Map<ActionView, HTMLElement>()
	const title = kind.openLabel ?? `Open as ${kind.label}`
	const update = () => {
		const views = new Set<ActionView>()
		for (const leaf of plugin.app.workspace.getLeavesOfType(fromOf(kind))) {
			const view = leaf.view as unknown as ActionView
			// (Views Obsidian hasn't loaded yet have no file, and no header to add to.)
			if (typeof view?.addAction !== 'function' || !isKind(view.file ?? null)) continue
			views.add(view)
			if (!actions.has(view)) actions.set(view, view.addAction(kind.icon, title, () => openAsKind(view.leaf)))
		}
		for (const [view, el] of actions) {
			if (views.has(view)) continue
			el.remove()
			actions.delete(view)
		}
	}
	plugin.app.workspace.onLayoutReady(update)
	plugin.registerEvent(plugin.app.workspace.on('layout-change', update))
	plugin.registerEvent(plugin.app.workspace.on('file-open', update))
	plugin.registerEvent(plugin.app.metadataCache.on('changed', update))
	plugin.register(plugin.settings.onChange(update))
	plugin.register(() => {
		for (const el of actions.values()) el.remove()
		actions.clear()
	})
}
