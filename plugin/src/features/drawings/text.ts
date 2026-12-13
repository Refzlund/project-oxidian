import { Component, MarkdownRenderer, type App } from 'obsidian'
import type OxidianPlugin from '../../main'
import { answerClass, answerHover, answerNotice, answerSpacing, answerText, noticeSpan, pendingAnswerElement, renderReference } from '../variables/render'
import { setAnswerContent, typesetLatex } from '../variables/typeset'
import { bindAnswerMenu, drawingTextSite } from '../variables/answer-menu'
import { scan } from '../variables/scan'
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
	if (local && placed) {
		const edits: { at: number; to: number; insert: string }[] = []
		if (showValues) local.references.forEach((r, i) => edits.push({ at: r.start, to: r.end, insert: refMark(i) }))
		if (showAnswers) local.queries.forEach((q, i) => edits.push({ at: q.end, to: q.end, insert: answerMark(i) }))
		edits.sort((a, b) => b.at - a.at)
		for (const e of edits) markdown = markdown.slice(0, e.at) + e.insert + markdown.slice(e.to)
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
	})

	return () => {
		cancelled = true
		component.unload()
		target.remove()
	}
}
