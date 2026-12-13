import { classifyPath, type PathClass } from '@oxidian/paths'
import { Component, MarkdownRenderer, MarkdownView, Notice, Platform, TFile, WorkspaceLeaf, type TAbstractFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { confirmChoice } from '../../shared/confirm-choice'
import { CommentsContext } from './context.svelte'
import { COMMENTS_MIN_BUILD } from './gate'
import type { CommentHost, Draft } from './host'
import { CommentIndex } from './inbox-index'
import { announceMentions } from './inbox-notice'
import { hiddenPeople } from './mention-audience'
import { claimOffers } from './claim-local'
import { registerCommentRenames } from './hosts/note-renames'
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

/** The kinds of path sync sends to the server (`@oxidian/paths`): the rest stay on the device. */
const syncedKinds: ReadonlySet<PathClass> = new Set(['note', 'text', 'binary'])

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
			// A note sync will send but hasn't registered yet (made moments ago, or offline) waits for it.
			pending: (path) => {
				const engine = plugin.sync?.engine
				if (!engine || engine.fileIdOf(path)) return false
				const exclusions = plugin.settings.data.sync.exclusions.split('\n').map((line) => line.trim()).filter(Boolean)
				return syncedKinds.has(classifyPath(path, { configDir: app.vault.configDir, exclusions }))
			},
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
		phone: Platform.isPhone,
		audience: {
			hiddenFrom: async (path) => {
				const engine = plugin.sync?.engine
				const fileId = engine?.fileIdOf(path)
				if (!engine || !fileId) return new Set()
				const tree = await engine.api.sharingTree()
				return hiddenPeople(tree.entries.find((entry) => entry.fileId === fileId))
			}
		}
	})

	plugin.register(() => ctx.gate.dispose())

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

	const index = startIndex(plugin)
	// Links in comments follow this device's renames; the index says which files may hold comments.
	registerCommentRenames(plugin, () => index.candidates())
	// Once this device has joined a sync server, the person may claim the comments they wrote before.
	const lookForClaims = claimOffers(app, {
		identity: () => plugin.sync?.identity() ?? null,
		paths: () => (index.loaded ? index.files().map((file) => file.path) : null),
		read: (path) => {
			const file = app.vault.getFileByPath(path)
			return file ? app.vault.cachedRead(file) : Promise.reject(new Error(`${path} is gone`))
		},
		write: async (path, fn) => {
			const file = app.vault.getFileByPath(path)
			if (file) await app.vault.process(file, fn)
		}
	})
	plugin.register(index.subscribe(lookForClaims))
	const offSync = plugin.sync?.onChange(lookForClaims)
	if (offSync) plugin.register(offSync)
	const openThread = (path: string, thread: string) => openThreadIn(plugin, registry, ui, path, thread)
	plugin.register(
		announceMentions(index, {
			enabled: () => ctx.settings.enabled,
			me: () => ctx.me().by,
			since: new Date().toISOString(),
			seenAt: (thread) => ctx.seen.get(thread),
			nameOf: (by, name) => ctx.look(by, name).name,
			show: (text, onclick) => {
				const notice = new Notice(text, 10_000)
				notice.containerEl.addClass('oxidian-comments-notice')
				notice.containerEl.addEventListener('click', onclick)
			},
			open: (path, thread) =>
				void openThread(path, thread).then((problem) => {
					if (problem) new Notice(problem)
				})
		})
	)

	const inbox = { index, open: openThread, hasPlaceholders: () => (plugin.sync?.engine?.placeholders().length ?? 0) > 0 }
	plugin.registerView(commentsViewType, (leaf) => new CommentsPanelView(leaf, { ctx, registry, paneOf: (host) => panes.get(host), open: ui.open, inbox }))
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

/** Whether a vault entry is a Markdown file, the only kind a comments section lives in. */
const isNote = (file: TAbstractFile): file is TFile => file instanceof TFile && file.extension === 'md'

/**
 * @description Starts the vault's comment index once the vault is ready, fed by its create, modify, delete and
 *   rename events. Events before that are the vault loading, which the first full read covers.
 * @returns the index, stopped when the plugin unloads
 */
function startIndex(plugin: OxidianPlugin): CommentIndex {
	const { vault, workspace } = plugin.app
	const index = new CommentIndex({
		files: () => vault.getMarkdownFiles().map((file) => file.path),
		read: (path) => {
			const file = vault.getFileByPath(path)
			return file ? vault.cachedRead(file) : Promise.reject(new Error(`${path} is gone`))
		}
	})
	plugin.register(() => index.dispose())
	workspace.onLayoutReady(() => {
		plugin.registerEvent(vault.on('create', (file) => isNote(file) && index.changed(file.path)))
		plugin.registerEvent(vault.on('modify', (file) => isNote(file) && index.changed(file.path)))
		plugin.registerEvent(vault.on('delete', (file) => isNote(file) && index.deleted(file.path)))
		plugin.registerEvent(
			vault.on('rename', (file, oldPath) => {
				if (isNote(file)) index.renamed(oldPath, file.path)
				else if (oldPath.endsWith('.md')) index.deleted(oldPath)
			})
		)
		void index.load()
	})
	return index
}

/** How long a file just opened has to show its comments host before opening a thread in it gives up. */
const HOST_WAIT_MS = 5000

/**
 * @description Opens a thread from the inbox or a notice: the file's pane (a tab already showing it, else the file
 *   opened in the current tab), comments shown there, its anchor brought into view, and its card.
 * @returns why it couldn't, or null
 */
async function openThreadIn(plugin: OxidianPlugin, registry: CommentsRegistry<object>, ui: CommentsUI, path: string, thread: string): Promise<string | null> {
	const workspace = plugin.app.workspace
	let found = registry.hostsOf(path)
	if (!found.length) {
		await workspace.openLinkText(path, '', false)
		found = await registry.whenShown(path, HOST_WAIT_MS)
	}
	const target = found.find(({ owner }) => owner instanceof WorkspaceLeaf) ?? found[0]
	if (!target) return "That file's comments couldn't be shown."
	if (target.owner instanceof WorkspaceLeaf) await workspace.revealLeaf(target.owner)
	// Asking for a thread shows comments in a pane where they were toggled off, as starting a draft does.
	if (plugin.settings.data.comments.enabled && !ui.shown(target.host)) ui.toggle(target.host)
	if (!(await target.host.reveal(thread))) return "That thread's place isn't on screen in this view."
	ui.open(target.host, thread)
	return null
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
