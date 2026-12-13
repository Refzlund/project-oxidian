import type { MarkdownPostProcessor, MarkdownPostProcessorContext } from 'obsidian'
import type OxidianPlugin from '../../main'
import { isCellShaped } from '../sheets/address'
import type { Answer, Evaluation } from './evaluate'
import { findRendered, renderedEndsWith } from './query'
import { braceTarget, hasOptionBar, isInlineCalculation, type BraceTarget } from './brace'
import { renderedSource } from './own-render'
import {
	bracePlaces,
	bracesBetween,
	fillBraces,
	findRun,
	firstAtOrAfter,
	pageBraces,
	pairBraces,
	type BracePlaces,
	type PageBrace
} from './page-braces'
import { variableNameSource } from './reference'
import { sectionStart } from './section-anchor'
import {
	answerClass,
	answerHover,
	answerSpacing,
	answerNotice,
	answerText,
	noticeSpan,
	answerValueText,
	cellNameWarning,
	cellNameWarningClass,
	formulaErrorClass,
	pendingAnswerElement,
	referenceClass,
	renderReference
} from './render'
import { plainBlockLanguages } from './blocks'
import { applyEdits, codeAnswerPlace, renderedLines, type LineEdit, type RenderedLine } from './rendered-lines'
import { lineRange, scan, type MathsRegion, type Query, type Reference, type Scan } from './scan'
import { setAnswerContent, typesetLatex } from './typeset'
import type { TypesetMode } from './typeset-modes'
import type { VariablesService } from './service'

/**
 * Elements of a section whose text holds nothing to work on: code, maths, embeds (their own sections), values
 * already shown, and the page's footnotes, which pair apart (see `replaceFootnotes`).
 */
const skipSelector = `code, pre, .math, .frontmatter, script, style, .internal-embed, .markdown-embed, .footnotes, .${referenceClass}, .${answerClass}`
const emptyScan: Scan = { assignments: [], equations: [], references: [], queries: [] }

/**
 * Reading view: replaces `{{...}}` with its value and shows the answer after each `... =`,
 * both as seen at that point in the note.
 */
export function variablesReadingView(plugin: OxidianPlugin, service: VariablesService): MarkdownPostProcessor {
	return (el, ctx) => {
		const { variables, math } = plugin.settings.data
		const showValues = variables.enabled && variables.readingView && !!el.textContent?.includes('{{')
		const showAnswers = math.enabled && math.readingView && !!el.textContent?.includes('=')
		const showWarnings = variables.enabled && variables.readingView && !!el.textContent?.includes('=')

		// The section's place in the note decides which assignments come before it.
		const info = ctx.getSectionInfo(el)
		if (!info) {
			if (!variables.enabled || !variables.readingView) return
			return showWithoutPlace(plugin, service, el, ctx, showValues)
		}
		if (!showValues && !showAnswers && !showWarnings) return

		const noteScan = service.scan(info.text, ctx.sourcePath)
		const evaluation = service.evaluate(noteScan, ctx.sourcePath)
		const [from, to] = lineRange(info.text, info.lineStart, info.lineEnd)
		const sectionAnswers = evaluation.answers.filter((a) => a.query.start >= from && a.query.start < to)
		if (showWarnings) {
			markCellNameAssignments(el)
			const plain = noteScan.assignments.filter((a) => a.source === 'plain' && a.start >= from && a.start < to)
			markPlainCellNameAssignments(el, new Set(plain.map((a) => a.name).filter(isCellShaped)))
		}
		if (showAnswers) {
			// Formulas without a closing `=` are found by their text; everything else ends in `=`. Both are found
			// in the rendered lines before any is changed, then changed from the end back (see rendered-lines.ts).
			const inText = sectionAnswers.filter(({ query }) => !query.inCode && !query.latex)
			// First: their answers are then left out of the rendered lines read next (`skipSelector`).
			const sectionMaths = (noteScan.maths ?? []).filter((region) => region.from >= from && region.from < to)
			mathsAnswers(el, sectionMaths, sectionAnswers.filter(({ query }) => query.latex), math.typesetAnswers)
			const lines = renderedLines(el, skipSelector)
			applyEdits(lines, [
				...calculationAnswers(lines, inText.filter(({ query }) => !query.written && !query.withEquals), math.typesetAnswers),
				...formulaAnswers(lines, inText.filter(({ query }) => query.formula), math.typesetAnswers)
			])
			addCodeAnswers(el, sectionAnswers.filter(({ query }) => query.inCode && !query.written), info.text)
		}
		if (showValues) {
			const places = bracePlaces(noteScan)
			const inCalculation = (position: number) => sectionAnswers.some(({ query }) => query.start <= position && position < query.end)
			const braces: SourceBraces = { braces: bracesBetween(places.inPlace, from, to), escaped: places.escaped, atEnd: false }
			replaceReferences(el, service, evaluation, braces, ctx.sourcePath, inCalculation)
			replaceFootnotes(el, service, evaluation, places, false, ctx.sourcePath)
		}
	}
}

/**
 * Embeds, hover previews and Markdown rendered on its own (a canvas card, a sheet's cell, a drawing's text): no
 * position in the note, so references show the note's end-of-note values, worked out from its text (never from
 * its `variables` property). Every section, even one with no `{{…}}` (a heading), records where in the note it
 * is when the page tells, for the sections after it.
 * @param showValues - whether the section holds a `{{…}}` to show
 */
function showWithoutPlace(
	plugin: OxidianPlugin,
	service: VariablesService,
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext,
	showValues: boolean
): Promise<void> | undefined {
	// The sections of one rendering share its container (an Obsidian field the API doesn't declare).
	const rendering = (ctx as { containerEl?: HTMLElement }).containerEl ?? null
	const anchor = sectionStartOnPage(plugin, ctx.sourcePath, el, rendering, !rendering || !runEnds.has(rendering))
	if (rendering && anchor !== null) runEnds.set(rendering, anchor)
	if (!showValues) return

	const own = renderedSource(el, rendering)
	return sourceText(plugin, ctx.sourcePath).then(({ note, canvas }) => {
		const noteScan = note === null ? null : service.scan(note, ctx.sourcePath)
		// (Through the service even with no text: a `{{=…}}` then still reads RAND and NOW as the note's own do.)
		const evaluation = service.evaluate(noteScan ?? emptyScan, ctx.sourcePath)
		const { places, braces } = bracesWithoutPlace(own, noteScan, canvas, { rendering, anchor })
		replaceReferences(el, service, evaluation, braces, ctx.sourcePath)
		replaceFootnotes(el, service, evaluation, places, true, ctx.sourcePath)
	})
}

/**
 * What a section with no place in a note pairs its page's `{{…}}` with, from the first source it has (a `{{…}}`
 * none holds stays text, `replaceReferences`):
 * - Markdown Oxidian rendered itself (`own`, a sheet's cell or a drawing's text; `own-render.ts`): its own
 *   references, and its escaped ones as text. Its calculations stay text, as they always did there: a cell's
 *   value is the sheet's to work out.
 * - the note's text (an embed, a hover preview): the run of its `{{…}}` the section reads as (`pairsFor`).
 * - a canvas's text cards (`canvas`): theirs.
 * - none: nothing, so every `{{…}}` stays text. What can't be read can't be told from a PDF's escaped words.
 * @param run - where the rendering's section is known to start, for the note's run
 */
function bracesWithoutPlace(
	own: string | null,
	noteScan: Scan | null,
	canvas: string | null,
	run: NonNullable<SourceBraces['run']>
): { places: BracePlaces; braces: SourceBraces } {
	if (own !== null) {
		const places = bracePlaces(scan(own))
		const counted = places.inPlace.filter((brace) => places.escaped.has(brace) || !isInlineCalculation(brace.target))
		return { places, braces: { braces: counted, escaped: places.escaped, atEnd: true } }
	}
	if (noteScan) {
		const places = bracePlaces(noteScan)
		return { places, braces: { braces: places.inPlace, escaped: places.escaped, atEnd: true, run } }
	}
	const places = bracePlaces(canvas === null ? emptyScan : scan(canvas))
	return { places, braces: { braces: places.inPlace, escaped: places.escaped, atEnd: true } }
}

/**
 * The text a section with no place pairs its `{{…}}` with (`bracesWithoutPlace`): a note's, or a canvas's text
 * cards' (each card is Markdown rendered with the canvas as its path), joined by blank lines; null for either
 * when the path is neither, isn't there or can't be read.
 */
async function sourceText(plugin: OxidianPlugin, path: string): Promise<{ note: string | null; canvas: string | null }> {
	const file = plugin.app.vault.getFileByPath(path)
	if (!file || (file.extension !== 'md' && file.extension !== 'canvas')) return { note: null, canvas: null }
	let text: string
	try {
		text = await plugin.app.vault.cachedRead(file)
	} catch {
		// Not readable now (deleted, or on a device that hasn't it yet): as a path that is none.
		return { note: null, canvas: null }
	}
	if (file.extension === 'md') return { note: text, canvas: null }
	return { note: null, canvas: canvasCardsText(text) }
}

/** A canvas file's text cards, joined by blank lines; null when it isn't a canvas's JSON. */
function canvasCardsText(json: string): string | null {
	let canvas: unknown
	try {
		canvas = JSON.parse(json)
	} catch {
		// Not JSON (a canvas mid-write, or broken): no cards to pair with, so every `{{…}}` stays text.
		return null
	}
	const nodes = (canvas as { nodes?: unknown })?.nodes
	if (!Array.isArray(nodes)) return null
	const texts = nodes.flatMap((node) => {
		const card = node as { type?: unknown; text?: unknown }
		return card?.type === 'text' && typeof card.text === 'string' ? [card.text] : []
	})
	return texts.join('\n\n')
}

// Rendered text ending a calculation: `=`, maybe followed by spaces and a literal `**`/`__`
// (`**… = **` isn't bold in Markdown, because of the space before the closing marker).
const endsWithEquals = /=\s*(?:\*\*|__)?\s*$/

/**
 * Where each answer goes: right after its calculation's `=`, matched in order with the lines ending in
 * one. A calculation Markdown formats (`2*3*4 =`, italics in the middle) is still found, as the line is
 * read across its elements. Rendering trims spaces (table cells always), so a space is always put between
 * the `=` and the answer.
 */
function calculationAnswers(lines: RenderedLine[], answers: Answer[], mode: TypesetMode): LineEdit[] {
	const edits: LineEdit[] = []
	let next = 0
	for (const line of lines) {
		if (!endsWithEquals.test(line.text)) continue
		const index = answers.findIndex((a, i) => i >= next && renderedEndsWith(line.text, a.query.expression))
		if (index === -1) continue
		next = index + 1
		const at = line.text.lastIndexOf('=') + 1
		for (const insert of answerAfterEquals(answers[index], mode)) edits.push({ line, at, insert })
	}
	return edits
}

/**
 * What goes after a calculation's `=` in rendered text: the answer, spaced from the `=` (rendering trims
 * spaces), its notice, or the muted "working…" of one still being worked out. Inserted at one place in
 * this order (see `applyEdits`).
 */
function answerAfterEquals(answer: Answer, mode: TypesetMode): HTMLElement[] {
	const pending = pendingAnswerElement(answer, ' ')
	if (pending) return [pending]
	const elements: HTMLElement[] = []
	const value = answerValueText(answer)
	const notice = answerNotice(answer)
	if (notice !== null) elements.push(noticeSpan(answer, notice))
	if (answerText(answer) !== null && value !== null) elements.push(answerSpan(answer, ` ${value}`, ' ', typesetLatex(answer, mode)))
	return elements
}

// Rendered text right after maths asking for its answer: an `=`, then nothing more on its line.
const asksAfterMaths = /^[^\S\n]*=[^\S\n]*(?:\n|$)/

/**
 * Answers to maths regions (`$\frac12$ =`, [[Calculate LaTeX formulas]]): each goes after the `=` that
 * follows its drawn maths. Reading view keeps no LaTeX to match them by, so the section's drawn maths are
 * paired in order with its maths regions, and only when there are as many of each: a wrong answer beside a
 * formula is worse than none.
 * @param regions - the section's maths regions (`Scan.maths`), in order
 * @param answers - the section's answers to maths regions
 */
function mathsAnswers(el: HTMLElement, regions: MathsRegion[], answers: Answer[], mode: TypesetMode) {
	if (!answers.length) return
	// Maths inside maths is part of it; an embed's maths is its own sections'.
	const drawn = [...el.querySelectorAll('.math')].filter((maths) => !maths.parentElement?.closest('.math, .internal-embed, .markdown-embed'))
	if (drawn.length !== regions.length) return

	for (const answer of answers) {
		const after = drawn[regions.findIndex((region) => region.from === answer.query.start)]?.nextSibling
		// A text node (`Node.TEXT_NODE`) with the `=` and nothing more on its line.
		if (after?.nodeType !== 3 || !asksAfterMaths.test((after as Text).data)) continue
		const node = after as Text
		const line: RenderedLine = { text: node.data, parts: [{ node, start: 0, offset: 0, length: node.data.length }] }
		const at = node.data.indexOf('=') + 1
		applyEdits([line], answerAfterEquals(answer, mode).map((insert) => ({ line, at, insert })))
	}
}

/**
 * An answer's orange text, or its typeset maths after `spacing` (`typesetLatex`), saying on hover how its
 * units were read (`answerHover`) when there is anything to say.
 */
function answerSpan(answer: Answer, text: string, spacing = '', latex: string | null = null): HTMLElement {
	const hover = answerHover(answer)
	const span = createSpan({ cls: answerClass, attr: hover ? { 'aria-label': hover } : {} })
	setAnswerContent(span, text, spacing, latex)
	return span
}

/**
 * `=` formulas, found by their text in order: the answer goes after a formula without a closing `=`
 * (` = 147`), and a formula whose answer is an error is marked, with the reason on hover. A formula
 * Markdown formats (`=2*3*4`, rendered `=2<em>3</em>4`) is found across its elements. Must run before
 * references are replaced, while the formula's `{{…}}` is still text.
 */
function formulaAnswers(lines: RenderedLine[], answers: Answer[], mode: TypesetMode): LineEdit[] {
	const edits: LineEdit[] = []
	// Where the previous formula ended: formulas are found in order, each one moving the search on,
	// whether it gets an answer here or not.
	let index = 0
	let from = 0

	/** Where the next whole formula is (see `isWholeFormula`); null when it isn't on the page. */
	const findNext = (query: Query): { at: number; found: [number, number] } | null => {
		for (let at = index, offset = from; at < lines.length; at++, offset = 0) {
			const data = lines[at].text
			for (let found = findRendered(data, query.expression, offset); found; found = findRendered(data, query.expression, found[0] + 1)) {
				if (isWholeFormula(data, found, query)) return { at, found }
			}
		}
		return null
	}

	for (const answer of answers) {
		const { query, result } = answer
		const match = findNext(query)
		if (!match) continue
		const [start, end] = match.found
		index = match.at
		from = end
		const line = lines[match.at]
		// An answer still being worked out is no error: it shows where its answer will.
		if ('error' in result && result.job) {
			const pending = query.withEquals ? pendingAnswerElement(answer) : null
			if (pending) edits.push({ line, at: end, insert: pending })
			continue
		}
		if ('error' in result) {
			const wrap = () => {
				const marked = createSpan({ cls: formulaErrorClass })
				marked.setAttr('aria-label', result.error)
				return marked
			}
			edits.push({ line, from: start, to: end, wrap })
			continue
		}
		const text = query.withEquals ? answerText(answer) : null
		if (text === null) continue
		const insert = createSpan({ cls: answerClass })
		setAnswerContent(insert, text, answerSpacing(answer), typesetLatex(answer, mode))
		edits.push({ line, at: end, insert })
	}
	return edits
}

/**
 * Answers to calculations and formulas in plain code blocks, which Reading view shows as written: each
 * one goes into the rendered code, at its line's number in its block and its place in that line, spaced
 * as Live Preview shows it. The section's code blocks are taken in order; a block's answers go into the
 * first rendered block from there whose lines are those answers' lines (a block in a quote or list shows
 * them without the markers), so a code block with a language, or a block without answers, is passed by.
 * @param answers - the section's answers in code blocks, in order
 * @param noteText - the note's text, which the answers' places are in
 */
function addCodeAnswers(el: HTMLElement, answers: Answer[], noteText: string) {
	if (!answers.length) return
	const blocks = [...el.querySelectorAll('pre > code')]
		.filter((code) => {
			// An embed's own code blocks are its sections', not this one's.
			const embed = code.closest('.internal-embed, .markdown-embed')
			// A block in another language holds no calculations, however its lines read.
			const language = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1].toLowerCase() ?? ''
			return (!embed || !el.contains(embed)) && plainBlockLanguages.has(language)
		})
		.map((code) => renderedLines(code, null, true))

	const byBlock = new Map<number, Answer[]>()
	for (const answer of answers) {
		const { block } = answer.query.inCode!
		byBlock.set(block, [...(byBlock.get(block) ?? []), answer])
	}
	/** Where an answer goes in a rendered block: its line there, and the place in that line; null when not in it. */
	const placeIn = (lines: RenderedLine[], { query }: Answer) => {
		const line = lines[query.inCode!.line]
		const at = codeAnswerPlace(line?.text, noteText, query.answerAt)
		return at === null ? null : { line, at }
	}

	let next = 0
	for (const blockAnswers of byBlock.values()) {
		const index = blocks.findIndex((lines, i) => i >= next && blockAnswers.every((answer) => placeIn(lines, answer)))
		if (index === -1) continue
		next = index + 1
		const edits: LineEdit[] = []
		for (const answer of blockAnswers) {
			const text = answerText(answer)
			const notice = answerNotice(answer)
			const place = placeIn(blocks[index], answer)
			const insert = text !== null ? answerSpan(answer, text) : notice !== null ? noticeSpan(answer, notice) : pendingAnswerElement(answer)
			if (insert && place) edits.push({ ...place, insert })
		}
		applyEdits(blocks[index], edits)
	}
}

/**
 * Whether the formula found at [start, end) of rendered text is all of it, not the start of a longer one
 * (`=SUM(1,2)` inside `=SUM(1,2)*2 =`): its `=` starts the text or follows a space or a table border, and
 * after it comes the end of its line, or ` =` when it ends in one or has its answer written.
 */
function isWholeFormula(data: string, [start, end]: [number, number], query: Query): boolean {
	const before = data[start - 1]
	if (before !== undefined && !/[\s|]/.test(before)) return false
	const after = data.slice(end).split('\n')[0]
	return query.withEquals ? after.trim() === '' : /^\s*=/.test(after)
}

/**
 * Bold and inline-code assignments of a variable named like a cell (`**$Q1 = 3**`): marked, with a warning
 * on hover. Plain ones are `markPlainCellNameAssignments`'.
 */
function markCellNameAssignments(el: HTMLElement) {
	for (const candidate of el.querySelectorAll<HTMLElement>('strong, b, code')) {
		if (candidate.closest('pre')) continue
		const name = cellNameAssignment.exec(candidate.textContent ?? '')?.[1]
		if (!name || !isCellShaped(name)) continue
		const warning = cellNameWarning(name)
		candidate.addClass(cellNameWarningClass)
		candidate.setAttr('aria-label', warning)
	}
}

/**
 * Plain assignments (`$Q1 = 3` starting a line) of a variable named like a cell: the line's text up to any
 * markup is marked, with a warning on hover.
 * @param names - the cell-shaped names this section's plain assignments assign, so a line that only looks
 *   like one (shown as maths, say) stays unmarked
 */
function markPlainCellNameAssignments(el: HTMLElement, names: Set<string>) {
	if (!names.size) return
	for (const node of textNodes(el, (text) => cellNameAssignment.test(text))) {
		const name = cellNameAssignment.exec(node.data)?.[1]
		if (!name || !names.has(name) || !startsLine(node)) continue
		const warning = cellNameWarning(name)
		const marked = createSpan({ cls: cellNameWarningClass, text: node.data })
		marked.setAttr('aria-label', warning)
		node.replaceWith(marked)
	}
}

/**
 * Whether rendered text starts a line of a paragraph, list item or heading: only empty elements (a task's
 * checkbox, a list bullet) come before it since the block's start or a line break.
 */
function startsLine(node: Text): boolean {
	if (!/^(?:P|LI|H[1-6])$/.test(node.parentElement?.tagName ?? '')) return false
	for (let sibling = node.previousSibling; sibling && sibling.nodeName !== 'BR'; sibling = sibling.previousSibling) {
		if (sibling.textContent?.trim()) return false
	}
	return true
}

// Rendering drops the `\` of `\$`, so a rendered assignment always starts with `$`.
const cellNameAssignment = new RegExp(`^\\s*\\$(${variableNameSource})\\s*=`, 'u')

/** The note's `{{…}}` a section's page is paired with (see `replaceReferences`). */
interface SourceBraces {
	/**
	 * The source's `{{…}}` the page can show here, in order: the note's, or what `bracesWithoutPlace` found. Empty
	 * when there is no source to read, so every `{{…}}` on the page stays text.
	 */
	braces: Reference[]
	/** Those that show as text and work nothing out (see `Scan.escaped`). */
	escaped: ReadonlySet<Reference>
	/**
	 * Embeds and hover previews, which have no place in the note: a reference shows its end-of-note value,
	 * and so does a `{{$x = …}}` (its variable's), since working it out again at the end would count what it
	 * added twice.
	 */
	atEnd: boolean
	/**
	 * `braces` are the whole note's, for a section with no place in it: the page pairs with the run of them
	 * that reads as its own (see `pairsFor`).
	 */
	run?: {
		/** What the sections of one rendering share (its container), or null. */
		rendering: object | null
		/** Where in the note the section is known to start (see `sectionStart`), or null. */
		anchor: number | null
	}
}

/**
 * By rendering (an embed or hover preview), where in its note the last section ended, or the next one is
 * known to start (see `pairsFor`).
 */
const runEnds = new WeakMap<object, number>()

/**
 * Pairs the page's `{{…}}` with the note's (see `SourceBraces`). A section with no place in the note pairs
 * with the run of the note's `{{…}}` that reads as its own, searched from where the section is known to
 * start: its heading or its embed's subpath, or where the rendering's previous section ended (sections
 * render in order). A run found only by its text, from the top, may read the same elsewhere too: then
 * nothing tells an escaped `{{…}}` from a counted one, and no calculation is paired with an escaped one.
 */
function pairsFor(page: PageBrace[], braces: SourceBraces): (Reference | null)[] {
	const source = braces.braces
	if (!braces.run) return pairBraces(page, source)
	const { rendering, anchor } = braces.run
	const at = anchor ?? (rendering ? runEnds.get(rendering) : undefined)
	let start = at === undefined ? -1 : findRun(page, source, firstAtOrAfter(source, at))
	const placed = start !== -1
	if (!placed) start = findRun(page, source, 0)
	const ambiguous = !placed && (start === -1 || findRun(page, source, start + 1) !== -1)
	if (ambiguous) return pairBraces(page, source.filter((brace) => !braces.escaped.has(brace)))
	if (rendering) runEnds.set(rendering, source[start + page.length - 1].end)
	return pairBraces(page, source.slice(start, start + page.length))
}

/**
 * Where in its note a section with no place given starts, by what its page tells (see `sectionStart` in
 * section-anchor.ts): a heading the section holds, and, for a rendering's first section, its embed's `src`.
 * @param rendering - what the sections of one rendering share (its container), for the embed's `src`
 * @param first - whether no section of the rendering came before
 */
function sectionStartOnPage(plugin: OxidianPlugin, path: string, el: HTMLElement, rendering: object | null, first: boolean): number | null {
	const file = plugin.app.vault.getFileByPath(path)
	const cache = file ? plugin.app.metadataCache.getFileCache(file) : null
	if (!cache) return null
	// `closest` rather than `instanceof`: a popout window has its own `HTMLElement`.
	const container = rendering && 'closest' in rendering ? (rendering as HTMLElement) : null
	const embed = first ? (el.closest('.internal-embed[src]') ?? container?.closest('.internal-embed[src]')) : null
	const heading = (el.matches('[data-heading]') ? el : el.querySelector('[data-heading]'))?.getAttribute('data-heading')
	return sectionStart(cache, { heading: heading || null, src: embed?.getAttribute('src') ?? null })
}

/**
 * Replaces each `{{…}}` with its value as seen at its place in the note. The page's `{{…}}` are paired in
 * order with the source's (`braces`), by their text: one paired with none (it was in code or maths, or no source
 * could be read) stays text, and so does one paired with an escaped one (`\{\{…}}` as a PDF's words are written,
 * `\{{=…}}`, or one in a raw HTML block).
 * @param root - the section, or one of the page's footnotes
 * @param inCalculation - whether a reference at a source position is part of a calculation or formula
 *   (a range then shows as its values instead of a table)
 */
function replaceReferences(
	root: HTMLElement,
	service: VariablesService,
	evaluation: Evaluation,
	braces: SourceBraces,
	sourcePath: string,
	inCalculation: (position: number) => boolean = () => false
) {
	const page = pageBraces(root, skipSelector)
	if (!page.length) return
	const pairs = pairsFor(page, braces)
	const atEnd = Number.POSITIVE_INFINITY

	/** The element for a page `{{…}}` paired with the note's `pair`, or null to leave it as text. */
	const valueFor = (brace: PageBrace, pair: Reference | null): HTMLElement | null => {
		// One Markdown split over elements is read as the note writes it.
		const raw = brace.whole ? brace.raw : pair?.raw
		if (raw === undefined) return null
		const target = braceTarget(raw)
		if (!target) return null
		if (pair && braces.escaped.has(pair)) return null
		// A `{{…}}` the note's text doesn't hold (an escaped `\{\{`, which renders as `{{`: a PDF's words are
		// written so) is text, a reference as a calculation: what the page shows isn't what the note wrote.
		if (!pair) return null
		if (braces.atEnd) {
			const counted: BraceTarget = target.kind === 'assignment' && !hasOptionBar(target.expression) ? { kind: 'variable', name: target.name } : target
			return renderReference(service, evaluation.resolve(counted, atEnd), raw, target, sourcePath)
		}
		const position = pair.start
		const result = evaluation.resolve(target, position)
		return renderReference(service, result, raw, target, sourcePath, undefined, inCalculation(position))
	}

	fillBraces(page, page.map((brace, i) => valueFor(brace, pairs[i])))
}

/**
 * The page's footnotes (`section.footnotes`, its items numbered `fn-1-…` in order): each one's `{{…}}` pair
 * with the note's in that footnote's text, wherever its definition or inline footnote sits.
 * @param places - the note's `{{…}}` by where they show; null when the note's text is unknown
 */
function replaceFootnotes(
	el: HTMLElement,
	service: VariablesService,
	evaluation: Evaluation,
	places: BracePlaces,
	atEnd: boolean,
	sourcePath: string
) {
	const inCalculation = (position: number) => evaluation.answers.some(({ query }) => query.start <= position && position < query.end)
	for (const item of el.querySelectorAll<HTMLElement>('.footnotes li[data-footnote-id]')) {
		const number = Number(/^fn-(\d+)/.exec(item.getAttribute('data-footnote-id') ?? '')?.[1])
		const braces: SourceBraces = {
			braces: places.byFootnote.get(number) ?? [],
			escaped: places.escaped,
			atEnd
		}
		replaceReferences(item, service, evaluation, braces, sourcePath, inCalculation)
	}
}

/** Text nodes of `root` whose text is `wanted`, outside code, maths, embeds and values already shown. */
function textNodes(root: HTMLElement, wanted: (text: string) => boolean): Text[] {
	const nodes: Text[] = []
	const walker = root.doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const text = node as Text
		if (!wanted(text.data)) continue
		// Only what is inside the section counts: an embed's own sections sit inside the embedding note's.
		const skipped = text.parentElement?.closest(skipSelector)
		if (skipped && root.contains(skipped)) continue
		nodes.push(text)
	}
	return nodes
}
