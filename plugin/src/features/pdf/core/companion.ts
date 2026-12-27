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
	  once, and Yjs keeps both lines; or a line pasted by hand). The first one is shown. The others stay in the note,
	  unseen and where they are, until THIS device changes or deletes the annotation: then they all go (`linesOver`).
	  → GOTCHA: never tidied away on their own. While changes are on their way two devices hold different notes, and
	    each took out the copy the other one kept: an annotation nobody had deleted was gone everywhere. As it is, a
	    save that takes a line of an annotation out puts one in, or the person deleted it; so one always stays.
	  → GOTCHA: and never moved. A moved line is a deletion and a new line to Yjs, so one somebody deletes at that
	    moment comes back. The lines this version can't read stay where they are for the same reason.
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
 * before): what `parseCompanion` knows an unchanged one by. One made here is never in it.
 */
const linesRead = new WeakMap<Annotation, string | null>()

/** An annotation's line (`annotationLine`), worked out once for one read from a note. */
function lineOf(annotation: Annotation): string {
	const known = linesRead.get(annotation)
	if (known) return known
	const line = annotationLine(annotation)
	if (known === null) linesRead.set(annotation, line)
	return line
}

/** The other lines the note held for an annotation when it was last read, for a note it moves to (a split, a join). */
const otherLines = new WeakMap<Annotation, readonly string[]>()

/**
 * Whether the note an annotation was read from holds other versions of it, not shown (see the file's notes).
 * @param annotation - as `parseCompanion` gave it
 */
export const hasOtherVersions = (annotation: Annotation): boolean => otherLines.has(annotation)

/** One line of an `oxidian-pdf` block, by what reading makes of it; `line` as it stands there. */
type BlockLine =
	| { is: 'header'; line: string; value: Record<string, unknown> }
	/** The first line of its id: the version shown. */
	| { is: 'annotation'; line: string; value: Annotation }
	/** A later line of an id: another version of it, not shown. */
	| { is: 'other version'; line: string; value: Annotation }
	/** One this version can't read. */
	| { is: 'unread'; line: string }

/**
 * The lines of an `oxidian-pdf` block, in order, empty ones left out. Never throws.
 * @param known - annotations by their lines, for lines that needn't be parsed
 */
function blockLines(source: string, known?: ReadonlyMap<string, Annotation>): BlockLine[] {
	const lines: BlockLine[] = []
	const seen = new Set<string>()
	let sawHeader = false
	for (const raw of source.split('\n')) {
		const text = raw.trim()
		if (!text) continue
		const line = raw.replace(/\r$/, '')
		let value: unknown = known?.get(text)
		if (value === undefined) {
			try {
				value = JSON.parse(text)
			} catch {
				lines.push({ is: 'unread', line })
				continue
			}
		}
		if (!sawHeader && isHeaderLine(value)) {
			sawHeader = true
			lines.push({ is: 'header', line, value })
		} else if (isAnnotation(value)) {
			lines.push({ is: seen.has(value.id) ? 'other version' : 'annotation', line, value })
			seen.add(value.id)
		} else lines.push({ is: 'unread', line })
	}
	return lines
}

/**
 * Reads an `oxidian-pdf` block's content. Never throws.
 * @param source - the text between the fences
 * @param was - what the note held when last read, for a note read again after every change: an annotation whose
 *   line is unchanged is the same object as then, so telling what changed doesn't compare each one's every point
 * @returns the header (a fresh one when the block has none), the placed annotations, the unplaced ones (those
 *   with `unplaced` set) and the lines that couldn't be read, verbatim; of the lines with one id, the first
 *   (`hasOtherVersions` tells of the rest)
 */
export function parseCompanion(source: string, was?: Companion): Companion {
	const companion = emptyCompanion()
	const known = was && new Map([...was.annotations, ...(was.unplaced ?? [])].filter((annotation) => linesRead.has(annotation)).map((annotation) => [lineOf(annotation), annotation]))
	const others = new Map<string, string[]>()
	for (const read of blockLines(source, known)) {
		if (read.is === 'header') companion.header = readHeader(read.value)
		else if (read.is === 'unread') companion.broken.push(read.line)
		else if (read.is === 'other version') others.set(read.value.id, [...(others.get(read.value.id) ?? []), read.line])
		else {
			// (A line may hold more digits than are written: one from another program, or by hand.)
			const annotation = asWritten(read.value)
			if (!linesRead.has(annotation)) linesRead.set(annotation, null)
			;(annotation.unplaced ? companion.unplaced! : companion.annotations).push(annotation)
		}
	}
	for (const annotation of [...companion.annotations, ...companion.unplaced!]) {
		const lines = others.get(annotation.id)
		if (lines) otherLines.set(annotation, lines)
		else otherLines.delete(annotation)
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

/** Every number in a list, or in the lists in it, rounded to 1/100 pt; the same list when they are already. */
function roundedList(list: readonly unknown[]): readonly unknown[] {
	let out: unknown[] | null = null
	for (const [i, value] of list.entries()) {
		const rounded = isFiniteNumber(value) ? round(value) : Array.isArray(value) ? roundedList(value) : value
		if (rounded !== value) (out ??= [...list])[i] = rounded
	}
	return out ?? list
}

/** Rounds stored coordinates to 1/100 pt so files stay small and stable, as drawings do. The same object when they are already. */
function tidy(annotation: Annotation): Annotation {
	const given = annotation as unknown as Record<string, unknown>
	const out: Record<string, unknown> = { ...given }
	for (const key of ['x', 'y', 'w', 'h', 'angle']) if (isFiniteNumber(out[key])) out[key] = round(out[key] as number)
	if (out.angle === 0) delete out.angle
	if (Array.isArray(out.points)) out.points = roundedList(out.points)
	if (isRect(out.rect)) out.rect = roundedList(out.rect)
	for (const key of ['quads', 'rects']) if (isRects(out[key])) out[key] = roundedList(out[key] as number[][])
	return Object.keys(given).every((key) => out[key] === given[key] && key in out) ? annotation : (out as unknown as Annotation)
}

/** What `asWritten` made of each annotation, so one held in several places is one object still. */
const written = new WeakMap<Annotation, Annotation>()

/**
 * @description An annotation as the note holds it: its coordinates rounded. The same object when they are already.
 * → KEY: what is held here is compared with what the note held, to tell who changed what, so both are always this. A stroke's points are
 *   worked out from its height: held as 2.9300000000000006 where the note says 2.93, it counted as changed here, and one that others had
 *   deleted came back.
 */
export function asWritten(annotation: Annotation): Annotation {
	const known = written.get(annotation)
	if (known) return known
	const result = tidy(annotation)
	written.set(annotation, result)
	written.set(result, result)
	return result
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

/**
 * A line kept as it was, but for a `<%`, as `noteJson` writes it: it could be a newer version's annotation, and a note
 * made from this one, a part of a split companion, would hand it to Templater.
 */
const keptLine = (line: string) => line.replace(/<%/g, '\\u003c%')

/** The header's line. */
function headerLine(companion: Companion): string {
	const { version, [unreadRemapsKey]: unread, ...header } = companion.header
	const remaps = Array.isArray(unread) ? [...header.remaps, ...unread] : header.remaps
	return noteJson({ version: version ?? 1, ...header, remaps })
}

/**
 * The block's content: the header line, then the placed annotations, the unplaced ones, then the lines that can't be
 * read, all but the first where the block it is written over has them (`linesOver`).
 * @param over - the content of the block it is written over; without it, a note made new
 */
export function serializeCompanion(companion: Companion, over = ''): string {
	return [headerLine(companion), ...linesOver(companion, over)].join('\n')
}

/**
 * The block's lines after its header, written over the ones it has: what the companion doesn't show (the other versions
 * of an annotation, lines that can't be read) stays where it is, and only the lines of what changed are replaced.
 *
 * - An annotation the companion no longer has was deleted: every line of it goes.
 * - One brought to the front takes its other versions along: left behind, one of them would be the first, and shown.
 * - One that differs from its line was changed here: its new line stands in place of them all. → GOTCHA: but for one
 *   that reads the same as the new line, which stays. Left out, the new line would be that one kept, nothing would be
 *   put in, and another device doing the same with another line would leave none.
 * - One new to this note (the companion was split or joined) brings its other versions along.
 * - What stands after the last annotation stays last: new annotations, and ones brought to the front, go in before it.
 *   → GOTCHA: Oxidian up to 0.8.0 writes all it doesn't show last. A new annotation put after that was moved by the next
 *     save of such a device, and so its maker's change to it at that moment was undone.
 */
function linesOver(companion: Companion, over: string): string[] {
	const lines = new Map<string, string>()
	const byLine = new Map<string, Annotation>()
	for (const annotation of [...companion.annotations, ...(companion.unplaced ?? [])]) {
		if (lines.has(annotation.id)) continue
		const line = lineOf(annotation)
		lines.set(annotation.id, line)
		byLine.set(line, annotation)
	}
	const read = blockLines(over, byLine)
	const unread = new Set(companion.broken.map(keptLine))
	// Where each annotation's line stands in the block, and those whose order there is the companion's.
	const places = new Map(read.flatMap((at, index) => (at.is === 'annotation' && lines.has(at.value.id) ? [[at.value.id, index]] : [])))
	const inOrder = longestRising([...lines.keys()].flatMap((id) => places.get(id) ?? []))
	const changed = new Set(read.flatMap((at) => (at.is === 'annotation' && lineOf(at.value) !== lines.get(at.value.id) ? [at.value.id] : [])))
	const moved = (id: string) => !inOrder.has(places.get(id)!)
	const [lastPlace = -1] = inOrder

	// The lines that aren't shown and stay, each after the last one of those before it (-1: before them all): an
	// annotation brought to the front passes them by, with its own other versions among them (`along`).
	const stays = (at: BlockLine): boolean => {
		if (at.is === 'unread') return unread.has(keptLine(at.line))
		if (at.is !== 'other version') return false
		const line = lines.get(at.value.id)
		return line !== undefined && (!changed.has(at.value.id) || at.line === line)
	}
	const after = new Map<number, string[]>()
	const along = new Map<string, string[]>()
	let last = -1
	read.forEach((at, index) => {
		if (inOrder.has(index)) last = index
		if (!stays(at)) return
		if (at.is === 'other version' && moved(at.value.id) && last !== lastPlace) along.set(at.value.id, [...(along.get(at.value.id) ?? []), keptLine(at.line)])
		else after.set(last, [...(after.get(last) ?? []), keptLine(at.line)])
	})

	const written = lastPlace === -1 ? [] : [...(after.get(-1) ?? [])]
	for (const [id, line] of lines) {
		const place = places.get(id)
		written.push(line)
		if (place === undefined) written.push(...(otherLines.get(byLine.get(line)!) ?? []).map(keptLine))
		else if (place !== lastPlace) written.push(...((inOrder.has(place) ? after.get(place) : along.get(id)) ?? []))
	}
	written.push(...(after.get(lastPlace) ?? []))
	const kept = new Set(written)
	return [...written, ...[...unread].filter((line) => !kept.has(line))]
}

/** The most of `numbers` (each once) that rise from first to last, the rest left out. The highest comes first. */
function longestRising(numbers: readonly number[]): Set<number> {
	// By length less one: the lowest number a rising run of that length ends in so far. And what each number followed.
	const ends: number[] = []
	const before = new Map<number, number | undefined>()
	for (const number of numbers) {
		let [low, high] = [0, ends.length]
		while (low < high) {
			const middle = (low + high) >> 1
			if (ends[middle] < number) low = middle + 1
			else high = middle
		}
		before.set(number, ends[low - 1])
		ends[low] = number
	}
	const rising = new Set<number>()
	for (let at = ends.at(-1); at !== undefined; at = before.get(at)) rising.add(at)
	return rising
}

/**
 * The whole fenced block.
 * @param over - the content of the block it is written over (`serializeCompanion`)
 */
export const companionBlock = (companion: Companion, over = '') => `\`\`\`${companionLanguage}\n${serializeCompanion(companion, over)}\n\`\`\``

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
 * Everything else the user wrote is kept, and so is what the block holds that isn't shown (`linesOver`).
 * @param existingText - the note's current text, or null for a new note
 * @param pdfLinkpath - the PDF as a link names it (`Paper.pdf`)
 */
export function writeCompanionNote(existingText: string | null, companion: Companion, pdfLinkpath: string): string {
	const section = companionTextSection(companion)
	if (existingText === null) return `---\n${companionProperty}: ${propertyValue(pdfLinkpath)}\n---\n${companionBlock(companion)}\n\n${section}\n`

	const text = withProperty(existingText, pdfLinkpath)
	const found = findFencedBlocks(text)[0]
	const block = companionBlock(companion, found?.source)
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
