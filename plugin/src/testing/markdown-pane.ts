import type { MarkdownPostProcessorContext, TFile } from 'obsidian'
import { EditorState, StateField, type Extension, type Transaction } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { merge3 } from '@oxidian/content'
import { changedRange } from '@oxidian/drawing/format'
import { TextFileViewStandIn, type TextVault } from './text-file-view'

/*
	──────────────────────────────
	   Obsidian's Markdown view, in tests
	──────────────────────────────
	A note open in Live Preview in a real editor (happy-dom's page), its code blocks drawn by the plugin's processors. How
	Obsidian (1.16.2, read in its program) keeps, drops and draws those blocks anew, for the tests of what is edited in
	one while the note changes around it.

	→ KEY: a block stays as it is drawn while its text between the fences stays the same, wherever it moves to. Its text
	  changed, a new one is drawn: the old one is unloaded first, while the editor works out its new state, and the new
	  one is made as the page is brought up to date, in the same turn.
	→ KEY: closed, a view unloads its blocks first, then saves (the editor's text as it is by then), then its editor goes.
	  Another note in the same pane: the save first, then the blocks go.
*/

/** What Obsidian unloads with what holds it. */
interface Part {
	onload?(): void
	onunload?(): void
}

/** Draws a code block (`registerMarkdownCodeBlockProcessor`). */
export type BlockProcessor = (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => void

/** A block as Live Preview draws it. */
class BlockWidget extends WidgetType {
	el: HTMLElement | null = null
	lineStart = 0
	lineEnd = 0
	#parts: Part[] = []

	constructor(
		private readonly pane: MarkdownPane,
		readonly language: string,
		readonly code: string
	) {
		super()
	}
	eq(other: WidgetType): boolean {
		return other === this
	}
	toDOM(view: EditorView): HTMLElement {
		if (this.el) return this.el
		const el = (this.el = createDiv({ cls: 'cm-embed-block' }))
		const inside = el.createDiv({ cls: `block-language-${this.language}` })
		this.pane.processors[this.language](this.code, inside, {
			docId: 'test',
			sourcePath: this.pane.file!.path,
			frontmatter: {},
			addChild: (part: Part) => {
				this.#parts.push(part)
				part.onload?.()
			},
			getSectionInfo: (within: HTMLElement) => (el.contains(within) ? { lineStart: this.lineStart, lineEnd: this.lineEnd, text: view.state.doc.toString() } : null),
			containerEl: view.scrollDOM
		} as never)
		return el
	}
	unload(): void {
		for (const part of this.#parts.splice(0).reverse()) part.onunload?.()
	}
	ignoreEvent(): boolean {
		return true
	}
}

/** Obsidian's `EditorPosition`. */
interface Position {
	line: number
	ch: number
}

/** Obsidian's `MarkdownView`, always in Live Preview. */
export class MarkdownPane extends TextFileViewStandIn {
	/** How Obsidian merges what is typed and not saved into the changed file (by letters, really: see the class). */
	static merge = (before: string, ours: string, theirs: string): string => {
		const merged = merge3(before, ours, theirs)
		if ('text' in merged) return merged.text
		throw new Error('Obsidian would merge the editor and the file by letters here')
	}
	readonly containerEl = createDiv()
	readonly cm: EditorView
	readonly editor: {
		cm: EditorView
		getValue(): string
		offsetToPos(offset: number): Position
		replaceRange(insert: string, from: Position, to?: Position): void
		transaction(change: { changes: { from: Position; to?: Position; text: string }[] }): void
	}
	/** As Obsidian's `Component`: false from the moment it is unloaded. */
	_loaded = true
	#blocks: BlockWidget[] = []
	#field: StateField<DecorationSet>

	/**
	 * @param processors - what draws which language's blocks
	 * @param extensions - what every editor has beside Obsidian's own (sync's bindings)
	 */
	constructor(
		leaf: { app: { vault: TextVault } },
		readonly processors: Record<string, BlockProcessor>,
		private readonly extensions: Extension = []
	) {
		super(leaf)
		this.#field = StateField.define<DecorationSet>({
			create: (state) => this.#draw(state),
			update: (drawn, change: Transaction) => (change.docChanged ? this.#draw(change.state) : drawn),
			provide: (field) => EditorView.decorations.from(field)
		})
		const cm = (this.cm = new EditorView({ state: this.#fresh(''), parent: document.body.appendChild(this.containerEl) }))
		const offsetAt = ({ line, ch }: Position) => cm.state.doc.line(line + 1).from + ch
		this.editor = {
			cm,
			getValue: () => cm.state.doc.toString(),
			offsetToPos: (offset) => {
				const line = cm.state.doc.lineAt(offset)
				return { line: line.number - 1, ch: offset - line.from }
			},
			replaceRange: (insert, from, to = from) => cm.dispatch({ changes: { from: offsetAt(from), to: offsetAt(to), insert } }),
			transaction: ({ changes }) => cm.dispatch({ changes: changes.map(({ from, to = from, text }) => ({ from: offsetAt(from), to: offsetAt(to), insert: text })) })
		}
	}
	getMode() {
		return 'source'
	}

	#fresh(doc: string): EditorState {
		return EditorState.create({
			doc,
			extensions: [
				this.extensions,
				this.#field,
				EditorView.updateListener.of((update) => {
					// (Not what Obsidian put in itself: that is the file's.)
					if (update.docChanged && !update.transactions.some((one) => one.isUserEvent('set'))) this.requestSave()
				})
			]
		})
	}

	/** The blocks of `state`, those drawn already kept where their text is still the same. */
	#draw(state: EditorState): DecorationSet {
		const before = this.#blocks
		const now: BlockWidget[] = []
		const places: { from: number; to: number; widget: BlockWidget }[] = []
		for (let n = 1; n <= state.doc.lines; n++) {
			const open = state.doc.line(n)
			const language = /^```([\w-]+)$/.exec(open.text)?.[1]
			if (!language || !this.processors[language]) continue
			let end = n + 1
			while (end <= state.doc.lines && state.doc.line(end).text !== '```') end++
			if (end > state.doc.lines) break
			const code = state.doc.sliceString(state.doc.line(n + 1).from, state.doc.line(end - 1).to)
			const same = before.findIndex((block) => block.language === language && block.code === code)
			const widget = same === -1 ? new BlockWidget(this, language, code) : before.splice(same, 1)[0]
			widget.lineStart = n - 1
			widget.lineEnd = end - 1
			now.push(widget)
			places.push({ from: open.from, to: state.doc.line(end).to, widget })
			n = end
		}
		this.#blocks = now
		for (const gone of before) gone.unload()
		return Decoration.set(places.map(({ from, to, widget }) => Decoration.replace({ widget, block: true }).range(from, to)))
	}

	getViewData(): string {
		return this.cm.state.doc.toString()
	}
	setViewData(text: string, clear: boolean): void {
		if (clear) return this.#show(text)
		const { from, to, insert } = changedRange(this.getViewData(), text)
		if (from !== to || insert) this.cm.dispatch({ changes: { from, to, insert }, userEvent: 'set' })
	}
	clear(): void {
		this.#show('')
	}
	/** Another text altogether: the editor starts afresh, and what was drawn goes. */
	#show(text: string): void {
		const gone = this.#blocks.splice(0)
		this.cm.setState(this.#fresh(text))
		for (const block of gone) block.unload()
	}

	/** The file changed: read again, unless this pane is just saving it. */
	async onModify(file: TFile): Promise<void> {
		if (!this.saving && file === this.file) await this.loadFileInternal(file, false)
	}
	/** Obsidian's own reading of the file: shown, or merged with what is typed and not saved yet. Sync asks before it. */
	async loadFileInternal(file: TFile, clear: boolean): Promise<void> {
		let text = await this.app.vault.read(file)
		const before = this.lastSavedData
		if (file !== this.file || (!clear && before === text)) return
		this.lastSavedData = text
		if (!clear && this.dirty && before !== null) {
			const ours = this.getViewData()
			if (ours === text) return
			text = MarkdownPane.merge(before, ours, text)
		}
		this.setData(text, clear)
	}

	async close(): Promise<void> {
		this.containerEl.remove()
		this._loaded = false
		for (const block of this.#blocks.splice(0).reverse()) block.unload()
		await super.close()
		this.cm.destroy()
	}
}
