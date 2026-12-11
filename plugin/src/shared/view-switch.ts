import { MarkdownView, WorkspaceLeaf, type TFile, type ViewState } from 'obsidian'
import type OxidianPlugin from '../main'

/*
	──────────────────────────────
	   Notes that open in a view
	──────────────────────────────
	Drawing notes open as drawings and spreadsheet notes as spreadsheets: Obsidian is asked for a
	Markdown view of a note whose frontmatter carries a kind's flag, and gets that kind's view instead.
	Plugins have no hook for this, so `WorkspaceLeaf.prototype.setViewState` is wrapped (as the Kanban
	and Excalidraw plugins do), ONCE for every kind, so two features never wrap it twice.

	→ "Open as Markdown" is remembered per pane and note, until the pane shows another note.
	→ GOTCHA: if the prototype isn't there, notes simply open as Markdown, with "Open as …" in the menus.
*/

/** One kind of note that has its own view. */
export interface NoteKind {
	/** The view type registered for it (`oxidian-drawing`). */
	viewType: string
	/** Shown in "Open as <label>" (`drawing`). */
	label: string
	/** Lucide icon for the header button. */
	icon: string
	/** Whether a file is a note of this kind (from its frontmatter). */
	matches(file: TFile): boolean
	/** Whether the feature is on. */
	enabled(): boolean
}

/** What a kind can do with panes once registered. */
export interface KindModes {
	/** Opens the leaf's note as Markdown, and remembers that for this leaf. */
	openAsMarkdown(leaf: WorkspaceLeaf): void
	/** Opens the leaf's note in this kind's view. */
	openAsKind(leaf: WorkspaceLeaf): void
	/** Whether a file is a note of this kind, and the kind is on. */
	isKind(file: TFile | null): boolean
}

interface Switcher {
	kinds: NoteKind[]
	markdownLeaves: Map<WorkspaceLeaf, string>
}

const switchers = new WeakMap<OxidianPlugin, Switcher>()

const fileOf = (leaf: WorkspaceLeaf) => (leaf.view as unknown as { file?: TFile | null }).file ?? null

/**
 * Registers a note kind with the shared view switch, installing the switch on first use. The kind's
 * view type must already be registered: open notes of this kind switch to it once the layout is ready.
 */
export function registerNoteKind(plugin: OxidianPlugin, kind: NoteKind): KindModes {
	const switcher = switchers.get(plugin) ?? installSwitch(plugin)
	switcher.kinds.push(kind)
	const { markdownLeaves } = switcher
	const isKind = (file: TFile | null) => !!file && file.extension === 'md' && kind.enabled() && kind.matches(file)

	const viewState = (leaf: WorkspaceLeaf, type: string, file: TFile): ViewState => {
		const state = leaf.getViewState()
		return { ...state, type, state: { ...(state.state ?? {}), file: file.path } }
	}

	const openAsMarkdown = (leaf: WorkspaceLeaf) => {
		const file = fileOf(leaf)
		if (!file) return
		markdownLeaves.set(leaf, file.path)
		void leaf.setViewState(viewState(leaf, 'markdown', file))
	}

	const openAsKind = (leaf: WorkspaceLeaf) => {
		const file = fileOf(leaf)
		if (!file) return
		markdownLeaves.delete(leaf)
		void leaf.setViewState(viewState(leaf, kind.viewType, file))
	}

	// Notes of this kind already open as Markdown when the plugin loads switch (unless the pane was told
	// to show Markdown). On unload, open views are left to Obsidian: it shows "Plugin no longer active" and
	// restores them when the plugin loads again. Switching them to Markdown here would race that.
	plugin.app.workspace.onLayoutReady(() => {
		for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
			if (leaf.view instanceof MarkdownView && isKind(leaf.view.file) && !markdownLeaves.has(leaf)) openAsKind(leaf)
		}
	})

	registerHeaderAction(plugin, kind, isKind, openAsKind)
	return { openAsMarkdown, openAsKind, isKind }
}

/** Wraps `setViewState` once: a Markdown view of any registered kind's note becomes that kind's view. */
function installSwitch(plugin: OxidianPlugin): Switcher {
	const switcher: Switcher = { kinds: [], markdownLeaves: new Map() }
	switchers.set(plugin, switcher)
	const { markdownLeaves } = switcher

	const proto = WorkspaceLeaf.prototype as unknown as { setViewState?: (state: ViewState, eState?: unknown) => Promise<void> }
	const original = proto.setViewState
	if (typeof original !== 'function') return switcher

	let active = true
	const wrapper = function (this: WorkspaceLeaf, state: ViewState, eState?: unknown) {
		const path = (state.state as { file?: unknown } | undefined)?.file
		if (active && state.type === 'markdown') {
			const file = typeof path === 'string' ? plugin.app.vault.getFileByPath(path) : null
			const kind = file && file.extension === 'md' ? switcher.kinds.find((k) => k.enabled() && k.matches(file)) : undefined
			if (file && kind && markdownLeaves.get(this) !== file.path) return original.call(this, { ...state, type: kind.viewType }, eState)
		}
		if (state.type !== 'markdown' || path !== markdownLeaves.get(this)) markdownLeaves.delete(this)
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

/** A note of the kind shown as Markdown gets an "Open as <kind>" button in its header. */
function registerHeaderAction(plugin: OxidianPlugin, kind: NoteKind, isKind: (file: TFile | null) => boolean, openAsKind: (leaf: WorkspaceLeaf) => void) {
	const actions = new Map<MarkdownView, HTMLElement>()
	const update = () => {
		const views = new Set<MarkdownView>()
		for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view
			if (!(view instanceof MarkdownView) || !isKind(view.file)) continue
			views.add(view)
			if (!actions.has(view)) actions.set(view, view.addAction(kind.icon, `Open as ${kind.label}`, () => openAsKind(view.leaf)))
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
