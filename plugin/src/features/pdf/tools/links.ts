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
	→ KEY: a crop renumbers no page, but hiding text renumbers the page's text runs, which `selection=` counts
	  (`PageChange.runs`, `text-runs.ts`). Those links follow their text; one whose text it hid is left and
	  listed as pointing elsewhere.
	→ GOTCHA: one holder failing doesn't stop the others: the notice names the place it failed in (its
	  label) and the error is logged, so the PDF change (already written) isn't reported as failed.
	→ GOTCHA: a note or canvas sync keeps on demand is, on this device, only its placeholder (a note's
	  frontmatter, an empty canvas), so no holder would see the links in it. They are found and dealt with
	  BEFORE the page tool writes anything (`findKeptOnDemand`, `kept-on-demand.ts`): up to
	  `keptOnDemandCap` are downloaded without a question; past that, the person chooses to download them
	  all, to skip them, or to cancel. The change is then applied once, in the same run, to text just
	  downloaded. Those not downloaded (skipped, or offline) are left exactly as they are and named in
	  the notice, as links that may now point at the wrong pages. Nothing is deferred to a later run, which
	  would apply an old change to text written since. Merge and split keep the original then.
	→ GOTCHA: sync's record of what is a placeholder lags a move (it is kept by path, and its queue records
	  the move later). So the search waits for sync's queue to record the moves it was told of
	  (`movesRecorded`) before asking sync's record anything. A placeholder's move that is still unrecorded
	  after (one renamed to another kind of file, which needs the server; one whose vault event hasn't reached
	  sync) leaves sync a placeholder on record where there is no file (`placeholderMoveUnrecorded`): then a
	  note no more than a placeholder, at a path sync syncs (`syncsPath`) but has no record of (`unknownToSync`),
	  is counted too, and asked of sync's queue (`downloadQueued`), which answers after any move it holds:
	  never `isPlaceholder` alone. Notes in paths sync doesn't sync (excluded and git folders) never are.
	→ NOTE: during such a move, a note new on this device that is only properties is counted as well
	  (downloading it is a no-op): sync's record can't tell it from the moved placeholder until the move is.
*/

import { frontmatterEnd } from '@oxidian/drawing/format'
import { Notice, TFile, type App } from 'obsidian'
import type { PageNumber } from '../core/types'
import type { LinkChange, LinkRemap } from '../core/rewrite'
import { downloadQueued, movesRecorded, placeholderMoveUnrecorded, placeholderSize, syncsPath, unknownToSync } from '../store/on-demand'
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
	/**
	 * Whether links in a file are followed. A file kept on demand that wasn't downloaded is left exactly as it
	 * is, frontmatter included, so the notice's "weren't updated" is true of all of it.
	 */
	covers(path: string): boolean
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
	/** For a crop: the text runs it renumbered, by old page (`LinkRemap.runs`), which `selection=` counts. */
	runs?: LinkRemap['runs']
}

/** What following a change did, across every holder. */
export interface FollowResult {
	changed: number
	files: number
	problems: FollowProblem[]
	/** Where links couldn’t be checked: a holder that failed (its label), or a file a holder couldn’t rewrite (its path). */
	failed: string[]
	/**
	 * Notes and canvases sync keeps on demand here that weren't downloaded (skipped, or offline):
	 * left exactly as they are, so their links to the PDF may now point at the wrong pages.
	 */
	unchecked: string[]
	undo(): Promise<void>
}

/**
 * Builds what holders are told about a change.
 *
 * @param downloadedPaths - notes and canvases sync kept on demand, downloaded for this change
 * @param leftAlone - notes and canvases kept on demand that weren't downloaded: no holder touches them
 */
export function followContext(app: App, change: PageChange, downloadedPaths: ReadonlySet<string> = new Set(), leftAlone: ReadonlySet<string> = new Set()): FollowContext {
	const { pdf, remap, newFiles, wholeFile, runs } = change
	const withRuns = runs ? { runs } : {}
	let mentioning: Promise<TFile[]> | undefined
	const fileAt = (path: string) => app.vault.getAbstractFileByPath(path)
	const read = (file: TFile) => (downloadedPaths.has(file.path) ? app.vault.read(file) : app.vault.cachedRead(file))
	const covers = (path: string) => !leftAlone.has(path)
	return {
		app,
		downloaded: downloadedPaths,
		read,
		covers,
		pdfPath: pdf.path,
		pdfName: pdf.name,
		pages: remap,
		newFiles,
		pathRemap: { pages: remap, ...(newFiles ? { files: newFiles } : {}), ...(wholeFile !== undefined ? { wholeFile } : {}), ...withRuns },
		remapFrom(sourcePath) {
			if (!newFiles) return { pages: remap, ...withRuns }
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
			return { pages: remap, files, ...(wholeFile !== undefined ? { wholeFile: named(wholeFile) } : {}), ...withRuns }
		},
		namesPdf(linkpath, sourcePath) {
			return app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path === pdf.path
		},
		mentioningNotes() {
			mentioning ??= (async () => {
				const out: TFile[] = []
				for (const note of app.vault.getMarkdownFiles()) if (covers(note.path) && mentionsFile(await read(note), pdf.name)) out.push(note)
				return out
			})()
			return mentioning
		}
	}
}

/**
 * The most notes and canvases kept on demand that a page change downloads without asking. Sync's server can't
 * say which could link the PDF (its link facts skip fenced blocks, where drawings, sheets and companion notes
 * keep theirs), so only downloading tells; past this many the person is asked first, as on a phone that can be
 * the whole vault.
 */
export const keptOnDemandCap = 25

/** The kinds of file the built-in holders read text from: notes (and the blocks in them) and Canvas. */
const textKinds = new Set(['md', 'canvas'])

/**
 * Whether a text is no more than sync's placeholder of its file would be: a note's frontmatter alone, an
 * empty canvas.
 */
function mayBePlaceholder(text: string, extension: string): boolean {
	return extension === 'canvas' ? text.trim() === '' : text.slice(frontmatterEnd(text)).trim() === ''
}

/** The notes and canvases a page change can only follow once they are downloaded. */
export interface KeptOnDemand {
	/**
	 * Sync's placeholders, and files no more than a placeholder at a path sync has no record of (a move its
	 * queue hasn't recorded yet), by path.
	 */
	paths: string[]
	/** About how many bytes downloading them all takes (the sizes sync records for its placeholders). */
	bytes: number
}

/** Finds them, before the page tool changes anything. Nothing without sync. */
export async function findKeptOnDemand(app: App): Promise<KeptOnDemand> {
	const paths: string[] = []
	let bytes = 0
	// Sync's record of placeholders, once it follows the moves sync was told of.
	await movesRecorded()
	// Files sync has no record of are counted only while a placeholder's move is still unrecorded: otherwise they are
	// new ones, and none is a placeholder.
	const moving = placeholderMoveUnrecorded((path) => !!app.vault.getAbstractFileByPath(path))
	for (const file of app.vault.getFiles()) {
		if (!textKinds.has(file.extension)) continue
		const size = placeholderSize(file.path)
		if (size !== null) {
			paths.push(file.path)
			bytes += size
		} else if (moving && syncsPath(file.path) && unknownToSync(file.path) && mayBePlaceholder(await app.vault.cachedRead(file), file.extension)) paths.push(file.path)
	}
	return { paths: paths.sort(), bytes }
}

/** How a download is followed and stopped. */
export interface DownloadWatch {
	/** Told after each file: how many have been asked for, of how many. */
	progress?(done: number, total: number): void
	/** Asked before each file: true stops there, and the rest count as not downloaded. */
	stopped?(): boolean
}

/** The notes kept on demand, dealt with before a page tool writes: what a page change then follows. */
export interface KeptNotesReady {
	/** Downloaded: whole here now, though Obsidian's caches may not have caught up. */
	here: ReadonlySet<string>
	/** Not downloaded (skipped, or offline): left exactly as they are, and named in the notice. */
	unchecked: readonly string[]
}

/**
 * Asks sync's queue for each file in turn, which downloads it if it is a placeholder, even one whose move
 * sync's record hasn't caught up with yet (`downloadQueued`). The queue runs one task at a time, so asking in
 * turn is no slower than asking at once, and it lets the download be followed and stopped.
 */
export async function downloadKept(paths: readonly string[], watch: DownloadWatch = {}): Promise<KeptNotesReady> {
	const here = new Set<string>()
	const unchecked: string[] = []
	for (const [i, path] of paths.entries()) {
		if (watch.stopped?.()) {
			unchecked.push(...paths.slice(i))
			break
		}
		const whole = await downloadQueued(path).catch((error: unknown) => {
			// RECOVER as "not downloaded": the note is named in the notice rather than the page tool failing.
			console.error(`[Oxidian] PDF tools: ${path} couldn’t be downloaded`, error)
			return false
		})
		if (whole) here.add(path)
		else unchecked.push(path)
		watch.progress?.(i + 1, paths.length)
	}
	return { here, unchecked }
}

/**
 * What a page change follows when the tool dealt with nothing beforehand (no one to ask): every note kept on
 * demand downloaded when there are at most `keptOnDemandCap`, else none, and those named in the notice.
 */
async function readyWithoutAsking(app: App): Promise<KeptNotesReady> {
	const kept = await findKeptOnDemand(app)
	return kept.paths.length <= keptOnDemandCap ? downloadKept(kept.paths) : { here: new Set(), unchecked: kept.paths }
}

/**
 * Asks every place PDF links live to rewrite its links to `pdf` after its pages changed, and shows one
 * notice with the count, the links whose page was deleted, the notes kept on demand that weren't updated,
 * and *Undo link changes*.
 *
 * @param notify - the notice and whether it offers *Undo link changes*; false shows none (tests and
 *   batch callers collect the result instead)
 * @param kept - the notes kept on demand as the tool dealt with them before writing (`kept-on-demand.ts`);
 *   left out, they are dealt with here without asking (`readyWithoutAsking`)
 * @example await followPageChanges(app, { pdf, remap: [1, 2, null, 3] })
 */
export async function followPageChanges(app: App, change: PageChange, notify: { undo: boolean } | false = { undo: true }, kept?: KeptNotesReady): Promise<FollowResult> {
	const ready = kept ?? (await readyWithoutAsking(app))
	const unchecked = [...ready.unchecked].sort()
	const context = followContext(app, change, ready.here, new Set(unchecked))
	const results: HolderResult[] = []
	const failed: string[] = []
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
		unchecked,
		async undo() {
			// Last changed, first put back: a file two holders edited returns through both in reverse.
			for (const r of [...results].reverse()) await r.undo()
		}
	}
	if (notify) showFollowNotice(change.pdf.name, result, { undo: notify.undo })
	return result
}

/** Several follows as one (a merge's originals), for one notice. */
export function joinFollowed(results: readonly FollowResult[]): FollowResult {
	return {
		changed: results.reduce((sum, r) => sum + r.changed, 0),
		files: results.reduce((sum, r) => sum + r.files, 0),
		problems: results.flatMap((r) => r.problems),
		failed: [...new Set(results.flatMap((r) => r.failed))],
		unchecked: [...new Set(results.flatMap((r) => r.unchecked))].sort(),
		async undo() {
			for (const r of [...results].reverse()) await r.undo()
		}
	}
}

/** "3 notes", or "3 files" when any is a canvas. */
function countOf(paths: readonly string[]): string {
	const noun = paths.every((path) => path.endsWith('.md')) ? 'note' : 'file'
	return `${paths.length} ${noun}${paths.length === 1 ? '' : 's'}`
}

/**
 * The notice's sentences, without the DOM: tested, and shared by the notice and its undo.
 *
 * @param pdfName - the PDF the links lead to; null when they lead to several (a merge's originals)
 */
export function followSummary(
	pdfName: string | null,
	result: Pick<FollowResult, 'changed' | 'files' | 'problems' | 'failed'> & { unchecked?: readonly string[] }
): { headline: string; problemsLine?: string; failedLine?: string; uncheckedLine?: string } | null {
	const unchecked = result.unchecked ?? []
	if (!result.changed && !result.problems.length && !result.failed.length && !unchecked.length) return null
	const links = (n: number) => `${n} ${n === 1 ? 'link' : 'links'}`
	const to = pdfName ? ` to ${pdfName}` : ''
	// With notes not downloaded, "none needed updating" is true only of the notes read.
	const none = `No links${to} needed updating${unchecked.length ? ' in the notes on this device' : ''}.`
	const headline = result.changed ? `Updated ${links(result.changed)}${to} in ${result.files} ${result.files === 1 ? 'place' : 'places'}.` : none
	const deleted = result.problems.filter((p) => p.status === 'deleted').length
	const lost = result.problems.filter((p) => p.status === 'selection-lost').length
	const partly = result.problems.length - deleted - lost
	const parts: string[] = []
	if (deleted) parts.push(`${links(deleted)} pointed at deleted pages and ${deleted === 1 ? 'was' : 'were'} left as ${deleted === 1 ? 'it was' : 'they were'}`)
	if (lost) parts.push(`${links(lost)} marked text the crop hid, so ${lost === 1 ? 'it now points' : 'they now point'} elsewhere`)
	if (partly) parts.push(`${links(partly)} could only partly follow`)
	const one = unchecked.length === 1
	return {
		headline,
		...(parts.length ? { problemsLine: `${parts.join('; ')}:` } : {}),
		...(result.failed.length ? { failedLine: `Links in ${result.failed.join(', ')} couldn’t be checked; see the developer console.` } : {}),
		...(unchecked.length
			? { uncheckedLine: `${countOf(unchecked)} kept on demand on this device ${one ? 'wasn’t' : 'weren’t'} downloaded, so ${one ? 'its' : 'their'} links${pdfName ? ` to ${pdfName}` : ''} weren’t updated and may now point at the wrong pages:` }
			: {})
	}
}

/** The most problem links (or notes not updated) the notice lists by name; the rest are counted. */
const listedProblems = 8

/** Lists items under a notice line, the first few by name and the rest counted. */
function listInto(el: HTMLElement, items: readonly string[]) {
	const list = el.createEl('ul', { cls: 'oxidian-pdf-tools-notice-list' })
	for (const item of items.slice(0, listedProblems)) list.createEl('li', { text: item })
	if (items.length > listedProblems) list.createEl('li', { text: `and ${items.length - listedProblems} more` })
}

/**
 * How long the notice stays: until it's clicked while it lists problems, failures or notes not updated (those
 * need the person), else 15 seconds.
 */
export const noticeDuration = (result: Pick<FollowResult, 'problems' | 'failed' | 'unchecked'>) => (result.problems.length || result.failed.length || result.unchecked.length ? 0 : 15_000)

/** What a links notice shows besides the summary. */
export interface FollowNoticeOptions {
	/** Offer *Undo link changes*. */
	undo: boolean
	/** A sentence before the summary: what the tool did (a merge's or a split's, with why an original was kept). */
	lead?: string
}

/**
 * Fills the notice for a followed change: the lead, the summary, the lists, and *Undo link changes*.
 *
 * @param hide - hides the notice (the button's click does, before acting)
 * @returns false when there is nothing to say
 */
export function fillFollowNotice(el: HTMLElement, pdfName: string | null, result: FollowResult, options: FollowNoticeOptions, hide: () => void): boolean {
	const summary = followSummary(pdfName, result)
	if (!summary && !options.lead) return false
	if (options.lead) el.createDiv({ text: options.lead })
	if (!summary) return true
	el.createDiv({ text: summary.headline })
	if (summary.problemsLine) {
		el.createDiv({ text: summary.problemsLine })
		listInto(el, result.problems.map((problem) => `${problem.text} (${problem.where})`))
	}
	if (summary.failedLine) el.createDiv({ text: summary.failedLine })
	if (summary.uncheckedLine) {
		el.createDiv({ text: summary.uncheckedLine })
		listInto(el, result.unchecked)
	}
	if (result.changed && options.undo) {
		const button = el.createEl('button', { text: 'Undo link changes', cls: 'mod-cta' })
		button.addEventListener('click', (event) => {
			event.stopPropagation()
			hide()
			void result.undo().then(
				() => new Notice(`Put back ${result.changed === 1 ? 'the link' : `${result.changed} links`}${pdfName ? ` to ${pdfName}` : ''}.`),
				(error: unknown) => {
					console.error('[Oxidian] PDF tools: undoing link changes failed', error)
					new Notice('Some link changes couldn’t be undone; see the developer console.')
				}
			)
		})
	}
	return true
}

/** Shows the notice for a followed change (`fillFollowNotice`), for as long as `noticeDuration` says. */
export function showFollowNotice(pdfName: string | null, result: FollowResult, options: FollowNoticeOptions): void {
	let notice: Notice | undefined
	const el = createEl('div')
	if (!fillFollowNotice(el, pdfName, result, options, () => notice?.hide())) return
	const message = el.ownerDocument.createDocumentFragment()
	message.append(el)
	notice = new Notice(message, noticeDuration(result))
}
