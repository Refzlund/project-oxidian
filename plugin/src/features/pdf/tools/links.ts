/*
	──────────────────────────────
	 Keep PDF links right when pages change
	──────────────────────────────
	One entry, `followPageChanges`: after a page tool renumbered a PDF (or merge or split moved its pages
	into other files), every place PDF links live rewrites its own, in the same step, and one notice says
	how many changed, lists the links whose page was deleted, and offers *Undo link changes* (not when
	the PDF goes to the trash after merge or split: the links would be put back at a file that is gone)
	(Docs/PDFs (design).md → When pages change, links follow).

	→ KEY: each place is a `LinkHolder`. Oxidian's own (notes, drawings, sheets, companion notes, Canvas,
	  core Bookmarks) are in `link-holders.ts`; a later feature that stores PDF links somewhere new adds
	  its holder with `registerLinkHolder`, and every page tool reaches it with no other change.
	→ KEY: a link whose page was deleted is left exactly as it was and listed, never pointed elsewhere.
	→ GOTCHA: one holder failing doesn't stop the others: the notice names the place it failed in (its
	  label) and the error is logged, so the PDF change (already written) isn't reported as failed.
	→ GOTCHA: a note or canvas sync keeps on demand is, on this device, only its placeholder (a note's
	  frontmatter, an empty canvas), so no holder would see the links in it. They are downloaded before the
	  holders run (`store/on-demand.ts`); one that can't be (offline) is listed in the notice as not
	  checked, since its links would otherwise point at the wrong pages without a word.
*/

import { Notice, TFile, type App } from 'obsidian'
import type { PageNumber } from '../core/types'
import type { LinkChange, LinkRemap } from '../core/rewrite'
import { downloaded, isPlaceholder } from '../store/on-demand'
import { builtInHolders } from './link-holders'
import { mentionsFile } from './link-texts'

/** A link the notice lists: its page is gone, or only part of it could follow. */
export interface FollowProblem {
	/** The file it is in (vault path), or the place's name (`Bookmarks`). */
	where: string
	/** The link as written before the change. */
	text: string
	status: Exclude<LinkChange, 'unchanged' | 'changed'>
}

/** What one holder did. */
export interface HolderResult {
	/** Links rewritten. */
	changed: number
	/** Files (or places) changed. */
	files: number
	problems: FollowProblem[]
	/** Files whose links couldn't be rewritten (read or written), by path; the others' changes stand. */
	failed?: string[]
	/** Puts back what it changed; links edited since are found again by their text, or left. */
	undo(): Promise<void>
}

/** What a holder is told about the change. */
export interface FollowContext {
	app: App
	/** The PDF whose pages changed: its vault path, and its file name with extension. */
	pdfPath: string
	pdfName: string
	/** For each old page, its new page, or null when it was deleted. */
	pages: readonly (PageNumber | null)[]
	/** For each old page, the vault path of the file it moved to (merge, split), or null when it stayed. */
	newFiles?: readonly (string | null | undefined)[]
	/** The remap with `files` as vault paths: for places that name files by path (Canvas, Bookmarks). */
	pathRemap: LinkRemap
	/** The remap with `files` as links written in `sourcePath` would name them. */
	remapFrom(sourcePath: string): LinkRemap
	/** Whether a link path written in `sourcePath` names the PDF (Obsidian's own link resolution). */
	namesPdf(linkpath: string, sourcePath: string): boolean
	/** Markdown files whose text mentions the PDF's name: read once and shared by every holder. */
	mentioningNotes(): Promise<TFile[]>
	/**
	 * Notes and canvases sync kept on demand here, downloaded for this change. Obsidian's metadata cache
	 * hasn't read the links in them yet, so a holder that finds files through it takes these as well.
	 */
	downloaded: ReadonlySet<string>
	/** A file's text as it is now: one just downloaded is read from disk, as the vault's cache may still hold its placeholder. */
	read(file: TFile): Promise<string>
}

/** A place PDF links live, which rewrites its own after a page change. */
export interface LinkHolder {
	/** Unique; a second holder with the same id replaces the first. */
	id: string
	/** What the notice calls it when it fails: `drawings`. */
	label: string
	follow(context: FollowContext): Promise<HolderResult>
}

const holders = new Map<string, LinkHolder>()

/**
 * Adds a place PDF links live. Features that store PDF links (embeds, quotes, spreadsheet PDF parts,
 * comments) register theirs when they load.
 *
 * @returns a function that removes it again (for the plugin's unload)
 */
export function registerLinkHolder(holder: LinkHolder): () => void {
	holders.set(holder.id, holder)
	return () => {
		if (holders.get(holder.id) === holder) holders.delete(holder.id)
	}
}

/** Every holder that runs: Oxidian's own, then registered ones (a registered one may replace a built-in). */
function activeHolders(): LinkHolder[] {
	const byId = new Map<string, LinkHolder>(builtInHolders.map((holder) => [holder.id, holder]))
	for (const [id, holder] of holders) byId.set(id, holder)
	return [...byId.values()]
}

/** What a page tool tells `followPageChanges`. */
export interface PageChange {
	/** The PDF whose pages changed, at its path when they changed. */
	pdf: TFile
	/** For each old page (index 0 = page 1), its new page, or null when deleted. */
	remap: readonly (PageNumber | null)[]
	/** For merge and split: for each old page, the vault path of the file it moved to; null when it stayed. */
	newFiles?: readonly (string | null | undefined)[]
	/**
	 * When the PDF itself goes away (merge and split trashing it): the vault path links to the whole PDF
	 * (no page) move to. Missing: those links stay as they are.
	 */
	wholeFile?: string
}

/** What following a change did, across every holder. */
export interface FollowResult {
	changed: number
	files: number
	problems: FollowProblem[]
	/** Where links couldn’t be checked: a holder that failed (its label), or a file a holder couldn’t rewrite (its path). */
	failed: string[]
	undo(): Promise<void>
}

/**
 * Builds what holders are told about a change.
 *
 * @param downloadedPaths - notes and canvases sync kept on demand, downloaded for this change
 */
export function followContext(app: App, change: PageChange, downloadedPaths: ReadonlySet<string> = new Set()): FollowContext {
	const { pdf, remap, newFiles, wholeFile } = change
	let mentioning: Promise<TFile[]> | undefined
	const fileAt = (path: string) => app.vault.getAbstractFileByPath(path)
	const read = (file: TFile) => (downloadedPaths.has(file.path) ? app.vault.read(file) : app.vault.cachedRead(file))
	return {
		app,
		downloaded: downloadedPaths,
		read,
		pdfPath: pdf.path,
		pdfName: pdf.name,
		pages: remap,
		newFiles,
		pathRemap: { pages: remap, ...(newFiles ? { files: newFiles } : {}), ...(wholeFile !== undefined ? { wholeFile } : {}) },
		remapFrom(sourcePath) {
			if (!newFiles) return { pages: remap }
			// Each new file named the way a link from this note would name it (its shortest unique form).
			const linkOf = new Map<string, string>()
			const named = (path: string) => {
				if (!linkOf.has(path)) {
					const file = fileAt(path)
					linkOf.set(path, file instanceof TFile ? app.metadataCache.fileToLinktext(file, sourcePath, false) : path)
				}
				return linkOf.get(path)!
			}
			const files = newFiles.map((path) => (path ? named(path) : path))
			return { pages: remap, files, ...(wholeFile !== undefined ? { wholeFile: named(wholeFile) } : {}) }
		},
		namesPdf(linkpath, sourcePath) {
			return app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path === pdf.path
		},
		mentioningNotes() {
			mentioning ??= (async () => {
				const out: TFile[] = []
				for (const note of app.vault.getMarkdownFiles()) if (mentionsFile(await read(note), pdf.name)) out.push(note)
				return out
			})()
			return mentioning
		}
	}
}

/** The kinds of file the built-in holders read text from: notes (and the blocks in them) and Canvas. */
const textKinds = new Set(['md', 'canvas'])

/**
 * Downloads every note and canvas sync keeps on demand on this device, so the holders can read the links in
 * them. A placeholder's body isn't here, so nothing short of downloading it can rule out a link.
 *
 * @param pdfName - for the developer console's line about those that couldn't be downloaded
 * @returns the paths downloaded, and those that couldn't be (offline), which go into the notice
 */
async function downloadKeptOnDemand(app: App, pdfName: string): Promise<{ downloaded: Set<string>; notHere: string[] }> {
	const kept = app.vault.getFiles().filter((file) => textKinds.has(file.extension) && isPlaceholder(file.path))
	const here = await Promise.all(
		kept.map((file) =>
			downloaded(file.path).catch((error: unknown) => {
				// RECOVER as "not here": the PDF is already rewritten, so this note is listed in the notice
				// rather than the page tool being reported failed.
				console.error(`[Oxidian] PDF tools: ${file.path} couldn’t be downloaded`, error)
				return false
			})
		)
	)
	const notHere = kept.filter((_, i) => !here[i]).map((file) => file.path)
	if (notHere.length) console.error(`[Oxidian] PDF tools: kept on demand and couldn’t be downloaded (offline?), so links to ${pdfName} in these weren’t checked: ${notHere.join(', ')}`)
	return { downloaded: new Set(kept.filter((_, i) => here[i]).map((file) => file.path)), notHere }
}

/**
 * Asks every place PDF links live to rewrite its links to `pdf` after its pages changed, and shows one
 * notice with the count, the links whose page was deleted, and *Undo link changes*. Notes and canvases sync
 * keeps on demand are downloaded first; those that can't be are listed as not checked.
 *
 * @param notify - the notice and whether it offers *Undo link changes*; false shows none (tests and
 *   batch callers collect the result instead)
 * @example await followPageChanges(app, { pdf, remap: [1, 2, null, 3] })
 */
export async function followPageChanges(app: App, change: PageChange, notify: { undo: boolean } | false = { undo: true }): Promise<FollowResult> {
	const kept = await downloadKeptOnDemand(app, change.pdf.name)
	const context = followContext(app, change, kept.downloaded)
	const results: HolderResult[] = []
	const failed: string[] = [...kept.notHere]
	for (const holder of activeHolders()) {
		try {
			results.push(await holder.follow(context))
		} catch (error) {
			// One place failing mustn't hide the others' changes, nor make the page tool look failed.
			console.error(`[Oxidian] PDF tools: rewriting links in ${holder.label} failed`, error)
			failed.push(holder.label)
		}
	}
	const result: FollowResult = {
		changed: results.reduce((sum, r) => sum + r.changed, 0),
		files: results.reduce((sum, r) => sum + r.files, 0),
		problems: results.flatMap((r) => r.problems),
		failed: [...failed, ...results.flatMap((r) => r.failed ?? [])],
		async undo() {
			// Last changed, first put back: a file two holders edited returns through both in reverse.
			for (const r of [...results].reverse()) await r.undo()
		}
	}
	if (notify) showFollowNotice(change.pdf.name, result, notify.undo)
	return result
}

/** The notice's sentences, without the DOM: tested, and shared by the notice and its undo. */
export function followSummary(pdfName: string, result: Pick<FollowResult, 'changed' | 'files' | 'problems' | 'failed'>): { headline: string; problemsLine?: string; failedLine?: string } | null {
	if (!result.changed && !result.problems.length && !result.failed.length) return null
	const links = (n: number) => `${n} ${n === 1 ? 'link' : 'links'}`
	const headline = result.changed ? `Updated ${links(result.changed)} to ${pdfName} in ${result.files} ${result.files === 1 ? 'place' : 'places'}.` : `No links to ${pdfName} needed updating.`
	const deleted = result.problems.filter((p) => p.status === 'deleted').length
	const partly = result.problems.length - deleted
	const parts: string[] = []
	if (deleted) parts.push(`${links(deleted)} pointed at deleted pages and ${deleted === 1 ? 'was' : 'were'} left as ${deleted === 1 ? 'it was' : 'they were'}`)
	if (partly) parts.push(`${links(partly)} could only partly follow`)
	return {
		headline,
		...(parts.length ? { problemsLine: `${parts.join('; ')}:` } : {}),
		...(result.failed.length ? { failedLine: `Links in ${result.failed.join(', ')} couldn’t be checked; see the developer console.` } : {})
	}
}

/** The most problem links the notice lists by name; the rest are counted. */
const listedProblems = 8

/**
 * Shows the notice for a followed change.
 *
 * @param undoable - offer *Undo link changes*
 */
function showFollowNotice(pdfName: string, result: FollowResult, undoable: boolean) {
	const summary = followSummary(pdfName, result)
	if (!summary) return
	let notice: Notice | undefined
	const message = createFragment((el) => {
		el.createDiv({ text: summary.headline })
		if (summary.problemsLine) {
			el.createDiv({ text: summary.problemsLine })
			const list = el.createEl('ul', { cls: 'oxidian-pdf-tools-notice-list' })
			for (const problem of result.problems.slice(0, listedProblems)) list.createEl('li', { text: `${problem.text} (${problem.where})` })
			if (result.problems.length > listedProblems) list.createEl('li', { text: `and ${result.problems.length - listedProblems} more` })
		}
		if (summary.failedLine) el.createDiv({ text: summary.failedLine })
		if (result.changed && undoable) {
			const button = el.createEl('button', { text: 'Undo link changes', cls: 'mod-cta' })
			button.addEventListener('click', (event) => {
				event.stopPropagation()
				notice?.hide()
				void result.undo().then(
					() => new Notice(`Put back ${result.changed === 1 ? 'the link' : `${result.changed} links`} to ${pdfName}.`),
					(error: unknown) => {
						console.error('[Oxidian] PDF tools: undoing link changes failed', error)
						new Notice('Some link changes couldn’t be undone; see the developer console.')
					}
				)
			})
		}
	})
	// A notice listing problems stays until it's clicked: those links need the person's attention.
	notice = new Notice(message, result.problems.length || result.failed.length ? 0 : 15_000)
}
