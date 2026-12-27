import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { MarkdownView, setIcon } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { notePath } from '../../../shared/editor'
import type { SyncController } from '../index'
import { Embeds } from './decorate'

/** How long files that come or go are waited for, so that many of them take one look (ms). */
const TOGETHER = 300

/**
 * Shows "Embed is private or missing" (`decorate.ts`) in Reading view and in Live Preview, while the vault syncs: without
 * sync nobody shares it, and Obsidian's own words stay.
 */
export function registerPrivateEmbeds(plugin: OxidianPlugin, sync: Pick<SyncController, 'engine' | 'onChange'>): void {
	const { metadataCache, vault, workspace } = plugin.app
	let isUnloaded = false
	const embeds = new Embeds({
		isOn: () => !isUnloaded && !!sync.engine,
		finds: (path, sourcePath) => !!metadataCache.getFirstLinkpathDest(path, sourcePath),
		icon: (el) => setIcon(el, 'lock'),
		open() {
			const open: HTMLElement[] = []
			workspace.iterateAllLeaves(({ view }) => void open.push(view.containerEl))
			return open
		}
	})
	/** An error in here is reported, and never ends the drawing of a note. */
	const safely = (act: () => void) => {
		try {
			act()
		} catch (error) {
			console.error('[Oxidian] Could not mark the embeds that this device can’t open:', error)
		}
	}

	plugin.registerMarkdownPostProcessor((el, { sourcePath }) =>
		safely(() => {
			// (The file, since the note may get another path while it's open.)
			const file = vault.getFileByPath(sourcePath)
			embeds.add(el, () => file?.path ?? sourcePath)
		})
	)
	plugin.registerEditorExtension(
		ViewPlugin.fromClass(
			class {
				constructor(view: EditorView) {
					this.#later(view)
				}

				update({ docChanged, viewportChanged, geometryChanged, view }: ViewUpdate) {
					if (docChanged || viewportChanged || geometryChanged) this.#later(view)
				}

				/** Once the editor has drawn its embeds: they aren't in the page yet during an update. */
				#later(view: EditorView) {
					view.requestMeasure({ key: this, read: () => {}, write: () => safely(() => embeds.add(view.contentDOM, () => notePath(view.state))) })
				}
			}
		)
	)

	// A file that comes or goes while a note is open. One that comes matters to an embed that has the mark alone.
	let timer: number | null = null
	const lookSoon = () => {
		if (!sync.engine) return
		timer ??= window.setTimeout(() => {
			timer = null
			safely(() => embeds.look())
		}, TOGETHER)
	}
	plugin.registerEvent(vault.on('create', () => embeds.hasMarks && lookSoon()))
	plugin.registerEvent(vault.on('delete', lookSoon))
	plugin.registerEvent(vault.on('rename', lookSoon))

	// Sync has started or ended, while notes are open.
	let hadEngine = false
	plugin.register(
		sync.onChange(() => {
			if (hadEngine === !!sync.engine) return
			hadEngine = !hadEngine
			safely(() => embeds.look())
		})
	)

	/** Draws the notes in Reading view again whose embeds were drawn before Oxidian was loaded, and so weren't taken in. */
	const drawAgain = () =>
		workspace.iterateAllLeaves(({ view }) => {
			if (!(view instanceof MarkdownView) || view.getMode() !== 'preview') return
			if (view.previewMode.containerEl.querySelector('.internal-embed[src]')) view.previewMode.rerender(true)
		})
	// (Only now, while nothing of Oxidian's is open in them. At a start of Obsidian no note is drawn yet. Once every feature is registered.)
	if (workspace.layoutReady) queueMicrotask(() => safely(drawAgain))

	// (A look still to come finds it over, too.)
	plugin.register(() => {
		isUnloaded = true
		safely(() => embeds.look())
	})
}
