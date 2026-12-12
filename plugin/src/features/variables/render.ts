import { isCellError } from '../sheets/model'
import type { Answer } from './evaluate'
import { formatValue, type Result } from './expression'
import { isInlineCalculation, type BraceTarget } from './brace'
import type { RenderInfo, VariablesService } from './service'
import { unitHover } from './unit-hover'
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
/** An assignment whose name reads as a cell inside formulas (`**$Q1 = 3**`); the warning shows on hover. */
export const cellNameWarningClass = 'oxidian-assignment--cell-name'

/**
 * How a calculation's answer is shown after its `=`, with a leading space when the `=` has none. A formula
 * without a closing `=` gets one: ` = 147`. Null for errors, and for formulas whose answer is already written.
 */
export function answerText(answer: Answer): string | null {
	const value = answerValueText(answer)
	if (value === null || answer.query.written) return null
	const { needsSpace, withEquals } = answer.query
	return `${withEquals ? ' = ' : needsSpace ? ' ' : ''}${value}`
}

/**
 * What an answer that can't be given yet shows instead, muted and never written into the note: "no rates
 * yet" for a currency conversion before any rates are on the device ([[Unit conversions]]), spaced as
 * `answerText` spaces an answer. Null for any other answer; its reason is the error, for the hover.
 */
export function answerNotice(answer: Answer): string | null {
	if (!('error' in answer.result) || !isNoRates(answer.result.error) || answer.query.written) return null
	const { needsSpace, withEquals } = answer.query
	return `${withEquals ? ' = ' : needsSpace ? ' ' : ''}no rates yet`
}

/** The muted span showing an answer's notice (`answerNotice`), its reason on hover. */
export function noticeSpan(answer: Answer, text: string): HTMLElement {
	const reason = 'error' in answer.result ? answer.result.error : ''
	const span = createSpan({ cls: [answerClass, answerNoticeClass], text, attr: { 'aria-label': reason } })
	// → NOTE: styles.css is edited by another session; once it is free, this belongs there under the class.
	span.style.opacity = '0.6'
	return span
}

/**
 * What hovering an answer says beyond "insert it": how its unit names were read and its currency rates'
 * date (`unit-hover.ts`). Null when there is nothing to say.
 */
export function answerHover(answer: Answer): string | null {
	return 'value' in answer.result ? unitHover(answer.query.expression) : null
}

/** An answer's value as shown, without spacing (TRUE and FALSE as in Sheets, see `formatValue`). Null for errors. */
export function answerValueText(answer: Answer): string | null {
	return 'value' in answer.result ? formatValue(answer.result.value) : null
}

/**
 * An answer as it is written into a note: each `$` in it as `\$`, so it never opens or closes Obsidian's
 * inline maths with another `$` on the line (an answer that is text like `$5 or $6`). In a plain code
 * block nothing is maths, and the `\` would show, so it is written as shown.
 */
export function writtenAnswer(text: string, inCode = false): string {
	return inCode ? text : text.replace(/(?<!\\)\$/g, () => '\\$')
}

/** The hover text for an assignment of a variable named like a cell (`$Q1`). */
export const cellNameWarning = (name: string) => `$${name} reads as a cell inside formulas; write {{$${name}}} there`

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
