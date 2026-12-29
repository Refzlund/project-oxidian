/*
	──────────────────────────────
	   The note round a block
	──────────────────────────────
	A drawing or spreadsheet in the middle of a note is edited there and written back into the note: through the note's open
	editor, so the cursor and undo stay, or on disk where none is open.

	→ KEY: somebody else may change the block meanwhile. It is found again in every text of the note that is read
	  (`same-block.ts`), and what they made of it is joined with what was made here, from what its editor last had of the note
	  (`BlockKind.merge`): shape by shape, cell by cell. Where it isn't sure which block it is, the person is told.
	→ GOTCHA: the lines Obsidian says it stands in are those it was drawn at. They only tell which it is the first time.
	→ KEY: Obsidian closes a note by unloading what is drawn in it first; then it writes the editor's text, if anything in it
	  changed in the last two seconds, and only then does the editor go. So what a block still has goes into that editor, at
	  once: written to the file, it was written over by that last save, the block as it was before "Edit" with it, and
	  nobody was told.
	→ KEY: any other time a block goes, the editor is just being changed (somebody else changed the block, and it is drawn
	  anew) or its pane lets the note go: what it still has is written a moment later, into an editor that has the note
	  open then, else into the file. Into the file while the note is open, it would meet what others changed there as
	  Obsidian merges the two: by letters, which has put a value into the cell below, or a move on another shape.
	→ KEY: into the editor it goes by letters, as others type there. In a note that is a drawing or spreadsheet itself, shown as
	  Markdown, the lines of its own block go in whole: its own view writes them so, and what a program saves of it does
	  (`ownRecordLinesOf`). Letters put into a line that others replace meanwhile stay when it goes, and break the next one.
*/

import { EditorView } from '@codemirror/view'
import { MarkdownView, type App, type MarkdownPostProcessorContext, type TFile } from 'obsidian'
import { changedRange, lineOffset } from '@oxidian/drawing/format'
import { changesBetween, ownRecordLinesOf, recordOf } from '@oxidian/notes'
import { lostInNote, otherStands, whichIsnt } from './not-saved'
import { saveOnQuit } from './quit-saves'
import { followed, standing, type Kin, type Standing } from './same-block'

/** A block found in a note's text. */
export interface FoundBlock {
	from: number
	to: number
	/** Its text between the fences. */
	source: string
	/** Whether it has a closing fence. */
	closed: boolean
}

/** One kind of block that is edited in place. */
export interface BlockKind<T> {
	/** Every block of the kind in a text, in order. */
	find(text: string): readonly FoundBlock[]
	/** The one that holds `source`: of several, the nearest to `near`. */
	locate(text: string, source: string, near?: number): FoundBlock | null
	read(source: string): T
	/** Its text between the fences. */
	write(value: T): string
	/**
	 * `ours` and `theirs`, both made from `base`, as one; null where they can't be. Where both changed the same thing, theirs
	 * stands (`clash`).
	 */
	merge(base: T, ours: T, theirs: T): { value: T; clash: boolean } | null
	/**
	 * Whether `theirs` was made from `base`: surely, wherever it stands now; maybe, if it stands where that stood; or not, one
	 * taken out and another put in.
	 */
	kin(base: T, theirs: T): Kin
}

/** The block isn't in its note any more, or its note is gone. */
export class BlockGone extends Error {}

/** What stands in the block's place is somebody else's, and what was made here can't be joined with it. */
export class BlockTaken extends BlockGone {
	/** @param stands - what stands there, for an embed, whose editor stays open and shows it */
	constructor(
		message: string,
		readonly stands?: unknown
	) {
		super(message)
	}
}

/** Several of the note's blocks may be this one. */
export class BlockUnsure extends BlockGone {}

/** What is said of a block whose last save ended with `error`, so that what was made here isn't in the note (`not-saved.ts`). */
export const notInNote = (error: unknown, what: 'drawing' | 'spreadsheet', note: string, copy: boolean): string =>
	error instanceof BlockTaken ? otherStands(what, note, false, copy) : (error instanceof BlockUnsure ? whichIsnt : lostInNote)(what, note, copy)

/** How long after a save that failed as something went away it is tried once more (ms). */
export const againAfter = 2000

/**
 * The last save of what goes away: once more a little later where the file couldn't be written, as another program holds
 * it, or at once if Obsidian quits meanwhile. Each save reads the note first, so it writes over nothing that came since.
 * @param save - given true as it goes, false later: what was closing then has closed
 * @throws what the second one threw, or `BlockGone` at once
 */
export async function savedAsItGoes<T>(save: (leaving: boolean) => Promise<T>): Promise<T> {
	let now = () => {}
	const soon = new Promise<void>((resolve) => (now = resolve))
	/** (`save` is called at once: Obsidian saves in the same turn.) */
	const both = async () => {
		try {
			return await save(true)
		} catch (error) {
			if (error instanceof BlockGone) throw error
		}
		window.setTimeout(now, againAfter)
		await soon
		return save(false)
	}
	const saved = both()
	const off = saveOnQuit(() => {
		now()
		// (Its failing is the caller's to tell.)
		return Promise.allSettled([saved])
	})
	return saved.finally(off)
}

/** The first line of a callout, a quote or a list. */
const inside = /^\s*(?:>|[-*+]\s|\d+[.)]\s)/

/** A block's text, however its lines end. */
const plain = (source: string) => source.replace(/\r/g, '').trim()

/** The note a block is in, for reading and changing it. */
export class BlockNote<T> {
	/** The pane the block is drawn in, once found. */
	#own: MarkdownView | null = null
	/** The note's file, once found: renamed or moved, it is the same one under another path. */
	#known: TFile | null = null
	/**
	 * The note's blocks of the kind as they stood when it was last known which of them is this one, and which: several where one
	 * just like it was put in since, and it is one of them.
	 */
	#seen: { blocks: Standing[]; mine: number[] } | null = null

	/**
	 * @param source - the block's text between the fences, as it was last read or written here
	 * @param ctx - of the block, from Obsidian
	 * @param block - the block's element
	 */
	constructor(
		private readonly app: App,
		private readonly kind: BlockKind<T>,
		public source: string,
		private readonly ctx: MarkdownPostProcessorContext,
		private readonly block: HTMLElement
	) {}

	/** Where Obsidian says the block's section starts, as an offset into `text`. */
	sectionOffset(text: string): number | undefined {
		const info = this.ctx.getSectionInfo(this.block)
		return info ? lineOffset(text, info.lineStart) : undefined
	}

	/** The block in `text`, if it is there as it was last read or written here, and certainly this one. */
	locate(text: string): FoundBlock | null {
		const found = this.#find(text)
		return typeof found === 'object' && plain(found.source) === plain(this.source) ? found : null
	}

	/** Whether others changed or moved the note so that the block isn't in `text` as it was read here, though it was found once. */
	changedIn(text: string): boolean {
		return !!this.#seen && !this.locate(text)
	}

	/** The blocks of `text`, as they stand in it. */
	#standing(text: string): Standing[] {
		return standing(text, this.kind.find(text), plain)
	}

	/**
	 * Which of `now` this one is, changed by others or not: one; several that all read the same, it being one of them; 'gone' where
	 * it was taken out; 'unsure' where another may be meant (`followed`).
	 */
	#which(now: readonly Standing[]): number[] | 'gone' | 'unsure' {
		const { blocks: was, mine } = this.#seen!
		const found = mine.map((one) => followed(was, one, now, (base, theirs) => this.kind.kin(this.kind.read(base), this.kind.read(theirs))))
		const known = found.filter((one) => typeof one !== 'string')
		if (known.length < found.length) return known.length ? 'unsure' : (found[0] as 'gone' | 'unsure')
		const places = [...new Set(known.flat())]
		return new Set(places.map((n) => now[n].source)).size === 1 ? places : 'unsure'
	}

	/** The block in `text`, changed by others or not; 'gone' where it was taken out, 'unsure' where another may be meant. */
	#find(text: string): FoundBlock | 'gone' | 'unsure' {
		const blocks = this.kind.find(text)
		if (!this.#seen) this.#seeFirst(text, blocks)
		if (!this.#seen) return 'gone'
		const now = this.#standing(text)
		const places = this.#which(now)
		if (typeof places === 'string') return places
		if (places.length === 1) return blocks[places[0]]
		// (All of them read the same, so what is written into any of them makes the same note.)
		const drawn = this.#drawn(text, blocks, now[places[0]].source)
		return drawn === null || !places.includes(drawn) ? 'unsure' : blocks[drawn]
	}

	/**
	 * Finds the block for the first time.
	 * → GOTCHA: Obsidian says where it stands in the text that is drawn. The note may be another by now, its lines moved: it is found
	 *   in that text then, and followed from there.
	 */
	#seeFirst(text: string, blocks: readonly FoundBlock[]) {
		const drawn = this.#drawn(text, blocks, plain(this.source))
		if (drawn !== null) return this.#see(text, blocks[drawn])
		const info = this.ctx.getSectionInfo(this.block)
		// (In a callout or a list it is none that can be found, though one just like it stands somewhere else in the note.)
		if (info && inside.test(info.text.split('\n')[info.lineStart] ?? '')) return
		// (That text may also be older than the block: then its place in it is all there is to go by.)
		for (const shown of info ? [info.text, text] : [text]) {
			const found = this.kind.locate(shown, this.source, info ? lineOffset(shown, info.lineStart) : undefined)
			if (found) return this.#see(shown, found)
		}
	}

	/** Whether `text` has the block's lines as they were read here, but not as a block: a fence above it isn't closed. */
	#hidden(text: string): boolean {
		const source = plain(this.source)
		const lines = text.replace(/\r/g, '').split('\n')
		let there = 0
		for (const [n, line] of lines.entries()) {
			const fence = /^(?:`{3,}|~{3,})/.exec(line)?.[0]
			// (Of this kind, and not just any code block that is as empty.)
			if (!fence || line === fence) continue
			const end = lines.findIndex((one, at) => at > n && one.startsWith(fence))
			if (end === -1 || !this.kind.find(lines.slice(n, end + 1).join('\n')).length) continue
			if (lines.slice(n + 1, end).join('\n').trim() === source) there++
		}
		return there > this.kind.find(text).filter((one) => plain(one.source) === source).length
	}

	/**
	 * Which block is drawn on the page as this one, in `text` if that is what the editor it is drawn in holds and it reads as `mine`.
	 * → GOTCHA: one of several just alike may have changed or gone: the editor then draws this one where another stands.
	 */
	#drawn(text: string, blocks: readonly FoundBlock[], mine: string): number | null {
		const at = this.#drawnAt(text, blocks)
		return at !== null && plain(blocks[at].source) === mine ? at : null
	}

	/** Which block this one's element stands at on the page, if `text` is what the editor it is drawn in holds. */
	#drawnAt(text: string, blocks: readonly FoundBlock[]): number | null {
		const editor = this.block.closest<HTMLElement>('.cm-editor')
		const view = editor && EditorView.findFromDOM(editor)
		if (!view || view.state.doc.toString() !== text) return null
		const at = view.posAtDOM(this.block)
		const drawn = blocks.findIndex(({ from, to }) => from <= at && at < to)
		return drawn === -1 ? null : drawn
	}

	/**
	 * With nothing in hand here, the block is the one its element stands at on the page.
	 * → GOTCHA: Obsidian keeps what it has drawn for a block's text, wherever that stands. Of two just alike, what was drawn for the
	 *   one that was edited stands for the other from then on: what was made in that later went into the first.
	 * @returns whether that one reads otherwise than this one did
	 */
	async settle(): Promise<boolean> {
		const text = await this.text()
		if (text === null) return false
		const blocks = this.kind.find(text)
		const at = this.#drawnAt(text, blocks)
		if (at === null) return false
		const another = plain(blocks[at].source) !== plain(this.source)
		if (another) this.source = blocks[at].source
		this.#see(text, blocks[at])
		return another
	}

	/** Keeps the note's blocks as `text` has them, with `found` as this one. */
	#see(text: string, found: FoundBlock) {
		this.#seen = { blocks: this.#standing(text), mine: [this.kind.find(text).findIndex(({ from }) => from === found.from)] }
	}

	/**
	 * Writes `ours` into the note, with what others made of the block meanwhile.
	 * @param base - what `ours` was made from. An editor that went on while a save was under way doesn't show what others' came in
	 *   with that: it stands in the note, and is no thing taken out here
	 * @param put - `text` with `value` in `block`'s place
	 * @param leaving - the block is going away (see the file notes)
	 * @returns what was written, and whether others had changed the same thing, which stands then
	 * @throws `BlockGone` where the block isn't in the note any more, or its fence isn't closed; `BlockUnsure` where it isn't sure
	 *   which one it is; `BlockTaken` where theirs and hers can't be joined
	 */
	async save(ours: T, base: T, put: (text: string, block: FoundBlock, value: T) => string, leaving: boolean): Promise<{ value: T; clash: boolean }> {
		let joined = { value: ours, clash: false }
		// (Made and taken back again: there is nothing of theirs to write, nor to miss.)
		if (this.kind.write(ours) === this.kind.write(base)) return joined
		let source: string | null = null
		const written = await this.change((text) => {
			const block = this.#mustFind(text)
			if (!block.closed) return null
			joined = this.#join(ours, base, block)
			this.#see(text, block)
			const next = put(text, block, joined.value)
			source = this.#sourceIn(next, text, block)
			return next
		}, leaving)
		if (!written) throw new BlockGone('The block was not found in the note any more')
		this.wrote(source ?? this.kind.write(joined.value))
		return joined
	}

	/** What stands in the block once `text`, with `block` in it, was changed to `next`: more than was written, where lines are kept that aren't shown. */
	#sourceIn(next: string, text: string, block: FoundBlock): string | null {
		const at = this.kind.find(text).findIndex(({ from }) => from === block.from)
		return this.kind.find(next)[at]?.source ?? null
	}

	/**
	 * What `save` would write now, for something else to be made of it that goes in the block's place.
	 * @returns what was made here and elsewhere in one; the note's text and where the block starts in it; and `place`: the block
	 *   in the note's text later, null once others changed it again, as what was made lacks that; and `written`: what stands in
	 *   the block once `put` has changed that text
	 * @throws as `save`
	 */
	async joined(ours: T, base: T): Promise<{ value: T; clash: boolean; text: string; from: number; place: (text: string) => FoundBlock | null; written: (put: (text: string, block: FoundBlock) => string) => string | null }> {
		const text = await this.text()
		if (text === null) throw new BlockGone('The note is gone')
		const block = this.#mustFind(text)
		// (Nothing made here: what stands there, which may not be joined with anything.)
		const untouched = this.kind.write(ours) === this.kind.write(base)
		const both = untouched && plain(block.source) !== plain(this.source) ? { value: this.kind.read(block.source), clash: false } : this.#join(ours, base, block)
		const place = (now: string) => {
			const there = this.#find(now)
			return typeof there === 'object' && there.closed && plain(there.source) === plain(block.source) ? there : null
		}
		return { ...both, text, from: block.from, place, written: (put) => this.#sourceIn(put(text, block), text, block) }
	}

	/** The block in `text`; throws as `save` does. */
	#mustFind(text: string): FoundBlock {
		const block = this.#find(text)
		// (Somebody just typing a fence above it, it is back once that is closed: a later try can work.)
		if (typeof block === 'string' && this.#hidden(text)) throw new Error('The block is behind a fence that is not closed')
		if (block === 'gone') throw new BlockGone('The block is not in the note any more')
		if (block === 'unsure') {
			// (With only one there, what is to say is that this one stands.)
			throw this.kind.find(text).length === 1 ? new BlockTaken('Another block stands in the place of this one') : new BlockUnsure('Several blocks may be this one')
		}
		return block
	}

	/** `ours`, made from `base`, with what others made of `block` meanwhile. */
	#join(ours: T, base: T, block: FoundBlock): { value: T; clash: boolean } {
		const behind = this.kind.write(base) !== this.kind.write(this.kind.read(this.source))
		if (!behind && plain(block.source) === plain(this.source)) return { value: ours, clash: false }
		const theirs = this.kind.read(block.source)
		const both = this.kind.merge(base, ours, theirs)
		if (!both) throw new BlockTaken('What others made of the block cannot be joined with this', theirs)
		return both
	}

	/** The block reads `source` now, as it was written from here. */
	wrote(source: string) {
		this.source = source
		if (this.#seen?.mine.length === 1) this.#seen.blocks[this.#seen.mine[0]].source = plain(source)
	}

	/** The note's file, wherever it is by now; null when it is gone from the vault. */
	get file(): TFile | null {
		this.#known ??= this.app.vault.getFileByPath(this.ctx.sourcePath)
		return this.#known && this.app.vault.getFileByPath(this.#known.path)
	}

	/** The note's name now, or the last it had. */
	get name(): string {
		return this.file?.basename ?? this.#known?.basename ?? this.ctx.sourcePath.split('/').pop()!.replace(/\.md$/, '')
	}

	/** The note's pane in Live Preview or source mode, if any: the block's own rather than another. */
	#open(): MarkdownView | null {
		const panes: MarkdownView[] = []
		const path = this.file?.path
		if (path === undefined) return null
		for (const { view } of this.app.workspace.getLeavesOfType('markdown')) {
			if (view instanceof MarkdownView && view.file?.path === path && view.getMode() === 'source') panes.push(view)
		}
		const own = panes.find((pane) => pane.containerEl.contains(this.block))
		if (own) this.#own = own
		return own ?? panes[0] ?? null
	}

	/**
	 * The block's pane, once Obsidian has begun to close it: its editor still stands, and is saved next. (Switched to
	 * Reading view, it isn't: what that shows is.)
	 */
	#closing(): MarkdownView | null {
		// (A note gone from the vault isn't saved as its pane closes.)
		const pane = this.file && this.#own
		// (`_loaded`: Obsidian's `Component`, false from the moment it begins to unload what it holds.)
		return pane && (pane as unknown as { _loaded?: boolean })._loaded === false && pane.getMode() === 'source' ? pane : null
	}

	/** The note's text now: its open editor's (it may not be saved yet), else the file's; null when it isn't in the vault. */
	async text(): Promise<string | null> {
		const { file } = this
		const text = this.#open()?.editor.getValue() ?? (file && (await this.app.vault.cachedRead(file)))
		if (text === null || this.#find(text) === 'gone') return text
		const blocks = this.#standing(text)
		const mine = this.#which(blocks)
		if (typeof mine !== 'string') this.#seen = { blocks, mine }
		return text
	}

	/**
	 * Changes the note.
	 * @param transform - the note's text changed, or null where it can't be
	 * @param leaving - the block is going away (see the file notes)
	 * @returns whether it was changed
	 */
	async change(transform: (text: string) => string | null, leaving = false): Promise<boolean> {
		// (Nothing awaited before this: Obsidian saves in the same turn.)
		const closing = leaving ? this.#closing() : null
		if (closing) return changeIn(closing, transform)
		if (leaving) await new Promise((resolve) => window.setTimeout(resolve, 0))
		const pane = this.#open()
		if (pane) return changeIn(pane, transform)
		const { file } = this
		if (!file) return false
		let done = false
		await this.app.vault.process(file, (text) => {
			const next = transform(text)
			done = next !== null
			return next ?? text
		})
		return done
	}
}

/** Changes the note in `pane`'s editor (`BlockNote.change`). */
function changeIn({ editor, file }: MarkdownView, transform: (text: string) => string | null): boolean {
	const text = editor.getValue()
	const next = transform(text)
	if (next === null) return false
	// Only what changed is replaced, so the editor keeps its cursor and undo history.
	const own = ownRecordLinesOf(file?.path ?? '', text)
	if (own) {
		// (One edit, so that one undo takes all of it back.)
		editor.transaction({
			changes: changesBetween(text, next, own, recordOf).map(({ at, remove, insert }) => ({ from: editor.offsetToPos(at), to: editor.offsetToPos(at + remove), text: insert }))
		})
		return true
	}
	const { from, to, insert } = changedRange(text, next)
	editor.replaceRange(insert, editor.offsetToPos(from), editor.offsetToPos(to))
	return true
}
