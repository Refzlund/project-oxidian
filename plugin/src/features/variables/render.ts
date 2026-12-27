import { mathJobs, type JobRef } from '../math/jobs'
import { isRich } from '../math/value'
import { insertText } from '../math/value-text'
import { isCellError } from '../sheets/model'
import { shouldEscapeDollar } from './escape'
import type { Answer } from './evaluate'
import { formatAnswer, formatValue, pendingJob, type Result } from './expression'
import { isInlineCalculation, type BraceTarget } from './brace'
import type { RenderInfo, VariablesService } from './service'
import { unitHover, unitHoverOf } from './unit-hover'
import { isTypesetText, readQuery } from './latex/calculate'
import { answerWorking } from '../math/steps/answer-steps'
import { workingLines } from '../math/steps/print'
import { isNoRates } from '../math/units/currency'

export const referenceClass = 'oxidian-ref'
export const answerClass = 'oxidian-answer'
/** An answer that can't be given yet and says why instead (`answerNotice`): muted, never written into the note. */
export const answerNoticeClass = 'oxidian-answer--notice'
/** The corner a rendered value (e.g. a picture) is resized by. */
export const resizeHandleClass = 'oxidian-resize-handle'
/** Parts of a rendered value that handle clicks themselves (e.g. an address link), instead of revealing the reference. */
export const interactiveClass = 'oxidian-interactive'
/**
 * Set by a renderer on an element that is costly to draw again (a map that would reload). Its value says
 * how it looks: Live Preview keeps the element on screen when a new drawing would have the same value.
 */
export const keepRenderedAttr = 'data-oxidian-keep'

/** A formula's text while its answer is an error; the reason shows on hover. */
export const formulaErrorClass = 'oxidian-formula--error'

/**
 * How a calculation's answer is shown after its `=`, with a leading space when the `=` has none. A formula
 * without a closing `=` gets one: ` = 147`. Null for errors, and for formulas whose answer is already written.
 */
export function answerText(answer: Answer): string | null {
	const value = answerValueText(answer)
	if (value === null || answer.query.written) return null
	return `${answerSpacing(answer)}${value}`
}

/** What goes between a calculation and its answer: ` = ` after a formula without a closing `=`, a space where the `=` has none. */
export function answerSpacing({ query }: Answer): string {
	return query.withEquals ? ' = ' : query.needsSpace ? ' ' : ''
}

/**
 * What an answer that can't be given shows instead, muted and never written into the note, spaced as
 * `answerText` spaces an answer: "no rates yet" for a currency conversion before any rates are on the device
 * ([[Unit conversions]]), and a "?" (`failureMark`) for any other calculation that asked and failed. Null for
 * an answer, one still being worked out, one already written, and a failure that says why elsewhere (a `=`
 * formula marks its own text) or is no question at all (typeset maths ending in `=`, `isTypesetText`). Its
 * reason is the error, for the hover.
 */
export function answerNotice(answer: Answer): string | null {
	const { query, result } = answer
	if (!('error' in result) || result.job || query.written) return null
	const spacing = query.withEquals ? ' = ' : query.needsSpace ? ' ' : ''
	if (isNoRates(result.error)) return `${spacing}no rates yet`
	if (query.formula || isTypesetText(result.error)) return null
	return `${spacing}${failureMark}`
}

/** What a calculation that asked for its answer and failed shows in its place: its reason is on hover (`answerNotice`). */
export const failureMark = '?'

/**
 * @description What a drawing's text shows after a calculation, as plain text (`plainDrawingText`): its answer, "working…" or
 * "gave up" while there is none, or its notice (`answerNotice`), each spaced as shown. Empty for a formula that
 * failed and for an answer already written.
 */
export function shownAnswerText(answer: Answer): string {
	const job = pendingJob(answer.result)
	if (job && !answer.query.written) return `${answerSpacing(answer)}${pendingText(job)}`
	return answerText(answer) ?? answerNotice(answer) ?? ''
}

/** The muted span showing an answer's notice (`answerNotice`), its reason on hover. */
export function noticeSpan(answer: Answer, text: string): HTMLElement {
	const reason = 'error' in answer.result ? answer.result.error : ''
	// Muted by `styles.css` under the notice class.
	return createSpan({ cls: [answerClass, answerNoticeClass], text, attr: { 'aria-label': reason } })
}

/**
 * What hovering an answer says beyond "insert it": how its unit names were read and its currency rates'
 * date (`unit-hover.ts`), and its steps when it has a working (`math/steps`). Null when there is nothing to say.
 */
export function answerHover(answer: Answer): string | null {
	if (!('value' in answer.result)) return null
	const working = answer.jobs ? answerWorking(answer.jobs, answer.result.value) : null
	const parts = [unitsHover(answer), working && workingLines(working).join('\n')].filter(Boolean)
	return parts.length > 0 ? parts.join('\n\n') : null
}

/** How an answer's unit names were read (LaTeX through its reading, a calculation holding formulas too), or null. */
function unitsHover(answer: Answer): string | null {
	const { query } = answer
	if (!query.latex && !query.maths) return unitHover(query.expression)
	const reading = readQuery(query)
	return 'node' in reading ? unitHoverOf(reading.node) : null
}

/**
 * An answer's value as shown, without spacing (TRUE and FALSE as in Sheets, a matrix as `{1, 2; 3, 4}`; see
 * `formatAnswer`). Null for errors.
 */
export function answerValueText(answer: Answer): string | null {
	return 'value' in answer.result ? formatAnswer(answer.result.value) : null
}

/*
	──────────────────────────────
	   Answers that arrive later
	──────────────────────────────
	An answer a maths job is still working out (`math/jobs.ts`) shows nothing for its first moments,
	then a muted "working…"; past the time limit, "gave up" with a "Try again" button that runs the job
	again with double the time (the command "Try again maths that gave up" does it for all). Neither is
	an answer: Tab and a click never write it into the note. A `{{=…}}` still being worked out shows the
	same in its place.
*/

/** The pending answer's element, on top of `answerClass` (which gives it the place of the answer it stands for). */
export const pendingAnswerClass = 'oxidian-answer--pending'
/** The "Try again" button of an answer that gave up. */
export const tryAgainClass = 'oxidian-try-again'

/**
 * @description The job of an answer still being worked out, when something should show for it: past its
 * quiet first moments, or given up. Null for an answer, an error, a job in its quiet period, and a
 * calculation whose answer is written into the note.
 */
export function shownPending(answer: Answer): JobRef | null {
	const job = pendingJob(answer.result)
	return job && !job.quiet && !answer.query.written ? job : null
}

/**
 * @description `renderPendingAnswer` for an answer still being worked out, or null when nothing shows for it.
 * @param spacing - what goes before it; the answer's own (`answerSpacing`) by default
 */
export function pendingAnswerElement(answer: Answer, spacing = answerSpacing(answer)): HTMLElement | null {
	const job = shownPending(answer)
	return job && 'error' in answer.result ? renderPendingAnswer(job, spacing, answer.result.error) : null
}

/** The words for an answer still being worked out, or one that gave up. */
const pendingText = (job: JobRef) => (job.state === 'working' ? 'working…' : 'gave up')

/**
 * @description What shows in place of an answer still being worked out: "working…", or "gave up" with a
 * "Try again" button. Side effects: the button runs the job again with double the time (`MathJobs.retry`).
 * @param job - the pending answer's job (`shownPending`)
 * @param spacing - what goes before it, as before an answer (`answerSpacing`)
 * @param reason - the pending result's own words, shown on hover
 */
export function renderPendingAnswer(job: JobRef, spacing: string, reason: string): HTMLElement {
	const working = job.state === 'working'
	const el = createSpan({ cls: [answerClass, pendingAnswerClass], text: `${spacing}${pendingText(job)}${working ? '' : ' '}` })
	el.setAttr('aria-label', reason)
	if (!working) el.append(tryAgainButton(job))
	return el
}

/**
 * @description The "Try again" button of an answer that gave up, in a note, a drawing's text or a
 * spreadsheet cell (`Pane.svelte`). Side effects: a click (or Enter or Space on it) runs the job again
 * with double the time (`MathJobs.retry`).
 */
export function tryAgainButton(job: JobRef): HTMLButtonElement {
	const button = createEl('button', { cls: tryAgainClass, text: 'Try again' })
	button.setAttr('type', 'button')
	// What is around it would take a press as its own: the editor as a click into the text, a drawing
	// being edited by capturing the pointer (so the click never reaches the button), a grid as a selection
	// or, pressed twice, as editing the cell.
	for (const kind of ['pointerdown', 'mousedown', 'dblclick'] as const) {
		button.addEventListener(kind, (event) => {
			if (kind === 'mousedown') event.preventDefault()
			event.stopPropagation()
		})
	}
	button.addEventListener('click', (event) => {
		event.preventDefault()
		event.stopPropagation()
		mathJobs()?.retry(job.key)
	})
	return button
}

/**
 * An answer as it is written into a note: each `$` in it as `\$`, so it never opens or closes Obsidian's
 * inline maths with another `$` on the line (an answer that is text like `$5 or $6`). In a plain code
 * block nothing is maths, and the `\` would show, so it is written as shown.
 */
export function writtenAnswer(text: string, inCode = false): string {
	return inCode ? text : text.replace(/(?<!\\)\$/g, () => '\\$')
}

/**
 * @description What Tab or a click writes after a calculation's `=`: its spacing and its value. A rich value
 * (an expression `$x + 1`, a fraction) is written by `insertText`, which writes an unknown's `$` as `\$` only
 * where the note would read it as maths (Math Q4: `($x - 2)(\$x - 3)`), so the answer reads as it shows;
 * any other value by `writtenAnswer`, every `$` escaped (text like `$5 or $6`).
 * @param lineBefore - the line's text before the answer
 * @param above - the lines above in its paragraph (`escape.ts` `paragraphAbove`), where an open `$` may be
 * @param inCode - inside code, where nothing is maths and a `\` would show: written as shown
 * @returns the text to write, or null where nothing is written (an error, an answer already written)
 */
export function answerToWrite(answer: Answer, lineBefore: string, above: string, inCode: boolean): string | null {
	const shown = answerText(answer)
	if (shown === null) return null
	if (inCode || !('value' in answer.result) || !isRich(answer.result.value)) return writtenAnswer(shown, inCode)
	const spacing = answerSpacing(answer)
	return spacing + insertText(answer.result.value, (written) => shouldEscapeDollar(lineBefore + spacing + written, above))
}

/** Whether a value is a range of cells: a list of rows (`{{Budget:A1:C4}}`). */
export const isRangeValue = (value: unknown): value is unknown[][] =>
	Array.isArray(value) && value.length > 0 && value.every(Array.isArray)

/**
 * A range's values as a small table, styled like Obsidian's own tables. An error cell shows its code
 * (`#DIV/0!`), with the reason on hover.
 */
export function renderRangeTable(rows: unknown[][]): HTMLElement {
	const wrapper = createSpan({ cls: [referenceClass, `${referenceClass}--range`, 'markdown-rendered'] })
	const body = wrapper.createEl('table').createEl('tbody')
	for (const row of rows) {
		const tr = body.createEl('tr')
		for (const value of row) {
			const cell = tr.createEl('td', { text: formatValue(value) })
			if (isCellError(value) && value.message) cell.setAttr('aria-label', value.message)
		}
	}
	return wrapper
}

/**
 * The element shown in place of a `{{...}}`: a reference's value, or a calculation's (`{{=SUM(1, 2)}}`,
 * `{{$x = 3}}`), which looks like a variable's. An error shows the `{{...}}` in red, with the reason on hover.
 * @param inCalculation - the reference is part of a calculation or formula, so a range shows as its values
 *   in a row (`1, 2, 3`) instead of as a table
 */
export function renderReference(
	service: VariablesService,
	result: Result,
	raw: string,
	target: BraceTarget,
	sourcePath: string,
	onResize?: RenderInfo['onResize'],
	inCalculation = false
): HTMLElement {
	// A `{{=…}}` (or a value read from a sheet) still being worked out: as a pending answer, not an error.
	if ('error' in result && result.job) {
		if (result.job.quiet) return createSpan({ cls: [referenceClass, pendingAnswerClass] })
		const el = renderPendingAnswer(result.job, '', result.error)
		el.addClass(referenceClass)
		return el
	}
	if ('error' in result) {
		const el = createSpan({ cls: [referenceClass, `${referenceClass}--error`], text: `{{${raw}}}` })
		el.setAttr('aria-label', result.error)
		return el
	}

	for (const renderer of service.renderers) {
		const rich = renderer(result.value, {
			notePath: result.from ?? sourcePath,
			property: result.property,
			options: target.options,
			onResize
		})
		if (rich) {
			const el = createSpan({ cls: [referenceClass, `${referenceClass}--rich`] })
			el.append(rich)
			return el
		}
	}

	if (isRangeValue(result.value) && !inCalculation) return renderRangeTable(result.value)

	const text = formatValue(result.value)
	if (isInlineCalculation(target)) {
		return createEl('strong', { cls: [referenceClass, `${referenceClass}--variable`, `${referenceClass}--calculation`], text })
	}
	if (target.kind === 'variable') {
		return createEl('strong', { cls: [referenceClass, `${referenceClass}--variable`], text })
	}
	return createSpan({ cls: [referenceClass, `${referenceClass}--property`], text })
}

/**
 * @description What `renderReference` shows for a `{{...}}`, as plain text for paper (`plainDrawingText`). An error is the
 * `{{...}}` itself and a location its address, as on screen. What only a drawing can hold gets the nearest words: a range
 * of cells one line a row, a picture or map its value, and a value still being worked out "working…" from its first moment.
 * → NOTE: a `|` is what makes a value a picture or a map, so with one nothing is drawn (a picture would load again).
 */
export function referenceText(service: VariablesService, result: Result, raw: string, target: BraceTarget, sourcePath: string): string {
	const job = pendingJob(result)
	if (job) return pendingText(job)
	if ('value' in result && isRangeValue(result.value)) return result.value.map((row) => onOneLine(formatValue(row))).join('\n')
	const shown = target.options && 'value' in result ? null : renderReference(service, result, raw, target, sourcePath).textContent
	return onOneLine(shown || ('value' in result ? formatValue(result.value) : ''))
}

/** Text with its line breaks and runs of spaces as one space each, as a page shows them. */
const onOneLine = (text: string) => text.replace(/[ \t\r\n\f]+/g, ' ')
