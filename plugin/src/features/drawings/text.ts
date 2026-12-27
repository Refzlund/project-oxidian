import { Component, MarkdownRenderer, type App } from 'obsidian'
import type OxidianPlugin from '../../main'
import { answerClass, answerHover, answerNotice, answerSpacing, answerText, formulaErrorClass, noticeSpan, pendingAnswerElement, referenceText, renderReference, shownAnswerText } from '../variables/render'
import type { Answer } from '../variables/evaluate'
import { setAnswerContent, typesetLatex } from '../variables/typeset'
import { bindAnswerMenu, drawingTextSite } from '../variables/answer-menu'
import type { Result } from '../variables/expression'
import { scan, type Query, type Scan } from '../variables/scan'
import type { VariablesService } from '../variables/service'
import { drawingValues, type DrawingValues } from './values'
import { styleMarksByOwnRules } from '../formatting/section-commands'

/**
 * The values of one drawing block, worked out from the whole note it's in (`noteText`), as the
 * Variables feature does for any note. Null when Variables is off or the block isn't found.
 */
export function valuesFor(plugin: OxidianPlugin, service: VariablesService, noteText: string, path: string, blockFrom?: number): DrawingValues | null {
	if (!plugin.settings.data.variables.enabled) return null
	const noteScan = service.scan(noteText, path)
	const drawings = noteScan.drawings ?? []
	const drawing = blockFrom === undefined ? drawings[0] : (drawings.find((d) => d.from === blockFrom) ?? null)
	if (!drawing) return null
	return drawingValues(drawing, service.evaluate(noteScan, path), (place) => service.volatileAt(path, `${drawing.to} ${place}`))
}

// Private-use characters stand in for values while Obsidian renders the Markdown, so nothing else
// (our own Reading view post-processor included) sees the `{{…}}` or adds answers of its own.
const refMark = (i: number) => `\uE000${i}\uE001`
const answerMark = (i: number) => `\uE002${i}\uE003`
const marks = /\uE000(\d+)\uE001|\uE002(\d+)\uE003/g
// Around a failed `=` formula's text, so it can be marked as a note marks it (`markFailedFormulas`).
const formulaOpenMark = (i: number) => `\uE004${i}\uE005`
const formulaCloseMark = (i: number) => `\uE006${i}\uE007`
const formulaMarks = /\uE004\d+\uE005|\uE006\d+\uE007/g

/** A change to a text: what goes in place of `at`–`to`. */
interface TextEdit {
	at: number
	to: number
	insert: string
}

/** A text with its edits made. Those at one place go in in reverse: the last one given lands first. */
function withEdits(text: string, edits: TextEdit[]): string {
	for (const e of edits.sort((a, b) => b.at - a.at)) text = text.slice(0, e.at) + e.insert + text.slice(e.to)
	return text
}

/** The edits putting a mark in place of each `{{…}}` of a text (`refMark`). */
const referenceEdits = (local: Scan): TextEdit[] => local.references.map((r, i) => ({ at: r.start, to: r.end, insert: refMark(i) }))
/** The edits putting a mark after each calculation of a text, where its answer goes (`answerMark`). */
const answerEdits = (local: Scan): TextEdit[] => local.queries.map((q, i) => ({ at: q.end, to: q.end, insert: answerMark(i) }))

/**
 * Why a `=` formula failed, when its text is to be marked with that reason as a note marks it
 * (`formulaErrorDecorations` in `live-preview.ts`, `reading-view.ts`). Null for an answer, for one still being
 * worked out, and for a calculation, whose failure shows as a "?" after its `=` instead (`answerNotice`).
 * @param query - the formula as scanned in the text itself, whose span is marked
 *   (→ GOTCHA: the answer's own query is placed in the note, where its span is empty)
 */
function formulaFailure(answer: Answer | undefined, query: Query | undefined): string | null {
	if (!answer?.query.formula || !query || query.end <= query.start) return null
	const { result } = answer
	return 'error' in result && !result.job ? result.error : null
}

/**
 * Wraps the rendered text between each failed formula's marks in a span with `formulaErrorClass` and its
 * reason on hover, then takes every formula mark out of the text. Works on a DOM range, so a formula whose
 * text the Markdown renderer split into several elements (`=$a*2*3` holds an italic `2`) is still wrapped whole.
 * @param failures - each failed formula's reason, by its index among the text's calculations
 */
function markFailedFormulas(target: HTMLElement, failures: Map<number, string>): void {
	const doc = target.doc
	/** The text node holding `mark`, and where in it the mark starts. */
	const find = (mark: string): [Text, number] | null => {
		const walker = doc.createTreeWalker(target, NodeFilter.SHOW_TEXT)
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			const at = (n as Text).data.indexOf(mark)
			if (at >= 0) return [n as Text, at]
		}
		return null
	}

	for (const [i, reason] of failures) {
		const open = find(formulaOpenMark(i))
		const close = find(formulaCloseMark(i))
		if (!open || !close) continue
		const range = doc.createRange()
		range.setStart(open[0], open[1] + formulaOpenMark(i).length)
		range.setEnd(close[0], close[1])
		const marked = createSpan({ cls: formulaErrorClass, attr: { 'aria-label': reason } })
		marked.append(range.extractContents())
		range.insertNode(marked)
	}

	// (A mark whose partner the renderer dropped is taken out too, wrapped or not.)
	const walker = doc.createTreeWalker(target, NodeFilter.SHOW_TEXT)
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		const node = n as Text
		if (/[\uE004\uE006]/.test(node.data)) node.data = node.data.replace(formulaMarks, '')
	}
}

/**
 * Renders a text's Markdown into `el` with Obsidian's renderer (so links, formatting and the theme
 * work), with `{{…}}` replaced by values and answers after each `... =`, as seen at the text's place in
 * the note. Returns a function that removes it again.
 * @param edit - changes the text through the drawing, for an answer's menu (`variables/answer-menu.ts`);
 *   without it the menu only reads (its steps, copying the value)
 */
export function renderDrawingText(
	app: App,
	plugin: OxidianPlugin,
	service: VariablesService,
	el: HTMLElement,
	text: string,
	id: string,
	sourcePath: string,
	values: DrawingValues | null,
	edit?: (change: (text: string) => string | null) => void
): () => void {
	const component = new Component()
	component.load()
	let cancelled = false
	const target = el.createDiv({ cls: 'oxidian-drawing-md-inner' })

	const placed = values?.texts.get(id)
	const answers = values?.answers.get(id) ?? []
	const showValues = !!placed && plugin.settings.data.variables.enabled
	const showAnswers = !!placed && plugin.settings.data.math.enabled
	let markdown = text
	// (The answers below name their own `text`; the menu edits this one.)
	const elementText = text
	const local = showValues || showAnswers ? scan(text) : null
	// A failed `=` formula's text is marked, as in a note: it has no "?" of its own (`answerNotice`).
	const failures = new Map<number, string>()
	if (local && placed) {
		const edits = [...(showValues ? referenceEdits(local) : []), ...(showAnswers ? answerEdits(local) : [])]
		if (showAnswers) {
			local.queries.forEach((q, i) => {
				const reason = formulaFailure(answers[i], q)
				if (reason === null) return
				failures.set(i, reason)
				// (Pushed after the answer mark at the same place, so it lands before it: edits at one place go in in reverse.)
				edits.push({ at: q.end, to: q.end, insert: formulaCloseMark(i) }, { at: q.start, to: q.start, insert: formulaOpenMark(i) })
			})
		}
		markdown = withEdits(text, edits)
	}

	void MarkdownRenderer.render(app, markdown, target, sourcePath, component).then(() => {
		// (A table's cell looks: the text box keeps their rules at the end of its own Markdown, not the note's.)
		if (!cancelled) styleMarksByOwnRules(target, text)
		if (cancelled || !local || !placed) return
		const walker = target.doc.createTreeWalker(target, NodeFilter.SHOW_TEXT)
		const nodes: Text[] = []
		for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[\uE000\uE002]/.test((n as Text).data)) nodes.push(n as Text)
		for (const node of nodes) {
			const fragment = createFragment()
			let last = 0
			for (const m of node.data.matchAll(marks)) {
				fragment.append(node.data.slice(last, m.index))
				last = m.index + m[0].length
				if (m[1] !== undefined) {
					const i = Number(m[1])
					const ref = local.references[i]
					const at = placed.references[i]
					if (!ref || !at) continue
					fragment.append(renderReference(service, values!.evaluation.resolve(ref.target, at.start), ref.raw, ref.target, sourcePath))
				} else {
					// As in notes: the spacing (` = ` after a formula), Sheets' TRUE/FALSE, nothing for written answers,
					// "working…" or "gave up" for an answer still being worked out, and the muted "?" (or "no rates yet")
					// of one that asked and failed, its reason on hover (`answerNotice`).
					const answer = answers[Number(m[2])]
					const text = answer ? answerText(answer) : null
					if (answer && text !== null) {
						// Typeset as in notes, when the setting says so ([[Answers as rendered maths]]).
						const span = createSpan({ cls: answerClass })
						setAnswerContent(span, text, answerSpacing(answer), typesetLatex(answer, plugin.settings.data.math.typesetAnswers))
						// The hover says what it says in a note: units read, steps worked.
						const hover = answerHover(answer)
						if (hover) span.setAttr('aria-label', hover)
						const query = local.queries[Number(m[2])]
						bindAnswerMenu(span, answer, () => drawingTextSite(answer, { text: elementText, query, evaluation: values?.evaluation, sourcePath, edit }))
						fragment.append(span)
					} else if (answer) {
						const pending = pendingAnswerElement(answer)
						const notice = pending ? null : answerNotice(answer)
						if (pending) fragment.append(pending)
						else if (notice !== null) fragment.append(noticeSpan(answer, notice))
					}
				}
			}
			fragment.append(node.data.slice(last))
			node.replaceWith(fragment)
		}
		if (failures.size) markFailedFormulas(target, failures)
	}).catch((error: unknown) => console.error('[Oxidian] Drawings: a text could not be shown', error))

	return () => {
		cancelled = true
		component.unload()
		target.remove()
	}
}

/**
 * What `renderDrawingText` shows of a text, as plain text (a PDF's copy or print): the same values and answers, from the
 * same `values` and under the same settings, in the words of `referenceText` and `shownAnswerText`.
 * @param plain - takes the text's Markdown marks away. It runs before the values go in, so a value holding `**` or
 *   `[[…]]` stays as it is.
 */
export function plainDrawingText(
	plugin: OxidianPlugin,
	service: VariablesService,
	text: string,
	id: string,
	sourcePath: string,
	values: DrawingValues | null,
	plain: (markdown: string) => string
): string {
	const placed = values?.texts.get(id)
	if (!values || !placed) return plain(text)
	const { variables, math } = plugin.settings.data
	const answers = values.answers.get(id) ?? []
	const local = scan(text)
	const marked = withEdits(text, [...(variables.enabled ? referenceEdits(local) : []), ...(math.enabled ? answerEdits(local) : [])])
	return plain(marked).replace(marks, (mark, reference: string | undefined, query: string | undefined, at: number, whole: string) => {
		if (reference === undefined) {
			const answer = answers[Number(query)]
			return answer ? shownAnswerText(answer) : ''
		}
		const ref = local.references[Number(reference)]
		const place = placed.references[Number(reference)]
		if (!ref || !place) return ''
		const shown = referenceText(service, values.evaluation.resolve(ref.target, place.start), ref.raw, ref.target, sourcePath)
		if (!shown.includes('\n')) return shown
		// (A range's rows stand on lines of their own, as its table does.)
		const after = whole[at + mark.length]
		return `${at > 0 && whole[at - 1] !== '\n' ? '\n' : ''}${shown}${after !== undefined && after !== '\n' ? '\n' : ''}`
	})
}

/**
 * What the `{{…}}` and calculations of a text come to, as `plainDrawingText` writes them: asking works out a `{{=…}}` no
 * screen has drawn yet, and starts what it needs (a spreadsheet's text, a maths job).
 * @returns empty for a text with none, or with Variables off; null when they aren't in `values` (not worked out yet)
 */
export function drawingTextResults(plugin: OxidianPlugin, text: string, id: string, values: DrawingValues | null): Result[] | null {
	const { variables, math } = plugin.settings.data
	if (!variables.enabled) return []
	const { references, queries } = scan(text)
	if (!references.length && !(math.enabled && queries.length)) return []
	const placed = values?.texts.get(id)
	if (!values || !placed) return null
	const answers = math.enabled ? (values.answers.get(id) ?? []) : []
	return [...placed.references.map((ref) => values.evaluation.resolve(ref.target, ref.start)), ...answers.filter(({ query }) => !query.written).map(({ result }) => result)]
}
