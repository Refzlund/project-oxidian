import { foldThreads } from '@oxidian/comments/fold'
import { readLines } from '@oxidian/comments/section'
import { frontmatterEnd } from '@oxidian/drawing/format'
import { isElement, withoutFormatting } from '@oxidian/drawing/model'
import { escapeQuoted, noteJson } from './markdown-escape'
import { isCommentMark, isPdfKind, type Annotation, type Companion, type CompanionHeader, type PageRemap, type UserRect } from './types'

/*
	──────────────────────────────
	       The companion note
	──────────────────────────────
	`Paper.pdf.annotations.md` beside `Paper.pdf` (design → Where annotations live): frontmatter naming the PDF,
	an `oxidian-pdf` fenced block holding a header line then one annotation per line, and a generated text
	section between `<!-- oxidian-pdf-text -->` markers so Obsidian's search, links and backlinks see quotes and
	text boxes. It is the drawing format's shape (`@oxidian/drawing/format`), with page-pinned annotations.

	→ KEY: comment threads are not stored here. They belong to the shared comments system, which keeps its own
	  `<!-- oxidian-comments -->` section in this note; the writer never touches it (nor anything else it
	  doesn't own). Only their pins are, as `comment` lines naming a `thread` (`types.ts`). A `comment` line
	  from before that change (no `thread`) fails the kind's check, so it is kept as a broken line.

	→ KEY: reading never throws, and never loses a line it can't read. A line that doesn't parse, or an annotation
	  of a kind this version doesn't know, is kept in `broken` and written back as it was. Unknown fields on known
	  annotations and on the header are kept too.
	→ KEY: a second line with an id already read is another version of that annotation (two devices changed it at
	  once, and Yjs keeps both lines): the first one stands, the later one is dropped, and the next save takes it out
	  of the note. Kept as an unread line, it came back as the annotation once the first was deleted.
	  → GOTCHA: this is safe only while every device has the note's lines in one order (`merge.ts` `inNoteOrder`):
	    with an order of its own, each device dropped the copy the other one kept, and the annotation was gone.
	→ KEY: `writeCompanionNote` replaces only the block and the text section (and keeps the frontmatter's
	  `oxidian-pdf` property right); anything else the user wrote in the note stays.
	→ NOTE: redaction marks' covered text is never written into the text section: that section is what search
	  and sharing see.
	→ KEY: the section's quotes are the PDF's words, so they're escaped as every copy of them is
	  (`markdown-escape.ts` `escapeQuoted`): Obsidian renders this note when it's opened, previewed or embedded,
	  and a hidden `![](https://…)`, `<iframe>`, `[[link]]` or code span in a PDF would act there. Text boxes
	  are the person's own Markdown, written as they are. Nothing reads the section back but by its markers.
*/

/** The fence language, the frontmatter key naming the PDF, and the text section's start and end markers. */
export const companionLanguage = 'oxidian-pdf'
export const companionProperty = 'oxidian-pdf'
export const companionTextStart = '<!-- oxidian-pdf-text -->'
export const companionTextEnd = '<!-- /oxidian-pdf-text -->'
/** The generated text section, its markers included; not global, so a replace takes the first one only. */
export const textSectionPattern = /<!-- oxidian-pdf-text -->[\s\S]*?<!-- \/oxidian-pdf-text -->/

/** A fenced block found in a note. */
export interface FencedBlock {
	/** Start of the opening fence line. */
	from: number
	/** End of the closing fence line (or of the note, when the block isn't closed). */
	to: number
	/** The text between the fences. */
	source: string
	/** Where `source` starts. */
	contentFrom: number
	closed: boolean
}

/** A companion with nothing in it yet: page numbering version 0, no remaps. */
export const emptyCompanion = (): Companion => ({ header: { version: 1, pageMap: 0, remaps: [] }, annotations: [], unplaced: [], broken: [] })

/*
	──────────────────────────────
	          Validation
	──────────────────────────────
*/

/**
 * Shape checks for one parsed value each: a plain object, a finite number, a string, an optional field, a
 * user-space rectangle (four finite numbers) or a list of them, a `selection=` (four whole numbers), a quote,
 * a `#rrggbb` colour, a form field's value.
 */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const isOptional = (value: unknown, check: (v: unknown) => boolean) => value === undefined || check(value)
const isRect = (value: unknown): value is UserRect => Array.isArray(value) && value.length === 4 && value.every(isFiniteNumber)
const isRects = (value: unknown) => Array.isArray(value) && value.every(isRect)
const isSelection = (value: unknown) => Array.isArray(value) && value.length === 4 && value.every((n) => Number.isInteger(n) && n >= 0)
const isQuote = (value: unknown) => isRecord(value) && isString(value.exact) && isString(value.prefix) && isString(value.suffix)
const isHex = (value: unknown) => isString(value) && /^#[0-9a-f]{6}$/i.test(value)
const isFieldValue = (value: unknown) => isString(value) || typeof value === 'boolean' || (Array.isArray(value) && value.every(isString))
/** A comment pin's `on`: the id of what it's on, and optional fractions on it (`fx`/`fy` of its box, `t` along a line). */
const isPinTarget = (value: unknown) => isRecord(value) && isString(value.id) && value.id !== '' && ['fx', 'fy', 't'].every((key) => isOptional(value[key], isFiniteNumber))

/** What each PDF kind needs beyond the common fields (newer optional fields are simply kept). */
const kindChecks: Record<string, (a: Record<string, unknown>) => boolean> = {
	highlight: (a) => isString(a.color) && isRects(a.quads) && isQuote(a.quote) && isOptional(a.style, isString) && isOptional(a.selection, isSelection),
	quote: (a) => isRects(a.quads) && isQuote(a.quote) && isOptional(a.selection, isSelection),
	bookmark: (a) => isString(a.name) && isFiniteNumber(a.y) && isOptional(a.order, isFiniteNumber),
	cover: (a) => isRect(a.rect) && isHex(a.paper),
	redaction: (a) => isRects(a.rects) && isOptional(a.color, isString) && isOptional(a.label, isString) && isOptional(a.text, isString),
	field: (a) => isString(a.name) && isFieldValue(a.value),
	comment: (a) => isString(a.thread) && a.thread !== '' && isFiniteNumber(a.x) && isFiniteNumber(a.y) && isOptional(a.on, isPinTarget)
}

/**
 * Whether a parsed line is an annotation this version can use: the PDF feature's own kinds (`types.ts`) or a
 * drawing element (`isElement` from `@oxidian/drawing/model`), each carrying a page (1 or more) and a map
 * (0 or more).
 */
export function isAnnotation(value: unknown): value is Annotation {
	if (!isRecord(value)) return false
	if (!isString(value.id) || !value.id) return false
	if (!Number.isInteger(value.page) || (value.page as number) < 1) return false
	if (!Number.isInteger(value.map) || (value.map as number) < 0) return false
	if (!isOptional(value.unplaced, (u) => isString(u) && u !== '')) return false
	if (isPdfKind(value as { type: unknown })) return kindChecks[value.type as string](value)
	return isElement(value)
}

/** Whether a header's remap entry is whole: an id, a step from one version to a later one, a page table. */
function isRemap(value: unknown): value is PageRemap {
	if (!isRecord(value) || !isString(value.id) || !isString(value.sha256)) return false
	if (!Number.isInteger(value.from) || !Number.isInteger(value.to) || (value.from as number) < 0 || (value.to as number) <= (value.from as number)) return false
	return Array.isArray(value.pages) && value.pages.every((p) => p === null || (Number.isInteger(p) && p >= 1))
}

/**
 * Where remap entries this version can't read wait in the header (a newer version's, say), so they are written
 * back rather than erased by the next save. Never applied.
 */
export const unreadRemapsKey = 'unreadRemaps'

/**
 * The header from its parsed line, with `pageMap` and `remaps` made usable: a `pageMap` that isn't a whole
 * number counts as 0, and remap entries that aren't whole are set aside under `unreadRemaps` (a remap can only
 * be applied whole) and written back after the others.
 */
function readHeader(value: Record<string, unknown>): CompanionHeader {
	const pageMap = Number.isInteger(value.pageMap) && (value.pageMap as number) >= 0 ? (value.pageMap as number) : 0
	const all = Array.isArray(value.remaps) ? value.remaps : []
	const unread = all.filter((r) => !isRemap(r))
	return { ...value, version: (value.version ?? 1) as 1, pageMap, remaps: all.filter(isRemap), ...(unread.length ? { [unreadRemapsKey]: unread } : {}) }
}

/*
	──────────────────────────────
	       Reading and writing
	──────────────────────────────
*/

/** Whether a parsed line is a header: a record with a `version` and no `type` (every annotation has one). */
const isHeaderLine = (value: unknown): value is Record<string, unknown> => isRecord(value) && 'version' in value && !('type' in value)

/**
 * The annotations read from a note, each with its line as `annotationLine` writes it once that was asked for (null
 * before): what `parseCompanion` knows an unchanged one by. One made here is never in it: its coordinates aren't
 * rounded, as the ones its line holds are, so it isn't what reading that line gives.
 */
const linesRead = new WeakMap<Annotation, string | null>()

/** The annotations of `was` that were read from a note, by their lines. */
function byLine(was: Companion): Map<string, Annotation> {
	const known = new Map<string, Annotation>()
	for (const annotation of [...was.annotations, ...(was.unplaced ?? [])]) {
		let line = linesRead.get(annotation)
		if (line === undefined) continue
		if (line === null) linesRead.set(annotation, (line = annotationLine(annotation)))
		known.set(line, annotation)
	}
	return known
}

/**
 * Reads an `oxidian-pdf` block's content. Never throws.
 * @param source - the text between the fences
 * @param was - what the note held when last read, for a note read again after every change: an annotation whose
 *   line is unchanged is the same object as then, so telling what changed doesn't compare each one's every point
 * @returns the header (a fresh one when the block has none), the placed annotations, the unplaced ones (those
 *   with `unplaced` set) and the lines that couldn't be read, verbatim; of two lines with one id, the first
 */
export function parseCompanion(source: string, was?: Companion): Companion {
	const companion = emptyCompanion()
	const known = was && byLine(was)
	const seen = new Set<string>()
	let sawHeader = false
	for (const raw of source.split('\n')) {
		const line = raw.trim()
		if (!line) continue
		const kept = raw.replace(/\r$/, '')
		let value: unknown = known?.get(line)
		if (value === undefined) {
			try {
				value = JSON.parse(line)
			} catch {
				companion.broken.push(kept)
				continue
			}
		}
		if (!sawHeader && isHeaderLine(value)) {
			sawHeader = true
			companion.header = readHeader(value)
		} else if (isAnnotation(value)) {
			// (Another version of one already read: dropped, see the file's notes.)
			if (seen.has(value.id)) continue
			seen.add(value.id)
			if (!linesRead.has(value)) linesRead.set(value, null)
			;(value.unplaced ? companion.unplaced! : companion.annotations).push(value)
		} else {
			companion.broken.push(kept)
		}
	}
	return companion
}

/**
 * A companion note's header alone, its annotations left unread: for what reads one field of many notes
 * (`link-labels/page-labels.ts`). The header `parseCompanion` finds: the first header line of the note's
 * first `oxidian-pdf` block (lines that aren't JSON are passed over, as it keeps them as broken lines).
 * @returns null when the note has no block (sync's placeholder of it is its frontmatter alone), or its
 *   block no header
 */
export function readCompanionHeader(text: string): CompanionHeader | null {
	const block = findFencedBlocks(text)[0]
	if (!block) return null
	for (const raw of block.source.split('\n')) {
		const line = raw.trim()
		if (!line) continue
		let value: unknown
		try {
			value = JSON.parse(line)
		} catch {
			continue
		}
		if (isHeaderLine(value)) return readHeader(value)
	}
	return null
}

/** A coordinate, or each of a rectangle's, rounded to 1/100 pt. */
const round = (n: number) => Math.round(n * 100) / 100
const roundRect = (rect: number[]) => rect.map(round)

/** Rounds stored coordinates to 1/100 pt so files stay small and stable, as drawings do. */
function tidy(annotation: Annotation): Record<string, unknown> {
	const out: Record<string, unknown> = { ...annotation }
	for (const key of ['x', 'y', 'w', 'h', 'angle']) if (isFiniteNumber(out[key])) out[key] = round(out[key] as number)
	if (out.angle === 0) delete out.angle
	if (Array.isArray(out.points)) out.points = (out.points as number[][]).map((p) => (Array.isArray(p) ? p.map((n) => (isFiniteNumber(n) ? round(n) : n)) : p))
	if (isRect(out.rect)) out.rect = roundRect(out.rect)
	if (isRects(out.quads)) out.quads = (out.quads as number[][]).map(roundRect)
	if (isRects(out.rects)) out.rects = (out.rects as number[][]).map(roundRect)
	return out
}

/**
 * One annotation's line: `id`, `type`, `page`, `map` first so the file reads well, then the rest in order.
 * Written by `noteJson`: `<!--` inside strings is `\u003c!--` (the same JSON value), so a text box quoting the
 * text section's markers can't make the note's section be found inside the block, and a quote's `<%` is
 * `\u003c%`, which Templater can't run when the note is created. Two annotations with the same line are the
 * same as far as the note is concerned (one read back from the note has the other's line: what undo compares).
 */
export function annotationLine(annotation: Annotation): string {
	const { id, type, page, map, ...rest } = tidy(annotation)
	return noteJson({ id, type, page, map, ...rest })
}

/** The block's content: the header line, then the placed annotations, the unplaced ones, then broken lines. */
export function serializeCompanion(companion: Companion): string {
	const { version, [unreadRemapsKey]: unread, ...header } = companion.header
	const remaps = Array.isArray(unread) ? [...header.remaps, ...unread] : header.remaps
	const lines = [noteJson({ version: version ?? 1, ...header, remaps })]
	for (const annotation of companion.annotations) lines.push(annotationLine(annotation))
	for (const annotation of companion.unplaced ?? []) lines.push(annotationLine(annotation))
	// (Kept as they were but for a `<%`, as `noteJson` writes it: one could be a newer version's annotation,
	// and a note made from this one, a part of a split companion, would hand it to Templater.)
	lines.push(...companion.broken.map((line) => line.replace(/<%/g, '\\u003c%')))
	return lines.join('\n')
}

/** The whole fenced block. */
export const companionBlock = (companion: Companion) => `\`\`\`${companionLanguage}\n${serializeCompanion(companion)}\n\`\`\``

/**
 * The fenced blocks of one language in a note, skipping frontmatter and other code blocks (the same rules
 * as `findDrawingBlocks` in `@oxidian/drawing/format`, which only knows drawings).
 * @param language - the fence's info word, compared without case
 */
export function findFencedBlocks(text: string, language = companionLanguage): FencedBlock[] {
	const blocks: FencedBlock[] = []
	let offset = 0
	let index = 0
	let inFrontmatter = false
	let fence: { marker: string; language: string; from: number; contentFrom: number } | null = null

	for (const line of text.split('\n')) {
		const lineStart = offset
		offset += line.length + 1
		const content = line.replace(/\r$/, '')
		if (index++ === 0 && content === '---') {
			inFrontmatter = true
			continue
		}
		if (inFrontmatter) {
			if (content === '---' || content === '...') inFrontmatter = false
			continue
		}
		if (fence) {
			const close = new RegExp(`^\\s{0,3}${fence.marker[0] === '`' ? '`' : '~'}{${fence.marker.length},}\\s*$`)
			if (!close.test(content)) continue
			if (fence.language === language) {
				blocks.push({ from: fence.from, to: lineStart + content.length, source: text.slice(fence.contentFrom, Math.max(fence.contentFrom, lineStart - 1)), contentFrom: fence.contentFrom, closed: true })
			}
			fence = null
			continue
		}
		const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(content)
		if (open) fence = { marker: open[1], language: open[2].toLowerCase(), from: lineStart, contentFrom: Math.min(offset, text.length) }
	}
	if (fence?.language === language) blocks.push({ from: fence.from, to: text.length, source: text.slice(fence.contentFrom), contentFrom: fence.contentFrom, closed: false })
	return blocks
}

/*
	──────────────────────────────
	        The text section
	──────────────────────────────
*/

/**
 * Keeps a line from turning into a heading, a rule or a code fence, and from holding the section's end
 * marker anywhere in it: `<!--` is written `&lt;!--`, which shows the same and can't end the section early (an
 * early end would leave the rest behind as if the user wrote it, and repeat it on every save).
 */
const escapeLine = (line: string) => {
	// (`<%` too, which shows the same written `&lt;%`: Templater runs it as code in a note as it's created. A
	// reference, not a backslash, which a table writer's doubled one would undo: `markdown-escape.ts`.)
	const safe = line.replace(/<(?=!--|%)/g, '&lt;')
	// A code fence in a comment would swallow the rest of the section.
	return /^\s*(#|=+\s*$|-{3,}\s*$|`{3,}|~{3,})/.test(safe) ? `\\${safe.trimStart()}` : safe
}

/** Where an annotation sits for reading order: page, then top (user space: larger y is higher), then left. */
function placeOf(a: Annotation): { top: number; left: number } {
	const r = a as Record<string, unknown>
	const rects = isRects(r.quads) ? (r.quads as UserRect[]) : isRects(r.rects) ? (r.rects as UserRect[]) : isRect(r.rect) ? [r.rect as UserRect] : null
	if (rects?.length) return { top: Math.max(...rects.map((q) => Math.max(q[1], q[3]))), left: Math.min(...rects.map((q) => Math.min(q[0], q[2]))) }
	if (a.type === 'bookmark') return { top: r.y as number, left: 0 }
	if (isFiniteNumber(r.y) && isFiniteNumber(r.h) && isFiniteNumber(r.x)) return { top: (r.y as number) + (r.h as number), left: r.x as number }
	// Nothing to place it by (a form field's value): first on its page.
	return { top: Infinity, left: -Infinity }
}

/** The searchable words of one annotation, as Markdown lines (a quote's escaped: the PDF's words); empty when it has none. */
function wordsOf(a: Annotation): string[] {
	const r = a as Record<string, unknown>
	// (A comment's highlight isn't one: the commented words are the thread's business, not the PDF's notes.)
	if (isCommentMark(a)) return []
	if ((a.type === 'highlight' || a.type === 'quote') && isQuote(r.quote)) {
		return (r.quote as { exact: string }).exact
			.split(/\r\n?|\n|\u2028|\u2029/)
			.filter((line) => line.trim())
			.map((line) => `> ${escapeLine(escapeQuoted(line))}`)
	}
	if (!isPdfKind(a) && isString(r.text) && r.text.trim()) {
		return withoutFormatting(r.text).trim().split(/\r?\n/).map(escapeLine)
	}
	return []
}

/**
 * Annotations in reading order: by page, then top to bottom, then left to right (ties by id).
 * @param annotations - one list (placed or unplaced)
 */
function readingOrder(annotations: readonly Annotation[]): Annotation[] {
	const keyed = annotations.map((annotation) => ({ annotation, ...placeOf(annotation) }))
	keyed.sort((a, b) => a.annotation.page - b.annotation.page || b.top - a.top || a.left - b.left || (a.annotation.id < b.annotation.id ? -1 : a.annotation.id > b.annotation.id ? 1 : 0))
	return keyed.map(({ annotation }) => annotation)
}

/**
 * The generated text section: every quote (highlights and quoted passages, as `>` lines) and every text box
 * (Markdown as written, so its `[[links]]` count as backlinks), grouped under a `p. N` line per page in
 * reading order, with *Couldn't place* ones last. Comments are the shared comments system's, not listed here.
 */
export function companionTextSection(companion: Companion): string {
	const lines: string[] = [companionTextStart, '']
	const addGroup = (label: string, annotations: Annotation[]) => {
		const entries = annotations.map(wordsOf).filter((words) => words.length)
		if (!entries.length) return
		lines.push(label, '')
		for (const words of entries) lines.push(...words, '')
	}
	const placed = readingOrder(companion.annotations)
	for (let i = 0; i < placed.length; ) {
		const page = placed[i].page
		let j = i
		while (j < placed.length && placed[j].page === page) j++
		addGroup(`p. ${page}`, placed.slice(i, j))
		i = j
	}
	addGroup("Couldn't place", readingOrder(companion.unplaced ?? []))
	lines.push(companionTextEnd)
	return lines.join('\n')
}

/*
	──────────────────────────────
	          The whole note
	──────────────────────────────
*/

/** The frontmatter value naming the PDF: a quoted wikilink, so Obsidian tracks it and follows renames. */
const propertyValue = (pdfLinkpath: string) => `"[[${pdfLinkpath.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}]]"`

/** The note's text with its frontmatter's `oxidian-pdf` property set to the PDF (frontmatter made if none). */
function withProperty(text: string, pdfLinkpath: string): string {
	const line = `${companionProperty}: ${propertyValue(pdfLinkpath)}`
	const end = frontmatterEnd(text)
	if (!end) return `---\n${line}\n---\n${text}`
	const frontmatter = text.slice(0, end)
	const rest = text.slice(end)
	// The property's own line and any indented lines continuing it.
	const existing = new RegExp(`^${companionProperty}[ \\t]*:[^\\n]*(?:\\n[ \\t]+[^\\n]*)*`, 'm')
	if (existing.test(frontmatter)) return frontmatter.replace(existing, () => line) + rest
	const closing = /\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n)?$/.exec(frontmatter)!
	return frontmatter.slice(0, closing.index) + `\n${line}` + frontmatter.slice(closing.index) + rest
}

/**
 * Reads a companion note.
 * @param was - what it held when last read (`parseCompanion`)
 * @returns its companion (an empty one when the note has no block yet), where the block is, and the PDF its
 *   frontmatter names (the wikilink's path, without subpath or alias), or null
 */
export function readCompanionNote(text: string, was?: Companion): { companion: Companion; block: FencedBlock | null; pdf: string | null } {
	const block = findFencedBlocks(text)[0] ?? null
	const frontmatter = text.slice(0, frontmatterEnd(text))
	const named = new RegExp(`^${companionProperty}[ \\t]*:[ \\t]*["']?\\[\\[([^\\]|#\\n]+)`, 'm').exec(frontmatter)
	return { companion: block ? parseCompanion(block.source, was) : emptyCompanion(), block, pdf: named ? named[1].trim().replace(/\\(["\\])/g, '$1') : null }
}

/**
 * Whether a companion note holds anything of the person's: a property other than `oxidian-pdf`, or anything
 * outside its annotations block and its text section (comment threads, text written in it).
 */
export function holdsOwnText(text: string): boolean {
	const end = frontmatterEnd(text)
	// Only the companion's own property (and lines continuing it): any other is the person's.
	const properties = text.slice(0, end).replace(/\r?\n$/, '').split(/\r?\n/).slice(1, -1)
	if (properties.some((line) => line.trim() && !/^[ \t]/.test(line) && !line.startsWith(`${companionProperty}:`))) return true

	const block = findFencedBlocks(text)[0] ?? null
	let rest = text.slice(end)
	if (block) rest = text.slice(end, block.from) + text.slice(block.to)
	const sectionStart = rest.indexOf(companionTextStart)
	const sectionEnd = rest.indexOf(companionTextEnd, sectionStart)
	if (sectionStart >= 0 && sectionEnd >= 0) rest = rest.slice(0, sectionStart) + rest.slice(sectionEnd + companionTextEnd.length)
	return rest.trim() !== ''
}

/**
 * The companion note with this companion written into it: its first `oxidian-pdf` block and its text
 * section replaced (or added after the frontmatter and the block), and the frontmatter naming the PDF.
 * Everything else the user wrote is kept.
 * @param existingText - the note's current text, or null for a new note
 * @param pdfLinkpath - the PDF as a link names it (`Paper.pdf`)
 */
export function writeCompanionNote(existingText: string | null, companion: Companion, pdfLinkpath: string): string {
	const block = companionBlock(companion)
	const section = companionTextSection(companion)
	if (existingText === null) return `---\n${companionProperty}: ${propertyValue(pdfLinkpath)}\n---\n${block}\n\n${section}\n`

	const text = withProperty(existingText, pdfLinkpath)
	const found = findFencedBlocks(text)[0]
	let out: string
	if (found) {
		// An unclosed block ran to the end of the note; what it held was read into the companion (as broken
		// lines if nothing else), so it is written back inside the block.
		out = text.slice(0, found.from) + block + (found.closed ? text.slice(found.to) : '')
	} else {
		const end = frontmatterEnd(text)
		const rest = text.slice(end)
		out = text.slice(0, end) + block + '\n' + (rest.startsWith('\n') || rest === '' ? '' : '\n') + rest
	}
	// The section is the first one AFTER the block: a note could quote another's earlier, and section lines an
	// unclosed block swallowed are kept inside it as broken lines, where they must never be taken for it.
	const at = findFencedBlocks(out)[0]
	const after = out.slice(at.to)
	if (textSectionPattern.test(after)) return out.slice(0, at.to) + after.replace(textSectionPattern, () => section)
	return out.slice(0, at.to) + '\n\n' + section + (after.startsWith('\n') ? after : after ? '\n' + after : '\n')
}

/*
	──────────────────────────────
	           File names
	──────────────────────────────
*/

/** The companion note's path for a PDF: `Papers/Paper.pdf` → `Papers/Paper.pdf.annotations.md`. */
export const companionPathFor = (pdfPath: string) => `${pdfPath}.annotations.md`

/** A companion note's name, including a page-range part made by splitting (`Paper.pdf.annotations 51-100.md`). */
const companionName = /^(.*\.pdf)\.annotations(?: \d+-\d+)?\.md$/i

/** The PDF a companion note belongs to, or null when the path isn't a companion note's. */
export function pdfPathForCompanion(path: string): string | null {
	return companionName.exec(path)?.[1] ?? null
}

/**
 * @description What the comments' build gate asks about for a PDF's companion note that doesn't exist yet: its
 *   PDF, which a first comment makes the note beside (`comments/gate.ts`'s KEY). Any other path, or a note that
 *   exists, is asked about itself (null).
 * @param exists - whether the vault has a file at a path
 */
export function companionStandIn(exists: (path: string) => boolean): (path: string) => string | null {
	return (path) => (exists(path) ? null : pdfPathForCompanion(path))
}

/** Whether a path is a companion note's. */
export const isCompanionPath = (path: string) => companionName.test(path)

/**
 * @description The comment pins a save would ADD to a main note whose thread has no lines in that note's text: a
 *   pin written then would be a pin of nothing (the pane draws no anchor without lines, and nothing could delete
 *   it). Asked inside the write, against the very text it writes over, so lines deleted on another device a
 *   moment before (sync) are seen. Pins the note already holds are left alone: they are another writer's.
 * @param text - the note as it is on disk now; null for a note not made yet
 * @returns the ids of the pins to leave out
 */
export function linelessNewPins(companion: Companion, text: string | null): Set<string> {
	const pins = companion.annotations.filter((a) => a.type === 'comment') as (Annotation & { thread: string })[]
	if (!pins.length) return new Set()
	const held = new Set(text === null ? [] : readCompanionNote(text).companion.annotations.filter((a) => a.type === 'comment').map((a) => a.id))
	const threads = new Set(text === null ? [] : foldThreads(readLines(text)).map((thread) => thread.id))
	return new Set(pins.filter((pin) => !held.has(pin.id) && !threads.has(pin.thread)).map((pin) => pin.id))
}
