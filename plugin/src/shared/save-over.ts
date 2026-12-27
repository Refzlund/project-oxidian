/*
	──────────────────────────────
	  Saving over what is known
	──────────────────────────────
	Obsidian saves a view over whatever its file holds, two seconds after what was typed, and hears of another program's save a moment after that: one in
	between was gone. So a view whose changes matter saves only over what it last saved or loaded (`saveOver`), and else takes in first what is there.
	Shared by the note editors (`features/sync/editor-binding.ts`) and by the views that save a note as something else, open live or not: spreadsheets and
	drawings (`saveViewFile`).

	→ KEY: a program reads a file and writes it whole a moment later, so what it wrote may be a change of an older text than the last. A view that takes
	  its file in by itself asks `NoteFiles.ofLast` for it as a change of the last one, and goes on from there as ever.
*/

import { TextFileView, type DataAdapter, type TFile } from 'obsidian'
import { merge3, plainBreaks, rebaseOver, withBreaksOf } from '@oxidian/content'
import type { MergeRecords } from '@oxidian/sync-client'
import type OxidianPlugin from '../main'

/** Writes a text into a file that still holds what is expected (`VaultFs.replaceText`). */
export type Replaces = (path: string, expected: string, text: string) => Promise<boolean>

/** What sync has for views that save a note as something other than text, whether it's open live, or synced at all (`features/sync/view-files.ts`). */
export interface NoteFiles {
	replaces: Replaces
	/** A view saved its file: it held `before`, and holds `text` now. */
	saved(path: string, before: string, text: string): void
	/** What another program wrote into a file (`now`), as if it had read what that held last (`last`). */
	ofLast(path: string, now: string, last: string, merge: MergeRecords): Promise<string>
}

/** Sync's part for such views, or undefined where the plugin has none (tests). */
export const noteFilesOf = (plugin: OxidianPlugin): NoteFiles | undefined => (plugin.sync as { files?: NoteFiles } | undefined)?.files

/** How often a view tries to save over a file that changes meanwhile, or that the disk refuses. */
export const SAVE_TRIES = 5
/** How long a file that is missing as a view saves it may be away: many programs take the old one away before they put the new one there. */
const AWAY_MS = 200
/** And how long one that had something in it may be empty: many programs empty a file, and then fill it. */
const EMPTY_MS = 500
const STEP_MS = 20

/** The mark that a file may start with. Obsidian leaves it out as it reads a note, and so it isn't in what a view has loaded. */
export const BOM = '\uFEFF'

const wait = (ms: number) => new Promise<void>((done) => void window.setTimeout(done, ms))

/** Obsidian's own way of saving a view (`TextFileView`): `before` is what it last saved or loaded. (`savePromise`: such a save is under way.) */
export interface Saving {
	writeData?(file: TFile, text: string, before: string | null): Promise<void>
	savePromise?: Promise<void> | null
	requestSave?(): void
	lastSavedData?: string | null
	data?: string | null
}

/** What `view` last saved or loaded, or null where it has nothing. */
export const lastSavedOf = (view: object): string | null => (view as Saving).lastSavedData ?? null

/**
 * A view's file, and how it's read where another program saved it.
 * → KEY: a note is read at once, also while a program has just emptied it to fill it again (`JustWritten` puts all of it back). The tab may be closed or put
 *   into Reading view in that moment, and lets the note go: waited for, what was typed last was in no save, and went as the file was filled.
 */
export interface Place {
	path: string
	adapter: DataAdapter
	replaces: Replaces
	read(): Promise<string>
}

/** A view that saves, as `saveOver` has to do with it. */
export interface Saver {
	/** Whether it still saves so. If not, it has another file's text by now, or takes care of its own. */
	goesOn(): boolean
	/** What its file holds as far as it knows. Undefined: it can't say. */
	known(): string | undefined
	/** It's about to save this over `before`, and knows it as saved from here on. */
	saving(text: string, before: string): void
	/** That wasn't written: the file holds this, as far as it knows. */
	held(text: string): void
	/** It takes in what is in its file now (`there`; null: that can't be read), and knows it then. */
	takeIn(there: string | null): Promise<void>
	/** What it has to save now. */
	text(): string
	/** It saves by itself a while later. */
	later(): void
	/** Its file held `before`, and holds `text` now. */
	saved(before: string, text: string): void
}

/** Reads a file. One that is found empty, and wasn't, is read again for a moment (`EMPTY_MS`): taken as empty, all that is in it would go for everyone. */
export async function readFilled(read: () => Promise<string>, had: string | null): Promise<string> {
	for (let waited = 0; ; waited += STEP_MS) {
		const text = await read()
		if (text || !had || waited >= EMPTY_MS) return text
		await wait(STEP_MS)
	}
}

/** Whether a file is there, now or in a moment. */
async function isThere(adapter: DataAdapter, path: string): Promise<boolean> {
	for (let waited = 0; ; waited += STEP_MS) {
		if (await adapter.exists(path)) return true
		if (waited >= AWAY_MS) return false
		await wait(STEP_MS)
	}
}

/**
 * @description Saves a view's `text` over `before`, which it knows to be in its file, and takes in first what another program saved there since.
 * @returns null when that is done, or left to the view's next save. Else what Obsidian is to save in its own way, over whatever is there: the view can't
 *   say what it knows, or the disk goes on refusing (Obsidian tells the person what is wrong)
 */
export async function saveOver(view: Saver, { path, adapter, replaces, read }: Place, text: string, before: string): Promise<{ text: string; before: string } | null> {
	const leave = () => {
		view.later()
		return null
	}
	/** The file doesn't have it. The view goes on from what that held, or from what it has taken in there meanwhile, which is newer. */
	const refused = () => {
		const known = view.known()
		if (known !== undefined && known !== text) [before, text] = [known, view.text()]
		view.held(before)
	}
	let mark = ''
	for (let tries = 1; ; tries++) {
		if (tries > 1 && !view.goesOn()) return leave()
		view.saving(text, before)
		if (view.known() === undefined) return { text, before }
		// → KEY: first of all, with nothing waited for: it goes into Obsidian's file queue. A plugin that reads the note as it hears of the save, to tidy
		//   it, stands behind it there. Before it, it would read the text without what was just typed, and save that.
		const over = mark + before
		const put = () => replaces(path, over, text).catch(() => null)
		// (A file that is away may be back in a moment. It's waited for in this same try, for the tab may be closed by the next one.)
		const wrote = (await put()) || ((await isThere(adapter, path)) ? await put() : null)
		if (wrote) {
			view.saved(before, text)
			return null
		}
		if (wrote === null) {
			// → KEY: not at once in Obsidian's way, which writes over whatever is there by then: a program that puts a new file in the place of the old
			//   one has both for a moment, and on a busy computer for longer.
			if (tries === SAVE_TRIES) return { text, before }
			refused()
			await wait(STEP_MS)
			continue
		}

		// Another program saved it since: that is taken in first, and then what both make of it is saved.
		refused()
		// (One that never stops: the next save goes on from here.)
		if (tries === SAVE_TRIES) return leave()
		const there = await read().catch(() => null)
		mark = there?.startsWith(BOM) ? BOM : ''
		// (It has that text, as it turns out, or has it again.)
		if (there === mark + before) continue
		await view.takeIn(there)
		const now = view.known()
		if (now === undefined || now === before) return leave()
		before = now
		text = view.text()
		if (text === before) return null
	}
}

/**
 * @description A spreadsheet's or a drawing's own save (`TextFileView.writeData`, which `save` calls in Obsidian 1.16.2): `saveOver`, and else as Obsidian
 *   does. What the file then holds, as far as the view knows, is its `lastSavedData`.
 * @param takeIn - has the view take in what its file holds now
 * @param saving - told of each text that is about to be saved, and with null that it wasn't
 * @param saved - told of what the file held, and holds now
 */
export async function saveViewFile(
	view: TextFileView,
	files: NoteFiles | undefined,
	file: TFile,
	text: string,
	before: string | null,
	takeIn: () => Promise<void>,
	saving?: (text: string | null) => void,
	saved?: (before: string | null, text: string) => void
): Promise<void> {
	const [own, { path }] = [view as unknown as Saving, file]
	const knows = (text: string) => void (own.lastSavedData = text)
	let left: { text: string; before: string | null } | null = { text, before }
	if (files && before !== null) {
		const saver: Saver = {
			goesOn: () => view.file === file,
			known: () => (view.file === file ? (own.lastSavedData ?? undefined) : undefined),
			saving: (text) => {
				knows(text)
				saving?.(text)
			},
			held: (text) => {
				knows(text)
				saving?.(null)
			},
			takeIn,
			text: () => view.getViewData(),
			later: () => view.requestSave(),
			saved: (before, text) => {
				files.saved(path, before, text)
				saved?.(before, text)
			}
		}
		const { adapter } = view.app.vault
		left = await saveOver(saver, { path, adapter, replaces: files.replaces, read: () => readFilled(() => adapter.read(path), before) }, text, before)
	}
	if (!left) return
	await (TextFileView.prototype as unknown as Saving).writeData?.call(view, file, left.text, left.before)
	if (left.before !== null) files?.saved(path, left.before, left.text)
	// (Over whatever was there.)
	saved?.(null, left.text)
}

/**
 * @description Puts what a program changed in a note into the last text of it, where the note is a block with a merge of its own (a sheet, a drawing): line
 *   by line where that can be, else the block by its merge, and what is around it line by line.
 * @param from - the text that the program had read
 * @param now - what it saved
 * @param block - merges the block: what writes that into a text
 */
export function mergeAround(from: string, last: string, now: string, block: () => (text: string) => string): string {
	const lines = merge3(from, last, now)
	if ('text' in lines) return lines.text
	const write = block()
	// (With the same block in each, only what is around it is different. Where both changed a line of that, the last text's stays.
	// So do its line breaks: a program may have written all of them anew, and compared with them every line would be another.)
	const [had, saved, there] = [from, now, last].map((text) => write(plainBreaks(text)))
	return withBreaksOf(last, rebaseOver(had, saved, there))
}
