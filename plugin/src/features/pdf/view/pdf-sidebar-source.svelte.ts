import { newId } from '@oxidian/drawing/model'
import { sourceLabel } from '../core/source'
import type { Annotation, BookmarkAnnotation, UserRect } from '../core/types'
import type { CompanionStore } from '../store/companion-store.svelte'
import { labelOf } from '../own/labels'
import type { OwnNote } from '../own/notes'
import { oldPageOf } from '../store/refind'
import { companionNotes, headingFor, problemNotes } from './sidebar-items'
import { SidebarRegistry } from './sidebar/registry.svelte'
import type { OutlineItem, ProblemNote, SidebarBookmark, SidebarNote, SidebarProblems, SidebarSource } from './sidebar/source'

/*
	──────────────────────────────
	  The PDF view, as its sidebar sees it
	──────────────────────────────
	`SidebarSource` (`sidebar/source.ts`) over the open PDF: its pages and the page in view, thumbnails, the
	outline, and the companion note's bookmarks and notes. Reactive members are `$state` here or read the
	store's; the view keeps them up to date and supplies what needs PDF.js (`SidebarHost`).

	→ KEY: bookmarks live in the companion note (`type: 'bookmark'`, ordered by `order`), so the first bookmark
	  of a PDF makes its note, like any annotation.
	→ NOTE: *Couldn't place* and *Check this* (`problems`) act through the store (`placeOneAgain`,
	  `confirmPlaced`, `remove`), so the rules for placing by quote live in one place (`store/refind.ts`).
*/

/** Page-menu items, tabs and note lists other features add: one registry for every PDF view. */
export const sidebarRegistry = new SidebarRegistry()

/** What the source needs from the view. */
export interface SidebarHost {
	/** Moves the view to a page, and a user-space height on it. */
	goTo(page: number, y?: number): void
	/** Moves the view to a link's place and flashes it. */
	goToTarget(note: SidebarNote): void
	/** The PDF's outline, destinations resolved. */
	outline(): Promise<OutlineItem[]>
	/** Draws a page's thumbnail with its annotations. */
	renderThumbnail(page: number, canvas: HTMLCanvasElement, cssWidth: number): Promise<void>
	/** Where a bookmark of the view goes: the current page and the user-space height at the top of the view. */
	placeInView(): { page: number; y: number }
	/** The top of a page in user space (where a page's bookmark points). */
	pageTop(page: number): number
	/** How far down its page a user-space rectangle or height starts, 0 at the top to 1 at the bottom. */
	topOf(page: number, rect: UserRect): number
	/** The PDF as links name it. */
	linkpath(): string
	/** The source label template and what the PDF says about itself. */
	labelMeta(): { template: string; title?: string; author?: string; file: string }
	/** A bookmark was added or removed: Obsidian's core Bookmarks follow, when the settings say so. */
	coreBookmark?(change: 'add' | 'remove', bookmark: SidebarBookmark): void
	/** Tells the person something (a notice): what searching a note's words again found. */
	say(message: string): void
}

/** A 32-bit FNV-1a hash of a string: a short version key for a page's annotations. */
function hash(text: string): number {
	let h = 0x811c9dc5
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
	return h >>> 0
}

/** The open PDF for its sidebar (see the file's notes). */
export class PdfSidebarSource implements SidebarSource {
	pageCount = $state(0)
	currentPage = $state(1)
	/** The companion note of the PDF shown; null between PDFs. */
	store: CompanionStore | null = $state.raw(null)
	/** Each page's height over its width as shown, index 0 = page 1. */
	aspects: number[] = $state.raw([])
	/** Bumped when the pages' look changes (mode, theme, the view's turn): every thumbnail is drawn again. */
	look = $state(0)
	/** The PDF's own comments (*From the PDF*, `own/notes.ts`), as read so far. */
	ownNotes: readonly OwnNote[] = $state.raw([])
	/** The PDF's own page labels (`own/labels.ts`); null when it has none worth showing. */
	labels: readonly string[] | null = $state.raw(null)
	readonly registry = sidebarRegistry

	/** Each page's annotations' version key, worked out once per companion. */
	#versions = $derived(this.#pageVersions())
	/** *Couldn't place* and *Check this* in the Notes tab's shape, worked out once per companion. */
	#problemLists = $derived(problemNotes(this.store?.problems ?? { couldntPlace: [], checkThis: [] }, (page, rect) => this.host.topOf(page, rect)))

	/** The Notes tab's *Couldn't place* and *Check this*, and their actions (see `SidebarProblems`). */
	readonly problems: SidebarProblems

	constructor(private host: SidebarHost) {
		const source = this
		this.problems = {
			get couldntPlace() {
				return source.#problemLists.couldntPlace
			},
			get checkThis() {
				return source.#problemLists.checkThis
			},
			goToOldPage: (note) => this.#goToOldPage(note),
			searchAgain: (note) => this.#searchAgain(note),
			confirm: (note) => void this.store?.confirmPlaced(note.id),
			remove: (note) => void this.store?.remove(note.id)
		}
	}

	get linkpath(): string {
		return this.host.linkpath()
	}

	pageAspect(page: number): number {
		return this.aspects[page - 1] ?? 11 / 8.5
	}

	thumbnailVersion(page: number): string {
		return `${this.look}:${this.#versions.get(page) ?? 0}`
	}

	renderThumbnail(page: number, canvas: HTMLCanvasElement, cssWidth: number): Promise<void> {
		return this.host.renderThumbnail(page, canvas, cssWidth)
	}

	goTo(page: number, y?: number): void {
		this.host.goTo(page, y)
	}

	outline(): Promise<OutlineItem[]> {
		return this.host.outline()
	}

	get bookmarks(): readonly SidebarBookmark[] {
		const placed = (this.store?.companion.annotations ?? []).filter((a): a is BookmarkAnnotation => a.type === 'bookmark' && !a.unplaced)
		return placed
			.map((b, index) => ({ b, order: b.order ?? index }))
			.sort((x, y) => x.order - y.order)
			.map(({ b }) => ({ id: b.id, name: b.name, page: b.page, y: b.y }))
	}

	addBookmark(page?: number): void {
		const store = this.store
		if (!store) return
		const at = page === undefined ? this.host.placeInView() : { page, y: this.host.pageTop(page) }
		// (After the others: orders are their places, 0 up, once the list has been reordered.)
		const order = this.bookmarks.length
		void this.host.outline().then(
			(outline) => this.#add(store, at, headingFor(outline, at.page, at.y) ?? `Page ${at.page}`, order),
			() => this.#add(store, at, `Page ${at.page}`, order)
		)
	}

	#add(store: CompanionStore, at: { page: number; y: number }, name: string, order: number): void {
		const bookmark: BookmarkAnnotation = { id: newId(), type: 'bookmark', page: at.page, map: store.companion.header.pageMap, y: at.y, name, order }
		if (store.add(bookmark)) this.host.coreBookmark?.('add', { id: bookmark.id, name, page: at.page, y: at.y })
	}

	renameBookmark(id: string, name: string): void {
		this.store?.update(id, { name } as Partial<Annotation>)
	}

	reorderBookmarks(ids: readonly string[]): void {
		const place = new Map(ids.map((id, i) => [id, i]))
		this.store?.change((c) => ({ ...c, annotations: c.annotations.map((a) => (a.type === 'bookmark' && place.has(a.id) ? ({ ...a, order: place.get(a.id) } as Annotation) : a)) }))
	}

	removeBookmark(id: string): void {
		const bookmark = this.bookmarks.find((b) => b.id === id)
		if (this.store?.remove(id) && bookmark) this.host.coreBookmark?.('remove', bookmark)
	}

	get notes(): readonly SidebarNote[] {
		const topOf = (page: number, rect: UserRect) => this.host.topOf(page, rect)
		const own = this.ownNotes.map((note): SidebarNote => ({
			id: note.id,
			kind: 'comment',
			page: note.page,
			// (Replies just after the comment they answer.)
			top: Math.min(1, Math.max(0, topOf(note.page, note.rect))) + note.order * 1e-6,
			text: note.text,
			origin: 'pdf',
			target: { page: note.page, rect: note.rect, annotation: note.annotation },
			...(note.author ? { author: note.author } : {}),
			...(note.color ? { color: note.color } : {})
		}))
		return [...companionNotes(this.store?.companion.annotations ?? [], topOf), ...own]
	}

	pageLabel(page: number): string {
		return labelOf(this.labels, page)
	}

	goToNote(note: SidebarNote): void {
		this.host.goToTarget(note)
	}

	sourceLabel(page: number): string {
		const { template, title, author, file } = this.host.labelMeta()
		return sourceLabel(template, { file, title, author, page: labelOf(this.labels, page) })
	}

	/** Goes to the page a note that couldn't be placed was on, followed to today's numbering (`oldPageOf`). */
	#goToOldPage(note: ProblemNote): void {
		const store = this.store
		const annotation = store?.companion.unplaced?.find((a) => a.id === note.id)
		if (!store || !annotation) return
		this.host.goTo(oldPageOf(annotation, store.companion.header, this.pageCount))
	}

	/** Searches a note's words again (`CompanionStore.placeOneAgain`), goes to where it was placed, and says what happened. */
	async #searchAgain(note: ProblemNote): Promise<void> {
		const store = this.store
		if (!store) return
		const outcome = await store.placeOneAgain(note.id)
		const placed = store.companion.annotations.find((a) => a.id === note.id)
		if ((outcome === 'placed' || outcome === 'check') && placed) {
			this.host.goToTarget({ ...note, page: placed.page, target: { page: placed.page, id: note.id } })
			this.host.say(outcome === 'placed' ? `Found it on page ${labelOf(this.labels, placed.page)}.` : `Found something close on page ${labelOf(this.labels, placed.page)}. It’s under Check this until you confirm it.`)
		} else if (outcome === 'not-found') this.host.say('Its words aren’t in this PDF. It stays under Couldn’t place.')
		else if (outcome === 'no-quote') this.host.say('This note has no words to search for.')
		else this.host.say(store.readOnly ? 'The annotations can’t be changed while this PDF waits for its new version.' : 'The PDF’s text can’t be read yet. Try again in a moment.')
	}

	/** Per page, a hash of its annotations (any change on a page draws its thumbnail again). */
	#pageVersions(): Map<number, number> {
		const byPage = new Map<number, string[]>()
		for (const a of this.store?.companion.annotations ?? []) {
			if (a.unplaced) continue
			const list = byPage.get(a.page) ?? []
			list.push(JSON.stringify(a))
			byPage.set(a.page, list)
		}
		return new Map([...byPage].map(([page, list]) => [page, hash(list.join('\n'))]))
	}
}
