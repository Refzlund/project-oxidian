/*
	──────────────────────────────
	     What each tool's button does
	──────────────────────────────
	The work behind each dialog's action: read the options the dialog already checked, run the tool on
	the bytes (`engine.ts`), and put the result in the vault (`apply.ts`), with one notice saying what
	happened. Dialogs call these and show their errors; nothing here knows about the dialog's markup.

	→ KEY: a protected PDF's result keeps its password unless the person removes it on purpose (*Remove
	  password*): every action goes through `passwordChoice` with `keep` true.
	→ KEY: Apply (in place) is only offered for what `checkInPlace` allowed; these functions trust that.
*/

import { Notice, type App, type TFile } from 'obsidian'
import { pdfToMarkdown, type AnnotationsInput } from '../convert/markdown'
import { emptyCompanion } from '../core/companion'
import { placedAnnotations } from '../embed/layers'
import { isShownHighlight, type Companion, type HighlightAnnotation, type PageNumber, type UserRect } from '../core/types'
import type { Preset } from '../write/compress'
import type { PasswordOptions } from '../write/encrypt'
import type { OrganiseStep, PageChoice, PageNumberOptions, SplitPlan, WatermarkOptions } from '../write/pages'
import { applyInPlace, linksMove, retireOriginal, saveNewPdf, type CompanionChange, type CompanionPlan, type RewriteOutput } from './apply'
import { takeCrops, withCropsKept } from './companion-ops'

import { firstCover, retireBlockers } from './retire'
import { prepareKeptNotes } from './kept-on-demand'
import { holdingPdfs } from './pdf-lock'
import { runChanges } from './text-runs'
import { joinFollowed, showFollowNotice, type FollowResult } from './links'
import type { PageMap } from './map'
import { mainPart } from '../core/companion-parts'
import * as engine from './engine'
import { paintMovedParts, storedAnnotations } from './annotation-painter'
import { extractPdf, maxPictures, savedOnce, type ExtractedPdf, type ReadScan, type SavePicture } from './markdown-extract'
import { derivedBase, extractBase, outputLabels, pageImageBase, pathParts, splitPartBase } from './naming'
import { formatSize } from './options'
import { canvasBytes, keptTexts, openPreview, renderPage } from './pdfjs-pages'
import { markdownComments } from './markdown-comments'
import { pictureShown, withMovedParts } from './markdown-pieces'
import { canvasReencoder } from './reencode'
import type { InputPdf } from './session.svelte'
import { besideOf, ensureFolder, freePath, openResult, readCompanion, sha256Hex, writeNewFile } from './vault-io'
import { loadPdfLib, pageGeometry, readLiberationSans } from '../render/pdfjs'
import { ocrAvailable } from '../ocr/assets'
import { placeWords, textItemsOf } from '../ocr/placement'
import { pageHasText, pagePicture, settingLanguages, startOcr, type OcrSession } from '../ocr/run'
import { makeSearchable, type SearchableResult } from '../ocr/searchable'
import { OcrUnavailable } from '../ocr/download'
import type { PdfDocument } from '../render/pdfjs-types'
import { textNotes } from '../save/copy-choices'
import type { WrittenTexts } from '../save/copy-deps'
import type { TextElement } from '../text-values/shown'

/** The passwords a result of `input` is written with: kept, as the original had them. */
const keep = (input: InputPdf) => engine.passwordChoice(input.encryption.encrypted, input.passwords, true)

/** Shows what the writer noted about a result, when it noted anything (a page whose content it couldn't read, and so kept whole). */
function showWriterNotes(name: string, result: { notes?: readonly string[] }) {
	if (result.notes?.length) new Notice(`${name}: ${result.notes.join(' ')}`, 15_000)
}

/** Where a page tool's result goes: in place of the original, or a new file next to it. */
export type PagesTarget = 'apply' | 'new'

/**
 * Puts a page tool's output in place of its input, holding the PDF so no other page tool changes it meanwhile.
 * When links move (pages, or the text runs `selection=` counts), the notes kept on demand are dealt with
 * first, before anything is written: it may ask, or be cancelled.
 */
function rewriteInPlace(app: App, input: InputPdf, output: RewriteOutput, companionChange?: CompanionChange): Promise<unknown> {
	return holdingPdfs([input.file], async () => {
		const kept = linksMove(output) ? await prepareKeptNotes(app, input.file.name) : undefined
		return applyInPlace(app, input.file, input.bytes, output, companionChange, kept)
	})
}

/**
 * Writes a page tool's output in place or as a new file, and says so.
 * @param runs - for a crop in place: the text runs it renumbered (`text-runs.ts`)
 */
async function finishPages(app: App, input: InputPdf, output: engine.PagesOutput, pages: number, target: PagesTarget, label: string, companionChange?: CompanionChange, runs?: RewriteOutput['runs']): Promise<void> {
	showWriterNotes(input.file.name, output)
	if (target === 'apply') {
		await rewriteInPlace(app, input, { ...output, pages, ...(runs ? { runs } : {}) }, companionChange)
		new Notice(`Changed ${input.file.name}. Its old version is in the trash.`)
		return
	}
	const { folder, base } = besideOf(input.file)
	const file = await saveNewPdf(app, { folder, base: derivedBase(base, label), bytes: output.bytes, pages }, { kind: 'pages', sources: [{ file: input.file, map: output.map }] }, true, companionChange)
	new Notice(`Saved ${file.name}.`)
}

/** *Organise pages*: the steps applied, in place or as a new file. */
export async function organiseAction(app: App, input: InputPdf, steps: OrganiseStep[], pageCount: number, target: PagesTarget): Promise<void> {
	const output = await engine.organise(input.bytes, steps, keep(input))
	await finishPages(app, input, output, pageCount, target, outputLabels.organise)
}

/** *Rotate pages*. */
export async function rotateAction(app: App, input: InputPdf, pages: PageNumber[], by: 90 | 180 | 270, target: PagesTarget): Promise<void> {
	const output = await engine.rotate(input.bytes, pages, by, keep(input))
	await finishPages(app, input, output, input.pages, target, outputLabels.rotate)
}

/**
 * *Crop*: the boxes from before it kept in the companion note for *Remove crop*, in place or on the new file.
 * In place, `selection=` links (and highlights' stored selections) to text after any it hides follow their text.
 */
export async function cropAction(app: App, input: InputPdf, pages: PageChoice, box: UserRect, target: PagesTarget): Promise<void> {
	const output = await engine.crop(input.bytes, pages, box, keep(input))
	const runs = target === 'apply' ? await runChanges(input.bytes, output.bytes, Object.keys(output.previous).map(Number), input.password) : undefined
	await finishPages(app, input, output, input.pages, target, outputLabels.crop, (companion) => withCropsKept(companion ?? emptyCompanion(), output.previous), runs)
}

/** The pages whose box from before a crop is kept, so *Remove crop* can be offered. */
export async function croppedPages(app: App, file: TFile): Promise<PageNumber[]> {
	const { companion } = await readCompanion(app, file.path)
	return Object.keys(companion?.header.crops ?? {}).map(Number)
}

/** *Remove crop*: the kept boxes put back, in place; `selection=` links follow the text it shows again. */
export async function removeCropAction(app: App, input: InputPdf, pages?: PageNumber[]): Promise<void> {
	const { companion } = await readCompanion(app, input.file.path)
	if (!companion) throw new Error('This PDF has no crop to remove.')
	const { restore } = takeCrops(companion, pages)
	if (!Object.keys(restore).length) throw new Error('None of these pages was cropped here.')
	const output = await engine.removeCrop(input.bytes, restore, keep(input))
	showWriterNotes(input.file.name, output)
	const runs = await runChanges(input.bytes, output.bytes, Object.keys(restore).map(Number), input.password)
	await rewriteInPlace(app, input, { ...output, pages: input.pages, ...(runs ? { runs } : {}) }, (current) => (current ? takeCrops(current, pages).companion : current))
	new Notice(`Removed the crop from ${Object.keys(restore).length === 1 ? 'one page' : `${Object.keys(restore).length} pages`} of ${input.file.name}.`)
}

/** Saves a same-pages result next to its input, with its companion note copied. */
async function saveCopy(app: App, input: InputPdf, bytes: Uint8Array, label: string): Promise<TFile> {
	const { folder, base } = besideOf(input.file)
	const plan: CompanionPlan = { kind: 'copy', from: input.file }
	return saveNewPdf(app, { folder, base: derivedBase(base, label), bytes, pages: input.pages }, plan)
}

/** *Page numbers*. */
export async function pageNumbersAction(app: App, input: InputPdf, numbering: PageNumberOptions): Promise<void> {
	const output = await engine.pageNumbers(input.bytes, numbering, keep(input))
	showWriterNotes(input.file.name, output)
	new Notice(`Saved ${(await saveCopy(app, input, output.bytes, outputLabels['page-numbers'])).name}.`)
}

/** *Watermark*. */
export async function watermarkAction(app: App, input: InputPdf, mark: WatermarkOptions): Promise<void> {
	const output = await engine.watermark(input.bytes, mark, keep(input))
	showWriterNotes(input.file.name, output)
	new Notice(`Saved ${(await saveCopy(app, input, output.bytes, outputLabels.watermark)).name}.`)
}

/** *Add a password*: a protected copy (an already protected input is opened with its password first). */
export async function addPasswordAction(app: App, input: InputPdf, options: PasswordOptions): Promise<void> {
	const bytes = await engine.protect(input.bytes, options, input.password)
	new Notice(`Saved ${(await saveCopy(app, input, bytes, outputLabels.addPassword)).name}, protected by its new password.`)
}

/** *Remove password*: an open copy. */
export async function removePasswordAction(app: App, input: InputPdf): Promise<void> {
	if (!input.password) throw new Error('This PDF has no password to remove.')
	const bytes = await engine.unprotect(input.bytes, input.password)
	new Notice(`Saved ${(await saveCopy(app, input, bytes, outputLabels.removePassword)).name}, without a password.`)
}

/** What compressing did, for the dialog's before and after. */
export interface CompressOutcome {
	before: number
	after: number
	/** The file written; null when the result wasn't smaller (nothing is written then). */
	file: TFile | null
	reencoded: number
}

/** *Compress*: a smaller copy, never over the original; nothing written when it isn't smaller. */
export async function compressAction(app: App, input: InputPdf, preset: Preset): Promise<CompressOutcome> {
	const result = await engine.compress(input.bytes, preset, canvasReencoder, keep(input))
	if (!result.smaller) {
		new Notice(`${input.file.name} couldn’t be made smaller with this preset, so nothing was saved.`)
		return { before: result.before, after: result.after, file: null, reencoded: result.reencoded }
	}
	const file = await saveCopy(app, input, result.bytes, outputLabels.compress)
	new Notice(`Saved ${file.name}: ${formatSize(result.before)} → ${formatSize(result.after)}.`)
	return { before: result.before, after: result.after, file, reencoded: result.reencoded }
}

/** One file to merge, as the merge dialog holds it. */
export interface MergeEntry {
	input: InputPdf
	/** Pages to take, in order. */
	pages: PageNumber[]
}

/**
 * *Merge*: the files joined into a new one next to the first, their annotations carried along. The
 * merged file takes one input's protection (`engine.mergeProtection`).
 *
 * @param retire - point links at the merged file and move the originals to the trash; refused before
 *   anything is written when an original would lose something (`retire.ts`)
 */
export async function mergeAction(app: App, entries: MergeEntry[], name: string, retire: boolean): Promise<void> {
	const merged = await engine.merge(
		entries.map(({ input, pages }) => ({ bytes: input.bytes, password: input.password, pages, title: input.file.basename })),
		engine.mergeProtection(entries.map((entry) => entry.input))
	)
	const { bytes, maps } = merged
	const originals = originalsOf(entries, maps)
	const pages = entries.reduce((sum, entry) => sum + entry.pages.length, 0)
	const { folder } = besideOf(entries[0].input.file)
	/** Writes the merged file next to the first original. */
	const save = () => {
		showWriterNotes(name, merged)
		return saveNewPdf(app, { folder, base: name, bytes, pages }, { kind: 'pages', sources: entries.map((entry, i) => ({ file: entry.input.file, map: maps[i] })) })
	}
	if (!retire) {
		new Notice(`Saved ${(await save()).name}.`)
		return
	}
	await refuseLossyRetire(app, originals, 'Trash the originals')
	await holdingPdfs(
		originals.map((original) => original.file),
		async () => {
			// Before anything is written: the notes kept on demand whose links follow the originals (it may ask, or cancel).
			const keptNotes = await prepareKeptNotes(app, originals.map((original) => original.file.name).join(', '))
			const file = await save()
			const outcomes: RetireOutcome[] = []
			for (const { file: original, bytes: before, map } of originals) {
				outcomes.push({ name: original.name, ...(await retireOriginal(app, original, before, map, map.map((page) => (page === null ? null : file.path)), keptNotes)) })
			}
			showRetireNotice(originals.length === 1 ? originals[0].file.name : null, outcomes, `Saved ${file.name}.`, 'it', 'merged')
		}
	)
}

/** What retiring one original did, by its name. */
interface RetireOutcome {
	name: string
	/** What following its links did; null when they weren't followed (it changed since it was read). */
	followed: FollowResult | null
	retired: boolean
}

/**
 * The one notice of a merge or split that trashes its originals: what it did, what became of each original,
 * and what the links did (`showFollowNotice`, without *Undo link changes*: undoing would point links at a file
 * in the trash).
 *
 * @param pdfName - the original the links lead to; null for several
 * @param said - what the tool did: `Saved Merged.pdf.`
 * @param target - how the sentence names the new files: `it`, `the parts`
 * @param verb - what was done to the originals: `merged`, `split`
 */
function showRetireNotice(pdfName: string | null, outcomes: readonly RetireOutcome[], said: string, target: string, verb: string): void {
	const followed = outcomes.flatMap((outcome) => (outcome.followed ? [outcome.followed] : []))
	const links = joinFollowed(followed)
	const lead = `${said} ${retireSentence(outcomes, target, verb, links)}`
	// Not one original's links were looked at: a summary of none would say they needed no update.
	if (!followed.length) new Notice(lead, 0)
	else showFollowNotice(pdfName, links, { undo: false, lead })
}

/**
 * What the notice says about trashing originals: done, or which were kept and why: one changed since it was
 * read (its links stay with it), notes kept on demand weren't downloaded (the notice names them), or links
 * somewhere couldn't be checked.
 *
 * @param target - how the sentence names the new files: `it`, `the parts`
 * @param verb - what was done to the originals: `merged`, `split`
 * @param links - what following the links did, for why
 */
function retireSentence(outcomes: readonly RetireOutcome[], target: string, verb: string, links: Pick<FollowResult, 'unchecked'>): string {
	const changed = outcomes.filter((outcome) => !outcome.followed).map((outcome) => outcome.name)
	const kept = outcomes.filter((outcome) => outcome.followed && !outcome.retired).map((outcome) => outcome.name)
	if (!changed.length && !kept.length) return `${outcomes.length === 1 ? 'The original is' : 'The originals are'} in the trash, and links point at ${target}.`
	const sentences: string[] = []
	if (changed.length) {
		const one = changed.length === 1
		sentences.push(`${changed.join(', ')} changed since ${one ? 'it was' : 'they were'} ${verb}, so ${one ? 'it was' : 'they were'} kept, and links still point at ${one ? 'it' : 'them'}.`)
	}
	if (kept.length) {
		const them = kept.length === 1 ? 'it' : 'them'
		const why = links.unchecked.length ? `links to ${them} in notes kept on demand weren’t updated, and would point at a file in the trash` : `some links to ${them} couldn’t be checked`
		sentences.push(`${kept.join(', ')} ${kept.length === 1 ? 'was' : 'were'} kept, not trashed: ${why}.`)
	}
	return sentences.join(' ')
}

/**
 * Each original of a merge once, however often it was added, with the bytes the merge read and one map: its
 * pages follow to where they first went.
 */
function originalsOf(entries: readonly MergeEntry[], maps: readonly PageMap[]): { file: TFile; bytes: Uint8Array; map: PageMap }[] {
	const byPath = new Map<string, { file: TFile; bytes: Uint8Array; pages: number; maps: PageMap[] }>()
	for (const [i, { input }] of entries.entries()) {
		const original = byPath.get(input.file.path) ?? { file: input.file, bytes: input.bytes, pages: input.pages, maps: [] }
		original.maps.push(maps[i])
		byPath.set(input.file.path, original)
	}
	return [...byPath.values()].map(({ file, bytes, pages, maps }) => ({ file, bytes, map: firstCover(maps, pages) }))
}

/**
 * Throws, before anything is written, when an original can't go to the trash without losing something.
 *
 * @param toggle - the dialog's toggle, which the message says to turn off
 */
async function refuseLossyRetire(app: App, originals: readonly { file: TFile; map: PageMap }[], toggle: string): Promise<void> {
	const blockers: string[] = []
	for (const { file, map } of originals) {
		const { text, notes } = await readCompanion(app, file.path)
		blockers.push(...retireBlockers(file.name, map, text, [...notes].flatMap(([key, note]) => (key === mainPart ? [] : [note.text]))))
	}
	if (blockers.length) throw new Error(`${blockers.join(' ')} Nothing was written. Turn off “${toggle}” to keep ${originals.length === 1 ? 'it' : 'them'}.`)
}

/**
 * *Split*: each part a new file next to the original, with its annotations; the first one opens.
 *
 * @param retire - point links at the parts and move the original to the trash; refused before anything
 *   is written when it would lose something (`retire.ts`)
 */
export async function splitAction(app: App, input: InputPdf, plan: SplitPlan, retire: boolean): Promise<void> {
	const parts = await engine.split(input.bytes, plan, keep(input))
	// Each page follows to the first part that holds it.
	const map = firstCover(parts.map((part) => part.map), input.pages)
	const partOf = map.map((_, old) => parts.findIndex((part) => part.map[old] != null))
	const { folder, base } = besideOf(input.file)
	/** Writes the parts next to the original; the first one opens. */
	const save = async () => {
		for (const part of parts) showWriterNotes(input.file.name, part)
		const files: TFile[] = []
		for (const [i, part] of parts.entries()) {
			files.push(await saveNewPdf(app, { folder, base: splitPartBase(base, i + 1, part.title), bytes: part.bytes, pages: part.pages.length }, { kind: 'pages', sources: [{ file: input.file, map: part.map }] }, i === 0))
		}
		return files
	}
	const saidOf = (files: readonly TFile[]) => `Split ${input.file.name} into ${files.length} ${files.length === 1 ? 'file' : 'files'}.`
	if (!retire) {
		new Notice(saidOf(await save()))
		return
	}
	await refuseLossyRetire(app, [{ file: input.file, map }], 'Trash the original')
	await holdingPdfs([input.file], async () => {
		// Before anything is written: the notes kept on demand whose links follow the original (it may ask, or cancel).
		const keptNotes = await prepareKeptNotes(app, input.file.name)
		const files = await save()
		const outcome = await retireOriginal(app, input.file, input.bytes, map, partOf.map((i) => (i < 0 ? null : files[i].path)), keptNotes)
		showRetireNotice(input.file.name, [{ name: input.file.name, ...outcome }], saidOf(files), 'the parts', 'split')
	})
}

/**
 * *Extract to a new PDF* (the view's page menu): the pages, in order, as a new PDF next to the original
 * with their annotations, which then opens (`saveNewPdf`); the original is left as it is.
 *
 * @param pages - 1-based, as the PDF has them now
 * @returns the new file
 */
export async function extractAction(app: App, input: InputPdf, pages: readonly PageNumber[]): Promise<TFile> {
	const [part] = await engine.split(input.bytes, { kind: 'ranges', ranges: [[...pages]] }, keep(input))
	if (!part) throw new Error(`${input.file.name} has none of those pages`)
	showWriterNotes(input.file.name, part)
	const { folder, base } = besideOf(input.file)
	const file = await saveNewPdf(app, { folder, base: extractBase(base, pages), bytes: part.bytes, pages: part.pages.length }, { kind: 'pages', sources: [{ file: input.file, map: part.map }] })
	new Notice(`Saved ${file.name}.`)
	return file
}

/** What *PDF to images* writes. */
export interface ImagesOptions {
	pages: PageNumber[]
	format: 'png' | 'jpeg'
	dpi: number
	annotations: boolean
}

/**
 * *PDF to images*: each page a picture in a new folder next to the PDF (`Paper p3.png`); the first one opens.
 * @throws NotesNotHere, before any picture is written, when the annotations are asked for and a note of them
 *   isn't on this device and can't be downloaded
 */
export async function imagesAction(app: App, input: InputPdf, options: ImagesOptions, progress: (text: string) => void): Promise<TFile[]> {
	// Every note whole here first, and every page drawn from them: a page drawn as a preview is reads what is
	// downloaded (`annotation-painter.ts`), and pictures written without some annotations say nothing.
	const companion = options.annotations ? (await readCompanion(app, input.file.path)).companion : null
	const annotations = companion ? placedAnnotations(companion) : []
	const { folder, base } = besideOf(input.file)
	// The folder is made with the first picture (`writeNewFile`), so a run that fails first leaves nothing.
	const target = freePath(app, folder, `${base} (pages)`, '')
	const preview = await openPreview(input.bytes, input.password)
	const files: TFile[] = []
	const texts: WrittenTexts = { notReady: new Set(), fromOtherNotes: false }
	try {
		const shown = await keptTexts(preview.doc, input.file.path, annotations, options.pages)
		/** What a text says in the picture of a page, noted for what is said of the pictures. */
		const written = (page: PageNumber) => (element: TextElement) => {
			const { text, ready, fromOtherNotes } = shown!(element)
			if (!ready) texts.notReady.add(page)
			texts.fromOtherNotes ||= fromOtherNotes
			return text
		}
		for (const [i, page] of options.pages.entries()) {
			progress(`Page ${page} (${i + 1} of ${options.pages.length})`)
			const { canvas } = await renderPage(preview.doc, page, { scale: options.dpi / 72, annotations: options.annotations, path: input.file.path, ...(shown ? { marks: { annotations, text: written(page) } } : {}) })
			const bytes = await canvasBytes(canvas, options.format === 'png' ? 'image/png' : 'image/jpeg', 0.92)
			files.push(await writeNewFile(app, target, pageImageBase(base, page, input.pages), options.format === 'png' ? 'png' : 'jpg', bytes))
		}
	} finally {
		preview.close()
	}
	const notes = textNotes('pictures', texts)
	new Notice([`Saved ${files.length} ${files.length === 1 ? 'picture' : 'pictures'} in ${pathParts(target).base}.`, ...notes].join('\n'), notes.length ? 15_000 : undefined)
	// Results open, as every tool's do (design → PDF tools): the first picture, the rest a click away in its folder.
	if (files[0]) openResult(app, files[0])
	return files
}

/** What *PDF to Markdown* includes. */
export interface MarkdownChoices {
	/** A `p. N` link back to the PDF at each page. */
	pageLinks: boolean
	/** Pictures saved as attachments and embedded. */
	pictures: boolean
	/** The companion note's highlights, as quote callouts with their links. */
	highlights: boolean
	/** The comment threads, with their replies, under the highlight or text they're on, or on their page. */
	comments: boolean
	/** Read the text of pages that have none (scans) with OCR, when OCR is available; otherwise they are pictures. */
	recognise: boolean
}

/** Pictures in a note are rendered at this resolution: sharp on screen, not huge. */
const pictureDpi = 150

/**
 * *PDF to Markdown*: a new note next to the PDF, opened.
 * @throws NotesNotHere, before the PDF is read or any picture saved, when highlights or comments are asked for
 *   and a note holding them isn't on this device and can't be downloaded
 */
export async function markdownAction(app: App, input: InputPdf, choices: MarkdownChoices, progress: (text: string) => void): Promise<TFile> {
	const annotations = await markdownAnnotations(app, input.file, choices)
	// (For the parts of pages moved elsewhere: the note says what the pages show, whatever else was chosen.)
	const onPages = await storedAnnotations(app, input.file.path)
	const { folder, base } = besideOf(input.file)
	const notePath = freePath(app, folder, base, 'md')
	const lib = await loadPdfLib()
	const preview = await openPreview(input.bytes, input.password)
	// OCR starts at the first page without text, if any; `finally` stops it once it has started.
	const scans = choices.recognise && ocrAvailable() ? scanReader(app, preview.doc, progress) : undefined
	try {
		// Pictures with the same bytes are written once (`savedOnce`).
		const write = savedOnce(async (bytes, name) => {
			// Placed for the PDF, which sits where the note will: the note doesn't exist yet, and Obsidian
			// places an attachment by its source file's folder.
			const path = await app.fileManager.getAvailablePathForAttachment(name, input.file.path)
			await ensureFolder(app, pathParts(path).folder)
			const file = await app.vault.createBinary(path, bytes.slice().buffer as ArrayBuffer)
			return app.metadataCache.fileToLinktext(file, notePath, false)
		}, sha256Hex)
		// Each page is rendered once, however many pictures are cropped from it (they come page by page).
		let rendered: { page: number; result: ReturnType<typeof renderPage> } | null = null
		const savePicture: SavePicture = async (page, rect, index) => {
			if (rect && !pictureShown(page, rect, onPages)) return null
			if (rendered?.page !== page) rendered = { page, result: renderPage(preview.doc, page, { scale: pictureDpi / 72, turn: 0, annotations: false }) }
			const { canvas: whole, viewport } = await rendered.result
			const canvas = rect ? cropCanvas(whole, viewport.convertToViewportRectangle(rect)) : whole
			// (A page saved whole is its only picture, so painting on it changes no other.)
			const context = rect ? null : whole.getContext('2d')
			if (context) await paintMovedParts(context, onPages, { page, viewport, doc: preview.doc })
			const bytes = await canvasBytes(canvas, rect ? 'image/png' : 'image/jpeg', 0.85)
			return write(bytes, `${base} p${page}${rect ? ` ${index + 1}` : ''}.${rect ? 'png' : 'jpg'}`)
		}
		const extracted = await extractPdf(preview.doc, lib.OPS, choices.pictures ? savePicture : undefined, (page, of) => progress(`Reading page ${page} of ${of}`), scans?.read)
		const file = app.metadataCache.fileToLinktext(input.file, notePath, false)
		const text = pdfToMarkdown(withMovedParts(extracted.pages, onPages), { file, pageLinks: choices.pageLinks, fonts: extracted.fonts, ...(annotations ? { annotations } : {}) })
		const note = await app.vault.create(notePath, text)
		openResult(app, note)
		new Notice(markdownOutcome(note.name, extracted, scans?.problem()), extracted.recognised.length ? 10_000 : undefined)
		return note
	} finally {
		preview.close()
		// A session that failed to start already failed the run (`scanReader`): only a started one is stopped.
		await scans?.session?.then((session) => session?.stop(), () => undefined)
	}
}

/**
 * What *PDF to Markdown* says when the note is saved: the scanned pages read, those that stay pictures, and the
 * pictures left out (past `maxPictures`).
 * @param problem - why text recognition couldn't run, if it couldn't
 */
export function markdownOutcome(name: string, extracted: Pick<ExtractedPdf, 'textless' | 'recognised' | 'picturesLeftOut' | 'pagePicturesLeftOut'>, problem: string | undefined): string {
	const parts = [`Saved ${name}.`]
	const read = extracted.recognised.length
	if (read) parts.push(`The text of ${read === 1 ? 'one scanned page was' : `${read} scanned pages was`} read by text recognition; check it against the PDF.`)
	const scans = extracted.textless.length - extracted.pagePicturesLeftOut
	if (scans) parts.push(`${scans === 1 ? 'One page has' : `${scans} pages have`} no text and ${scans === 1 ? 'is' : 'are'} included as ${scans === 1 ? 'a picture' : 'pictures'}${problem ? ` (${problem})` : ''}.`)
	const pages = extracted.pagePicturesLeftOut
	if (pages) parts.push(`${pages === 1 ? 'One more page without text was' : `${pages} more pages without text were`} left out: a note keeps at most ${maxPictures.wholePages} page pictures.`)
	const left = extracted.picturesLeftOut
	if (left) parts.push(`${left === 1 ? 'One picture was' : `${left} pictures were`} left out: a note keeps at most ${maxPictures.perPage} a page and ${maxPictures.perPdf} in all.`)
	return parts.join(' ')
}

/**
 * Reads scanned pages for *PDF to Markdown*: OCR starts at the first page without text, so a PDF with
 * none never downloads or starts it.
 *
 * @returns the reader, the session once started (to stop it), and why OCR couldn't run, if it couldn't
 */
function scanReader(app: App, doc: PdfDocument, progress: (text: string) => void) {
	let session: Promise<OcrSession | null> | undefined
	let problem: string | undefined
	const read: ReadScan = async (page) => {
		// Offline, or not the pinned files: the scans come in as pictures and the notice says why.
		session ??= startOcr(app, settingLanguages(), progress).catch((error: unknown) => {
			if (!(error instanceof OcrUnavailable)) throw error
			problem = error.message
			return null
		})
		const started = await session
		if (!started) return []
		const picture = await pagePicture(doc, page)
		const words = await started.recognise(picture.png)
		return textItemsOf(placeWords(words, picture, pageGeometry(await doc.getPage(page))))
	}
	return {
		read,
		get session() {
			return session
		},
		problem: () => problem
	}
}

/**
 * What *PDF to Markdown* writes at the end of the note, as chosen: the companion note's highlights, and its comment
 * threads where their pins are (`markdown-comments.ts`), with the text comments on text mark. On the pages they
 * are on now (ones made against an older page numbering brought forward; ones whose page is gone left out).
 *
 * @returns null when neither was chosen, or the note holds none
 * @throws NotesNotHere when either was chosen and a note holding them isn't on this device and can't be downloaded
 */
async function markdownAnnotations(app: App, pdf: TFile, choices: Pick<MarkdownChoices, 'highlights' | 'comments'>): Promise<AnnotationsInput | null> {
	if (!choices.highlights && !choices.comments) return null
	const { companion, text } = await readCompanion(app, pdf.path)
	if (!companion) return null
	const highlights = choices.highlights ? markdownHighlights(companion) : []
	const { comments, passages } = choices.comments ? markdownComments(text, companion) : { comments: [], passages: [] }
	return highlights.length || comments.length ? { highlights: [...highlights, ...passages], comments } : null
}

/**
 * The highlights *PDF to Markdown* writes as callouts: those people see (`isShownHighlight`), never a comment's,
 * on the pages they are on now.
 */
export function markdownHighlights(companion: Companion): HighlightAnnotation[] {
	return placedAnnotations(companion).filter(isShownHighlight)
}

/** A part of a canvas as its own canvas. */
function cropCanvas(source: HTMLCanvasElement, rect: number[]): HTMLCanvasElement {
	const [x1, y1, x2, y2] = rect
	const x = Math.max(0, Math.floor(Math.min(x1, x2)))
	const y = Math.max(0, Math.floor(Math.min(y1, y2)))
	const width = Math.max(1, Math.min(source.width - x, Math.ceil(Math.abs(x2 - x1))))
	const height = Math.max(1, Math.min(source.height - y, Math.ceil(Math.abs(y2 - y1))))
	const canvas = createEl('canvas')
	canvas.width = width
	canvas.height = height
	canvas.getContext('2d')?.drawImage(source, x, y, width, height, 0, 0, width, height)
	return canvas
}

/**
 * Reads the text of a PDF's pages that have none and writes it under them, in a copy: the shared part of
 * *Make searchable* and *Scan to PDF*.
 *
 * @param pages - 1-based; null for every page
 * @param languages - Tesseract codes Oxidian has models for
 * @returns null when the person declined the download (on a metered connection)
 */
async function searchableCopy(app: App, bytes: Uint8Array, pages: PageNumber[] | null, languages: readonly string[], passwords: engine.ToolPasswords, progress: (text: string) => void): Promise<SearchableResult | null> {
	const session = await startOcr(app, languages, progress)
	if (!session) return null
	try {
		const preview = await openPreview(bytes, passwords.password)
		try {
			const doc = preview.doc
			const chosen = pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)
			const deps = { picture: (page: PageNumber) => pagePicture(doc, page), hasText: (page: PageNumber) => pageHasText(doc, page), recognise: session.recognise, progress }
			return await makeSearchable(bytes, chosen, deps, { ...passwords, font: await readLiberationSans() })
		} finally {
			preview.close()
		}
	} finally {
		await session.stop()
	}
}

/** What *Make searchable* says when nothing was written: every page had text, or none showed any. */
function nothingRead(name: string, result: SearchableResult): string {
	if (!result.recognised.length) return `Every chosen page of ${name} already has text, so nothing was saved.`
	return `No text was found on the chosen pages of ${name}, so nothing was saved.`
}

/**
 * *Make searchable*: a copy next to the PDF whose scanned pages carry their text, invisibly, with the
 * companion note copied (`Paper (searchable).pdf`).
 *
 * @returns the copy; null when nothing was written (declined, or nothing to read)
 */
export async function searchableAction(app: App, input: InputPdf, choice: { pages: PageNumber[]; languages: string[] }, progress: (text: string) => void): Promise<TFile | null> {
	const result = await searchableCopy(app, input.bytes, choice.pages, choice.languages, keep(input), progress)
	if (!result) return null
	if (!result.bytes) {
		new Notice(nothingRead(input.file.name, result))
		return null
	}
	showWriterNotes(input.file.name, result)
	const file = await saveCopy(app, input, result.bytes, outputLabels.searchable)
	const read = result.recognised.length
	const kept = result.skipped.length
	new Notice(`Saved ${file.name}: the text of ${read === 1 ? 'one page' : `${read} pages`} was read${kept ? `; ${kept === 1 ? 'one page' : `${kept} pages`} already had text` : ''}.`)
	return file
}

/**
 * *Scan to PDF* with *Make searchable*: the scan's text read and written under its pages, in the
 * *Languages* setting's languages.
 *
 * @returns the searchable scan; the scan as it was when the person declined the download or nothing was read
 */
export async function searchableScan(app: App, bytes: Uint8Array, progress: (text: string) => void): Promise<Uint8Array> {
	const result = await searchableCopy(app, bytes, null, settingLanguages(), {}, progress)
	if (result?.notes.length) new Notice(`Scan: ${result.notes.join(' ')}`, 15_000)
	return result?.bytes ?? bytes
}

/** *Scan to PDF*: the PDF saved in the attachments folder (as for a pasted file) and opened. */
export async function saveScan(app: App, bytes: Uint8Array): Promise<TFile> {
	const stamp = window.moment().format('YYYY-MM-DD HH.mm.ss')
	const path = await app.fileManager.getAvailablePathForAttachment(`Scan ${stamp}.pdf`, app.workspace.getActiveFile()?.path ?? '')
	await ensureFolder(app, pathParts(path).folder)
	const file = await app.vault.createBinary(path, bytes.slice().buffer as ArrayBuffer)
	openResult(app, file)
	new Notice(`Saved ${file.name}.`)
	return file
}
