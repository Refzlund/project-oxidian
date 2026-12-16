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
import type { Answer, Evaluation } from './evaluate'
import { hibernate, wake, wakeNone } from './hibernate'
import type { Result } from './expression'
import type { BraceTarget } from './brace'
import { withSizeOption, type ReferenceSize } from './reference'
import type { JobRef } from '../math/jobs'
import type { FractionSize } from '../math/notation-symbols'
import {
	answerClass,
	answerHover,
	answerNotice,
	answerSpacing,
	answerText,
	noticeSpan,
	renderPendingAnswer,
	shownPending,
	formulaErrorClass,
	interactiveClass,
	keepRenderedAttr,
	renderReference,
	resizeHandleClass
} from './render'
import { latexToWrite, setAnswerContent, typesetLatex } from './typeset'
import { answerInsertChange } from './answer-actions'
import { bindAnswerMenu, editorSite } from './answer-menu'
import { formulaMenuOpener } from './formula-menu'
import type { TypesetMode } from './typeset-modes'
import { scan, type Query, type Scan } from './scan'
import type { VariablesService } from './service'
import { drawnFormulas } from '../maths-editor/live-preview'
import { afterMathsClass, mathsClass } from '../maths-editor/field-widget'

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

	// Clicking a value puts the cursor there, which shows the raw {{...}} for editing (a picture's click
	// chooses it for the image bar instead, `image-bar.ts`, unless a modifier is held); dragging a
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
				insert: (current, asLatex, fraction) => insertAnswer(view, current, asLatex, fraction)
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
 * @param fraction - the size its fractions are written at as LaTeX; the settings' when absent
 */
export function insertAnswer(view: EditorView, answer: Answer, asLatex = false, fraction?: FractionSize) {
	const { answerAt } = answer.query
	// The editor's code covers inline code and fenced blocks too, where a `\` would show as well.
	const inCode = !!answer.query.inCode || isInsideSkippedNode(view.state, answerAt)
	const change = answerInsertChange(answer, { text: view.state.doc.toString(), query: answer.query, inCode }, asLatex, fraction)
	if (change === null) return
	view.dispatch({
		changes: change,
		// After the answer, which is where its place goes: a formula's own `=` moved out makes the change start
		// before `answerAt`, and an answer written inside display maths leaves the cursor after the block, not in it.
		selection: { anchor: view.state.changes(change).mapPos(answerAt, 1) },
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

			/** The answers drawn into display formulas' drawings (`placeDisplayAnswers`), as the last build wants them. */
			#displayAnswers: DisplayAnswer[] = []

			/** Those answers' elements as drawn, by where their formula starts. */
			readonly #placed = new Map<number, PlacedAnswer>()

			/** A placing is queued (`#placeSoon`). */
			#placing = false

			/** The editor is gone: nothing more is placed. */
			#destroyed = false

			/** A right-click on a formula: its answer's menu, or Calculate (`formula-menu.ts`). */
			readonly #onContextMenu: (event: MouseEvent) => void

			/**
			 * Obsidian's block drawings becoming drawings: its maths widget is a plain `.math` when CodeMirror puts it on
			 * the page, and a `.math-block` only once it has drawn, a promise later, after every placing of that update
			 * has looked for it. Its drawing brings no update that places it, so this does (`#placeSoon`).
			 */
			readonly #drawingsDrawn: MutationObserver | null

			constructor(private readonly view: EditorView) {
				this.decorations = this.build(view)
				// (The editor's own window's: a pop-out window has its own.)
				const page = view.contentDOM.ownerDocument.defaultView
				this.#drawingsDrawn = page
					? new page.MutationObserver((records) => {
							if (records.some(({ target }) => (target as Element).classList?.contains('math-block'))) this.#placeSoon(view)
						})
					: null
				this.#drawingsDrawn?.observe(view.contentDOM, { subtree: true, attributes: true, attributeFilter: ['class'] })
				this.#onContextMenu = formulaMenuOpener(view, {
					// As the answers it opens for are shown: not while Live Preview hides them.
					enabled: () => plugin.settings.data.math.enabled && plugin.settings.data.math.livePreview,
					note: () => this.#note,
					site: (answer) => answerSiteIn(view, answer)
				})
				// Before the formula's own listeners and Obsidian's: a formula's menu is its answer's, when it has one.
				view.contentDOM.addEventListener('contextmenu', this.#onContextMenu, { capture: true })
				this.#placeSoon(view)
			}

			/** CodeMirror has drawn and not yet measured: each display answer goes into its drawing now, so its height counts. */
			docViewUpdate(view: EditorView) {
				placeDisplayAnswers(view, this.#displayAnswers, this.#placed)
			}

			/**
			 * The display answers placed once the editor's update is over, whether it drew anything or not: they can change
			 * with nothing drawn (the viewport arriving after the first drawing, which has no `docViewUpdate`; answers
			 * changed elsewhere), and by then the drawing is the state's. Measured again when that moved anything, as an
			 * answer may make its formula taller. Not at all while every one is placed as wanted.
			 */
			#placeSoon(view: EditorView) {
				if (this.#placing || !needsPlacing(this.#displayAnswers, this.#placed)) return
				this.#placing = true
				queueMicrotask(() => {
					this.#placing = false
					if (!this.#destroyed && placeDisplayAnswers(view, this.#displayAnswers, this.#placed)) view.requestMeasure()
				})
			}

			destroy() {
				this.#destroyed = true
				this.#drawingsDrawn?.disconnect()
				this.view.contentDOM.removeEventListener('contextmenu', this.#onContextMenu, { capture: true })
				for (const { element } of this.#placed.values()) element.remove()
				this.#placed.clear()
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
				// What hides an answer (`isVisible`): a fold, a callout drawn as one block. A fold shorter than 20 characters
				// moves no visible range, so it brings no viewport change.
				const hidersChanged = update.startState.facet(EditorView.decorations) !== update.state.facet(EditorView.decorations)
				if (
					update.docChanged ||
					update.viewportChanged ||
					update.selectionSet ||
					// Obsidian shows a touched block's source only while the editor has focus, so where a block's answer
					// goes (`inDisplayDrawing`) changes with focus alone.
					update.focusChanged ||
					modeChanged ||
					parsed ||
					refreshed ||
					noteChanged ||
					hidersChanged
				) {
					this.decorations = this.build(update.view)
					this.#placeSoon(update.view)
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
				this.#displayAnswers = []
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
				}
				if (showAnswers) {
					const answers = evaluation.answers.filter((a) => 'value' in a.result && !a.query.written)
					shownAnswers.set(view, answers)
					// A display formula's answer goes into its drawing: a widget after it would stand below it, or nowhere.
					const inDrawing = new Set(evaluation.answers.filter(({ query }) => inDisplayDrawing(view, query)))
					const inText = evaluation.answers.filter((answer) => !inDrawing.has(answer))
					// Failures too: each shows its notice, a "?" or "no rates yet" (`answerNotice`); Tab takes only answers.
					ranges.push(...answerDecorations(view, inText, math.typesetAnswers))
					ranges.push(...pendingAnswerDecorations(view, inText))
					ranges.push(...formulaErrorDecorations(view, evaluation.answers))
					this.#displayAnswers = displayAnswers(view, [...inDrawing], math.typesetAnswers)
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

/**
 * @description Whether a place, or a stretch, of the note is drawn: in the viewport, and hidden by no replacement from
 * the editor's state (a fold, Obsidian's callout, a formula's drawing). A replacement hides what lies strictly inside
 * it, and what ends where it ends when the replacement began on a line before the one the place or stretch starts on:
 * a fold or a callout swallows the lines it covers, and a widget at its end stood after the fold's marker or below the
 * callout. A block hides a place at its end whatever line it began on: a one-line callout's answer stood below it too.
 * A formula's own drawing begins on the line its calculation starts on (an indented block's at that line's start), so
 * the answer right after an inline one is drawn; a display block's answer goes into its drawing, asked as a stretch.
 * → GOTCHA: not CodeMirror's `visibleRanges`, which leave out a replacement from the editor's state of 20 characters
 *   or more, are never empty, and leave out two such replacements side by side as one stretch. The place right after a
 *   formula that long was in none when the formula ended the note (`$\dfrac12\cdot\dfrac34=$` there showed no answer),
 *   or when a fold followed it on a heading's line. Counting the viewport's edges as drawn as well was no better: a
 *   folded last section and a callout ending the note end there too.
 * → NOTE: only the state's decorations are read, as CodeMirror reads them for its layout: a view plugin's are asked of
 *   the plugin, and this one's are being built. Folds, the maths drawings and Obsidian 1.15.1's callouts are the state's.
 * @param view - the editor
 * @param from - where the place or stretch starts: a calculation's answer's place, a reference, a formula
 * @param to - where it ends: `from` for a place
 * (Exported for tests.)
 */
export function isVisible(view: Pick<EditorView, 'state' | 'viewport'>, from: number, to: number): boolean {
	const { viewport, state } = view
	if (to < viewport.from || from > viewport.to) return false
	const line = state.doc.lineAt(from).number
	let hidden = false
	for (const source of state.facet(EditorView.decorations)) {
		if (typeof source === 'function') continue
		source.between(from, to, (start, end, decoration) => {
			// (A mark hides nothing; a widget, which takes no room, can't start before a place and reach it.)
			if (!decoration.point || start >= from) return
			const swallowsItsLine = state.doc.lineAt(start).number < line || (from === to && decoration.spec.block === true)
			if (to < end || (to === end && swallowsItsLine)) {
				hidden = true
				return false
			}
		})
		if (hidden) return false
	}
	return true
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

/**
 * The widget an answer is drawn as: its text or typeset maths as `mode` says (`typesetLatex`), or its notice (a
 * "?", "no rates yet"); null when it shows nothing, or is still being worked out (`pendingWidget`).
 */
function answerWidget(view: EditorView, answer: Answer, mode: TypesetMode): AnswerWidget | NoticeWidget | null {
	const text = answerText(answer)
	const notice = text === null ? answerNotice(answer) : null
	if (text === null && notice === null) return null
	// The editor knows code the scanner can miss (a fence in a callout): nothing there is maths.
	const inCode = isInsideSkippedNode(view.state, answer.query.answerAt)
	const latex = inCode ? null : typesetLatex(answer, mode)
	return text !== null ? new AnswerWidget(answer, text, latex, !inCode && latexToWrite(answer) !== null) : new NoticeWidget(answer, notice as string)
}

/** The widget of an answer still being worked out ("working…", `shownPending`); null for any other answer. */
function pendingWidget(answer: Answer): PendingAnswerWidget | null {
	const job = shownPending(answer)
	return job && 'error' in answer.result ? new PendingAnswerWidget(job, answerSpacing(answer), answer.result.error) : null
}

/** A widget at an answer's place: at the end of the line it follows the cursor; before closing markup (`**`) it stays in front of it. */
function widgetAt(view: EditorView, answerAt: number, widget: WidgetType): Range<Decoration> {
	const atLineEnd = view.state.doc.lineAt(answerAt).to === answerAt
	return Decoration.widget({ widget, side: atLineEnd ? 1 : -1 }).range(answerAt)
}

/** Each answer's widget at its place, drawn as text or typeset maths as `mode` says (`typesetLatex`). */
function answerDecorations(view: EditorView, answers: Answer[], mode: TypesetMode): Range<Decoration>[] {
	const ranges: Range<Decoration>[] = []
	for (const answer of answers) {
		const { answerAt } = answer.query
		const widget = isVisible(view, answerAt, answerAt) ? answerWidget(view, answer, mode) : null
		if (widget) ranges.push(widgetAt(view, answerAt, widget))
	}
	return ranges
}

/** Answers still being worked out, where their answers would go (see `shownPending`). */
export function pendingAnswerDecorations(view: EditorView, answers: Answer[]): Range<Decoration>[] {
	const ranges: Range<Decoration>[] = []
	for (const answer of answers) {
		const { answerAt } = answer.query
		const widget = isVisible(view, answerAt, answerAt) ? pendingWidget(answer) : null
		if (widget) ranges.push(widgetAt(view, answerAt, widget))
	}
	return ranges
}

/**
 * @description The answer menu's place for an answer in an editor, as its widget's own menu gives it (`editorSite`).
 * @returns null when the editor shows no answer there any more
 */
function answerSiteIn(view: EditorView, answer: Answer) {
	const inCode = isInsideSkippedNode(view.state, answer.query.answerAt)
	return editorSite(view, answer, {
		evaluation: drawnEvaluations.get(view),
		inCode: !!answer.query.inCode || inCode,
		writesLatex: !inCode && latexToWrite(answer) !== null,
		sourcePath: notePath(view.state),
		insert: (current, asLatex, fraction) => insertAnswer(view, current, asLatex, fraction)
	})
}

/*
	──────────────────────────────
	   A display formula's answer
	──────────────────────────────
	`$$⏎1 + 2 \cdot 3 =⏎$$` asks for its answer at the end of the block's last line: a place the block's drawing
	covers, the maths editor's (`maths-editor/live-preview.ts`) or Obsidian's, both inclusive at their end. A widget
	there was drawn nowhere, except while CodeMirror drew an empty line below the block (the caret right after it,
	`line-below-block.ts` `lineBelowOf`, or a block ending the note): then on that line, at its start, as if typed
	there. So the answer goes into the formula's own drawing, after its maths, as an inline formula's goes after it.
	So does the answer of display maths the maths editor draws within a line (`$$` after a quote's `> `, or after
	text): its drawing is a box of its own, centred, and a widget after it stood below it, at the line's start.

	→ KEY: a plugin's decorations can't add a block, and the block's widget comes from the maths editor's state,
	  which holds no answers. So the answer's element is put into the drawing once CodeMirror has drawn it, before
	  it measures (`docViewUpdate`), or once an update that drew nothing is over, and kept there while it is the
	  same. The maths editor keeps it when it draws its maths again or opens its field (`afterMathsClass`).
	→ GOTCHA: Obsidian's own block (the maths editor off, or a formula left to MathJax) draws its maths a promise
	  later, emptying its element: its answer goes in after that, in a microtask queued after Obsidian's. A block it
	  draws anew is no `.math-block` until then (Obsidian 1.15.1's maths widget adds the class as it draws), so the
	  placings of the update that made it find nothing: the class arriving places it (`#drawingsDrawn`).
*/

/** An answer drawn into a display formula's drawing (`placeDisplayAnswers`). */
interface DisplayAnswer {
	/** Where the formula starts: its drawing is the one drawn from its line. */
	from: number
	/** What draws the answer, as it would be drawn in the text. */
	widget: AnswerWidget | NoticeWidget | PendingAnswerWidget
}

/** A display answer's element as drawn, and the widget it was drawn from: kept while that is the same. */
interface PlacedAnswer {
	widget: DisplayAnswer['widget']
	element: HTMLElement
}

/**
 * @description Whether an answer goes into its formula's drawing (see the section's notes): a display formula asking
 * with its own `=`, drawn by the maths editor (`drawnFormulas`: a block over its lines, or a box within its line),
 * or else by Obsidian as a block over its own lines, which shows the formula's text instead while the focused
 * editor's selection touches it. An `=` after the formula asks after its drawing, and is answered there.
 * @param view - the editor
 * @param query - the answer's calculation
 */
export function inDisplayDrawing(view: EditorView, query: Query): boolean {
	if (query.latex !== 'display' || !query.equalsInMaths) return false
	const { state } = view
	const { start, end } = query
	let drawn = false
	state.field(drawnFormulas, false)?.between(start, end, (from, to) => {
		if (from <= start && to >= end) drawn = true
	})
	if (drawn) return true
	const first = state.doc.lineAt(start)
	const last = state.doc.lineAt(end)
	if (state.sliceDoc(first.from, start).trim() !== '' || state.sliceDoc(end, last.to).trim() !== '') return false
	return !(view.hasFocus && state.selection.ranges.some((range) => range.from <= end && range.to >= start))
}

/** The widgets of the answers drawn into display formulas' drawings (`inDisplayDrawing`): those in view that show anything. */
function displayAnswers(view: EditorView, answers: Answer[], mode: TypesetMode): DisplayAnswer[] {
	const found: DisplayAnswer[] = []
	for (const answer of answers) {
		const { start, answerAt } = answer.query
		const widget = isVisible(view, start, answerAt) ? (answerWidget(view, answer, mode) ?? pendingWidget(answer)) : null
		if (widget) found.push({ from: start, widget })
	}
	return found
}

/**
 * @description The display formulas drawn in an editor's content, by the number of the line their drawing starts on:
 * the maths editor's (`.oxidian-maths.is-display`, a block of the content or a box in a line, never one in another
 * editor inside it: a table cell's) and Obsidian's blocks (`.math-block`).
 * @param view - the editor
 */
function displayDrawings(view: EditorView): Map<number, HTMLElement> {
	const drawings = new Map<number, HTMLElement>()
	const add = (element: HTMLElement) => drawings.set(view.state.doc.lineAt(view.posAtDOM(element)).number, element)
	for (const host of view.contentDOM.querySelectorAll<HTMLElement>(`.${mathsClass}.is-display`)) {
		if (host.closest('.cm-content') === view.contentDOM) add(host)
	}
	for (const child of view.contentDOM.children) if (child.matches('.math-block')) add(child as HTMLElement)
	return drawings
}

/**
 * @description Puts each display answer into its formula's drawing, after the maths, drawing it again only where its
 * widget changed, and takes away those no longer wanted (see the section's notes). An answer whose formula isn't
 * drawn (it shows its text, or is out of view) isn't shown. Side effects: the drawings' elements, `placed`.
 * @param wanted - the answers, as the last build found them
 * @param placed - the answers' elements as drawn, by their formula's start; kept up to date
 * @returns whether any element was put in or taken out
 */
export function placeDisplayAnswers(view: EditorView, wanted: readonly DisplayAnswer[], placed: Map<number, PlacedAnswer>): boolean {
	if (wanted.length === 0 && placed.size === 0) return false
	const drawings = displayDrawings(view)
	const kept = new Set<number>()
	let moved = false
	for (const { from, widget } of wanted) {
		const drawing = drawings.get(view.state.doc.lineAt(from).number)
		if (!drawing) continue
		let entry = placed.get(from)
		if (!entry || !sameWidget(widget, entry.widget)) {
			entry?.element.remove()
			entry = { widget, element: afterMaths(widget.toDOM(view)) }
			placed.set(from, entry)
		}
		kept.add(from)
		const { element } = entry
		if (element.parentElement === drawing) continue
		moved = true
		// Obsidian's block draws its maths a promise later, emptying itself: after that (see the GOTCHA above).
		if (drawing.classList.contains(mathsClass)) drawing.append(element)
		// (Not once a later placing has taken the answer off or drawn another: it would come back, kept by nothing.)
		else queueMicrotask(() => drawing.isConnected && placed.get(from)?.element === element && drawing.append(element))
	}
	for (const [from, entry] of placed) {
		if (kept.has(from)) continue
		moved ||= entry.element.isConnected
		entry.element.remove()
		placed.delete(from)
	}
	return moved
}

/**
 * @description Whether any display answer isn't drawn as wanted: one not drawn, drawn from another widget or taken off
 * the page, or one drawn that is no longer wanted.
 * @param wanted - the answers, as the last build found them
 * @param placed - the answers' elements as drawn
 */
function needsPlacing(wanted: readonly DisplayAnswer[], placed: ReadonlyMap<number, PlacedAnswer>): boolean {
	if (wanted.length !== placed.size) return true
	return wanted.some(({ from, widget }) => {
		const entry = placed.get(from)
		return !entry || !entry.element.isConnected || !sameWidget(widget, entry.widget)
	})
}

/** Whether two display answers' widgets draw the same (`eq` reads the other's own fields: only asked of one of its kind). */
const sameWidget = (one: DisplayAnswer['widget'], other: DisplayAnswer['widget']): boolean =>
	one.constructor === other.constructor && one.eq(other as never)

/**
 * @description An answer's element made one that sits after a display formula's maths: kept there by the maths editor
 * (`afterMathsClass`), and a press on it its own (inserting it, its menu), never the formula's, which would open its
 * field or show its text.
 * @param element - the answer's element, as its widget draws it
 */
function afterMaths(element: HTMLElement): HTMLElement {
	element.classList.add(afterMathsClass)
	for (const kind of ['mousedown', 'click', 'dblclick', 'pointerdown'] as const) element.addEventListener(kind, (event) => event.stopPropagation())
	return element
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
