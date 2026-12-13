import type { Annotation, Companion } from '../core/types'
import { labelOf } from '../own/labels'
import type { CompanionStore } from '../store/companion-store.svelte'
import { oldPageOf } from '../store/refind'
import type { ProblemNote, SidebarNote, SidebarProblems } from './sidebar/source'

/*
	──────────────────────────────
	  Couldn't place / Check this: their actions
	──────────────────────────────
	What the Notes tab's buttons on a note that needs a look do (design → When the PDF itself changes): go to
	the page it was on, search its words again, confirm it where it is, delete it. Through the companion's store,
	so the rules for placing by quote live in one place (`store/refind.ts`).

	→ KEY: *Delete* offers *Undo* in its notice, which puts the annotation back where it was in its list. It
	  can't go through the editor's undo: a note under *Couldn't place* is on no page, and a highlight or quote
	  is the page layer's, not an element the editor holds, so neither is in its history.
	→ NOTE: a refused change (the note waits for its PDF) is said with the view's own notice, as on the pages.
*/

/** The store's side the actions use (`CompanionStore`). */
export type ProblemStore = Pick<CompanionStore, 'companion' | 'readOnly' | 'change' | 'remove' | 'confirmPlaced' | 'placeOneAgain'>

/** What the actions need from the view. */
export interface ProblemActionsHost {
	/** The companion note of the PDF shown; null between PDFs. */
	store(): ProblemStore | null
	/** How many pages the PDF has now. */
	pageCount(): number
	/** The PDF's own page labels; null when it has none worth showing. */
	labels(): readonly string[] | null
	/** Moves the view to a page. */
	goTo(page: number): void
	/** Moves the view to a note's place and flashes it. */
	goToTarget(note: SidebarNote): void
	/** Tells the person something (a notice). */
	say(message: string): void
	/** Says a change was refused: the annotations wait for their PDF (the view's notice, once per PDF). */
	refused(): void
	/** A notice saying what was done, with an *Undo* button that runs `undo`. */
	offerUndo(message: string, undo: () => void): void
}

/** The actions of `SidebarProblems` (its lists are the source's own). */
export type ProblemActions = Omit<SidebarProblems, 'couldntPlace' | 'checkThis'>

/** The note's kind as the notice names it. */
const kindNames: Record<SidebarNote['kind'], string> = {
	highlight: 'Highlight',
	quote: 'Quote',
	drawing: 'Drawing',
	bookmark: 'Bookmark',
	cover: 'Cleared area',
	comment: 'Comment'
}

/** The actions on *Couldn't place* and *Check this* notes (see the file's notes). */
export function problemActions(host: ProblemActionsHost): ProblemActions {
	return {
		goToOldPage: (note) => goToOldPage(host, note),
		searchAgain: (note) => searchAgain(host, note),
		confirm: (note) => {
			const store = host.store()
			if (store && !store.confirmPlaced(note.id)) host.refused()
		},
		remove: (note) => remove(host, note)
	}
}

/** Goes to the page a note that couldn't be placed was on, followed to today's numbering (`oldPageOf`). */
function goToOldPage(host: ProblemActionsHost, note: ProblemNote): void {
	const store = host.store()
	const annotation = store?.companion.unplaced?.find((a) => a.id === note.id)
	if (!store || !annotation) return
	host.goTo(oldPageOf(annotation, store.companion.header, host.pageCount()))
}

/** Searches a note's words again (`CompanionStore.placeOneAgain`), goes to where it was placed, and says what happened. */
async function searchAgain(host: ProblemActionsHost, note: ProblemNote): Promise<void> {
	const store = host.store()
	if (!store) return
	const outcome = await store.placeOneAgain(note.id)
	const placed = store.companion.annotations.find((a) => a.id === note.id)
	const label = (page: number) => labelOf(host.labels(), page)
	if ((outcome === 'placed' || outcome === 'check') && placed) {
		host.goToTarget({ ...note, page: placed.page, target: { page: placed.page, id: note.id } })
		host.say(outcome === 'placed' ? `Found it on page ${label(placed.page)}.` : `Found something close on page ${label(placed.page)}. It’s under Check this until you confirm it.`)
	} else if (outcome === 'not-found') host.say('Its words aren’t in this PDF. It stays under Couldn’t place.')
	else if (outcome === 'no-quote') host.say('This note has no words to search for.')
	else host.say(store.readOnly ? 'The annotations can’t be changed while this PDF waits for its new version.' : 'The PDF’s text can’t be read yet. Try again in a moment.')
}

/** Deletes a note's annotation, and offers to put it back (`putBack`). */
function remove(host: ProblemActionsHost, note: ProblemNote): void {
	const store = host.store()
	if (!store) return
	const taken = takenFrom(store.companion, note.id)
	if (!taken) return
	if (!store.remove(note.id)) return host.refused()
	host.offerUndo(`${kindNames[note.kind]} deleted.`, () => {
		if (!store.change((c) => putBack(c, taken))) host.refused()
	})
}

/** Where an annotation was in the companion: its list and its place in it. */
export interface TakenAnnotation {
	annotation: Annotation
	/** The placed annotations, or those under *Couldn't place*. */
	list: 'annotations' | 'unplaced'
	index: number
}

/** Where an annotation is in the companion; null when it's in neither list. */
export function takenFrom(companion: Companion, id: string): TakenAnnotation | null {
	for (const list of ['annotations', 'unplaced'] as const) {
		const index = (companion[list] ?? []).findIndex((a) => a.id === id)
		if (index >= 0) return { annotation: companion[list]![index], list, index }
	}
	return null
}

/**
 * The companion with a deleted annotation back in its list, at its place (or the end, when the list got
 * shorter since). The same companion when it's back already (*Undo* pressed twice, or it came back by sync).
 */
export function putBack(companion: Companion, taken: TakenAnnotation): Companion {
	const back = [...companion.annotations, ...(companion.unplaced ?? [])].some((a) => a.id === taken.annotation.id)
	if (back) return companion
	const list = [...(companion[taken.list] ?? [])]
	list.splice(Math.min(taken.index, list.length), 0, taken.annotation)
	return { ...companion, [taken.list]: list }
}
