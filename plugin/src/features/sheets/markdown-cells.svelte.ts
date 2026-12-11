import type { RenderedMarkdown } from './session.svelte'

/**
 * Cell texts rendered as Markdown once and kept, so scrolling shows copies instead of rendering again:
 * a sheet repeats the same few texts often, and Obsidian's renderer is the costliest thing a cell can
 * ask for. Copies keep the rendered links' attributes; the grid handles their clicks and hovers itself.
 *
 * → GOTCHA: rendering may finish later (post-processors are asynchronous); `version` goes up then, so
 *   cells showing that text draw it again.
 */
export class MarkdownCells {
	/** Goes up when a text finished rendering or the cache was emptied. */
	version = $state(0)
	#cache = new Map<string, RenderedMarkdown>()
	#ready = new Set<string>()

	constructor(private render: ((text: string) => RenderedMarkdown) | undefined) {}

	/** Whether texts can be rendered here at all. */
	get enabled(): boolean {
		return !!this.render
	}

	/** The rendered text to copy from, or null while it is being rendered (or can't be). */
	get(text: string): HTMLElement | null {
		if (!this.render) return null
		let entry = this.#cache.get(text)
		if (!entry) {
			if (this.#cache.size > 2000) this.#drop()
			entry = this.render(text)
			this.#cache.set(text, entry)
			const rendered = entry
			void rendered.done.then(() => {
				if (this.#cache.get(text) !== rendered) return
				this.#ready.add(text)
				this.version++
			})
		}
		return this.#ready.has(text) ? entry.el : null
	}

	/** Forgets every rendered text; they render again when shown. */
	clear() {
		this.#drop()
		this.version++
	}

	/**
	 * Forgets the rendered texts that show something from other notes: `{{…}}` values, and links and embeds
	 * (`[[…]]`, `[…](…)`), which look different once the note they name exists.
	 */
	clearValues() {
		let dropped = false
		for (const [text, entry] of this.#cache) {
			if (!/\{\{|\[\[|\]\(/.test(text)) continue
			entry.dispose()
			this.#cache.delete(text)
			this.#ready.delete(text)
			dropped = true
		}
		if (dropped) this.version++
	}

	#drop() {
		for (const entry of this.#cache.values()) entry.dispose()
		this.#cache.clear()
		this.#ready.clear()
	}
}
