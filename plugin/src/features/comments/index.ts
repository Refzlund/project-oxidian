import { Component, MarkdownRenderer, MarkdownView, Platform, type WorkspaceLeaf } from 'obsidian'
import type OxidianPlugin from '../../main'
import { confirmChoice } from '../../shared/confirm-choice'
import { CommentsContext } from './context.svelte'
import { COMMENTS_MIN_BUILD } from './gate'
import type { CommentHost, Draft } from './host'
import { mountComments } from './mount'
import { PaneComments } from './pane.svelte'
import { CommentsPanelView, commentsViewType } from './panel-view'
import { CommentsRegistry } from './registry.svelte'

/*
	──────────────────────────────
	        Comments: the UI
	──────────────────────────────
	The shared comments UI every host plugs into (Docs/Comments (design).md, impl-plan §2). Hosts (notes,
	Reading view, drawings, sheets, PDFs) implement `CommentHost` (`host.ts`) and call `CommentsUI` from their
	own tools, menus and keys; this file wires the shared state to Obsidian and sync.

	→ KEY: a host calls `attach(host, owner)` once its layers exist and the returned detach when it goes.
	  Everything else here is keyed by that host object.
*/

/** What hosts call. */
export interface CommentsUI {
	/** Registers a host for its owner (its leaf, or an embed's `Component`) and mounts its layers. Returns the detach. */
	attach(host: CommentHost, owner: object): () => void
	/** Opens a new thread's card on a picked spot, the reply box focused. Nothing is written until it's sent. */
	draft(host: CommentHost, draft: Draft): void
	/** Opens a thread's card (the host has brought its anchor into view). */
	open(host: CommentHost, thread: string): void
	/** The pointer is over a thread's anchor (or left it, with null): previews it in pins mode, emphasises it. */
	hover(host: CommentHost, thread: string | null): void
	/** Hides or shows comments in the host's pane (Shift+C, the command), remembered per pane on this device. */
	toggle(host: CommentHost): void
	/** Whether the host's pane shows comments now (the setting and the per-pane toggle). Reactive. */
	shown(host: CommentHost): boolean
	/**
	 * Why the build gate holds back writing comments into `path` now, or null. For hosts writing thread lines
	 * outside the store (copies made by copy and paste, or by duplicating).
	 */
	gate(path: string): string | null
	/** Why comments can't be written into `path` now: the build gate's reason (`gate.ts`), or null. Reactive. */
	writeGate(path: string): string | null
	/** An author's colour as cards show it (`authors.ts`): note hosts underline commented text in the starter's. */
	authorColor(by: string, name: string): string
}

/** The leaf id the per-pane toggle remembers a pane by; null for an embed's `Component`. */
function paneKeyOf(owner: object): string | null {
	const id = (owner as { id?: unknown }).id
	return typeof id === 'string' && id ? id : null
}

/** Turns rendered `oxidian-person:` links into coloured names that open nothing. */
function decorateMentions(el: HTMLElement, colorOf: (id: string, name: string) => string): void {
	for (const link of Array.from(el.querySelectorAll<HTMLAnchorElement>('a[href^="oxidian-person:"], a[data-href^="oxidian-person:"]'))) {
		const id = (link.getAttribute('data-href') ?? link.getAttribute('href') ?? '').slice('oxidian-person:'.length)
		const name = link.textContent ?? ''
		const mention = createSpan({ cls: 'oxidian-comments-mention', text: `@${name}` })
		mention.style.setProperty('--oxidian-comments-author', colorOf(id, name))
		link.replaceWith(mention)
	}
	// The `@` before the link was plain text: drop it, as the mention carries its own.
	for (const mention of Array.from(el.querySelectorAll('.oxidian-comments-mention'))) {
		const before = mention.previousSibling
		if (before?.nodeType === Node.TEXT_NODE && before.textContent?.endsWith('@')) before.textContent = before.textContent.slice(0, -1)
	}
}

/**
 * @description Sets up comments: the shared state, the comments panel and its commands, and the registry following
 *   the active leaf.
 * @returns the API hosts call
 */
export function registerComments(plugin: OxidianPlugin): CommentsUI {
	const { app } = plugin
	const workspace = app.workspace

	const ctx: CommentsContext = new CommentsContext({
		settings: () => plugin.settings.data.comments,
		identity: () => plugin.sync?.identity() ?? null,
		local: () => ({
			displayName: plugin.settings.data.sync.displayName || plugin.sync?.device?.deviceName || plugin.sync?.defaultDeviceName() || 'Me',
			color: plugin.settings.data.sync.color
		}),
		people: async () => {
			const engine = plugin.sync?.engine
			return engine ? (await engine.api.people()).people : []
		},
		builds: {
			synced: (path) => !!plugin.sync?.engine?.fileIdOf(path),
			builds: async (path) => {
				const engine = plugin.sync?.engine
				const fileId = engine?.fileIdOf(path)
				if (!engine || !fileId) return { devices: 0, behind: 0 }
				return engine.api.fileBuilds(fileId, COMMENTS_MIN_BUILD)
			}
		},
		render: (el, markdown, path) => {
			el.empty()
			const component = new Component()
			component.load()
			MarkdownRenderer.render(app, markdown, el, path, component).then(
				() => decorateMentions(el, (id, name) => ctx.look(id, name).color),
				(error: unknown) => {
					// REPORT: the message stays as plain text, so it's still readable.
					console.error('Oxidian comments: could not render a message', error)
					el.setText(markdown)
				}
			)
			return () => component.unload()
		},
		confirm: (choice) => confirmChoice(app, choice),
		storage: { load: (key) => app.loadLocalStorage(key), save: (key, value) => app.saveLocalStorage(key, value) },
		phone: Platform.isPhone
	})

	const registry = new CommentsRegistry<object>({
		inMainArea: (leaf) => {
			const root = (leaf as WorkspaceLeaf).getRoot?.()
			return root !== workspace.leftSplit && root !== workspace.rightSplit
		},
		mode: (leaf) => {
			const view = (leaf as WorkspaceLeaf).view
			return view instanceof MarkdownView ? view.getMode() : null
		}
	})
	plugin.registerEvent(workspace.on('active-leaf-change', (leaf) => registry.leafChanged(leaf)))
	plugin.registerEvent(workspace.on('layout-change', registry.layoutChanged))
	plugin.registerEvent(workspace.on('file-open', registry.layoutChanged))
	workspace.onLayoutReady(() => registry.leafChanged(workspace.getMostRecentLeaf()))

	const panes = new Map<CommentHost, PaneComments>()
	/** Runs `act` on the host's pane, when it's attached. */
	const withPane = (host: CommentHost, act: (pane: PaneComments) => void) => {
		const pane = panes.get(host)
		if (pane) act(pane)
	}

	const ui: CommentsUI = {
		attach(host, owner) {
			const pane = new PaneComments(host, ctx, paneKeyOf(owner))
			const unregister = registry.register(owner, host)
			const detachStore = ctx.store.attach(host)
			panes.set(host, pane)
			const unmount = mountComments(pane)
			void ctx.gate.check(host.path)
			void ctx.refreshPeople()

			let detached = false
			return () => {
				if (detached) return
				detached = true
				unmount()
				panes.delete(host)
				detachStore()
				unregister()
			}
		},
		draft: (host, draft) =>
			withPane(host, (pane) => {
				if (!ctx.settings.enabled) return
				if (pane.paneKey !== null && !pane.shown) ctx.togglePane(pane.paneKey)
				pane.startDraft(draft)
			}),
		open: (host, thread) => withPane(host, (pane) => pane.openCard(thread)),
		hover: (host, thread) => withPane(host, (pane) => pane.setHover(thread)),
		toggle: (host) =>
			withPane(host, (pane) => {
				if (pane.paneKey === null) return
				if (pane.shown) pane.close()
				ctx.togglePane(pane.paneKey)
			}),
		shown: (host) => panes.get(host)?.shown ?? false,
		gate: (path) => ctx.gate.reason(path),
		writeGate: (path) => ctx.gate.reason(path),
		authorColor: (by, name) => ctx.look(by, name).color
	}

	plugin.registerView(commentsViewType, (leaf) => new CommentsPanelView(leaf, { ctx, registry, paneOf: (host) => panes.get(host), open: ui.open }))
	plugin.addCommand({
		id: 'open-comments-panel',
		name: 'Open comments panel',
		callback: () => void openPanel(plugin)
	})
	plugin.addCommand({
		id: 'toggle-comments',
		name: 'Toggle comments',
		checkCallback: (checking) => {
			const host = registry.active
			if (!host || !ctx.settings.enabled) return false
			if (!checking) ui.toggle(host)
			return true
		}
	})

	return ui
}

/** Shows the comments panel: the one already open, or a new one in the right sidebar. */
async function openPanel(plugin: OxidianPlugin): Promise<void> {
	const workspace = plugin.app.workspace
	let leaf = workspace.getLeavesOfType(commentsViewType)[0]
	if (!leaf) {
		const right = workspace.getRightLeaf(false)
		if (!right) return
		await right.setViewState({ type: commentsViewType, active: true })
		leaf = right
	}
	await workspace.revealLeaf(leaf)
}
