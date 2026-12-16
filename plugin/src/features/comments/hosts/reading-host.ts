import type { EditorView } from '@codemirror/view'
import { foldThreads, type Thread } from '@oxidian/comments/fold'
import { applyEdits, endsInsideCodeFence, readLines } from '@oxidian/comments/section'
import { MarkdownView, type App, type Plugin, type TFile, type WorkspaceLeaf } from 'obsidian'
import { threadOf } from '../../formatting/mark-tags'
import { isAnchorElement } from '../../formatting/reading-view'
import type { AnchorView, CommentHost, CommentWrite, Point, Rect } from '../host'
import { noteHostOf, writeToEditor, type NoteHostPorts } from './note-host'
import { unclosedFence } from './note-refusal'

/*
	──────────────────────────────
	   The Reading view host
	──────────────────────────────
	A note in Reading view as a comments host (impl-plan §1, §3): anchors are the rendered `<oc-…>` elements,
	stamped with `data-oxidian-thread` by a post-processor; the gutter is an overlay in the preview's scroller.

	→ Reading view renders only the part of a note near the screen, so only drawn threads have anchors;
	  `reveal` scrolls to a thread's source line first and resolves once its element is drawn (1 s at most).
	→ It never adds anchors (no `pick`). It writes through the leaf's own editor (`writeToEditor`), which
	  Obsidian keeps in Reading view; through `vault.process` only when there is none.
	→ Tags inside an embedded note's rendering belong to that note, not this one, and are left out.
*/

/** Where an embedded note's rendering sits: its anchors are another note's. */
const embeds = '.internal-embed, .markdown-embed'

/** The attribute a rendered anchor carries its thread id in. */
const threadAttribute = 'data-oxidian-thread'

/**
 * @description Stamps rendered anchors outside embeds with their thread id, so the host and the pointer find
 *   them (`registerMarkdownPostProcessor`).
 * @param root - a rendered section
 */
export function stampAnchors(root: HTMLElement): void {
	for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
		if (!isAnchorElement(el) || el.closest(embeds)) continue
		const thread = threadOf(el.localName)
		if (thread) el.setAttribute(threadAttribute, thread)
	}
}

/** The line (0-based) of a thread's first opening tag in a note's text, or null. */
export function sourceLineOf(text: string, thread: string): number | null {
	const at = text.indexOf(`<oc-${thread}>`)
	return at < 0 ? null : text.slice(0, at).split('\n').length - 1
}

/** What a Reading view host needs beyond the note host's ports. */
export interface ReadingHostPorts extends Pick<NoteHostPorts, 'settings' | 'gate' | 'color' | 'writeUntracked' | 'startUndoStep'> {
	app: App
	/** Refuses writing the note on disk while it is only sync's placeholder here (`ensureWholeOnDevice`). */
	onDevice?(path: string): Promise<void>
}

/** The space between the text and the gutter column, and between the column and the pane's edge. */
const COLUMN_GAP = 24
const EDGE_GAP = 8

/** A Markdown view's Reading view as a comments host. */
export class ReadingHost implements CommentHost {
	readonly kind = 'reading'
	readonly presentation = 'gutter'
	readonly path: string
	readonly view: MarkdownView
	readonly file: TFile
	readonly layers: { content: HTMLElement; pane: HTMLElement }

	#ports: ReadingHostPorts
	#listeners = new Set<(what: 'text' | 'layout') => void>()
	#views: AnchorView[] = []
	#column = { left: 0, width: 0 }
	#scroller: HTMLElement
	#frame = 0
	#lastText: string
	#emphasis: { hover: string | null; open: string | null } = { hover: null, open: null }
	#mutations: MutationObserver
	#resize: ResizeObserver | null = null
	#cleanups: (() => void)[] = []

	constructor(view: MarkdownView, file: TFile, ports: ReadingHostPorts) {
		this.view = view
		this.file = file
		this.path = file.path
		this.#ports = ports
		this.#lastText = view.data ?? ''

		const container = view.previewMode.containerEl
		this.#scroller = (container.querySelector('.markdown-preview-view') as HTMLElement | null) ?? container
		this.#scroller.addClass('oxidian-comments-scroller')
		container.addClass('oxidian-comments-reading')
		const content = this.#scroller.createDiv({ cls: 'oxidian-comments-note-layer' })
		const pane = container.createDiv({ cls: 'oxidian-comments-pane-layer' })
		this.layers = { content, pane }

		this.#mutations = new MutationObserver(() => this.schedule())
		this.#mutations.observe(this.#scroller, { childList: true, subtree: true })
		const sizer = this.#scroller.querySelector('.markdown-preview-sizer')
		if (typeof ResizeObserver !== 'undefined') {
			this.#resize = new ResizeObserver(() => this.schedule())
			this.#resize.observe(sizer ?? this.#scroller)
		}
		const onScroll = () => this.#emit('layout')
		this.#scroller.addEventListener('scroll', onScroll, { passive: true })
		this.#cleanups.push(() => this.#scroller.removeEventListener('scroll', onScroll))
		const onModify = ports.app.vault.on('modify', (changed) => changed.path === this.path && this.schedule())
		this.#cleanups.push(() => ports.app.vault.offref(onModify))
		this.schedule()
	}

	destroy(): void {
		cancelAnimationFrame(this.#frame)
		this.#mutations.disconnect()
		this.#resize?.disconnect()
		for (const cleanup of this.#cleanups) cleanup()
		this.layers.content.remove()
		this.layers.pane.remove()
		this.#scroller.removeClass('oxidian-comments-scroller')
		this.view.previewMode.containerEl.removeClass('oxidian-comments-reading')
		this.#listeners.clear()
	}

	#emit(what: 'text' | 'layout'): void {
		for (const listener of [...this.#listeners]) listener(what)
	}

	/** Measures again in the next frame (after a re-render, a resize, a settings change or a text change). */
	schedule = (): void => {
		cancelAnimationFrame(this.#frame)
		this.#frame = requestAnimationFrame(() => this.#measure())
	}

	/** The threads of the text last measured, read once per text (re-renders measure again with the same text). */
	#looks: { text: string; looks: Map<string, Thread> } | null = null

	#measure(): void {
		const text = this.text()
		if (text !== this.#lastText) {
			this.#lastText = text
			this.#emit('text')
		}
		// A note without comments, with nothing drawn: nothing to measure (no layout read on each re-render).
		if (!this.#views.length && !text.includes('oc-') && !text.includes('oxidian-comments')) return
		const scroller = this.#scroller
		const S = scroller.getBoundingClientRect()
		const sizer = (scroller.querySelector('.markdown-preview-sizer') as HTMLElement | null) ?? scroller
		const C = sizer.getBoundingClientRect()
		const { scrollTop, scrollLeft } = scroller
		const scrollbar = Math.max(0, scroller.offsetWidth - scroller.clientWidth)
		const right = this.#ports.settings().side !== 'left'
		const room = right ? S.right - C.right - scrollbar : C.left - S.left
		const width = Math.max(0, Math.floor(room - COLUMN_GAP - EDGE_GAP))
		const left = right ? C.right - S.left + scrollLeft + COLUMN_GAP : C.left - S.left + scrollLeft - COLUMN_GAP - width
		this.#column = { left, width }
		this.layers.content.style.left = `${left}px`
		this.layers.content.style.width = `${width}px`

		if (this.#looks?.text !== text) this.#looks = { text, looks: new Map(foldThreads(readLines(text)).map((thread) => [thread.id, thread])) }
		const { looks } = this.#looks
		const settings = this.#ports.settings()
		const seen = new Set<string>()
		const views: AnchorView[] = []
		for (const el of Array.from(scroller.querySelectorAll<HTMLElement>(`[${threadAttribute}]`))) {
			if (el.closest(embeds)) continue
			const thread = el.getAttribute(threadAttribute)!
			const look = looks.get(thread)
			const shown = settings.enabled && !!look && (!look.resolved || this.#emphasis.open === thread)
			el.toggleClass('oxidian-comment-anchor', shown)
			el.toggleClass('is-plain', shown && !settings.highlight)
			el.toggleClass('is-hover', shown && this.#emphasis.hover === thread)
			el.toggleClass('is-open', shown && this.#emphasis.open === thread)
			if (look) el.style.setProperty('--oxidian-comments-author', this.#ports.color(look.by, look.name))
			if (seen.has(thread)) continue
			seen.add(thread)
			const box = el.getBoundingClientRect()
			const y = box.top - S.top + scrollTop
			const x = box.left - S.left + scrollLeft - left
			views.push({ thread, at: { x, y }, box: { x, y, w: box.width, h: box.height }, look: 'text' })
		}
		this.#views = views.sort((a, b) => a.at.y - b.at.y)
		this.#emit('layout')
	}

	contentToPane(p: Point): Point {
		const S = this.#scroller.getBoundingClientRect()
		const E = this.view.previewMode.containerEl.getBoundingClientRect()
		return { x: p.x + this.#column.left - this.#scroller.scrollLeft + S.left - E.left, y: p.y - this.#scroller.scrollTop + S.top - E.top }
	}

	visible(): Rect {
		const S = this.#scroller.getBoundingClientRect()
		const E = this.view.previewMode.containerEl.getBoundingClientRect()
		return { x: S.left - E.left, y: S.top - E.top, w: this.#scroller.clientWidth, h: this.#scroller.clientHeight }
	}

	/**
	 * The note's text as the view has it; '' before the view has read its file (Obsidian's `data` is null then: at
	 * plugin load, and while a tab switches from another kind of view to a note).
	 */
	text(): string {
		return this.view.data ?? ''
	}

	anchors(): readonly AnchorView[] {
		return this.#views
	}

	/** The gutter column's width, as last measured. */
	contentWidth(): number {
		return this.#column.width
	}

	subscribe(changed: (what: 'text' | 'layout') => void): () => void {
		this.#listeners.add(changed)
		return () => this.#listeners.delete(changed)
	}

	/** Scrolls to the thread's source line, then waits (1 s at most) for its element to be drawn. */
	reveal(thread: string): Promise<boolean> {
		const line = sourceLineOf(this.text(), thread)
		if (line === null) return Promise.resolve(false)
		this.view.setEphemeralState({ line })
		const deadline = Date.now() + 1000
		return new Promise((resolve) => {
			const look = () => {
				const el = this.#scroller.querySelector(`[${threadAttribute}="${thread}"]`)
				if (el && !el.closest(embeds)) {
					el.scrollIntoView({ block: 'center' })
					this.schedule()
					requestAnimationFrame(() => resolve(true))
				} else if (Date.now() > deadline) resolve(false)
				else requestAnimationFrame(look)
			}
			look()
		})
	}

	#fenceChecked: { text: string; open: boolean } | null = null

	cannotWrite(): string | null {
		const text = this.text()
		if (this.#fenceChecked?.text !== text) this.#fenceChecked = { text, open: endsInsideCodeFence(text) }
		if (this.#fenceChecked.open) return unclosedFence
		return this.#ports.gate(this.path)
	}

	async write(change: CommentWrite): Promise<void> {
		const reason = this.cannotWrite()
		if (reason) throw new Error(reason)
		if (change.anchor?.kind === 'add') throw new Error('Comments are placed in Live Preview, not in Reading view.')
		// The editor behind a Reading view is hidden, and nothing reads it (nor is it bound to sync) until the view
		// switches to editing, which sets it from the file: the write goes to the file then.
		const cm = this.view.getMode() === 'source' ? (this.view.editor as unknown as { cm?: EditorView } | undefined)?.cm : undefined
		if (cm) {
			const host = noteHostOf(cm)
			if (host) await host.write(change)
			else writeToEditor(cm, change, this.#ports)
		} else {
			// No editor in use behind this view: the file itself, tags of a deleted thread removed with its lines.
			const removed = change.anchor?.kind === 'remove' ? change.anchor.thread : null
			await this.#ports.onDevice?.(this.path)
			await this.#ports.app.vault.process(this.file, (text) => {
				const written = applyEdits(text, change.section(text))
				return removed ? written.split(`<oc-${removed}>`).join('').split(`</oc-${removed}>`).join('') : written
			})
		}
		this.schedule()
	}

	emphasize(thread: string | null, how: 'hover' | 'open'): void {
		this.#emphasis = { ...this.#emphasis, [how]: thread }
		this.schedule()
	}
}

/** What the Reading view hosts need from the shared UI. */
export interface ReadingServices extends ReadingHostPorts {
	attach(host: ReadingHost, owner: object): () => void
	open(host: ReadingHost, thread: string): void
	hover(host: ReadingHost, thread: string | null): void
}

/**
 * @description Keeps one Reading view host per Markdown leaf (made again when the leaf shows another note), the
 *   post-processor stamping anchors, and the pointer on rendered commented text.
 * @returns what re-measures every Reading view host (settings changed)
 */
export function registerReadingComments(plugin: Plugin, services: ReadingServices): () => void {
	const { app } = plugin
	const hosts = new Map<WorkspaceLeaf, { host: ReadingHost; detach: () => void }>()

	plugin.registerMarkdownPostProcessor((el) => stampAnchors(el))

	const drop = (leaf: WorkspaceLeaf) => {
		const entry = hosts.get(leaf)
		if (!entry) return
		hosts.delete(leaf)
		entry.detach()
		entry.host.destroy()
	}

	const follow = () => {
		const leaves = new Set(app.workspace.getLeavesOfType('markdown'))
		for (const leaf of [...hosts.keys()]) if (!leaves.has(leaf)) drop(leaf)
		for (const leaf of leaves) {
			const view = leaf.view
			const file = view instanceof MarkdownView ? view.file : null
			const entry = hosts.get(leaf)
			if (entry && entry.host.view === view && entry.host.path === file?.path) continue
			drop(leaf)
			if (!(view instanceof MarkdownView) || !file) continue
			const host = new ReadingHost(view, file, services)
			const scroller = host.layers.content.parentElement!
			const onClick = (event: MouseEvent) => {
				const thread = ((event.target as Element | null)?.closest?.(`[${threadAttribute}]`) as HTMLElement | null)?.getAttribute(threadAttribute)
				if (thread && services.settings().enabled) services.open(host, thread)
			}
			const onOver = (event: MouseEvent) => {
				if (!services.settings().enabled) return
				const thread = ((event.target as Element | null)?.closest?.(`[${threadAttribute}]`) as HTMLElement | null)?.getAttribute(threadAttribute) ?? null
				services.hover(host, thread)
			}
			scroller.addEventListener('click', onClick)
			scroller.addEventListener('mouseover', onOver)
			const detach = services.attach(host, leaf)
			hosts.set(leaf, {
				host,
				detach: () => {
					detach()
					scroller.removeEventListener('click', onClick)
					scroller.removeEventListener('mouseover', onOver)
				}
			})
		}
	}

	plugin.registerEvent(app.workspace.on('layout-change', follow))
	plugin.registerEvent(app.workspace.on('file-open', follow))
	plugin.registerEvent(app.vault.on('rename', () => queueMicrotask(follow)))
	app.workspace.onLayoutReady(follow)
	plugin.register(() => {
		for (const leaf of [...hosts.keys()]) drop(leaf)
	})
	return () => {
		for (const { host } of hosts.values()) host.schedule()
	}
}
