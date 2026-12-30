/*
	──────────────────────────────
	  Saved as Obsidian quits
	──────────────────────────────
	Obsidian quitting saves the notes open in panes and closes nothing. What Oxidian has open inside a note, or saves by
	itself, it doesn't know of: that is saved here, and Obsidian waits for it. What isn't saved yet is known here with that
	(`anythingUnsaved`).

	→ KEY: Obsidian has begun its own saves by then, with each note as it was. A drawing or spreadsheet in the middle of a
	  note is written into the note's editor, so the notes are saved once more after it.
	→ NOTE: a phone ending Obsidian in the background isn't quitting: nobody is asked then, and nothing is saved here.
*/

import { TextFileView } from 'obsidian'
import type OxidianPlugin from '../main'
import { workHeld } from './held-work'

/** Each saves one thing that isn't saved yet, if it has any; and whether it has. */
const unsaved = new Map<() => Promise<unknown>, () => boolean>()

/**
 * Has `save` run as Obsidian quits, until the function given back is called.
 * @param save - writes what isn't saved yet, or nothing; tells of its own failure
 * @param waits - whether it has anything to save now; left out by what asks for it only as long as it has, or is being edited
 */
export function saveOnQuit(save: () => Promise<unknown>, waits: () => boolean = () => true): () => void {
	unsaved.set(save, waits)
	return () => void unsaved.delete(save)
}

/** Whether something in Obsidian's panes isn't on the disk yet, is being edited inside a note, or is held in memory (`held-work.ts`). */
export function anythingUnsaved({ app: { workspace } }: Pick<OxidianPlugin, 'app'>): boolean {
	if ([...unsaved.values()].some((waits) => waits()) || workHeld().length) return true
	let found = false
	// (`dirty`: Obsidian's own word for a change that its view hasn't saved. Not in the public API.)
	workspace.iterateAllLeaves(({ view }) => (found ||= view instanceof TextFileView && (view as { dirty?: boolean }).dirty === true))
	return found
}

/** Saves everything there is, then the open notes it went into. */
async function saveAll(plugin: OxidianPlugin): Promise<void> {
	if (!unsaved.size) return
	await Promise.allSettled([...unsaved.keys()].map((save) => save()))
	const notes: Promise<void>[] = []
	plugin.app.workspace.iterateAllLeaves(({ view }) => {
		if (view instanceof TextFileView) notes.push(view.save())
	})
	// (One that fails is told, and kept in File recovery, by Obsidian.)
	await Promise.allSettled(notes)
}

/** Saves what is open inside notes as Obsidian quits. */
export function registerQuitSaves(plugin: OxidianPlugin): void {
	plugin.registerEvent(plugin.app.workspace.on('quit', (tasks) => tasks.addPromise(saveAll(plugin))))
}
