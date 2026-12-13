import { syntaxTree } from '@codemirror/language'
import { Prec, StateEffect, type EditorState, type Extension, type Range } from '@codemirror/state'
import {
	Decoration,
	keymap,
	ViewPlugin,
	WidgetType,
	type DecorationSet,
	EditorView,
	type ViewUpdate
} from '@codemirror/view'
import { editorLivePreviewField, Platform } from 'obsidian'
import type OxidianPlugin from '../../main'
import { notePath } from '../../shared/editor'
import { valueKey } from '../math/value-key'
import { isCellShaped } from '../sheets/address'
import type { Answer, Evaluation } from './evaluate'
import { hibernate, wake, wakeNone } from './hibernate'
import type { Result } from './expression'
import type { BraceTarget } from './brace'
import { withSizeOption, type ReferenceSize } from './reference'
import type { JobRef } from '../math/jobs'
import {
	answerClass,
	answerHover,
	answerNotice,
	answerSpacing,
	answerText,
	noticeSpan,
	renderPendingAnswer,
	shownPending,
	cellNameWarning,
	cellNameWarningClass,
	formulaErrorClass,
	interactiveClass,
	keepRenderedAttr,
	renderReference,
	resizeHandleClass
} from './render'
import { latexToWrite, setAnswerContent, typesetLatex } from './typeset'
import { answerInsertChange } from './answer-actions'
import { bindAnswerMenu, editorSite } from './answer-menu'
import type { TypesetMode } from './typeset-modes'
import { scan, type Scan } from './scan'
import type { VariablesService } from './service'

/** Dispatched to every editor when values may have changed elsewhere (frontmatter, other notes, settings). */
export const refreshVariables = StateEffect.define<null>()

// A `\` before a `$`, unless it is itself escaped (`\\$`). Also before the name is typed (`**\$|**`).
const escapedVariable = /(?<!\\)\\\$/g
const skipNodePattern = /code|math|comment|frontmatter|templater/i

/** The answers shown in each editor, so Tab can insert the one at the cursor. */
const shownAnswers = new WeakMap<EditorView, Answer[]>()

/** Each editor's note, evaluated as last drawn: what the maths editor reads names from (`namesAssignedBefore`). */
const drawnEvaluations = new WeakMap<EditorView, Evaluation>()

/**
 * @description The names of the variables assigned above a place in an editor's note (each assignment ended
 * by then), as its Live Preview last evaluated it: the words a formula's field there turns into names
 * (`maths-editor/conversions.ts`). None while the editor shows neither values nor answers.
 * @param view - the editor
 * @param position - where the formula starts
 */
export function namesAssignedBefore(view: EditorView, position: number): Set<string> {
	const assignments = drawnEvaluations.get(view)?.assignments ?? []
	return new Set(assignments.filter((assignment) => assignment.end <= position).map((assignment) => assignment.name))
}

class ReferenceWidget extends WidgetType {
	readonly #key: string

	constructor(
		private readonly service: VariablesService,
		private readonly result: Result,
		private readonly raw: string,
		private readonly target: BraceTarget,
		private readonly sourcePath: string,
		/** Part of a calculation or formula: a range shows as its values, not as a table. */
		private readonly inCalculation: boolean
	) {
		super()
		// The generation is part of the key: how a value is drawn can change without the value changing
		// (e.g. `{{Picture|}}` after its Picture Style changes).
		this.#key = `${service.generation}|${inCalculation}|${valueKey(result)}`
	}

	eq(other: ReferenceWidget) {
		return other.#key === this.#key && other.raw === this.raw && other.sourcePath === this.sourcePath
	}

	toDOM(view: EditorView) {
		const el: HTMLElement = renderReference(
			this.service,
			this.result,
			this.raw,
			this.target,
			this.sourcePath,
			(size) => resizeReference(view, el, this.raw, size),
			this.inCalculation
		)
		// A picture gets its height once its image loads; the editor needs to re-measure its lines then.
		for (const img of el.querySelectorAll('img')) img.addEventListener('load', () => view.requestMeasure(), { once: true })
		wake(el, this.#scope)
		return el
	}

	// Scrolled out of view, or the cursor moved into it: a map stays loaded for when it's drawn again.
	destroy(dom: HTMLElement) {
		hibernate(dom, this.#scope)
	}

	get #scope() {
		return `${this.sourcePath}\n${this.raw}`
	}

	// Values elsewhere can change mid-drag (autosave, sync); redrawing then would cancel the drag.
	// Only for the same reference: CodeMirror also offers elements of neighbouring widgets.
	updateDOM(dom: HTMLElement, view: EditorView, from?: WidgetType) {
		if (!(from instanceof ReferenceWidget) || from.raw !== this.raw || from.sourcePath !== this.sourcePath) return false
		if (dom.querySelector('.is-resizing')) return true
		// A map that would be drawn the same stays, rather than reloading (see keepRenderedAttr).
		const kept = dom.querySelector(`[${keepRenderedAttr}]`)?.getAttribute(keepRenderedAttr)
		if (kept === undefined || kept === null) return false
		const fresh = renderReference(
			this.service,
			this.result,
			this.raw,
			this.target,
			this.sourcePath,
			(size) => resizeReference(view, dom, this.raw, size),
			this.inCalculation
		)
		return fresh.querySelector(`[${keepRenderedAttr}]`)?.getAttribute(keepRenderedAttr) === kept
	}

	// Clicking a value puts the cursor there, which shows the raw {{...}} for editing; dragging a
	// picture's resize corner, and links and buttons (an address, a map's open button), are handled by
	// the value itself. A map's own frame gets its events directly.
	ignoreEvent(event: Event) {
		return event.target instanceof Element && !!event.target.closest(`.${resizeHandleClass}, .${interactiveClass}, iframe`)
	}
}

/** Writes a new size into the `{{raw}}` reference drawn as `el`. */
function resizeReference(view: EditorView, el: HTMLElement, raw: string, size: ReferenceSize) {
	if (!el.isConnected) return
	const from = view.posAtDOM(el)
	const text = `{{${raw}}}`
	if (view.state.doc.sliceString(from, from + text.length) !== text) return
	// Inside a table, `|` would start a new cell.
	const inTable = view.state.doc.lineAt(from).text.trimStart().startsWith('|')
	const insert = withSizeOption(raw, size, inTable)
	if (insert === raw) return
	view.dispatch({
		changes: { from: from + 2, to: from + 2 + raw.length, insert },
		// Not 'input': each resize is its own undo step.
		userEvent: 'resize'
	})
}

/** The orange answer after `=`, as text or typeset maths. Clicking it writes it into the note; Alt-clicking writes it as LaTeX. (Exported for tests.) */
export class AnswerWidget extends WidgetType {
	constructor(
		private readonly answer: Answer,
		private readonly text: string,
		/** The LaTeX it is drawn as (`typesetLatex`), or null for its text. */
		private readonly latex: string | null,
		/** Whether Alt-click writes it as LaTeX: not in code, where `$` is no maths. */
		private readonly writesLatex: boolean
	) {
		super()
	}

	eq(other: AnswerWidget) {
		// The jobs too: the same answer from other inputs (`$a` now -3, not 3) has other steps on hover.
		return (
			other.text === this.text &&
			other.latex === this.latex &&
			other.writesLatex === this.writesLatex &&
			other.answer.query.answerAt === this.answer.query.answerAt &&
			valueKey(other.answer.jobs) === valueKey(this.answer.jobs)
		)
	}

	toDOM(view: EditorView) {
		// In the editor's own document, not the main window's (`createSpan`): a typeset answer's drawing puts its
		// stylesheets into the document of the element it is drawn in, which in a pop-out window is the pop-out's.
		const el = view.dom.ownerDocument.createElement('span')
		el.className = answerClass
		setAnswerContent(el, this.text, answerSpacing(this.answer), this.latex)
		const help = `${this.writesLatex ? 'Click or press Tab to insert; Alt-click to insert as LaTeX' : 'Click or press Tab to insert'}; right-click for more`
		el.setAttr('aria-label', [answerHover(this.answer), help].filter(Boolean).join('\n'))
		el.addEventListener('mousedown', (event) => {
			event.preventDefault()
			// The right button (and Ctrl-click on a Mac, the same press there) opens the answer's menu instead (`answer-menu.ts`).
			if (event.button === 0 && !(event.ctrlKey && Platform.isMacOS)) insertAnswer(view, this.answer, event.altKey)
		})
		const { answer, writesLatex } = this
		bindAnswerMenu(el, answer, () =>
			editorSite(view, answer, {
				evaluation: drawnEvaluations.get(view),
				inCode: !!answer.query.inCode || isInsideSkippedNode(view.state, answer.query.answerAt),
				writesLatex,
				sourcePath: notePath(view.state),
				insert: (current, asLatex) => insertAnswer(view, current, asLatex)
			})
		)
		return el
	}

	ignoreEvent() {
		return true
	}
}

/** What shows instead of an answer that can't be given yet ("no rates yet", `answerNotice`): muted, not insertable. */
class NoticeWidget extends WidgetType {
	constructor(
		private readonly answer: Answer,
		private readonly text: string
	) {
		super()
	}

	eq(other: NoticeWidget) {
		const reason = ({ result }: Answer) => ('error' in result ? result.error : '')
		return other.text === this.text && other.answer.query.answerAt === this.answer.query.answerAt && reason(other.answer) === reason(this.answer)
	}

	toDOM() {
		return noticeSpan(this.answer, this.text)
	}
}

/** In place of an answer still being worked out: "working…", or "gave up" with Try again (`renderPendingAnswer`). Never written into the note. */
class PendingAnswerWidget extends WidgetType {
	constructor(
		private readonly job: JobRef,
		private readonly spacing: string,
		private readonly reason: string
	) {
		super()
	}

	eq(other: PendingAnswerWidget) {
		return other.job.key === this.job.key && other.job.state === this.job.state && other.spacing === this.spacing && other.reason === this.reason
	}

	toDOM() {
		const el = renderPendingAnswer(this.job, this.spacing, this.reason)
		// Not an answer: a press on it mustn't move the cursor or select (Try again handles its own).
		el.addEventListener('mousedown', (event) => event.preventDefault())
		return el
	}

	ignoreEvent() {
		return true
	}
}

/**
 * Writes an answer into the note after its `=`: as note text, with `\$` where the note would read a `$` as
 * maths, or as LaTeX, `$\frac{1}{2}$`, which in code it never is (`answerInsertChange`). The answer menu's
 * "Insert the answer" writes it this way too (`answer-menu.ts`).
 */
export function insertAnswer(view: EditorView, answer: Answer, asLatex = false) {
	const { answerAt } = answer.query
	// The editor's code covers inline code and fenced blocks too, where a `\` would show as well.
	const inCode = !!answer.query.inCode || isInsideSkippedNode(view.state, answerAt)
	const change = answerInsertChange(answer, { text: view.state.doc.toString(), query: answer.query, inCode }, asLatex)
	if (change === null) return
	view.dispatch({
		changes: change,
		// (After the answer: a formula's own `=` moved out makes the change start before `answerAt`.)
		selection: { anchor: change.from + change.insert.length },
		userEvent: 'input'
	})
	view.focus()
}

/**
 * The shown answer the cursor is right after (only spaces between it and the calculation's `=`), if any; for a
 * formula asking with its own `=` (`$\frac12=$`), the cursor may also be between that `=` and the closing `$`.
 */
function answerAtCursor(view: EditorView): Answer | null {
	const cursor = view.state.selection.main
	if (!cursor.empty || view.state.selection.ranges.length !== 1) return null
	const line = view.state.doc.lineAt(cursor.head)
	const answer = shownAnswers.get(view)?.find(({ query }) => {
		if (query.end < line.from || query.end > line.to) return false
		if (cursor.head >= query.end) return view.state.doc.sliceString(query.end, cursor.head).trim() === ''
		// Inside the maths, after its own `=`: only spaces and the closing `$` to come.
		const inside = query.equalsInMaths
		return !!inside && cursor.head >= inside.to && view.state.doc.sliceString(cursor.head, query.end).replace(/\$/g, '').trim() === ''
	})
	return answer ?? null
}

/** Tab, with the cursor right after a calculation's `=`, inserts its answer. */
const insertAnswerOnTab = Prec.high(
	keymap.of([
		{
			key: 'Tab',
			run: (view) => {
				const answer = answerAtCursor(view)
				if (!answer) return false
				insertAnswer(view, answer)
				return true
			}
		}
	])
)

/**
 * The command "Insert answer as LaTeX": the answer after the cursor's `=` written as `$…$`. False when there
 * is none to write (`checking` asks only that).
 */
export function insertAnswerAsLatex(view: EditorView, checking: boolean): boolean {
	const answer = answerAtCursor(view)
	if (!answer || latexToWrite(answer) === null || isInsideSkippedNode(view.state, answer.query.answerAt)) return false
	if (!checking) insertAnswer(view, answer, true)
	return true
}

export function variablesLivePreview(plugin: OxidianPlugin, service: VariablesService): Extension {
	plugin.register(wakeNone)
	const decorations = ViewPlugin.fromClass(
		class {
			decorations: DecorationSet

			/** The note's scan and values; only recomputed when the text or outside values change, not on cursor moves. */
			#note: { doc: EditorState['doc']; path: string; scan: Scan; evaluation: Evaluation } | null = null

			constructor(view: EditorView) {
				this.decorations = this.build(view)
			}

			update(update: ViewUpdate) {
				const modeChanged =
					update.startState.field(editorLivePreviewField, false) !==
					update.state.field(editorLivePreviewField, false)
				const parsed = syntaxTree(update.startState) !== syntaxTree(update.state)
				const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshVariables)))
				if (refreshed) this.#note = null
				// Obsidian can attach the note to the editor after its first draw, without a change of its own.
				const noteChanged = !!this.#note && this.#note.path !== notePath(update.state)
				if (
					update.docChanged ||
					update.viewportChanged ||
					update.selectionSet ||
					modeChanged ||
					parsed ||
					refreshed ||
					noteChanged
				) {
					this.decorations = this.build(update.view)
				}
			}

			/** Each hidden `\` together with its `$`, so the cursor never stops between them (see escapeDecorations). */
			escapes: DecorationSet = Decoration.none

			build(view: EditorView): DecorationSet {
				const { variables, math, wysiwyg } = plugin.settings.data
				const showValues = variables.enabled && variables.livePreview
				const showAnswers = math.enabled && math.livePreview
				// Rendered editing hides Markdown's marks while editing; the `\` in `\$income` is one of them.
				const hideEscapes = variables.enabled && wysiwyg.enabled
				const { state } = view
				shownAnswers.delete(view)
				drawnEvaluations.delete(view)
				this.escapes = Decoration.none
				if (!state.field(editorLivePreviewField, false)) return Decoration.none
				const escapes = hideEscapes ? escapeDecorations(view) : null
				if (escapes) this.escapes = Decoration.set(escapes.atomic, true)
				if (!showValues && !showAnswers) return Decoration.set(escapes?.hidden ?? [], true)

				const path = notePath(state)
				if (!this.#note || this.#note.doc !== state.doc || this.#note.path !== path) {
					// Values depend on assignments anywhere above, so the whole note is scanned.
					const noteScan = scan(state.doc.toString())
					this.#note = { doc: state.doc, path, scan: noteScan, evaluation: service.evaluate(noteScan, path) }
				}
				const { scan: noteScan, evaluation } = this.#note
				drawnEvaluations.set(view, evaluation)

				const ranges: Range<Decoration>[] = [...(escapes?.hidden ?? [])]
				if (showValues) {
					ranges.push(...referenceDecorations(service, view, noteScan, evaluation, path))
					ranges.push(...cellNameWarnings(view, noteScan))
				}
				if (showAnswers) {
					const answers = evaluation.answers.filter((a) => 'value' in a.result && !a.query.written)
					shownAnswers.set(view, answers)
					// Failures too: each shows its notice, a "?" or "no rates yet" (`answerNotice`); Tab takes only answers.
					ranges.push(...answerDecorations(view, evaluation.answers, math.typesetAnswers))
					ranges.push(...pendingAnswerDecorations(view, evaluation.answers))
					ranges.push(...formulaErrorDecorations(view, evaluation.answers))
				}
				return Decoration.set(ranges, true)
			}
		},
		{
			decorations: (value) => value.decorations,
			provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.escapes ?? Decoration.none)
		}
	)
	return [decorations, insertAnswerOnTab]
}

const hiddenEscape = Decoration.replace({})
const escapeUnit = Decoration.mark({})

/** `\$` outside code and maths (`\$income`): the `\` is hidden, and `\$` kept as one unit. */
export function escapeDecorations(view: EditorView): { hidden: Range<Decoration>[]; atomic: Range<Decoration>[] } {
	const hidden: Range<Decoration>[] = []
	const atomic: Range<Decoration>[] = []
	for (const { from, to } of view.visibleRanges) {
		const text = view.state.doc.sliceString(from, to)
		for (const m of text.matchAll(escapedVariable)) {
			const at = from + m.index
			if (isInsideSkippedNode(view.state, at + 1)) continue
			hidden.push(hiddenEscape.range(at, at + 1))
			atomic.push(escapeUnit.range(at, at + 2))
		}
	}
	return { hidden, atomic }
}

function isVisible(view: EditorView, from: number, to: number) {
	return view.visibleRanges.some((r) => to >= r.from && from <= r.to)
}

function referenceDecorations(
	service: VariablesService,
	view: EditorView,
	noteScan: Scan,
	evaluation: Evaluation,
	sourcePath: string
): Range<Decoration>[] {
	const { state } = view
	const ranges: Range<Decoration>[] = []
	for (const ref of noteScan.references) {
		if (!isVisible(view, ref.start, ref.end)) continue
		if (isBeingEdited(state, ref.start, ref.end) || isInsideSkippedNode(state, ref.start + 2)) continue
		const result = evaluation.resolve(ref.target, ref.start)
		const inCalculation = noteScan.queries.some((q) => q.start <= ref.start && ref.end <= q.end)
		ranges.push(
			Decoration.replace({ widget: new ReferenceWidget(service, result, ref.raw, ref.target, sourcePath, inCalculation) }).range(
				ref.start,
				ref.end
			)
		)
	}
	return ranges
}

/** Each answer's widget at its place, drawn as text or typeset maths as `mode` says (`typesetLatex`). */
function answerDecorations(view: EditorView, answers: Answer[], mode: TypesetMode): Range<Decoration>[] {
	const ranges: Range<Decoration>[] = []
	for (const answer of answers) {
		const { answerAt } = answer.query
		if (!isVisible(view, answerAt, answerAt)) continue
		const text = answerText(answer)
		const notice = text === null ? answerNotice(answer) : null
		if (text === null && notice === null) continue
		// At the end of the line the answer follows the cursor; before closing markup (`**`) it stays in front of it.
		const atLineEnd = view.state.doc.lineAt(answerAt).to === answerAt
		// The editor knows code the scanner can miss (a fence in a callout): nothing there is maths.
		const inCode = isInsideSkippedNode(view.state, answerAt)
		const latex = inCode ? null : typesetLatex(answer, mode)
		const widget = text !== null ? new AnswerWidget(answer, text, latex, !inCode && latexToWrite(answer) !== null) : new NoticeWidget(answer, notice as string)
		ranges.push(Decoration.widget({ widget, side: atLineEnd ? 1 : -1 }).range(answerAt))
	}
	return ranges
}

/** Answers still being worked out, where their answers would go (see `shownPending`). */
export function pendingAnswerDecorations(view: EditorView, answers: Answer[]): Range<Decoration>[] {
	const ranges: Range<Decoration>[] = []
	for (const answer of answers) {
		const job = shownPending(answer)
		const { answerAt } = answer.query
		if (!job || !('error' in answer.result) || !isVisible(view, answerAt, answerAt)) continue
		const atLineEnd = view.state.doc.lineAt(answerAt).to === answerAt
		const widget = new PendingAnswerWidget(job, answerSpacing(answer), answer.result.error)
		ranges.push(Decoration.widget({ widget, side: atLineEnd ? 1 : -1 }).range(answerAt))
	}
	return ranges
}

/** A `=` formula whose answer is an error: its text is marked, with the reason on hover. Not one still being worked out. */
function formulaErrorDecorations(view: EditorView, answers: Answer[]): Range<Decoration>[] {
	const ranges: Range<Decoration>[] = []
	for (const { query, result } of answers) {
		if (!query.formula || !('error' in result) || result.job || query.end <= query.start) continue
		if (!isVisible(view, query.start, query.end)) continue
		const attributes = { title: result.error, 'aria-label': result.error }
		ranges.push(Decoration.mark({ class: formulaErrorClass, attributes }).range(query.start, query.end))
	}
	return ranges
}

/** Assignments of a variable named like a cell (`**$Q1 = 3**`): marked, with a warning on hover. */
function cellNameWarnings(view: EditorView, noteScan: Scan): Range<Decoration>[] {
	const ranges: Range<Decoration>[] = []
	for (const assignment of noteScan.assignments) {
		if (!isCellShaped(assignment.name) || assignment.end <= assignment.start) continue
		if (!isVisible(view, assignment.start, assignment.end)) continue
		const warning = cellNameWarning(assignment.name)
		const attributes = { title: warning, 'aria-label': warning }
		ranges.push(Decoration.mark({ class: cellNameWarningClass, attributes }).range(assignment.start, assignment.end))
	}
	return ranges
}

function isBeingEdited(state: EditorState, start: number, end: number) {
	return state.selection.ranges.some((range) => range.from <= end && range.to >= start)
}

function isInsideSkippedNode(state: EditorState, pos: number) {
	for (let node: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, 1); node; ) {
		if (skipNodePattern.test(node.name)) return true
		node = node.parent as typeof node
	}
	return false
}
