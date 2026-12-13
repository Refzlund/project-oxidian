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
	  frontmatter, an empty canvas), so no holder would see the links in it. Up to `keptOnDemandCap` are
	  downloaded before the holders run (`store/on-demand.ts`). The rest, and any that can't be downloaded
	  (offline), are left whole, and the change is recorded as owed by them (`pending-checks.ts`). Every
	  later page change leaves them whole too and adds itself, and *Download and check them*
	  (`checkPendingNotes`) applies what they owe in order: each link moves once per change, in the order the
	  changes were made. Merge and split keep the original out of the trash while anything is owed.
	→ GOTCHA: sync's record of what is a placeholder lags a move (it is kept by path, and its queue records
	  the move later). So a note whose text is its frontmatter alone (a canvas: empty) is asked of sync's
	  queue too (`downloadQueued`), which answers after any move it holds.
*/

import { frontmatterEnd } from '@oxidian/drawing/format'
import { Notice, TFile, type App } from 'obsidian'
import type { PageNumber } from '../core/types'
import type { LinkChange, LinkRemap } from '../core/rewrite'
import { downloadQueued, isPlaceholder } from '../store/on-demand'
import { builtInHolders } from './link-holders'
import { mentionsFile } from './link-texts'
import { pendingPaths, settled, updatePending, withChange, withoutGone, type PendingChange } from './pending-checks'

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
	 * Whether this pass follows links in a file. A file kept on demand that wasn't downloaded is left whole,
	 * frontmatter included, so the later pass that follows it changes each of its links exactly once.
	 */
	covers(path: string): boolean
	/** False in that later pass over files kept on demand: places that aren't files (Bookmarks) were followed already. */
	wholeVault: boolean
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
	/**
	 * Notes and canvases sync keeps on demand here that this change wasn't applied to: past
	 * `keptOnDemandCap`, not downloaded (offline), or still owed an earlier change. No holder touched them;
	 * each now owes this change (`pending-checks.ts`).
	 */
	unchecked: string[]
	undo(): Promise<void>
	/**
	 * Downloads `unchecked` and applies every change each owes, in order (the notice's *Download and check
	 * them*): `checkPendingNotes` for these paths.
	 *
	 * @param notify - as `followPageChanges`'s; the same as this result's when left out
	 */
	checkUnchecked(notify?: { undo: boolean } | false): Promise<FollowResult>
}

/** Which files one pass over a change follows links in. */
export type FollowScope =
	/** The whole vault but these: notes and canvases kept on demand, left whole for a later pass. */
	| { except: ReadonlySet<string> }
	/** A later pass: only these files (those kept on demand, downloaded since). */
	| { only: ReadonlySet<string> }

/**
 * Builds what holders are told about a change.
 *
 * @param downloadedPaths - notes and canvases sync kept on demand, downloaded for this pass
 * @param scope - the files this pass follows; the whole vault when left out
 */
export function followContext(app: App, change: PageChange, downloadedPaths: ReadonlySet<string> = new Set(), scope: FollowScope = { except: new Set() }): FollowContext {
	const { pdf, remap, newFiles, wholeFile } = change
	let mentioning: Promise<TFile[]> | undefined
	const fileAt = (path: string) => app.vault.getAbstractFileByPath(path)
	const read = (file: TFile) => (downloadedPaths.has(file.path) ? app.vault.read(file) : app.vault.cachedRead(file))
	const covers = (path: string) => ('only' in scope ? scope.only.has(path) : !scope.except.has(path))
	return {
		app,
		downloaded: downloadedPaths,
		read,
		covers,
		wholeVault: !('only' in scope),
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
				for (const note of app.vault.getMarkdownFiles()) if (covers(note.path) && mentionsFile(await read(note), pdf.name)) out.push(note)
				return out
			})()
			return mentioning
		}
	}
}

/**
 * The most notes and canvases kept on demand that one page change downloads by itself. Sync's server can't
 * say which could link the PDF (its link facts skip fenced blocks, where drawings, sheets and companion notes
 * keep theirs), so only downloading tells; past this many, a crop on a phone would wait on the whole vault.
 */
export const keptOnDemandCap = 25

/** The kinds of file the built-in holders read text from: notes (and the blocks in them) and Canvas. */
const textKinds = new Set(['md', 'canvas'])

/**
 * Whether a text is no more than sync's placeholder of its file would be: a note's frontmatter alone, an
 * empty canvas. Such a file may be a placeholder whose record lags a move.
 */
function mayBePlaceholder(text: string, extension: string): boolean {
	return extension === 'canvas' ? text.trim() === '' : text.slice(frontmatterEnd(text)).trim() === ''
}

/** The notes and canvases a page change can't read as they are on this device. */
interface KeptOnDemand {
	/** Sync's placeholders, by path: each one downloaded is a whole note fetched. */
	held: string[]
	/** Whole by sync's record but no more than a placeholder would be (`mayBePlaceholder`), by path. */
	suspect: string[]
}

/** Finds them, leaving out `skip` (notes already owed a change). */
async function keptOnDemand(app: App, skip: ReadonlySet<string>): Promise<KeptOnDemand> {
	const held: string[] = []
	const suspect: string[] = []
	for (const file of app.vault.getFiles()) {
		if (!textKinds.has(file.extension) || skip.has(file.path)) continue
		if (isPlaceholder(file.path)) held.push(file.path)
		else if (mayBePlaceholder(await app.vault.cachedRead(file), file.extension)) suspect.push(file.path)
	}
	return { held: held.sort(), suspect: suspect.sort() }
}

/** How a long download is followed and stopped. */
export interface DownloadWatch {
	/** Told after each file: how many have been asked for, of how many. */
	progress?(done: number, total: number): void
	/** Asked before each file: true stops there, and the rest count as not downloaded. */
	cancelled?(): boolean
}

/**
 * Asks sync's queue for each file in turn, which downloads it if it is a placeholder, even one sync's record
 * hasn't caught up with yet (`downloadQueued`). The queue runs one task at a time, so asking in turn is no
 * slower than asking at once, and it lets the download be followed and stopped.
 *
 * @returns the paths whole here now, and those that aren't (offline, or not asked once stopped)
 */
async function askQueue(paths: readonly string[], watch: DownloadWatch = {}): Promise<{ here: Set<string>; notHere: string[] }> {
	const here = new Set<string>()
	const notHere: string[] = []
	for (const [i, path] of paths.entries()) {
		if (watch.cancelled?.()) {
			notHere.push(...paths.slice(i))
			break
		}
		const whole = await downloadQueued(path).catch((error: unknown) => {
			// RECOVER as "not here": the file stays owed, and is listed, rather than the page tool failing.
			console.error(`[Oxidian] PDF tools: ${path} couldn’t be downloaded`, error)
			return false
		})
		if (whole) here.add(path)
		else notHere.push(path)
		watch.progress?.(i + 1, paths.length)
	}
	return { here, notHere }
}

/** A page change as it is recorded for the notes that owe it (paths, not files). */
const recorded = (change: PageChange): Omit<PendingChange, 'id'> => ({
	pdf: change.pdf.path,
	remap: [...change.remap],
	...(change.newFiles ? { newFiles: change.newFiles.map((path) => path ?? null) } : {}),
	...(change.wholeFile !== undefined ? { wholeFile: change.wholeFile } : {})
})

/** Drops what's owed by notes no longer in the vault (deleted, or renamed while Oxidian wasn't running). */
const pendingNow = (app: App) => updatePending(app, (state) => withoutGone(state, (path) => !!app.vault.getAbstractFileByPath(path)))

/**
 * Asks every place PDF links live to rewrite its links to `pdf` after its pages changed, and shows one
 * notice with the count, the links whose page was deleted, and *Undo link changes*.
 *
 * Notes and canvases sync keeps on demand are downloaded first, up to `keptOnDemandCap`. The rest, those
 * that can't be downloaded, and those still owed an earlier change are left whole; this change is recorded as
 * owed by them, and the notice offers *Download and check them*.
 *
 * @param notify - the notice and whether it offers *Undo link changes*; false shows none (tests and
 *   batch callers collect the result instead)
 * @example await followPageChanges(app, { pdf, remap: [1, 2, null, 3] })
 */
export async function followPageChanges(app: App, change: PageChange, notify: { undo: boolean } | false = { undo: true }): Promise<FollowResult> {
	const owed = pendingPaths(pendingNow(app))
	const kept = await keptOnDemand(app, new Set(owed))
	const suspects = await askQueue(kept.suspect)
	const held = await askQueue(kept.held.slice(0, keptOnDemandCap))
	const left = [...suspects.notHere, ...held.notHere, ...kept.held.slice(keptOnDemandCap)]
	// Recorded before any holder runs: a note left whole owes this change even if the app stops part way.
	updatePending(app, (state) => withChange(state, recorded(change), left))
	const skipped = [...owed, ...left].sort()
	const context = followContext(app, change, new Set([...suspects.here, ...held.here]), { except: new Set(skipped) })
	const result = resultOf(app, [await runHolders(context)], skipped, notify)
	if (notify) showFollowNotice(app, change.pdf.name, result, notify.undo)
	return result
}

/** What every holder did in one pass. */
interface HolderRun {
	results: HolderResult[]
	/** Holders that failed, by label. */
	failed: string[]
}

/** Runs every holder over one pass. */
async function runHolders(context: FollowContext): Promise<HolderRun> {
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
	return { results, failed }
}

/**
 * What one or more passes did, as one result.
 *
 * @param unchecked - notes kept on demand that are still owed a change
 * @param notify - what `checkUnchecked` does by default
 */
function resultOf(app: App, runs: HolderRun[], unchecked: string[], notify: { undo: boolean } | false): FollowResult {
	const results = runs.flatMap((run) => run.results)
	return {
		changed: results.reduce((sum, r) => sum + r.changed, 0),
		files: results.reduce((sum, r) => sum + r.files, 0),
		problems: results.flatMap((r) => r.problems),
		failed: [...runs.flatMap((run) => run.failed), ...results.flatMap((r) => r.failed ?? [])],
		unchecked,
		async undo() {
			// Last changed, first put back: a file two holders (or two changes) edited returns through each in reverse.
			for (const r of [...results].reverse()) await r.undo()
		},
		checkUnchecked: (notifyLater = notify) => checkPendingNotes(app, { paths: unchecked, notify: notifyLater })
	}
}

/** What `checkPendingNotes` is asked to do. */
export interface PendingCheckOptions extends DownloadWatch {
	/** The notes to check; every note owed something when left out. */
	paths?: readonly string[]
	/** As `followPageChanges`'s. */
	notify?: { undo: boolean } | false
}

/**
 * Downloads notes kept on demand that are owed page changes, and applies to each what it owes, in the order
 * the changes were made: each change runs over the notes that owe it alone (`FollowScope.only`), so nothing
 * followed before moves again. Notes that can't be downloaded stay owed, and are listed.
 *
 * @returns what the passes did; `unchecked` holds the notes still owed something
 */
export function checkPendingNotes(app: App, options: PendingCheckOptions = {}): Promise<FollowResult> {
	const run = checking.then(() => checkNow(app, options))
	// Only the order is kept here; the caller gets `run`'s own failure.
	checking = run.then(
		() => undefined,
		() => undefined
	)
	return run
}

/** The check running now, if any: checks run one after another, as two at once would both apply what the same notes owe. */
let checking: Promise<void> = Promise.resolve()

/** One check (`checkPendingNotes`), once any before it has finished. */
async function checkNow(app: App, options: PendingCheckOptions): Promise<FollowResult> {
	const notify = options.notify ?? { undo: true }
	const state = pendingNow(app)
	const targets = (options.paths ?? pendingPaths(state)).filter((path) => path in state.notes)
	const { here, notHere } = await askQueue(targets, options)
	const runs: HolderRun[] = []
	const names = new Set<string>()
	for (const change of state.changes) {
		const owing = new Set([...here].filter((path) => state.notes[path] <= change.id))
		if (!owing.size) continue
		const pdf = app.vault.getFileByPath(change.pdf)
		// A PDF deleted since: no link can name it now, so nothing of this change can be followed.
		if (!pdf) continue
		names.add(pdf.name)
		const page: PageChange = { pdf, remap: change.remap, ...(change.newFiles ? { newFiles: change.newFiles } : {}), ...(change.wholeFile !== undefined ? { wholeFile: change.wholeFile } : {}) }
		runs.push(await runHolders(followContext(app, page, here, { only: owing })))
	}
	// Only through the changes applied: one a page tool made meanwhile is still owed.
	const last = state.changes.at(-1)?.id ?? 0
	const after = updatePending(app, (now) => settled(now, here, last))
	const result = resultOf(app, runs, notHere.filter((path) => path in after.notes), notify)
	if (!notify) return result
	if (!here.size && notHere.length) new Notice(`Couldn’t download ${countOf(notHere)} kept on demand (offline?). ${notHere.length === 1 ? 'It still waits' : 'They still wait'} to follow the page changes: try again with “Check notes kept on demand”.`, 0)
	else showFollowNotice(app, names.size === 1 ? [...names][0] : null, result, notify.undo)
	return result
}

/** "3 notes", or "3 files" when any is a canvas. */
function countOf(paths: readonly string[]): string {
	const noun = paths.every((path) => path.endsWith('.md')) ? 'note' : 'file'
	return `${paths.length} ${noun}${paths.length === 1 ? '' : 's'}`
}

/**
 * The notice's sentences, without the DOM: tested, and shared by the notice and its undo.
 *
 * @param pdfName - the PDF the links lead to; null when they lead to several (a check of notes kept on demand)
 */
export function followSummary(
	pdfName: string | null,
	result: Pick<FollowResult, 'changed' | 'files' | 'problems' | 'failed'> & { unchecked?: readonly string[] }
): { headline: string; problemsLine?: string; failedLine?: string; uncheckedLine?: string } | null {
	const unchecked = result.unchecked ?? []
	if (!result.changed && !result.problems.length && !result.failed.length && !unchecked.length) return null
	const links = (n: number) => `${n} ${n === 1 ? 'link' : 'links'}`
	const to = pdfName ? ` to ${pdfName}` : ''
	const headline = result.changed ? `Updated ${links(result.changed)}${to} in ${result.files} ${result.files === 1 ? 'place' : 'places'}.` : `No links${to} needed updating.`
	const deleted = result.problems.filter((p) => p.status === 'deleted').length
	const partly = result.problems.length - deleted
	const parts: string[] = []
	if (deleted) parts.push(`${links(deleted)} pointed at deleted pages and ${deleted === 1 ? 'was' : 'were'} left as ${deleted === 1 ? 'it was' : 'they were'}`)
	if (partly) parts.push(`${links(partly)} could only partly follow`)
	return {
		headline,
		...(parts.length ? { problemsLine: `${parts.join('; ')}:` } : {}),
		...(result.failed.length ? { failedLine: `Links in ${result.failed.join(', ')} couldn’t be checked; see the developer console.` } : {}),
		...(unchecked.length ? { uncheckedLine: `${countOf(unchecked)} kept on demand on this device ${unchecked.length === 1 ? 'wasn’t' : 'weren’t'} checked:` } : {})
	}
}

/** The most problem links (or unchecked files) the notice lists by name; the rest are counted. */
const listedProblems = 8

/** Lists items under a notice line, the first few by name and the rest counted. */
function listInto(el: HTMLElement, items: readonly string[]) {
	const list = el.createEl('ul', { cls: 'oxidian-pdf-tools-notice-list' })
	for (const item of items.slice(0, listedProblems)) list.createEl('li', { text: item })
	if (items.length > listedProblems) list.createEl('li', { text: `and ${items.length - listedProblems} more` })
}

/**
 * How long the notice stays: until it's clicked while it lists problems, failures or notes still owed a
 * change (those need the person, and its button is the way to follow them), else 15 seconds.
 */
export const noticeDuration = (result: Pick<FollowResult, 'problems' | 'failed' | 'unchecked'>) => (result.problems.length || result.failed.length || result.unchecked.length ? 0 : 15_000)

/**
 * Fills the notice for a followed change: the summary, the lists, *Download and check them* when notes
 * kept on demand were left, and *Undo link changes*.
 *
 * @param hide - hides the notice (a button's click does, before acting)
 */
export function fillFollowNotice(el: HTMLElement, app: App, pdfName: string | null, result: FollowResult, undoable: boolean, hide: () => void): boolean {
	const summary = followSummary(pdfName, result)
	if (!summary) return false
	el.createDiv({ text: summary.headline })
	if (summary.problemsLine) {
		el.createDiv({ text: summary.problemsLine })
		listInto(el, result.problems.map((problem) => `${problem.text} (${problem.where})`))
	}
	if (summary.failedLine) el.createDiv({ text: summary.failedLine })
	if (summary.uncheckedLine) {
		el.createDiv({ text: summary.uncheckedLine })
		listInto(el, result.unchecked)
		const check = el.createEl('button', { text: result.unchecked.length === 1 ? 'Download and check it' : 'Download and check them' })
		check.addEventListener('click', (event) => {
			event.stopPropagation()
			hide()
			void import('./pending-check-ui')
				.then((ui) => ui.startPendingCheck(app, { paths: result.unchecked, undo: undoable }))
				.catch((error: unknown) => {
					console.error('[Oxidian] PDF tools: checking links in notes kept on demand failed', error)
					new Notice('Links in the notes kept on demand couldn’t be checked; see the developer console.')
				})
		})
	}
	if (result.changed && undoable) {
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
function showFollowNotice(app: App, pdfName: string | null, result: FollowResult, undoable: boolean) {
	let notice: Notice | undefined
	const el = createEl('div')
	if (!fillFollowNotice(el, app, pdfName, result, undoable, () => notice?.hide())) return
	const message = el.ownerDocument.createDocumentFragment()
	message.append(el)
	notice = new Notice(message, noticeDuration(result))
}
