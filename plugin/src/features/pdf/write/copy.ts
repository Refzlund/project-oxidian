/*
	──────────────────────────────
	      Save a copy with changes
	──────────────────────────────
	The one entry the *Save a copy* and *Save a redacted copy* dialogs (and Print) call: a companion note's
	annotations, chosen by kind, written into a new PDF, editable or flattened, with redactions and cleared
	areas really removed when asked (Docs/PDFs (design).md → Saving a copy, Redact, Clear an area).

	→ KEY: redaction runs FIRST, on the original, through `saveRedactedCopy` (strip, engine, check, boxes);
	  the annotations are written onto its checked output. The other order would have the redaction strip
	  them again (it removes annotations, form fields and outline titles), and its check would be grading
	  our own annotations rather than the original's content.
	→ KEY: so what is written after the check has rules of its own: anything of the person's that lies under a
	  mark, even partly, is left out (`under-marks.ts`), and so is a text box, comment or bookmark that repeats
	  what a mark's phrase says (`repeats`), each with a note; and form values (a redacted copy has no form
	  fields). The finished copy's marked places are then looked at once more, and it's refused when anything
	  was written there. A part of a page moved elsewhere is made from the checked pages, so it holds
	  only what they do; a mark lying over one is applied to the page it's from as well (`planCopy`), and what
	  the part cut off marked letters goes with them (`cut-through.ts`).
	→ KEY: the password choice is the ORIGINAL's and is applied once, at the end: every step in between
	  works on open bytes.
*/

import { isPiece } from '@oxidian/drawing/model'
import { leftOutNote, lookNote, saysLook } from '../core/left-out'
import { markedThroughPiece, placedPieces, type PieceAnnotation } from '../core/pieces'
import type { Annotation, Companion, InkAnnotation, PageNumber } from '../core/types'
import { isPdfKind, isShownHighlight } from '../core/types'
import { companionToExport, exportAnnotations, type ExportComment, type ExportItem, type ExportOptions } from './annotations'
import { cutThrough, pagesOfPartsBeside } from './cut-through'
import { drawingItems, labelId, type DrawingItemDeps } from './drawing-items'
import { applyPasswordChoice, requirePasswordChoice, type PasswordChoice, type Passwords } from './encrypt'
import { readEncryption } from './load'
import { pieceItems } from './pieces'
import { pictureEngine, saveRedactedCopy, type RedactEngine, type RedactionArea } from './redact'
import { squeeze, type RedactionCheck, type RenderArea } from './redact-check'
import type { RenderPage } from './render'
import { addedUnder, itemsUnder, markedPlaces, type Place } from './under-marks'

/*
	──────────────────────────────
	         The choices
	──────────────────────────────
*/

/** *What to include*, by kind (the dialog's checkboxes). */
export interface CopyInclude {
	/** Text highlights, underlines, strikethroughs and squiggles. */
	highlights: boolean
	/** Pen and highlighter strokes. */
	ink: boolean
	/** Rectangles, ellipses, diamonds, lines, arrows, and pictures and other drawn things that aren't snippets. */
	shapes: boolean
	/** Text boxes. */
	text: boolean
	/** The comment threads passed in `CopyOptions.comments`. */
	comments: boolean
	/** Bookmarks, as outline entries. */
	bookmarks: boolean
	/** Placed snippets: elements carrying a `snippet` field (the snippet they were placed from). */
	snippets: boolean
	/** Values typed into the PDF's own form fields. */
	fields: boolean
	/** Cleared areas, painted over or redacted (`CopyOptions.covers`). */
	covers: boolean
	/** Parts of pages moved elsewhere: drawn where they are now, their originals painted over (`pieces.ts`). */
	pieces: boolean
	/** Redaction marks: applied, and the copy checked. */
	redactions: boolean
}

/**
 * The original's password and what becomes of it: kept (the copy encrypted like the original, its limits
 * kept with the owner password), or dropped (the copy opens without one). Needed only for a protected PDF.
 */
export type CopyPassword = { keep: Passwords } | { drop: true; open?: string }

/** How to write the copy. */
export interface CopyOptions {
	include: CopyInclude
	/** Real annotations a reader can edit, or everything drawn into the pages (also what Print uses). */
	mode: 'editable' | 'flatten'
	/** Writing beside a page: grow the page to hold it, or leave it out. */
	outside: 'grow' | 'leave'
	/** Cleared areas: painted in their paper colour (the text stays in the file underneath), or redacted. */
	covers: 'paint' | 'redact'
	password?: CopyPassword
	/** The comment threads on this PDF's pages, from the shared comments system (`include.comments`). */
	comments?: ExportComment[]
	/** Who wrote the annotations (`/T`). */
	author?: string
}

/** What the copy needs from the plugin: drawing, fonts, pictures, and a renderer for redaction. */
export interface CopyDeps extends DrawingItemDeps {
	/** A TrueType font for text (Obsidian's PDF.js Liberation Sans); Helvetica (Latin-1 only) without it. */
	font?: Uint8Array
	/** A picture (PNG) of text the font can't show (`ExportOptions.pictureText`). */
	textPicture?: ExportOptions['pictureText']
	/** Renders a whole page (`pdfjsRenderer`): the picture engine's input. Needed to redact. */
	renderPage?: RenderPage
	/** Renders an area (`pdfjsRenderer`): the check's first part. Needed to redact. */
	renderArea?: RenderArea
	/** The redaction engine; the picture engine over `renderPage` by default. */
	engine?: RedactEngine
}

/** What came of it. */
export interface CopyResult {
	/** The copy; undefined only when a redaction was asked for and the copy failed its check. */
	bytes?: Uint8Array
	/** What wasn't written as it is, in words for the person. */
	notes: string[]
	/** The redaction check's report and the finished copy's comparison, when something was redacted. */
	redactionReport?: { check: RedactionCheck; finishProblems: string[] }
	/** The items planned that aren't in the copy, by id. */
	leftOut: string[]
}

/*
	──────────────────────────────
	   What the companion becomes
	──────────────────────────────
*/

/** The items to write, the areas to redact and their words, and what can't be written as it is. */
export interface CopyPlan {
	items: ExportItem[]
	marks: RedactionArea[]
	phrases: string[]
	/** Where the marks for redaction are seen (`markedPlaces`): nothing of the person's goes there. */
	places: Place[]
	notes: string[]
	/** What `notes` say of each item that is written otherwise than it's seen, by its id: not said of one that isn't in the copy. */
	about: Map<string, string[]>
	/** Each item's description for notes, by id: "Page 3: a text box". */
	described: Map<string, string>
}

/** The include flag a drawing element falls under. */
function flagOf(el: InkAnnotation): keyof CopyInclude {
	if (el.snippet !== undefined) return 'snippets'
	if (isPiece(el)) return 'pieces'
	if (el.type === 'stroke') return 'ink'
	if (el.type === 'text') return 'text'
	return 'shapes'
}

/** What an item is called in a note. */
function describeItem(item: ExportItem): string {
	if (item.kind === 'field') return `The form value of "${item.name}"`
	if (item.kind === 'bookmark') return `Page ${item.page}: the bookmark "${item.name}"`
	const names: Record<ExportItem['kind'], string> = { markup: 'highlight', ink: 'pen stroke', shape: 'shape', line: 'line', text: 'text box', comment: 'comment', image: 'picture', cover: 'cleared area', piece: 'moved part of a page', bookmark: 'bookmark', field: 'form value' }
	return `Page ${item.page}: a ${names[item.kind]}`
}

/**
 * Plans a copy: the companion's placed annotations (never its `unplaced` ones) and the comments, kept by
 * `include`, as export items and redaction areas.
 */
export async function planCopy(companion: Companion, options: CopyOptions, deps: DrawingItemDeps): Promise<CopyPlan> {
	const { include } = options
	const notes: string[] = []
	const items: ExportItem[] = []
	const marks: RedactionArea[] = []
	const phrases: string[] = []
	const about: CopyPlan['about'] = new Map()
	const own: Parameters<typeof companionToExport>[0] = []

	// (Without the cleared areas in the copy, nothing is cleared in the parts moved either.)
	const inCopy = (companion.annotations as Annotation[]).filter((a) => a.type !== 'cover' || include.covers)
	for (const annotation of companion.annotations as Annotation[]) {
		if (annotation.unplaced) continue
		// What's marked on a moved part is removed where it's from, whether the part itself is in the copy or not.
		if (isPiece(annotation) && include.redactions) {
			const { from } = annotation
			for (const { rect, mark } of markedThroughPiece(annotation as PieceAnnotation, companion.annotations)) marks.push({ page: from.page, rect, color: mark.color })
		}
		if (!isPdfKind(annotation)) {
			if (!include[flagOf(annotation)]) continue
			if (isPiece(annotation)) {
				items.push(...pieceItems(annotation as PieceAnnotation, inCopy))
				continue
			}
			const mapped = await drawingItems(annotation, deps)
			items.push(...mapped.items)
			notes.push(...mapped.notes)
			about.set(annotation.id, mapped.notes.filter((note) => note !== mapped.labelNote))
			if (mapped.labelNote) about.set(labelId(annotation.id), [mapped.labelNote])
			continue
		}
		// (A comment's highlight is drawn by the comments layer alone: never in a copy, `isCommentMark`.)
		if (annotation.type === 'highlight' && include.highlights) {
			if (isShownHighlight(annotation)) own.push(annotation)
		}
		else if (annotation.type === 'bookmark' && include.bookmarks) own.push(annotation)
		else if (annotation.type === 'field' && include.fields) own.push(annotation)
		else if (annotation.type === 'cover' && include.covers) {
			// Redacted, a cleared area keeps its paper colour as the box: it was made to be written on.
			if (options.covers === 'redact') marks.push({ page: annotation.page, rect: annotation.rect, color: annotation.paper })
			else own.push(annotation)
		} else if (annotation.type === 'redaction' && include.redactions) {
			annotation.rects.forEach((rect, i) => marks.push({ page: annotation.page, rect, color: annotation.color, ...(i === 0 && annotation.label ? { label: annotation.label } : {}) }))
			if (annotation.text?.trim()) phrases.push(annotation.text)
		}
	}
	items.push(...companionToExport(own, include.comments ? (options.comments ?? []) : [], deps.colour))

	const described = new Map(items.map((item) => [item.id, describeItem(item)]))
	return { items, marks, phrases, places: include.redactions ? markedPlaces(companion.annotations) : [], notes, about, described }
}

/*
	──────────────────────────────
	          The copy
	──────────────────────────────
*/

/** The words an item puts in the file for a reader: a text, each message of a comment, a bookmark's name. */
function wordsOf(item: ExportItem): string[] {
	if (item.kind === 'text') return [item.text]
	if (item.kind === 'comment') return [item.text, ...(item.replies ?? []).map((r) => r.text)]
	if (item.kind === 'bookmark') return [item.name]
	return []
}

/** The fewest letters and digits compared: fewer occur by chance in nearly any words (the check skips them too). */
const leastCompared = 3

/** The fewest letters and digits a number in a phrase has to be looked for by itself. */
const leastNumber = 4

/** A redacted phrase as words are compared with it (`repeats`). */
interface Compared {
	whole: string
	numbers: string[]
}

/** The numbers in a phrase, squeezed: words with a digit, those side by side as one (`1234 5678 9012`). */
function numbersIn(phrase: string): string[] {
	const words = phrase.split(/\s+/).map((word) => (/\p{N}/u.test(word) ? squeeze(word) : ' '))
	return words.join('').split(' ').filter((number) => number.length >= leastNumber)
}

/**
 * Whether words repeat what a redacted phrase says: they hold it, are part of it themselves, or hold a number it has.
 * Compared as letters and digits alone, whatever their case, spaces and lines.
 */
function repeats(words: string[], phrases: Compared[]): boolean {
	const said = [...words, words.join('')].map(squeeze).filter((each) => each.length >= leastCompared)
	return said.some((each) => phrases.some(({ whole, numbers }) => each.includes(whole) || whole.includes(each) || numbers.some((number) => each.includes(number))))
}

/** Leaves out what may not follow a redaction, each with a note: why is in the file's notes. */
async function afterRedaction(plan: CopyPlan, { mode }: CopyOptions, { font }: CopyDeps): Promise<ExportItem[]> {
	const under = await itemsUnder(plan.items, plan.places, { mode, font })
	const phrases = [...new Set(plan.phrases)].map((phrase) => ({ whole: squeeze(phrase), numbers: numbersIn(phrase) })).filter(({ whole }) => whole.length >= leastCompared)
	const why = (item: ExportItem): string | null => {
		if (item.kind === 'field') return 'a redacted copy has no form fields'
		if (under.has(item.id)) return 'it’s under or around a mark for redaction'
		return repeats(wordsOf(item), phrases) ? 'its words repeat a redacted phrase' : null
	}
	const labels = new Set(plan.items.flatMap((item) => (item.kind === 'shape' && under.has(item.id) ? [labelId(item.id)] : [])))
	// (Handwriting is many strokes: said once for each kind on a page.)
	const said = new Map<string, { name: string; reason: string; count: number }>()
	const kept: ExportItem[] = []
	for (const item of plan.items) {
		const reason = why(item)
		if (reason === null) kept.push(item)
		// (A label left out with its shape: the shape's note says it.)
		else if (!labels.has(item.id)) {
			const name = describeItem(item)
			const key = `${name}\n${reason}`
			said.set(key, { name, reason, count: (said.get(key)?.count ?? 0) + 1 })
		}
	}
	for (const { name, reason, count } of said.values()) plan.notes.push(leftOutNote(count > 1 ? `${name} (${count} of them)` : name, reason))
	return kept
}

/** The password choice in `encrypt.ts`'s terms, and the password the original opens with. */
function passwordsOf(password: CopyPassword | undefined): { choice: PasswordChoice; open: string | undefined } {
	if (!password) return { choice: {}, open: undefined }
	if ('keep' in password) return { choice: { keepPassword: password.keep }, open: password.keep.user }
	return { choice: { dropPassword: true }, open: password.open ?? '' }
}

/**
 * Writes a copy of a PDF with its companion note's annotations: *Save a copy with changes*, *Save a
 * redacted copy* (with `include.redactions`), and Print (with `mode: 'flatten'`).
 *
 * @param pdfBytes - the original PDF; never changed
 * @param companion - its companion note, parsed (`core/companion.ts`)
 * @returns the copy and notes on what wasn't written as it is; no bytes when a redaction failed its check
 * @throws {PasswordChoiceError} for a protected original without `options.password`
 * @throws when there is something to redact and no `renderPage`/`renderArea` to check it with
 * @example
 * const { bytes, notes } = await buildCopy(pdf, companion, { include, mode: 'editable', outside: 'grow', covers: 'paint' }, deps)
 */
export async function buildCopy(pdfBytes: Uint8Array, companion: Companion, options: CopyOptions, deps: CopyDeps): Promise<CopyResult> {
	const encryption = await readEncryption(pdfBytes)
	const { choice, open } = passwordsOf(options.password)
	requirePasswordChoice(encryption, choice)
	const plan = await planCopy(companion, options, deps)

	let base = pdfBytes
	let basePassword = open
	let items = plan.items
	let redactionReport: CopyResult['redactionReport']
	/** What there is to say without a copy. (No copy, so no page of it to look at.) */
	const refused = (): CopyResult => ({ notes: [...plan.notes.filter((note) => !saysLook(note)), 'The redacted copy failed its check, so no copy was written'], redactionReport, leftOut: plan.items.map(({ id }) => id) })
	if (plan.marks.length) {
		const { renderPage, renderArea } = deps
		if (!renderPage || !renderArea) throw new Error('A redacted copy needs renderPage and renderArea to remove and check what is under the marks')
		const redacted = await saveRedactedCopy(pdfBytes, {
			areas: plan.marks,
			besides: async (stripped) => {
				const parts = placedPieces(companion.annotations)
				const { areas, look, moved } = await cutThrough(stripped, parts, plan.marks, renderPage)
				plan.notes.push(...look.map((page) => lookNote(page, 'a part you moved from it was cut through something, so what you marked may go on beside the part’s old place. What seems to belong to it there is removed as well, up to a line’s height. Check that nothing you marked can still be read there, and that nothing else is missing')))
				plan.notes.push(...moved.map((page) => lookNote(page, 'you marked something on a part you moved from it. Check that none of it can still be read at the part’s old place.')))
				if (options.include.pieces) plan.notes.push(...pagesOfPartsBeside(parts, plan.marks).map((page) => lookNote(page, 'it shows a moved part taken from right beside something you marked. Check that none of what you marked goes on in that part.')))
				return areas
			},
			phrases: plan.phrases,
			password: open,
			// Open until the end, where the original's choice is applied once.
			dropPassword: true,
			engine: deps.engine ?? pictureEngine(renderPage),
			renderArea
		})
		redactionReport = { check: redacted.check, finishProblems: redacted.finishProblems }
		if (!redacted.bytes) return refused()
		base = redacted.bytes
		basePassword = undefined
		items = await afterRedaction(plan, options, deps)
	}

	const exported = await exportAnnotations(base, items, {
		mode: options.mode,
		outside: options.outside === 'leave' ? 'leave-out' : 'grow',
		font: deps.font,
		pictureText: deps.textPicture,
		password: basePassword,
		dropPassword: true,
		author: options.author
	})
	if (redactionReport) {
		const covers = items.flatMap((item) => (item.kind === 'cover' ? [item] : []))
		const problems = await addedUnder(base, exported.bytes, plan.places, covers)
		if (problems.length) {
			redactionReport.finishProblems.push(...problems)
			return refused()
		}
	}
	const written = new Set(items.map(({ id }) => id))
	const leftOut = [...new Set([...plan.items.map(({ id }) => id).filter((id) => !written.has(id)), ...exported.leftOut])]
	const unsaid = leftOut.flatMap((id) => plan.about.get(id) ?? [])
	const notes = [...plan.notes, ...exportNotes(exported, plan.described, options.outside)].filter((note) => !takeOne(unsaid, note))
	return { bytes: await applyPasswordChoice(pdfBytes, exported.bytes, encryption, choice), notes, leftOut, ...(redactionReport ? { redactionReport } : {}) }
}

/** Takes one `each` out of a list. (Two items may have the same note, and only one of them be left out.) */
function takeOne(list: string[], each: string): boolean {
	const at = list.indexOf(each)
	if (at >= 0) list.splice(at, 1)
	return at >= 0
}

/** The export's own findings, in words: what was left out, pictured or couldn't be shown, which pages grew. */
function exportNotes(exported: Awaited<ReturnType<typeof exportAnnotations>>, described: Map<string, string>, outside: CopyOptions['outside']): string[] {
	const name = (id: string) => described.get(id) ?? `An annotation (${id})`
	const why = outside === 'leave' ? "it lies outside its page, or its page isn't in the PDF" : "its page isn't in the PDF"
	const notes = exported.leftOut.map((id) => leftOutNote(name(id), described.get(id)?.startsWith('The form value') ? 'the PDF has no such field' : why))
	notes.push(...exported.unreadable.map((id) => leftOutNote(name(id), "the content of the page it's from can't be read", 'and its original shows')))
	for (const { page, fields, others } of exported.stayed) {
		const stay = (count: number) => (count === 1 ? 'stays where it was' : 'stay where they were')
		if (fields) notes.push(`Page ${page}: ${fields === 1 ? 'a form field' : `${fields} form fields`} on a moved part of the page ${stay(fields)}`)
		if (others) notes.push(`Page ${page}: ${others === 1 ? 'an annotation' : `${others} annotations`} of the PDF’s own, mostly beside a moved part of the page, ${stay(others)}`)
	}
	notes.push(...exported.pictured.map((id) => `${name(id)} is written as a picture: the font lacks some of its letters`))
	notes.push(...exported.unshowable.map((id) => `${name(id)} has letters no font here can show; they are missing`))
	const grown = Object.keys(exported.grown).map(Number) as PageNumber[]
	if (grown.length) notes.push(`${grown.length === 1 ? 'Page' : 'Pages'} ${grown.join(', ')} grew to hold writing beside ${grown.length === 1 ? 'it' : 'them'}`)
	return notes
}
